import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { PDFDocument } from 'pdf-lib';
import { extractText } from 'unpdf';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const ADMIN_EMAIL = 'kidscenter244@gmail.com';
// Strictly Free-Tier models only (never auto-switch to paid-only models)
const FREE_MODEL_PRIMARY = 'gemini-3.5-flash-lite';
const FREE_MODEL_FALLBACK = 'gemini-4-hydrogen';
const FREE_MODELS_POOL = [FREE_MODEL_PRIMARY, FREE_MODEL_FALLBACK] as const;
const CHUNK_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB upload chunks
const MAX_UPLOAD_BYTES = 800 * 1024 * 1024; // 800 MB max textbook PDF
const MAX_GEMINI_PDF_BYTES = 13 * 1024 * 1024; // Safe inline PDF ceiling (~17.5 MB base64)
const LEGACY_PAGES_PER_PART = 12; // Original chunk span used when recovering pre-queue books
const TEXT_SECTION_MAX_PAGES = 45;
const TEXT_SECTION_MAX_CHARS = 45000;
const VISUAL_SECTION_MAX_PAGES = 35;
const INTER_SECTION_DELAY_MS = 4500;

const PRIVATE_STORAGE_ROOT = path.resolve(__dirname, '.private_storage');
const PRIVATE_TEXTBOOKS_DIR = path.resolve(PRIVATE_STORAGE_ROOT, 'textbooks');
const PRIVATE_UPLOADS_DIR = path.resolve(PRIVATE_STORAGE_ROOT, 'uploads');
const PRIVATE_QUEUE_DIR = path.resolve(PRIVATE_STORAGE_ROOT, 'queue');
const JOBS_STATE_PATH = path.resolve(PRIVATE_QUEUE_DIR, 'jobs.json');
const QUOTA_STATE_PATH = path.resolve(PRIVATE_QUEUE_DIR, 'quota.json');

fs.mkdirSync(PRIVATE_TEXTBOOKS_DIR, { recursive: true });
fs.mkdirSync(PRIVATE_UPLOADS_DIR, { recursive: true });
fs.mkdirSync(PRIVATE_QUEUE_DIR, { recursive: true });

interface FirebaseConfigFile {
  projectId: string;
}

function loadFirebaseProjectId(): string {
  const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
  const raw = fs.readFileSync(cfgPath, 'utf-8');
  const parsed = JSON.parse(raw) as FirebaseConfigFile;
  return parsed.projectId;
}

const FIREBASE_PROJECT_ID = loadFirebaseProjectId();

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function assertValidSafeId(id: string, label = 'ID'): string {
  const clean = (id || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(clean)) {
    throw new Error(`Invalid ${label} format.`);
  }
  return clean;
}

function resolveSafePath(baseDir: string, filename: string): string {
  const resolved = path.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid storage path.');
  }
  return resolved;
}

async function writeJsonAtomic(targetPath: string, data: unknown): Promise<void> {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  await fs.promises.rename(tmpPath, targetPath);
}

// ============================================================================
// Firebase ID Token Verification (RS256 via Google public x509 certificates)
// ============================================================================
interface DecodedToken {
  uid: string;
  email: string;
  emailVerified: boolean;
}

let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function getGooglePublicCerts(): Promise<Record<string, string>> {
  if (Date.now() < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error('Failed to fetch Firebase public verification certificates.');
  }
  const cc = resp.headers.get('cache-control') || '';
  const match = cc.match(/max-age=(\d+)/i);
  const maxAgeSec = match ? Number(match[1]) : 3600;
  cachedCerts = (await resp.json()) as Record<string, string>;
  certsExpiresAt = Date.now() + maxAgeSec * 1000;
  return cachedCerts;
}

function decodeBase64Url(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

async function verifyFirebaseIdToken(idToken: string): Promise<DecodedToken> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(decodeBase64Url(headerB64).toString('utf-8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf-8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    email?: string;
    email_verified?: boolean;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token signature algorithm.');
  }
  const certs = await getGooglePublicCerts();
  const cert = certs[header.kid];
  if (!cert) {
    throw new Error('Signing certificate not found for token.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  const signatureOk = verifier.verify(cert, decodeBase64Url(signatureB64));
  if (!signatureOk) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Firebase ID token expired.');
  }
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new Error('Token issuer mismatch.');
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Token subject missing.');
  }

  return {
    uid: payload.sub,
    email: payload.email || '',
    emailVerified: Boolean(payload.email_verified),
  };
}

interface AuthenticatedRequest extends Request {
  authUser?: DecodedToken;
}

async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
    return;
  }
  const token = header.slice(7).trim();
  try {
    const decoded = await verifyFirebaseIdToken(token);
    if (!decoded.emailVerified) {
      res.status(403).json({ error: 'يجب توثيق البريد الإلكتروني أولاً.' });
      return;
    }
    req.authUser = decoded;
    next();
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'جلسة الدخول غير صالحة.',
    });
  }
}

async function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  await requireAuth(req, res, () => {
    if (req.authUser?.email.toLowerCase() !== ADMIN_EMAIL) {
      res.status(403).json({
        error: 'هذه الصلاحية مخصصة لمسؤول النظام فقط.',
      });
      return;
    }
    next();
  });
}

// ============================================================================
// Private Chunked PDF Upload Sessions
// ============================================================================
interface UploadSession {
  uploadId: string;
  bookId: string;
  originalFilename: string;
  totalSizeBytes: number;
  expectedSha256: string;
  receivedBytes: number;
  partPath: string;
  createdAt: number;
}

const uploadSessions = new Map<string, UploadSession>();

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

// ============================================================================
// Persistent Quota Budget, 429 Detection & Sequential Queue Engine
// ============================================================================
type JobStatus = 'pending' | 'uploading' | 'processing' | 'paused_quota' | 'completed' | 'failed';

interface ExtractedLessonItem {
  id: string;
  unitOrder: number;
  unitTitle: string;
  unitTitleAr: string;
  chapterTitle: string;
  lessonOrder: number;
  title: string;
  titleAr: string;
  pageRange: string;
  objectives: string[];
  mathematicalConcepts: string[];
  contentSummary: string;
  sourcePageStart: number;
  sourcePageEnd: number;
}

interface SectionTask {
  sectionIndex: number; // 1-indexed
  startPage: number; // 1-indexed inclusive
  endPage: number; // 1-indexed inclusive
  mode: 'local_text' | 'pdf_vision';
  completed: boolean;
  failed: boolean;
  charCount?: number;
}

interface ProcessingJob {
  jobId: string;
  processingId: string;
  bookId: string;
  gradeId: string;
  gradeTitle: string;
  gradeEnglish: string;
  term: 1 | 2;
  academicYear: string;
  subject: string;
  status: JobStatus;
  totalPages: number;
  currentPage: number;
  sections: SectionTask[];
  currentSection: number;
  totalSections: number;
  completedSections: number;
  failedSections: number[];
  currentPageRange: string;
  lastCheckpoint: string;
  retryAfterIso: string;
  requestsUsed: number;
  maxRequestsBudget: number;
  activeModel?: string;
  extractionMode: 'local_text' | 'pdf_vision' | 'hybrid';
  manualPaused: boolean;
  bookTitle: string;
  error: string;
  lessons: ExtractedLessonItem[];
  updatedAt: string;
}

interface QuotaState {
  model: string;
  freeModelsPool: string[];
  modelPausedUntilIso: Record<string, string>;
  dailyLimit: number;
  maxRequestsPerJob: number;
  requestsToday: number;
  quotaDatePacific: string;
  apiErrorsCount: number;
  quota429Count: number;
  globalPausedUntilIso: string;
  lastError: string;
  activeBookId: string | null;
  queuedBookIds: string[];
}

function getPacificDateString(date = new Date()): string {
  // Format YYYY-MM-DD in America/Los_Angeles (matches Google Free Tier RPD reset)
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getSecondsUntilPacificMidnight(): number {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  const second = Number(parts.find((p) => p.type === 'second')?.value || 0);
  const elapsed = hour * 3600 + minute * 60 + second;
  // Add 120s buffer past midnight Pacific
  return Math.max(300, 86400 - elapsed + 120);
}

function defaultQuotaState(): QuotaState {
  return {
    model: FREE_MODEL_PRIMARY,
    freeModelsPool: [...FREE_MODELS_POOL],
    modelPausedUntilIso: {},
    dailyLimit: 250,
    maxRequestsPerJob: 40,
    requestsToday: 0,
    quotaDatePacific: getPacificDateString(),
    apiErrorsCount: 0,
    quota429Count: 0,
    globalPausedUntilIso: '',
    lastError: '',
    activeBookId: null,
    queuedBookIds: [],
  };
}

let quotaState: QuotaState = defaultQuotaState();
const jobsByBookId = new Map<string, ProcessingJob>();
const jobIdToBookId = new Map<string, string>();

let isQueueWorkerActive = false;
let wakeupTimer: ReturnType<typeof setTimeout> | null = null;

function rollQuotaDayIfNeeded(): void {
  const todayPacific = getPacificDateString();
  if (quotaState.quotaDatePacific !== todayPacific) {
    quotaState.quotaDatePacific = todayPacific;
    quotaState.requestsToday = 0;
    quotaState.globalPausedUntilIso = '';
    quotaState.modelPausedUntilIso = {};
  }
  for (const m of Object.keys(quotaState.modelPausedUntilIso || {})) {
    const until = Date.parse(quotaState.modelPausedUntilIso[m] || '');
    if (Number.isNaN(until) || Date.now() >= until) {
      delete quotaState.modelPausedUntilIso[m];
    }
  }
}

function getAvailableFreeModels(): string[] {
  rollQuotaDayIfNeeded();
  const now = Date.now();
  return FREE_MODELS_POOL.filter((m) => {
    const untilStr = quotaState.modelPausedUntilIso[m];
    if (!untilStr) return true;
    const ms = Date.parse(untilStr);
    return Number.isNaN(ms) || now >= ms;
  });
}

function loadPersistentQueueState(): void {
  let migratedFromHydrogenOnly = false;
  try {
    if (fs.existsSync(QUOTA_STATE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(QUOTA_STATE_PATH, 'utf-8')) as Partial<QuotaState>;
      const prevPausedUntil = parsed.globalPausedUntilIso || '';
      const prevModel = parsed.model || '';
      const prevPerModel = parsed.modelPausedUntilIso ? { ...parsed.modelPausedUntilIso } : {};

      // If previous config paused globally because gemini-4-hydrogen hit 20/day,
      // isolate that pause to gemini-4-hydrogen and unlock gemini-3.5-flash-lite immediately.
      if (
        prevModel === FREE_MODEL_FALLBACK &&
        prevPausedUntil &&
        !prevPerModel[FREE_MODEL_PRIMARY]
      ) {
        prevPerModel[FREE_MODEL_FALLBACK] = prevPausedUntil;
        migratedFromHydrogenOnly = true;
      }

      quotaState = {
        ...defaultQuotaState(),
        ...parsed,
        model: FREE_MODEL_PRIMARY,
        freeModelsPool: [...FREE_MODELS_POOL],
        modelPausedUntilIso: prevPerModel,
        dailyLimit: Math.max(200, Number(parsed.dailyLimit) || 250),
        maxRequestsPerJob: Math.max(20, Number(parsed.maxRequestsPerJob) || 40),
        globalPausedUntilIso: migratedFromHydrogenOnly ? '' : prevPausedUntil,
        lastError: migratedFromHydrogenOnly ? '' : parsed.lastError || '',
        activeBookId: null,
        queuedBookIds: Array.isArray(parsed.queuedBookIds) ? parsed.queuedBookIds : [],
      };
      rollQuotaDayIfNeeded();
    }
  } catch (e) {
    console.warn('Could not load quota.json; using defaults:', e);
    quotaState = defaultQuotaState();
  }

  try {
    if (fs.existsSync(JOBS_STATE_PATH)) {
      const list = JSON.parse(fs.readFileSync(JOBS_STATE_PATH, 'utf-8')) as ProcessingJob[];
      if (Array.isArray(list)) {
        for (const job of list) {
          if (!job?.bookId || !job?.jobId) continue;
          // Any interrupted 'processing' job on crash/restart reverts cleanly to 'pending' at exact checkpoint
          if (job.status === 'processing') {
            job.status = 'pending';
          }
          // Heal jobs that were only paused on gemini-4-hydrogen now that gemini-3.5-flash-lite is available
          if (migratedFromHydrogenOnly && job.status === 'paused_quota' && !job.manualPaused) {
            job.status = 'pending';
            job.error = '';
            job.retryAfterIso = '';
            job.failedSections = [];
            for (const s of job.sections || []) {
              s.failed = false;
            }
            if (!quotaState.queuedBookIds.includes(job.bookId)) {
              quotaState.queuedBookIds.push(job.bookId);
            }
          }
          jobsByBookId.set(job.bookId, job);
          jobIdToBookId.set(job.jobId, job.bookId);
        }
      }
    }
  } catch (e) {
    console.warn('Could not load jobs.json:', e);
  }
}

async function persistQueueState(): Promise<void> {
  try {
    await writeJsonAtomic(QUOTA_STATE_PATH, quotaState);
    await writeJsonAtomic(JOBS_STATE_PATH, Array.from(jobsByBookId.values()));
  } catch (e) {
    console.error('Failed to persist queue state:', e);
  }
}

function serializeJob(job: ProcessingJob) {
  const retryMs = job.retryAfterIso ? Math.max(0, Date.parse(job.retryAfterIso) - Date.now()) : 0;
  return {
    jobId: job.jobId,
    processingId: job.processingId,
    bookId: job.bookId,
    status: job.status,
    totalPages: job.totalPages,
    currentPage: job.currentPage,
    currentSection: job.currentSection,
    totalSections: job.totalSections,
    completedSections: job.completedSections,
    failedSections: job.failedSections,
    totalChunks: job.totalSections,
    completedChunks: job.completedSections,
    currentPageRange: job.currentPageRange,
    lastCheckpoint: job.lastCheckpoint,
    retryAfterIso: job.retryAfterIso,
    estimatedRetrySeconds: Math.ceil(retryMs / 1000),
    requestsUsed: job.requestsUsed,
    maxRequestsBudget: job.maxRequestsBudget,
    activeModel: job.activeModel || quotaState.model,
    extractionMode: job.extractionMode,
    manualPaused: job.manualPaused,
    bookTitle: job.bookTitle,
    error: job.error,
    lessons: job.lessons,
    updatedAt: job.updatedAt,
  };
}

interface ParsedQuotaError {
  isQuota429: boolean;
  isDailyLimit: boolean;
  retryDelaySeconds: number;
  message: string;
}

function parseGeminiQuotaError(err: unknown): ParsedQuotaError {
  const rawStr =
    err instanceof Error
      ? `${err.message} ${JSON.stringify(err)}`
      : typeof err === 'string'
      ? err
      : JSON.stringify(err || {});
  const lower = rawStr.toLowerCase();

  const statusCode =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : 0;

  const isQuota429 =
    statusCode === 429 ||
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota exceeded') ||
    lower.includes('rate limit');

  if (!isQuota429) {
    return {
      isQuota429: false,
      isDailyLimit: false,
      retryDelaySeconds: 0,
      message: err instanceof Error ? err.message : 'حدث خطأ أثناء معالجة الطلب عبر Gemini.',
    };
  }

  const isDailyLimit =
    lower.includes('perday') ||
    lower.includes('per_day') ||
    lower.includes('daily') ||
    lower.includes('requestsperday') ||
    lower.includes('freetier');

  // Parse explicit retryDelay like "retryDelay":"42s" or "Please retry in 54.12s"
  let retryDelaySeconds = 0;
  const retryMatch =
    rawStr.match(/retryDelay["']?\s*:\s*["'](\d+(?:\.\d+)?)s["']/i) ||
    rawStr.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*s/i);
  if (retryMatch) {
    retryDelaySeconds = Math.ceil(Number(retryMatch[1]));
  } else {
    const minMatch = rawStr.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*m/i);
    if (minMatch) {
      retryDelaySeconds = Math.ceil(Number(minMatch[1]) * 60);
    }
  }

  if (isDailyLimit && retryDelaySeconds < 120) {
    retryDelaySeconds = getSecondsUntilPacificMidnight();
  } else if (retryDelaySeconds <= 0) {
    retryDelaySeconds = isDailyLimit ? getSecondsUntilPacificMidnight() : 70;
  } else {
    retryDelaySeconds += 5;
  }

  const friendly = isDailyLimit
    ? `تم بلوغ الحد اليومي المجاني لنماذج Gemini المجانية (HTTP 429 RESOURCE_EXHAUSTED). تم حفظ نقطة التوقف تلقائياً وسيتم الاستئناف بعد تجدد الحصة.`
    : `تم تجاوز حد الطلبات المؤقت (HTTP 429). تم إيقاف المعالجة مؤقتاً وحفظ التقدم للاستئناف خلال ${retryDelaySeconds} ثانية.`;

  return {
    isQuota429: true,
    isDailyLimit,
    retryDelaySeconds,
    message: friendly,
  };
}

async function callWithFreeModelFallback<T>(
  runner: (model: string) => Promise<T>,
  onModelSwitch?: (model: string) => void
): Promise<{ result: T; modelUsed: string }> {
  let candidates = getAvailableFreeModels();
  if (candidates.length === 0) {
    const soonestMs = Math.min(
      ...FREE_MODELS_POOL.map((m) => Date.parse(quotaState.modelPausedUntilIso[m] || '') || Infinity)
    );
    const waitSec = Number.isFinite(soonestMs)
      ? Math.max(15, Math.ceil((soonestMs - Date.now()) / 1000))
      : getSecondsUntilPacificMidnight();
    const err = new Error(`429 RESOURCE_EXHAUSTED PerDay retry in ${waitSec}s`) as Error & {
      status?: number;
    };
    err.status = 429;
    throw err;
  }

  let lastError: unknown = null;
  for (const model of candidates) {
    onModelSwitch?.(model);
    quotaState.model = model;
    try {
      const result = await runner(model);
      return { result, modelUsed: model };
    } catch (err) {
      lastError = err;
      const parsed = parseGeminiQuotaError(err);
      if (!parsed.isQuota429) {
        throw err;
      }

      // If transient short RPM limit (<= 35s) and not daily limit, wait briefly once and retry this model
      if (!parsed.isDailyLimit && parsed.retryDelaySeconds <= 35) {
        await new Promise((r) => setTimeout(r, parsed.retryDelaySeconds * 1000));
        try {
          const retryResult = await runner(model);
          return { result: retryResult, modelUsed: model };
        } catch (retryErr) {
          lastError = retryErr;
          const retryParsed = parseGeminiQuotaError(retryErr);
          if (!retryParsed.isQuota429) throw retryErr;
          quotaState.modelPausedUntilIso[model] = new Date(
            Date.now() + retryParsed.retryDelaySeconds * 1000
          ).toISOString();
          continue;
        }
      }

      // Daily limit or longer cooldown on this free model: mark ONLY this model paused and try next free model
      quotaState.modelPausedUntilIso[model] = new Date(
        Date.now() + parsed.retryDelaySeconds * 1000
      ).toISOString();
      await persistQueueState();
    }
  }

  throw lastError || new Error('429 RESOURCE_EXHAUSTED Free Tier models exhausted');
}

// ============================================================================
// Local PDF Text Extraction & Smart Section Grouping
// ============================================================================
async function extractLocalBookPages(bookId: string, rawPdf: Buffer): Promise<string[]> {
  const safeId = assertValidSafeId(bookId, 'bookId');
  const cachePath = resolveSafePath(PRIVATE_QUEUE_DIR, `text_${safeId}.json`);
  try {
    if (fs.existsSync(cachePath)) {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as { pages?: string[] };
      if (Array.isArray(cached.pages) && cached.pages.length > 0) {
        return cached.pages;
      }
    }
  } catch {
    // Re-extract if cache unreadable
  }

  const result = await extractText(new Uint8Array(rawPdf), { mergePages: false });
  const pages = Array.isArray(result.text)
    ? result.text.map((t) => String(t || '').replace(/\s+/g, ' ').trim())
    : [];
  await writeJsonAtomic(cachePath, { extractedAt: new Date().toISOString(), pages });
  return pages;
}

function looksLikeUnitBoundary(pageText: string): boolean {
  return /\b(?:unit|theme|module)\s*\d+\b|الوحدة\s*(?:الأولى|الثانية|الثالثة|الرابعة|الخامسة|السادسة|\d+)/i.test(
    pageText.slice(0, 450)
  );
}

function buildSmartSections(params: {
  pagesText: string[];
  totalPages: number;
  fromPage: number;
  toPage: number;
  preserveCompletedParts?: number;
}): {
  sections: SectionTask[];
  extractionMode: 'local_text' | 'pdf_vision' | 'hybrid';
} {
  const { pagesText, totalPages, fromPage, toPage, preserveCompletedParts = 0 } = params;
  const sections: SectionTask[] = [];
  let sectionSeq = 1;

  // Preserve completed legacy chunks (e.g., Parts 1..10 covering pages 1..120) if resuming a prior job
  let activeStartPage = fromPage;
  if (preserveCompletedParts > 0 && fromPage === 1) {
    const legacyDonePages = Math.min(toPage - 1, preserveCompletedParts * LEGACY_PAGES_PER_PART);
    for (let k = 0; k < preserveCompletedParts; k++) {
      const pStart = k * LEGACY_PAGES_PER_PART + 1;
      const pEnd = Math.min(legacyDonePages, (k + 1) * LEGACY_PAGES_PER_PART);
      if (pStart > pEnd) break;
      sections.push({
        sectionIndex: sectionSeq++,
        startPage: pStart,
        endPage: pEnd,
        mode: 'local_text',
        completed: true,
        failed: false,
      });
    }
    if (legacyDonePages >= fromPage && legacyDonePages < toPage) {
      activeStartPage = legacyDonePages + 1;
    }
  }

  // Classify pages in remaining range
  const textRichPages = pagesText.filter((t) => t.length >= 60).length;
  const isMostlyDigitalText = totalPages > 0 && textRichPages / totalPages >= 0.4;

  let p = activeStartPage;
  while (p <= toPage) {
    const pageStr = pagesText[p - 1] || '';

    // In mostly-digital PDFs, skip completely empty/spacer pages cleanly without burning API calls
    if (isMostlyDigitalText && pageStr.length < 15) {
      p += 1;
      continue;
    }

    const isTextPage = pageStr.length >= 60;
    if (isTextPage) {
      let end = p;
      let chars = pageStr.length;
      while (end < toPage) {
        const nextStr = pagesText[end] || ''; // 0-indexed page (end + 1)
        if (isMostlyDigitalText && nextStr.length < 15) {
          end += 1;
          continue;
        }
        if (nextStr.length < 60) {
          break; // Switch to visual batch for scanned diagrams/pages
        }
        const span = end - p + 1;
        if (span >= TEXT_SECTION_MAX_PAGES || chars + nextStr.length > TEXT_SECTION_MAX_CHARS) {
          break;
        }
        if (span >= 15 && looksLikeUnitBoundary(nextStr)) {
          break;
        }
        end += 1;
        chars += nextStr.length;
      }
      sections.push({
        sectionIndex: sectionSeq++,
        startPage: p,
        endPage: end,
        mode: 'local_text',
        completed: false,
        failed: false,
        charCount: chars,
      });
      p = end + 1;
    } else {
      let end = p;
      while (end < toPage && end - p + 1 < VISUAL_SECTION_MAX_PAGES) {
        const nextStr = pagesText[end] || '';
        if (nextStr.length >= 60) {
          break;
        }
        end += 1;
      }
      sections.push({
        sectionIndex: sectionSeq++,
        startPage: p,
        endPage: end,
        mode: 'pdf_vision',
        completed: false,
        failed: false,
      });
      p = end + 1;
    }
  }

  // Fallback if all remaining pages were empty text
  if (sections.filter((s) => !s.completed).length === 0 && activeStartPage <= toPage) {
    sections.push({
      sectionIndex: sectionSeq++,
      startPage: activeStartPage,
      endPage: toPage,
      mode: 'pdf_vision',
      completed: false,
      failed: false,
    });
  }

  const activeModes = new Set(sections.filter((s) => !s.completed).map((s) => s.mode));
  const extractionMode: 'local_text' | 'pdf_vision' | 'hybrid' =
    activeModes.size > 1
      ? 'hybrid'
      : activeModes.has('pdf_vision')
      ? 'pdf_vision'
      : 'local_text';

  return { sections, extractionMode };
}

async function slicePdfPages(
  srcDoc: PDFDocument,
  startPage1: number,
  endPage1: number
): Promise<Buffer> {
  const subDoc = await PDFDocument.create();
  const indices: number[] = [];
  for (let p = startPage1; p <= endPage1; p++) {
    indices.push(p - 1);
  }
  const copied = await subDoc.copyPages(srcDoc, indices);
  for (const page of copied) {
    subDoc.addPage(page);
  }
  const bytes = await subDoc.save();
  return Buffer.from(bytes);
}

interface GeminiExtractedChunk {
  bookTitle?: string;
  lessons?: Array<{
    unitOrder?: number;
    unitTitle: string;
    unitTitleAr: string;
    chapterTitle: string;
    lessonOrder?: number;
    title: string;
    titleAr: string;
    pageRange: string;
    objectives: string[];
    mathematicalConcepts: string[];
    contentSummary: string;
  }>;
}

const LESSON_EXTRACTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    bookTitle: { type: Type.STRING },
    lessons: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          unitOrder: { type: Type.INTEGER },
          unitTitle: { type: Type.STRING },
          unitTitleAr: { type: Type.STRING },
          chapterTitle: { type: Type.STRING },
          lessonOrder: { type: Type.INTEGER },
          title: { type: Type.STRING },
          titleAr: { type: Type.STRING },
          pageRange: { type: Type.STRING },
          objectives: { type: Type.ARRAY, items: { type: Type.STRING } },
          mathematicalConcepts: { type: Type.ARRAY, items: { type: Type.STRING } },
          contentSummary: { type: Type.STRING },
        },
        required: [
          'unitTitle',
          'unitTitleAr',
          'chapterTitle',
          'title',
          'titleAr',
          'pageRange',
          'objectives',
          'mathematicalConcepts',
          'contentSummary',
        ],
      },
    },
  },
  required: ['lessons'],
};

async function extractLessonsFromGroupedText(params: {
  pagesText: string[];
  gradeEnglish: string;
  gradeTitle: string;
  term: 1 | 2;
  academicYear: string;
  subject: string;
  startPage: number;
  endPage: number;
  totalPages: number;
  model: string;
}): Promise<GeminiExtractedChunk> {
  const ai = getGeminiClient();

  const pageBlocks: string[] = [];
  for (let p = params.startPage; p <= params.endPage; p++) {
    const txt = (params.pagesText[p - 1] || '').trim();
    if (txt.length >= 15) {
      pageBlocks.push(`[Page ${p}]\n${txt.slice(0, 2400)}`);
    }
  }

  const prompt = `You are a senior Egyptian Mathematics curriculum specialist analyzing extracted textbook text from pages ${params.startPage} to ${params.endPage} (out of ${params.totalPages} total pages).
Book context:
- Grade: ${params.gradeEnglish} (${params.gradeTitle})
- Term: Term ${params.term}
- Academic Year: ${params.academicYear}
- Subject: ${params.subject}

STRICT INSTRUCTIONS:
1. Analyze ALL units and lessons present in the grouped textbook pages below (${params.startPage}–${params.endPage}).
2. If these pages contain a Table of Contents, extract the exact bookTitle if visible. If front-matter cover/intro pages contain no actual lessons yet, return lessons: [].
3. Group all pages belonging to the same lesson into ONE thorough lesson entry containing:
   - unitOrder (integer)
   - unitTitle (English unit name)
   - unitTitleAr (Arabic unit name)
   - chapterTitle (chapter/concept name)
   - lessonOrder (integer lesson sequence)
   - title (concise English lesson title)
   - titleAr (accurate Arabic lesson title)
   - pageRange (e.g. "${params.startPage}-${params.endPage}")
   - objectives (array of 2-5 specific learning objectives taught in this lesson)
   - mathematicalConcepts (array of 2-8 key formulas, rules, definitions, vocabulary from this lesson)
   - contentSummary (detailed 3-5 sentence summary of methods, examples, and rules taught in this lesson).
4. NEVER invent lessons not grounded in the supplied pages.

EXTRACTED TEXTBOOK PAGES:
${pageBlocks.join('\n\n').slice(0, 52000)}`;

  const response = await ai.models.generateContent({
    model: params.model,
    contents: prompt,
    config: {
      ...(params.model === FREE_MODEL_FALLBACK
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      systemInstruction:
        'Extract structured Mathematics units, chapters, lessons, objectives, mathematical concepts, page ranges, and concept summaries strictly from the provided textbook page text.',
      responseMimeType: 'application/json',
      responseSchema: LESSON_EXTRACTION_SCHEMA,
    },
  });

  return JSON.parse((response.text ?? '{}').trim()) as GeminiExtractedChunk;
}

async function extractLessonsFromPdfSlice(params: {
  pdfBuffer: Buffer;
  gradeEnglish: string;
  gradeTitle: string;
  term: 1 | 2;
  academicYear: string;
  subject: string;
  startPage: number;
  endPage: number;
  totalPages: number;
  model: string;
}): Promise<GeminiExtractedChunk> {
  const ai = getGeminiClient();

  const prompt = `You are a senior Egyptian Mathematics curriculum specialist analyzing scanned pages ${params.startPage} to ${params.endPage} (out of ${params.totalPages} total pages) of a textbook PDF.
Book context:
- Grade: ${params.gradeEnglish} (${params.gradeTitle})
- Term: Term ${params.term}
- Academic Year: ${params.academicYear}
- Subject: ${params.subject}

Extract every distinct Mathematics lesson appearing in pages ${params.startPage}–${params.endPage} with unitOrder, unitTitle, unitTitleAr, chapterTitle, lessonOrder, title, titleAr, pageRange, objectives, mathematicalConcepts, and contentSummary. Never invent lessons not visible in these pages. If the pages are only cover/table of contents with no full lessons yet, extract bookTitle and return lessons: [].`;

  const response = await ai.models.generateContent({
    model: params.model,
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: 'application/pdf',
            data: params.pdfBuffer.toString('base64'),
          },
        },
        { text: prompt },
      ],
    },
    config: {
      ...(params.model === FREE_MODEL_FALLBACK
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      systemInstruction:
        'Extract structured Mathematics units, chapters, lessons, learning objectives, mathematical concepts, page ranges, and concept summaries strictly from the supplied PDF page range.',
      responseMimeType: 'application/json',
      responseSchema: LESSON_EXTRACTION_SCHEMA,
    },
  });

  return JSON.parse((response.text ?? '{}').trim()) as GeminiExtractedChunk;
}

function mergeExtractedLessons(
  existing: ExtractedLessonItem[],
  incoming: GeminiExtractedChunk['lessons'],
  bookId: string,
  startPage: number,
  endPage: number
): ExtractedLessonItem[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return existing;

  const list = [...existing];
  const byKey = new Map<string, ExtractedLessonItem>();
  for (const item of list) {
    byKey.set(item.title.trim().toLowerCase(), item);
  }

  for (const raw of incoming) {
    const cleanTitle = (raw.title || raw.titleAr || '').trim().slice(0, 200);
    if (!cleanTitle) continue;
    const key = cleanTitle.toLowerCase();

    const cleanObjectives = (raw.objectives || [])
      .map((s) => s.trim().slice(0, 240))
      .filter(Boolean)
      .slice(0, 10);
    const cleanConcepts = (raw.mathematicalConcepts || [])
      .map((s) => s.trim().slice(0, 240))
      .filter(Boolean)
      .slice(0, 15);

    const prev = byKey.get(key);
    if (prev) {
      prev.sourcePageStart = Math.min(prev.sourcePageStart, startPage);
      prev.sourcePageEnd = Math.max(prev.sourcePageEnd, endPage);
      if (prev.sourcePageStart !== prev.sourcePageEnd && raw.pageRange) {
        prev.pageRange = `${prev.sourcePageStart}-${prev.sourcePageEnd}`.slice(0, 60);
      }
      prev.objectives = Array.from(new Set([...prev.objectives, ...cleanObjectives])).slice(0, 10);
      prev.mathematicalConcepts = Array.from(
        new Set([...prev.mathematicalConcepts, ...cleanConcepts])
      ).slice(0, 15);
      if (raw.contentSummary && !prev.contentSummary.includes(raw.contentSummary.slice(0, 40))) {
        prev.contentSummary = `${prev.contentSummary} ${raw.contentSummary}`.trim().slice(0, 2900);
      }
    } else {
      const idx = list.length + 1;
      const hash = crypto
        .createHash('sha1')
        .update(`${bookId}_${key}`)
        .digest('hex')
        .slice(0, 10);
      const item: ExtractedLessonItem = {
        id: `${bookId}_ls_${hash}`.slice(0, 64),
        unitOrder: Math.max(1, Math.min(100, Number(raw.unitOrder) || 1)),
        unitTitle: (raw.unitTitle || 'Unit 1').trim().slice(0, 180),
        unitTitleAr: (raw.unitTitleAr || raw.unitTitle || 'الوحدة 1').trim().slice(0, 180),
        chapterTitle: (raw.chapterTitle || raw.unitTitleAr || 'Chapter 1').trim().slice(0, 180),
        lessonOrder: Math.max(1, Math.min(500, Number(raw.lessonOrder) || idx)),
        title: cleanTitle,
        titleAr: (raw.titleAr || cleanTitle).trim().slice(0, 200),
        pageRange: (raw.pageRange || `${startPage}-${endPage}`).trim().slice(0, 60),
        objectives: cleanObjectives,
        mathematicalConcepts: cleanConcepts,
        contentSummary: (raw.contentSummary || cleanTitle).trim().slice(0, 2900),
        sourcePageStart: startPage,
        sourcePageEnd: endPage,
      };
      list.push(item);
      byKey.set(key, item);
    }
  }

  return list;
}

function scheduleQueueWakeup(targetIso: string): void {
  if (wakeupTimer) {
    clearTimeout(wakeupTimer);
    wakeupTimer = null;
  }
  const targetMs = Date.parse(targetIso);
  if (Number.isNaN(targetMs)) return;

  const delayMs = Math.max(2000, targetMs - Date.now());
  // Clamp to Node setTimeout max signed 32-bit int (~24.8 days)
  const clampedMs = Math.min(delayMs, 2147483000);

  wakeupTimer = setTimeout(() => {
    wakeupTimer = null;
    rollQuotaDayIfNeeded();
    if (quotaState.globalPausedUntilIso && Date.now() >= Date.parse(quotaState.globalPausedUntilIso)) {
      quotaState.globalPausedUntilIso = '';
    }
    for (const job of jobsByBookId.values()) {
      if (job.status === 'paused_quota' && !job.manualPaused) {
        job.status = 'pending';
        job.retryAfterIso = '';
        job.error = '';
        if (!quotaState.queuedBookIds.includes(job.bookId)) {
          quotaState.queuedBookIds.push(job.bookId);
        }
      }
    }
    void persistQueueState().then(() => processQueueLoop());
  }, clampedMs);
}

function enqueueBookId(bookId: string): void {
  if (!quotaState.queuedBookIds.includes(bookId)) {
    quotaState.queuedBookIds.push(bookId);
  }
  void persistQueueState();
  if (!isQueueWorkerActive) {
    void processQueueLoop();
  }
}

async function runSingleJobFromCheckpoint(job: ProcessingJob): Promise<'completed' | 'paused_quota' | 'failed'> {
  const pdfPath = resolveSafePath(PRIVATE_TEXTBOOKS_DIR, `${job.bookId}.pdf`);
  if (!fs.existsSync(pdfPath)) {
    job.status = 'failed';
    job.error = 'لم يتم العثور على ملف الكتاب في وحدة التخزين الخاصة.';
    job.updatedAt = new Date().toISOString();
    return 'failed';
  }

  const rawPdf = await fs.promises.readFile(pdfPath);
  const pagesText = await extractLocalBookPages(job.bookId, rawPdf);
  let srcDoc: PDFDocument | null = null;

  job.status = 'processing';
  job.error = '';
  job.retryAfterIso = '';
  job.updatedAt = new Date().toISOString();
  await persistQueueState();

  for (let i = 0; i < job.sections.length; i++) {
    const section = job.sections[i];
    if (section.completed) {
      continue; // Never re-process already completed sections!
    }

    if (job.manualPaused) {
      job.status = 'paused_quota';
      job.error = 'تم إيقاف المعالجة مؤقتاً بواسطة المسؤول عند نقطة الحفظ.';
      job.updatedAt = new Date().toISOString();
      await persistQueueState();
      return 'paused_quota';
    }

    rollQuotaDayIfNeeded();

    // Global 429 cooldown check before calling Gemini
    if (quotaState.globalPausedUntilIso && Date.now() < Date.parse(quotaState.globalPausedUntilIso)) {
      job.status = 'paused_quota';
      job.currentSection = section.sectionIndex;
      job.currentPage = section.startPage;
      job.currentPageRange = `${section.startPage}-${section.endPage}`;
      job.failedSections = Array.from(new Set([...job.failedSections, section.sectionIndex]));
      job.retryAfterIso = quotaState.globalPausedUntilIso;
      job.error =
        quotaState.lastError ||
        'المعالجة متوقفة مؤقتاً لحين تجدد حصة Gemini API.';
      job.updatedAt = new Date().toISOString();
      await persistQueueState();
      scheduleQueueWakeup(job.retryAfterIso);
      return 'paused_quota';
    }

    // Daily free-tier / configurable budget guard
    if (quotaState.requestsToday >= quotaState.dailyLimit) {
      const waitSec = getSecondsUntilPacificMidnight();
      const retryIso = new Date(Date.now() + waitSec * 1000).toISOString();
      quotaState.globalPausedUntilIso = retryIso;
      quotaState.lastError = `تم بلوغ الحد الأقصى اليومي للطلبات (${quotaState.dailyLimit} طلباً/يوم) لحماية الحصة المجانية.`;
      job.status = 'paused_quota';
      job.currentSection = section.sectionIndex;
      job.currentPage = section.startPage;
      job.currentPageRange = `${section.startPage}-${section.endPage}`;
      job.failedSections = Array.from(new Set([...job.failedSections, section.sectionIndex]));
      job.retryAfterIso = retryIso;
      job.error = quotaState.lastError;
      job.updatedAt = new Date().toISOString();
      await persistQueueState();
      scheduleQueueWakeup(retryIso);
      return 'paused_quota';
    }

    // Per-job request budget guard
    if (job.requestsUsed >= quotaState.maxRequestsPerJob) {
      job.status = 'paused_quota';
      job.manualPaused = true;
      job.currentSection = section.sectionIndex;
      job.currentPage = section.startPage;
      job.currentPageRange = `${section.startPage}-${section.endPage}`;
      job.failedSections = Array.from(new Set([...job.failedSections, section.sectionIndex]));
      job.error = `تم بلوغ الحد الأقصى للطلبات لهذا الكتاب (${job.requestsUsed}/${quotaState.maxRequestsPerJob}). يمكنك زيادة الميزانية واستئناف الجزء ${section.sectionIndex}.`;
      job.updatedAt = new Date().toISOString();
      await persistQueueState();
      return 'paused_quota';
    }

    job.currentSection = section.sectionIndex;
    job.currentPage = section.startPage;
    job.currentPageRange = `${section.startPage}-${section.endPage}`;
    job.updatedAt = new Date().toISOString();
    await persistQueueState();

    try {
      let extracted: GeminiExtractedChunk;
      if (section.mode === 'local_text') {
        quotaState.requestsToday += 1;
        job.requestsUsed += 1;
        const { result, modelUsed } = await callWithFreeModelFallback(
          (model) =>
            extractLessonsFromGroupedText({
              pagesText,
              gradeEnglish: job.gradeEnglish,
              gradeTitle: job.gradeTitle,
              term: job.term,
              academicYear: job.academicYear,
              subject: job.subject,
              startPage: section.startPage,
              endPage: section.endPage,
              totalPages: job.totalPages,
              model,
            }),
          (m) => {
            job.activeModel = m;
          }
        );
        job.activeModel = modelUsed;
        extracted = result;
      } else {
        if (!srcDoc) {
          srcDoc = await PDFDocument.load(rawPdf, { ignoreEncryption: true });
        }
        let subRanges: Array<{ startPage: number; endPage: number }> = [
          { startPage: section.startPage, endPage: section.endPage },
        ];
        const testBuf = await slicePdfPages(srcDoc, section.startPage, section.endPage);
        if (testBuf.byteLength > MAX_GEMINI_PDF_BYTES) {
          const span = section.endPage - section.startPage + 1;
          const step = Math.max(2, Math.floor(span / 2));
          subRanges = [];
          for (let p = section.startPage; p <= section.endPage; p += step) {
            subRanges.push({ startPage: p, endPage: Math.min(section.endPage, p + step - 1) });
          }
        }

        const mergedChunk: GeminiExtractedChunk = { bookTitle: '', lessons: [] };
        for (const sub of subRanges) {
          if (quotaState.requestsToday >= quotaState.dailyLimit) {
            throw new Error('429 RESOURCE_EXHAUSTED PerDay local budget reached');
          }
          const buf =
            subRanges.length === 1
              ? testBuf
              : await slicePdfPages(srcDoc, sub.startPage, sub.endPage);
          quotaState.requestsToday += 1;
          job.requestsUsed += 1;
          const { result: partRes, modelUsed } = await callWithFreeModelFallback(
            (model) =>
              extractLessonsFromPdfSlice({
                pdfBuffer: buf,
                gradeEnglish: job.gradeEnglish,
                gradeTitle: job.gradeTitle,
                term: job.term,
                academicYear: job.academicYear,
                subject: job.subject,
                startPage: sub.startPage,
                endPage: sub.endPage,
                totalPages: job.totalPages,
                model,
              }),
            (m) => {
              job.activeModel = m;
            }
          );
          job.activeModel = modelUsed;
          if (partRes.bookTitle && !mergedChunk.bookTitle) {
            mergedChunk.bookTitle = partRes.bookTitle;
          }
          if (Array.isArray(partRes.lessons)) {
            mergedChunk.lessons = [...(mergedChunk.lessons || []), ...partRes.lessons];
          }
        }
        extracted = mergedChunk;
      }

      if (extracted.bookTitle && !job.bookTitle) {
        job.bookTitle = extracted.bookTitle.trim().slice(0, 200);
      }
      job.lessons = mergeExtractedLessons(
        job.lessons,
        extracted.lessons,
        job.bookId,
        section.startPage,
        section.endPage
      );
      section.completed = true;
      section.failed = false;
      job.failedSections = job.failedSections.filter((n) => n !== section.sectionIndex);
      job.completedSections = job.sections.filter((s) => s.completed).length;
      job.currentPage = section.endPage;
      job.lastCheckpoint = `الجزء ${section.sectionIndex} / ${job.totalSections} (ص ${section.startPage}-${section.endPage})`;
      job.updatedAt = new Date().toISOString();
      await persistQueueState();

      // Short RPM pacing pause before next section if more sections remain
      const hasMore = job.sections.some((s) => !s.completed);
      if (hasMore && !job.manualPaused) {
        await new Promise((r) => setTimeout(r, INTER_SECTION_DELAY_MS));
      }
    } catch (err) {
      quotaState.apiErrorsCount += 1;
      const quotaErr = parseGeminiQuotaError(err);

      section.failed = true;
      job.failedSections = Array.from(new Set([...job.failedSections, section.sectionIndex]));
      job.currentSection = section.sectionIndex;
      job.currentPage = section.startPage;
      job.currentPageRange = `${section.startPage}-${section.endPage}`;
      job.updatedAt = new Date().toISOString();

      if (quotaErr.isQuota429) {
        quotaState.quota429Count += 1;
        const retryIso = new Date(Date.now() + quotaErr.retryDelaySeconds * 1000).toISOString();
        quotaState.globalPausedUntilIso = retryIso;
        quotaState.lastError = quotaErr.message;

        job.status = 'paused_quota';
        job.manualPaused = false;
        job.retryAfterIso = retryIso;
        job.error = quotaErr.message;
        await persistQueueState();
        scheduleQueueWakeup(retryIso);
        return 'paused_quota';
      }

      quotaState.lastError = quotaErr.message;
      job.status = 'failed';
      job.error = `فشل عند الجزء ${section.sectionIndex} (ص ${section.startPage}-${section.endPage}): ${quotaErr.message}`;
      await persistQueueState();
      return 'failed';
    }
  }

  job.status = 'completed';
  job.error = '';
  job.retryAfterIso = '';
  job.failedSections = [];
  job.completedSections = job.sections.length;
  job.currentSection = job.sections.length;
  job.currentPage = job.totalPages;
  job.lastCheckpoint = `اكتمل بالكامل (${job.sections.length}/${job.sections.length} أجزاء)`;
  job.updatedAt = new Date().toISOString();
  await persistQueueState();
  return 'completed';
}

async function processQueueLoop(): Promise<void> {
  if (isQueueWorkerActive) return;
  isQueueWorkerActive = true;

  try {
    while (quotaState.queuedBookIds.length > 0) {
      rollQuotaDayIfNeeded();
      if (
        quotaState.globalPausedUntilIso &&
        Date.now() < Date.parse(quotaState.globalPausedUntilIso)
      ) {
        scheduleQueueWakeup(quotaState.globalPausedUntilIso);
        break;
      }

      const nextBookId = quotaState.queuedBookIds[0];
      const job = jobsByBookId.get(nextBookId);
      if (!job || job.status === 'completed' || job.manualPaused) {
        quotaState.queuedBookIds.shift();
        await persistQueueState();
        continue;
      }

      quotaState.activeBookId = nextBookId;
      await persistQueueState();

      const outcome = await runSingleJobFromCheckpoint(job);
      quotaState.activeBookId = null;

      if (outcome === 'paused_quota') {
        // Leave remaining books queued behind the pause lock without burning quota
        break;
      }

      quotaState.queuedBookIds.shift();
      await persistQueueState();
    }
  } finally {
    quotaState.activeBookId = null;
    isQueueWorkerActive = false;
    await persistQueueState();
  }
}

// Initialize persistent queue state at boot
loadPersistentQueueState();
if (quotaState.globalPausedUntilIso && Date.now() < Date.parse(quotaState.globalPausedUntilIso)) {
  scheduleQueueWakeup(quotaState.globalPausedUntilIso);
} else if (quotaState.queuedBookIds.length > 0) {
  // Automatically resume healed/pending queued textbooks on startup
  setTimeout(() => {
    void processQueueLoop();
  }, 1500);
}

// ============================================================================
// Exam Generation & Grading Types
// ============================================================================
interface GenerateExamBody {
  gradeId: string;
  gradeTitle: string;
  gradeEnglish: string;
  academicYear?: string;
  term?: 1 | 2;
  subject?: string;
  unitTitle: string;
  lesson: {
    id: string;
    title: string;
    titleAr: string;
    chapterTitle: string;
    objectives: string[];
    mathematicalConcepts?: string[];
    pageRange: string;
    contentSummary: string;
    approvalStatus: string;
  };
}

interface RawQuestion {
  type: 'choice' | 'complete' | 'answer';
  prompt: string;
  options?: string[];
  correctAnswer: string;
  marks?: number;
  markingScheme?: string;
  solutionSteps?: string;
}

interface AnswerGradeItem {
  questionId: string;
  prompt: string;
  expectedAnswer: string;
  solutionSteps?: string;
  studentAnswer: string;
}

function normalizeMathString(val: string): string {
  return val
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/,/g, '')
    .replace(/^x=/i, '')
    .replace(/^y=/i, '')
    .replace(/\.0+$/, '');
}

async function startServer() {
  const app = express();

  // Strictly block direct HTTP access to private storage or sensitive dotfiles/configs
  app.use((req: Request, res: Response, next: NextFunction) => {
    const decoded = decodeURIComponent(req.path || '').toLowerCase();
    if (
      decoded.includes('.private_storage') ||
      decoded.startsWith('/.env') ||
      decoded.startsWith('/.git') ||
      decoded.includes('firestore.rules') ||
      decoded.includes('security_spec')
    ) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    next();
  });

  // Raw binary chunk handler BEFORE express.json so 2-4 MB chunks don't get JSON-parsed
  app.post(
    '/api/admin/textbooks/upload/chunk',
    requireAdmin,
    express.raw({ type: 'application/octet-stream', limit: '5mb' }),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const uploadId = assertValidSafeId(
          String(req.headers['x-upload-id'] || req.query.uploadId || ''),
          'uploadId'
        );
        const chunkIndex = Number(req.headers['x-chunk-index'] ?? req.query.chunkIndex ?? -1);
        const session = uploadSessions.get(uploadId);
        if (!session) {
          res.status(404).json({ error: 'جلسة الرفع غير موجودة أو انتهت صلاحيتها.' });
          return;
        }
        const chunkBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (chunkBuf.byteLength === 0) {
          res.status(400).json({ error: 'بيانات الجزء المرفوع فارغة.' });
          return;
        }
        if (session.receivedBytes + chunkBuf.byteLength > MAX_UPLOAD_BYTES) {
          res.status(413).json({ error: 'حجم الملف يتجاوز الحد الأقصى المسموح (800 MB).' });
          return;
        }

        await fs.promises.appendFile(session.partPath, chunkBuf);
        session.receivedBytes += chunkBuf.byteLength;

        res.json({
          uploadId,
          chunkIndex,
          receivedBytes: session.receivedBytes,
        });
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : 'فشل رفع جزء من الملف.',
        });
      }
    }
  );

  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Admin: Initialize resumable/chunked private PDF upload
  app.post(
    '/api/admin/textbooks/upload/init',
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const {
          replaceBookId,
          gradeId,
          originalFilename,
          totalSizeBytes,
          expectedSha256,
        } = req.body as {
          replaceBookId?: string;
          gradeId: string;
          originalFilename: string;
          totalSizeBytes: number;
          expectedSha256?: string;
        };

        if (!gradeId || !originalFilename || !totalSizeBytes || totalSizeBytes <= 0) {
          res.status(400).json({ error: 'بيانات ملف PDF غير مكتملة.' });
          return;
        }
        if (!originalFilename.toLowerCase().endsWith('.pdf')) {
          res.status(400).json({ error: 'يُسمح برفع ملفات بصيغة PDF فقط.' });
          return;
        }
        if (totalSizeBytes > MAX_UPLOAD_BYTES) {
          res.status(413).json({ error: 'حجم ملف PDF يتجاوز الحد الأقصى (800 MB).' });
          return;
        }

        const safeGradeId = assertValidSafeId(gradeId, 'gradeId');
        const bookId = replaceBookId
          ? assertValidSafeId(replaceBookId, 'bookId')
          : `bk_${safeGradeId}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
        const uploadId = `up_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const partPath = resolveSafePath(PRIVATE_UPLOADS_DIR, `${uploadId}.part`);

        await fs.promises.writeFile(partPath, Buffer.alloc(0));

        uploadSessions.set(uploadId, {
          uploadId,
          bookId,
          originalFilename: originalFilename.trim().slice(0, 255),
          totalSizeBytes,
          expectedSha256: (expectedSha256 || '').trim().toLowerCase(),
          receivedBytes: 0,
          partPath,
          createdAt: Date.now(),
        });

        res.json({
          uploadId,
          bookId,
          chunkSizeBytes: CHUNK_SIZE_BYTES,
        });
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : 'تعذر تهيئة رفع الملف.',
        });
      }
    }
  );

  // Admin: Verify uploaded PDF integrity & move to private storage
  app.post(
    '/api/admin/textbooks/upload/complete',
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const { uploadId } = req.body as { uploadId: string };
        const safeUploadId = assertValidSafeId(uploadId, 'uploadId');
        const session = uploadSessions.get(safeUploadId);
        if (!session) {
          res.status(404).json({ error: 'جلسة الرفع غير موجودة.' });
          return;
        }

        if (session.receivedBytes !== session.totalSizeBytes) {
          await fs.promises.unlink(session.partPath).catch(() => {});
          uploadSessions.delete(safeUploadId);
          res.status(400).json({
            error: `لم يكتمل استلام جميع أجزاء الملف (${session.receivedBytes} / ${session.totalSizeBytes} بايت).`,
          });
          return;
        }

        const fd = await fs.promises.open(session.partPath, 'r');
        const headBuf = Buffer.alloc(5);
        await fd.read(headBuf, 0, 5, 0);
        await fd.close();
        if (headBuf.toString('ascii') !== '%PDF-') {
          await fs.promises.unlink(session.partPath).catch(() => {});
          uploadSessions.delete(safeUploadId);
          res.status(400).json({ error: 'الملف المرفوع ليس ملف PDF صالحاً.' });
          return;
        }

        const serverSha256 = await computeFileSha256(session.partPath);
        if (session.expectedSha256 && session.expectedSha256 !== serverSha256) {
          await fs.promises.unlink(session.partPath).catch(() => {});
          uploadSessions.delete(safeUploadId);
          res.status(400).json({
            error: 'فشل التحقق من سلامة الملف (عدم تطابق SHA-256). يرجى إعادة الرفع.',
          });
          return;
        }

        const fullPdfBuf = await fs.promises.readFile(session.partPath);
        let totalPages = 0;
        try {
          const pdfDoc = await PDFDocument.load(fullPdfBuf, { ignoreEncryption: true });
          totalPages = pdfDoc.getPageCount();
        } catch {
          await fs.promises.unlink(session.partPath).catch(() => {});
          uploadSessions.delete(safeUploadId);
          res.status(400).json({ error: 'تعذر قراءة صفحات ملف PDF؛ قد يكون الملف تالفاً.' });
          return;
        }

        if (totalPages < 1) {
          await fs.promises.unlink(session.partPath).catch(() => {});
          uploadSessions.delete(safeUploadId);
          res.status(400).json({ error: 'ملف PDF لا يحتوي على صفحات.' });
          return;
        }

        const finalPath = resolveSafePath(PRIVATE_TEXTBOOKS_DIR, `${session.bookId}.pdf`);
        await fs.promises.rename(session.partPath, finalPath);
        uploadSessions.delete(safeUploadId);

        // Clear stale local text cache if replacing an existing book
        const oldTextCache = resolveSafePath(PRIVATE_QUEUE_DIR, `text_${session.bookId}.json`);
        if (fs.existsSync(oldTextCache)) {
          await fs.promises.unlink(oldTextCache).catch(() => {});
        }
        jobsByBookId.delete(session.bookId);
        await persistQueueState();

        res.json({
          bookId: session.bookId,
          originalFilename: session.originalFilename,
          storagePath: `private/textbooks/${session.bookId}.pdf`,
          fileSizeBytes: session.receivedBytes,
          sha256: serverSha256,
          totalPages,
          verified: true,
        });
      } catch (error) {
        res.status(500).json({
          error: error instanceof Error ? error.message : 'فشل التحقق من الملف المرفوع.',
        });
      }
    }
  );

  // Admin: Delete private PDF file when textbook is deleted
  app.delete(
    '/api/admin/textbooks/:bookId/file',
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const bookId = assertValidSafeId(String(req.params.bookId), 'bookId');
        const target = resolveSafePath(PRIVATE_TEXTBOOKS_DIR, `${bookId}.pdf`);
        if (fs.existsSync(target)) {
          await fs.promises.unlink(target);
        }
        const textCache = resolveSafePath(PRIVATE_QUEUE_DIR, `text_${bookId}.json`);
        if (fs.existsSync(textCache)) {
          await fs.promises.unlink(textCache).catch(() => {});
        }
        const existingJob = jobsByBookId.get(bookId);
        if (existingJob) {
          jobIdToBookId.delete(existingJob.jobId);
          jobsByBookId.delete(bookId);
        }
        quotaState.queuedBookIds = quotaState.queuedBookIds.filter((id) => id !== bookId);
        await persistQueueState();
        res.json({ deleted: true, bookId });
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : 'تعذر حذف ملف الكتاب.',
        });
      }
    }
  );

  // Admin: Queue & Quota overview (persisted across refreshes & restarts)
  app.get(
    '/api/admin/queue/overview',
    requireAdmin,
    (_req: AuthenticatedRequest, res: Response) => {
      rollQuotaDayIfNeeded();
      res.json({
        quota: quotaState,
        jobs: Array.from(jobsByBookId.values()).map(serializeJob),
      });
    }
  );

  // Admin: Update configurable quota / cost protection budget (never switches to paid model)
  app.post(
    '/api/admin/queue/budget',
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const { dailyLimit, maxRequestsPerJob } = req.body as {
          dailyLimit?: number;
          maxRequestsPerJob?: number;
        };
        if (typeof dailyLimit === 'number' && Number.isFinite(dailyLimit)) {
          quotaState.dailyLimit = Math.max(1, Math.min(2000, Math.round(dailyLimit)));
        }
        if (typeof maxRequestsPerJob === 'number' && Number.isFinite(maxRequestsPerJob)) {
          quotaState.maxRequestsPerJob = Math.max(1, Math.min(200, Math.round(maxRequestsPerJob)));
        }
        await persistQueueState();
        res.json({ quota: quotaState });
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : 'تعذر تحديث الميزانية.',
        });
      }
    }
  );

  // Admin: Enqueue / start processing (or smart checkpoint creation) for a textbook
  app.post(
    '/api/admin/textbooks/:bookId/process',
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const bookId = assertValidSafeId(String(req.params.bookId), 'bookId');
        const {
          gradeId,
          gradeTitle,
          gradeEnglish,
          term,
          academicYear,
          subject,
          startPage,
          endPage,
          resumeFromCompletedChunks,
        } = req.body as {
          gradeId: string;
          gradeTitle: string;
          gradeEnglish: string;
          term: 1 | 2;
          academicYear: string;
          subject: string;
          startPage?: number;
          endPage?: number;
          resumeFromCompletedChunks?: number;
        };

        const pdfPath = resolveSafePath(PRIVATE_TEXTBOOKS_DIR, `${bookId}.pdf`);
        if (!fs.existsSync(pdfPath)) {
          res.status(404).json({
            error: 'ملف PDF الخاص بهذا الكتاب غير موجود على الخادم حالياً. يرجى استخدام خيار استبدال الكتاب لرفعه مجدداً.',
          });
          return;
        }

        const rawBuf = await fs.promises.readFile(pdfPath);
        const pdfDoc = await PDFDocument.load(rawBuf, { ignoreEncryption: true });
        const totalPages = pdfDoc.getPageCount();
        const pagesText = await extractLocalBookPages(bookId, rawBuf);

        const fromP = Math.max(1, Math.min(totalPages, Number(startPage) || 1));
        const toP = Math.max(fromP, Math.min(totalPages, Number(endPage) || totalPages));
        const preserveCount =
          !startPage && typeof resumeFromCompletedChunks === 'number' && resumeFromCompletedChunks > 0
            ? resumeFromCompletedChunks
            : 0;

        const { sections, extractionMode } = buildSmartSections({
          pagesText,
          totalPages,
          fromPage: fromP,
          toPage: toP,
          preserveCompletedParts: preserveCount,
        });

        const existingJob = jobsByBookId.get(bookId);
        const firstIncomplete = sections.find((s) => !s.completed) || sections[0];
        const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

        const job: ProcessingJob = {
          jobId,
          processingId: jobId,
          bookId,
          gradeId,
          gradeTitle,
          gradeEnglish,
          term: term === 2 ? 2 : 1,
          academicYear: academicYear || '2025/2026',
          subject: subject || 'Mathematics',
          status: 'pending',
          totalPages,
          currentPage: firstIncomplete ? firstIncomplete.startPage : fromP,
          sections,
          currentSection: firstIncomplete ? firstIncomplete.sectionIndex : 1,
          totalSections: sections.length,
          completedSections: sections.filter((s) => s.completed).length,
          failedSections: [],
          currentPageRange: firstIncomplete
            ? `${firstIncomplete.startPage}-${firstIncomplete.endPage}`
            : `${fromP}-${toP}`,
          lastCheckpoint:
            preserveCount > 0
              ? `محفوظ حتى الجزء ${preserveCount} (${Math.min(totalPages, preserveCount * LEGACY_PAGES_PER_PART)} صفحة)`
              : 'في قائمة الانتظار',
          retryAfterIso: '',
          requestsUsed: 0,
          maxRequestsBudget: quotaState.maxRequestsPerJob,
          extractionMode,
          manualPaused: false,
          bookTitle: existingJob?.bookTitle || '',
          error: '',
          lessons: existingJob?.lessons || [],
          updatedAt: new Date().toISOString(),
        };

        if (existingJob) {
          jobIdToBookId.delete(existingJob.jobId);
        }
        jobsByBookId.set(bookId, job);
        jobIdToBookId.set(job.jobId, bookId);
        enqueueBookId(bookId);

        res.status(202).json(serializeJob(job));
      } catch (error) {
        res.status(500).json({
          error: error instanceof Error ? error.message : 'تعذر بدء معالجة الكتاب.',
        });
      }
    }
  );

  // Admin: Pause a textbook processing job cleanly without losing any completed checkpoint
  app.post(
    '/api/admin/textbooks/:bookId/pause',
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const bookId = assertValidSafeId(String(req.params.bookId), 'bookId');
        const job = jobsByBookId.get(bookId);
        if (!job) {
          res.status(404).json({ error: 'لا توجد مهمة نشطة أو محفوظة لهذا الكتاب.' });
          return;
        }
        job.manualPaused = true;
        if (job.status !== 'completed') {
          job.status = 'paused_quota';
          job.error = 'تم إيقاف المعالجة مؤقتاً بواسطة المسؤول عند آخر نقطة حفظ.';
        }
        job.updatedAt = new Date().toISOString();
        quotaState.queuedBookIds = quotaState.queuedBookIds.filter((id) => id !== bookId);
        await persistQueueState();
        res.json(serializeJob(job));
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : 'تعذر إيقاف المعالجة مؤقتاً.',
        });
      }
    }
  );

  // Admin: Resume a paused/failed textbook strictly from last successful checkpoint (preserving completed parts)
  app.post(
    '/api/admin/textbooks/:bookId/resume',
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const bookId = assertValidSafeId(String(req.params.bookId), 'bookId');
        const {
          gradeId,
          gradeTitle,
          gradeEnglish,
          term,
          academicYear,
          subject,
          resumeFromCompletedChunks,
          forceClearQuotaPause,
        } = (req.body || {}) as {
          gradeId?: string;
          gradeTitle?: string;
          gradeEnglish?: string;
          term?: 1 | 2;
          academicYear?: string;
          subject?: string;
          resumeFromCompletedChunks?: number;
          forceClearQuotaPause?: boolean;
        };

        let job = jobsByBookId.get(bookId);
        if (!job) {
          const pdfPath = resolveSafePath(PRIVATE_TEXTBOOKS_DIR, `${bookId}.pdf`);
          if (!fs.existsSync(pdfPath)) {
            res.status(404).json({
              error: 'ملف PDF غير موجود على الخادم حالياً. يرجى استخدام خيار استبدال PDF.',
            });
            return;
          }
          const rawBuf = await fs.promises.readFile(pdfPath);
          const pdfDoc = await PDFDocument.load(rawBuf, { ignoreEncryption: true });
          const totalPages = pdfDoc.getPageCount();
          const pagesText = await extractLocalBookPages(bookId, rawBuf);
          const preserveCount = Math.max(0, Number(resumeFromCompletedChunks) || 0);

          const { sections, extractionMode } = buildSmartSections({
            pagesText,
            totalPages,
            fromPage: 1,
            toPage: totalPages,
            preserveCompletedParts: preserveCount,
          });
          const nextSec = sections.find((s) => !s.completed) || sections[0];
          const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

          job = {
            jobId,
            processingId: jobId,
            bookId,
            gradeId: gradeId || 'p1',
            gradeTitle: gradeTitle || '',
            gradeEnglish: gradeEnglish || '',
            term: term === 2 ? 2 : 1,
            academicYear: academicYear || '2025/2026',
            subject: subject || 'Mathematics',
            status: 'pending',
            totalPages,
            currentPage: nextSec ? nextSec.startPage : 1,
            sections,
            currentSection: nextSec ? nextSec.sectionIndex : 1,
            totalSections: sections.length,
            completedSections: sections.filter((s) => s.completed).length,
            failedSections: [],
            currentPageRange: nextSec ? `${nextSec.startPage}-${nextSec.endPage}` : `1-${totalPages}`,
            lastCheckpoint:
              preserveCount > 0
                ? `محفوظ حتى الجزء ${preserveCount} (استئناف من الجزء ${preserveCount + 1})`
                : 'استئناف المعالجة',
            retryAfterIso: '',
            requestsUsed: 0,
            maxRequestsBudget: quotaState.maxRequestsPerJob,
            extractionMode,
            manualPaused: false,
            bookTitle: '',
            error: '',
            lessons: [],
            updatedAt: new Date().toISOString(),
          };
          jobsByBookId.set(bookId, job);
          jobIdToBookId.set(job.jobId, bookId);
        } else {
          job.manualPaused = false;
          job.status = 'pending';
          job.error = '';
          job.retryAfterIso = '';
          if (job.requestsUsed >= quotaState.maxRequestsPerJob) {
            // Reset per-attempt cap when Admin manually confirms resume
            job.requestsUsed = 0;
          }
          job.updatedAt = new Date().toISOString();
        }

        if (forceClearQuotaPause !== false) {
          quotaState.globalPausedUntilIso = '';
        }

        enqueueBookId(bookId);
        res.status(202).json(serializeJob(job));
      } catch (error) {
        res.status(500).json({
          error: error instanceof Error ? error.message : 'تعذر استئناف المعالجة.',
        });
      }
    }
  );

  // Admin: Retry strictly the failed section (e.g. Part 11) and continue remaining sections
  app.post(
    '/api/admin/textbooks/:bookId/retry-section',
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const bookId = assertValidSafeId(String(req.params.bookId), 'bookId');
        const {
          gradeId,
          gradeTitle,
          gradeEnglish,
          term,
          academicYear,
          subject,
          resumeFromCompletedChunks,
        } = (req.body || {}) as {
          gradeId?: string;
          gradeTitle?: string;
          gradeEnglish?: string;
          term?: 1 | 2;
          academicYear?: string;
          subject?: string;
          resumeFromCompletedChunks?: number;
        };

        let job = jobsByBookId.get(bookId);
        if (!job) {
          // Reconstruct checkpoint from Firestore completedChunks (e.g., 10 -> resume at Part 11!)
          const pdfPath = resolveSafePath(PRIVATE_TEXTBOOKS_DIR, `${bookId}.pdf`);
          if (!fs.existsSync(pdfPath)) {
            res.status(404).json({
              error: 'ملف PDF غير موجود على الخادم حالياً. يرجى استخدام خيار استبدال PDF.',
            });
            return;
          }
          const rawBuf = await fs.promises.readFile(pdfPath);
          const pdfDoc = await PDFDocument.load(rawBuf, { ignoreEncryption: true });
          const totalPages = pdfDoc.getPageCount();
          const pagesText = await extractLocalBookPages(bookId, rawBuf);
          const preserveCount = Math.max(0, Number(resumeFromCompletedChunks) || 0);

          const { sections, extractionMode } = buildSmartSections({
            pagesText,
            totalPages,
            fromPage: 1,
            toPage: totalPages,
            preserveCompletedParts: preserveCount,
          });
          const targetSec = sections.find((s) => !s.completed) || sections[0];
          const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

          job = {
            jobId,
            processingId: jobId,
            bookId,
            gradeId: gradeId || 'p1',
            gradeTitle: gradeTitle || '',
            gradeEnglish: gradeEnglish || '',
            term: term === 2 ? 2 : 1,
            academicYear: academicYear || '2025/2026',
            subject: subject || 'Mathematics',
            status: 'pending',
            totalPages,
            currentPage: targetSec ? targetSec.startPage : 1,
            sections,
            currentSection: targetSec ? targetSec.sectionIndex : 1,
            totalSections: sections.length,
            completedSections: sections.filter((s) => s.completed).length,
            failedSections: targetSec ? [targetSec.sectionIndex] : [],
            currentPageRange: targetSec ? `${targetSec.startPage}-${targetSec.endPage}` : `1-${totalPages}`,
            lastCheckpoint: `حفظ الأجزاء 1–${preserveCount} · إعادة تشغيل الجزء ${preserveCount + 1}`,
            retryAfterIso: '',
            requestsUsed: 0,
            maxRequestsBudget: quotaState.maxRequestsPerJob,
            extractionMode,
            manualPaused: false,
            bookTitle: '',
            error: '',
            lessons: [],
            updatedAt: new Date().toISOString(),
          };
          jobsByBookId.set(bookId, job);
          jobIdToBookId.set(job.jobId, bookId);
        } else {
          // Ensure previously completed sections stay completed; only retry failed/uncompleted
          for (const s of job.sections) {
            if (job.failedSections.includes(s.sectionIndex)) {
              s.completed = false;
              s.failed = false;
            }
          }
          job.manualPaused = false;
          job.status = 'pending';
          job.error = '';
          job.retryAfterIso = '';
          job.requestsUsed = 0;
          job.updatedAt = new Date().toISOString();
        }

        quotaState.globalPausedUntilIso = '';
        enqueueBookId(bookId);
        res.status(202).json(serializeJob(job));
      } catch (error) {
        res.status(500).json({
          error: error instanceof Error ? error.message : 'تعذر إعادة محاولة الجزء المتوقف.',
        });
      }
    }
  );

  // Admin: Resume ALL paused textbooks sequentially from their saved checkpoints
  app.post(
    '/api/admin/queue/resume-all',
    requireAdmin,
    async (_req: AuthenticatedRequest, res: Response) => {
      try {
        quotaState.globalPausedUntilIso = '';
        let resumedCount = 0;
        for (const job of jobsByBookId.values()) {
          if (job.status === 'paused_quota' || job.status === 'failed') {
            job.manualPaused = false;
            job.status = 'pending';
            job.error = '';
            job.retryAfterIso = '';
            if (job.requestsUsed >= quotaState.maxRequestsPerJob) {
              job.requestsUsed = 0;
            }
            job.updatedAt = new Date().toISOString();
            if (!quotaState.queuedBookIds.includes(job.bookId)) {
              quotaState.queuedBookIds.push(job.bookId);
            }
            resumedCount += 1;
          }
        }
        await persistQueueState();
        void processQueueLoop();
        res.json({
          resumedCount,
          quota: quotaState,
          jobs: Array.from(jobsByBookId.values()).map(serializeJob),
        });
      } catch (error) {
        res.status(500).json({
          error: error instanceof Error ? error.message : 'تعذر استئناف الكتب المتوقفة.',
        });
      }
    }
  );

  // Admin: Poll processing job status & extracted lessons
  app.get(
    '/api/admin/jobs/:jobId',
    requireAdmin,
    (req: AuthenticatedRequest, res: Response) => {
      try {
        const jobId = assertValidSafeId(String(req.params.jobId), 'jobId');
        const bookId = jobIdToBookId.get(jobId);
        const job = bookId ? jobsByBookId.get(bookId) : undefined;
        if (!job) {
          res.status(404).json({ error: 'مهمة المعالجة غير موجودة.' });
          return;
        }
        res.json(serializeJob(job));
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : 'تعذر قراءة حالة المعالجة.',
        });
      }
    }
  );

  // Admin: Legacy retry endpoint (delegates cleanly to checkpoint resume)
  app.post(
    '/api/admin/jobs/:jobId/retry',
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const jobId = assertValidSafeId(String(req.params.jobId), 'jobId');
        const bookId = jobIdToBookId.get(jobId);
        const job = bookId ? jobsByBookId.get(bookId) : undefined;
        if (!job) {
          res.status(404).json({ error: 'مهمة المعالجة غير موجودة.' });
          return;
        }
        if (job.status === 'processing') {
          res.status(409).json({ error: 'المهمة قيد التشغيل بالفعل.' });
          return;
        }
        quotaState.globalPausedUntilIso = '';
        job.manualPaused = false;
        job.status = 'pending';
        job.error = '';
        job.retryAfterIso = '';
        job.updatedAt = new Date().toISOString();
        enqueueBookId(job.bookId);

        res.status(202).json(serializeJob(job));
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : 'تعذر إعادة تشغيل المهمة.',
        });
      }
    }
  );

  // Teacher: Generate 30 ORIGINAL questions (10 Choice + 10 Complete + 10 Answer) strictly from approved lesson content
  app.post(
    '/api/generate-exam',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = req.body as GenerateExamBody;
        const choiceCount = 10;
        const completeCount = 10;
        const answerCount = 10;

        if (!body.gradeEnglish || !body.lesson || body.lesson.approvalStatus !== 'approved') {
          res.status(400).json({
            error: 'لا يمكن إنشاء امتحان لدرس غير معتمد من المسؤول.',
          });
          return;
        }

        if (
          !body.lesson.contentSummary &&
          (!body.lesson.objectives || body.lesson.objectives.length === 0)
        ) {
          res.status(400).json({
            error: 'محتوى الدرس المعتمد غير مكتمل لتوليد الأسئلة.',
          });
          return;
        }

        rollQuotaDayIfNeeded();
        if (
          quotaState.globalPausedUntilIso &&
          Date.now() < Date.parse(quotaState.globalPausedUntilIso)
        ) {
          res.status(429).json({
            error:
              'تم الوصول مؤقتاً للحد المجاني لطلبات Gemini API. يرجى المحاولة بعد تجدد الحصة.',
            retryAfterIso: quotaState.globalPausedUntilIso,
          });
          return;
        }

        const ai = getGeminiClient();
        const objectivesText = (body.lesson.objectives || []).join('; ');
        const conceptsText = (body.lesson.mathematicalConcepts || []).join('; ');

        const promptText = `You are an expert Egyptian Math curriculum assessment writer ("Kids Center Math") creating a 30-question original exam in English Math notation (standard Egyptian Mathematics curriculum) based STRICTLY on this Admin-approved lesson content:
- Grade: ${body.gradeEnglish} (${body.gradeTitle})
- Term: Term ${body.term || 1} (${body.academicYear || '2025/2026'})
- Subject: ${body.subject || 'Mathematics'}
- Unit: ${body.unitTitle}
- Chapter: ${body.lesson.chapterTitle}
- Lesson: ${body.lesson.title} (${body.lesson.titleAr})
- Page Range: ${body.lesson.pageRange}
- Approved Learning Objectives: ${objectivesText}
- Approved Mathematical Concepts & Rules: ${conceptsText}
- Approved Lesson Content Summary: ${body.lesson.contentSummary}

IMPORTANT ORIGINALITY RULE:
Do NOT copy textbook exercises word-for-word. Write 30 ORIGINAL, fresh, varied mathematical questions that test the exact approved learning objectives and concepts above with appropriate numbers, contexts, and difficulty for ${body.gradeEnglish}.

Generate EXACTLY 30 questions split into 3 equal sections of 10 in exact order (1 mark per question = 30 marks total):
1. Questions 1 to 10 -> type "choice" (10 Multiple Choice Questions):
   - Provide exactly 4 clear distinct options in "options".
   - "correctAnswer" must match one of the 4 strings in "options" verbatim.
   - Do not put A/B/C/D prefixes inside the option strings.
   - "marks": 1
   - "markingScheme": concise 1-line rubric (e.g., "1 mark for selecting the correct option.")
2. Questions 11 to 20 -> type "complete" (10 Complete the Following Questions):
   - Use "_____" in the prompt where the student fills in the answer.
   - Provide a concise, unambiguous "correctAnswer".
   - "options" must be an empty array [].
   - "marks": 1
   - "markingScheme": concise rubric explaining accepted equivalent forms.
3. Questions 21 to 30 -> type "answer" (10 Answer the Following / Word & Solve Problems):
   - Ask the student to calculate, solve, prove, or explain a problem testing this lesson's concepts.
   - "correctAnswer" should be the concise final result.
   - "solutionSteps" should show clear step-by-step working.
   - "marks": 1
   - "markingScheme": step-by-step marking allocation (e.g., "0.5 mark for method/equation + 0.5 mark for accurate final answer.").
   - "options" must be an empty array [].

Formatting Rules:
- Use clean Unicode/ASCII math symbols (×, ÷, +, -, =, >, <, √, π, ², ³) without raw LaTeX dollar signs.
- Return EXACTLY 30 items in the JSON array.`;

        quotaState.requestsToday += 1;
        await persistQueueState();

        const { result: response } = await callWithFreeModelFallback((model) =>
          ai.models.generateContent({
            model,
            contents: promptText,
            config: {
              systemInstruction:
                'You generate strictly valid JSON arrays of 30 original, mathematically accurate English-medium Math exam questions (10 choice, 10 complete, 10 answer) with marking schemes and marks grounded strictly in the provided approved lesson content.',
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    type: {
                      type: Type.STRING,
                      enum: ['choice', 'complete', 'answer'],
                    },
                    prompt: { type: Type.STRING },
                    options: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    correctAnswer: { type: Type.STRING },
                    marks: { type: Type.INTEGER },
                    markingScheme: { type: Type.STRING },
                    solutionSteps: { type: Type.STRING },
                  },
                  required: [
                    'type',
                    'prompt',
                    'options',
                    'correctAnswer',
                    'marks',
                    'markingScheme',
                    'solutionSteps',
                  ],
                },
              },
            },
          })
        );

        const rawText = (response.text ?? '[]').trim();
        let parsed: RawQuestion[];
        try {
          parsed = JSON.parse(rawText) as RawQuestion[];
        } catch {
          res.status(502).json({
            error: 'تعذر قراءة صيغة الأسئلة من النموذج، يرجى المحاولة مرة أخرى.',
          });
          return;
        }

        if (!Array.isArray(parsed) || parsed.length < 30) {
          res.status(502).json({
            error: `تم توليد ${Array.isArray(parsed) ? parsed.length : 0} سؤال بدلاً من 30، يرجى إعادة المحاولة.`,
          });
          return;
        }

        const normalized = parsed.slice(0, 30).map((q, idx) => {
          let qType: 'choice' | 'complete' | 'answer' = 'choice';
          if (idx < choiceCount) qType = 'choice';
          else if (idx < choiceCount + completeCount) qType = 'complete';
          else qType = 'answer';

          let options = Array.isArray(q.options) ? q.options.filter(Boolean).slice(0, 4) : [];
          let correctAnswer = (q.correctAnswer || '').trim();

          if (qType === 'choice') {
            if (options.length < 4) {
              const seed = correctAnswer || '0';
              while (options.length < 4) {
                options.push(`${seed} (${options.length + 1})`);
              }
            }
            if (!options.includes(correctAnswer)) {
              options[0] = correctAnswer || options[0];
              correctAnswer = options[0];
            }
          } else {
            options = [];
          }

          return {
            id: `q_${idx + 1}`,
            index: idx + 1,
            type: qType,
            prompt: (q.prompt || '').trim(),
            options,
            correctAnswer,
            marks: 1,
            markingScheme:
              (q.markingScheme || '').trim() ||
              (qType === 'choice'
                ? '1 mark for selecting the correct option.'
                : qType === 'complete'
                ? '1 mark for the exact or mathematically equivalent value.'
                : '0.5 mark for valid steps + 0.5 mark for final answer.'),
            solutionSteps: (q.solutionSteps || '').trim(),
          };
        });

        res.json({ questions: normalized });
      } catch (error) {
        console.error('Error generating exam:', error);
        const quotaErr = parseGeminiQuotaError(error);
        if (quotaErr.isQuota429) {
          quotaState.quota429Count += 1;
          quotaState.apiErrorsCount += 1;
          const retryIso = new Date(Date.now() + quotaErr.retryDelaySeconds * 1000).toISOString();
          quotaState.globalPausedUntilIso = retryIso;
          quotaState.lastError = quotaErr.message;
          await persistQueueState();
          res.status(429).json({ error: quotaErr.message, retryAfterIso: retryIso });
          return;
        }
        res.status(500).json({ error: quotaErr.message });
      }
    }
  );

  // Student automatic + Gemini open-ended grading (preserved unchanged)
  app.post('/api/grade-answers', async (req, res) => {
    try {
      const { items } = req.body as { items: AnswerGradeItem[] };
      if (!Array.isArray(items) || items.length === 0) {
        res.json({ results: [] });
        return;
      }

      const resultsMap = new Map<string, { isCorrect: boolean; feedback: string }>();
      const pendingForAi: AnswerGradeItem[] = [];

      for (const item of items) {
        const studentNorm = normalizeMathString(item.studentAnswer || '');
        const expectedNorm = normalizeMathString(item.expectedAnswer || '');

        if (!studentNorm) {
          resultsMap.set(item.questionId, {
            isCorrect: false,
            feedback: 'لم يتم إدخال إجابة.',
          });
        } else if (studentNorm === expectedNorm) {
          resultsMap.set(item.questionId, {
            isCorrect: true,
            feedback: 'إجابة صحيحة ومطابقة.',
          });
        } else {
          pendingForAi.push(item);
        }
      }

      if (pendingForAi.length > 0) {
        quotaState.requestsToday += 1;
        await persistQueueState();
        const ai = getGeminiClient();
        const gradePrompt = `You are a helpful Egyptian Math teacher grading student responses for Math questions.
Evaluate each item below. Accept mathematically equivalent forms (e.g., "0.5" == "1/2", "x=5" == "5", "24 cm2" == "24", minor spacing/unit differences, or clear correct steps ending in the right result).
Provide concise feedback in Arabic (1 short sentence).

Items:
${JSON.stringify(pendingForAi, null, 2)}`;

        const { result: response } = await callWithFreeModelFallback((model) =>
          ai.models.generateContent({
            model,
            contents: gradePrompt,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    questionId: { type: Type.STRING },
                    isCorrect: { type: Type.BOOLEAN },
                    feedback: { type: Type.STRING },
                  },
                  required: ['questionId', 'isCorrect', 'feedback'],
                },
              },
            },
          })
        );

        const parsed = JSON.parse((response.text ?? '[]').trim()) as Array<{
          questionId: string;
          isCorrect: boolean;
          feedback: string;
        }>;
        for (const r of parsed) {
          resultsMap.set(r.questionId, {
            isCorrect: Boolean(r.isCorrect),
            feedback: r.feedback || '',
          });
        }
      }

      const results = items.map((item) => ({
        questionId: item.questionId,
        ...(resultsMap.get(item.questionId) ?? {
          isCorrect: false,
          feedback: 'تحتاج مراجعة المعلم.',
        }),
      }));

      res.json({ results });
    } catch (error) {
      console.error('Error grading answers:', error);
      const { items } = req.body as { items: AnswerGradeItem[] };
      const fallback = (items || []).map((item) => {
        const ok =
          normalizeMathString(item.studentAnswer || '') ===
          normalizeMathString(item.expectedAnswer || '');
        return {
          questionId: item.questionId,
          isCorrect: ok,
          feedback: ok ? 'إجابة صحيحة.' : 'تحتاج مراجعة أو الإجابة غير مطابقة.',
        };
      });
      res.json({ results: fallback });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Kids Center Math server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
