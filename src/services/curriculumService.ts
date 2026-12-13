import {
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import type {
  ApprovalStatus,
  ApprovedLessonRecord,
  ProcessingJobStatus,
  QueueOverviewResponse,
  QuotaBudgetState,
  TextbookLessonRecord,
  TextbookRecord,
} from '../types/math';

const APPROVED_CACHE_KEY = 'kcm_approved_lessons_cache_v2';

export function readCachedApprovedLessons(): ApprovedLessonRecord[] {
  try {
    const raw = sessionStorage.getItem(APPROVED_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ApprovedLessonRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCachedApprovedLessons(lessons: ApprovedLessonRecord[]): void {
  try {
    sessionStorage.setItem(APPROVED_CACHE_KEY, JSON.stringify(lessons));
  } catch {
    // Ignore storage quota errors
  }
}

async function getAuthHeaders(contentType?: string): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('يجب تسجيل الدخول أولاً.');
  }
  const token = await user.getIdToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (contentType) {
    headers['Content-Type'] = contentType;
  }
  return headers;
}

function clamp(val: string, max: number): string {
  return (val || '').trim().slice(0, max);
}

// ============================================================================
// Teacher-Facing Read Subscription (Strictly Approved Lessons Only)
// ============================================================================
export function subscribeApprovedLessons(
  onData: (lessons: ApprovedLessonRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, 'approvedLessons'),
    where('approvalStatus', '==', 'approved'),
    limit(250)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as ApprovedLessonRecord);
      list.sort((a, b) => a.unitOrder - b.unitOrder || a.lessonOrder - b.lessonOrder);
      writeCachedApprovedLessons(list);
      onData(list);
    },
    (error) => {
      if (onError && error instanceof Error) onError(error);
      handleFirestoreError(error, OperationType.LIST, 'approvedLessons');
    }
  );
}

// ============================================================================
// Admin Subscriptions
// ============================================================================
export function subscribeAdminTextbooks(
  onData: (books: TextbookRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(collection(db, 'textbooks'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as TextbookRecord);
      list.sort((a, b) => {
        const ta = (a.uploadedAt as { seconds?: number } | undefined)?.seconds ?? 0;
        const tb = (b.uploadedAt as { seconds?: number } | undefined)?.seconds ?? 0;
        return tb - ta;
      });
      onData(list);
    },
    (error) => {
      if (onError && error instanceof Error) onError(error);
      handleFirestoreError(error, OperationType.LIST, 'textbooks');
    }
  );
}

export function subscribeTextbookLessons(
  bookId: string,
  onData: (lessons: TextbookLessonRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `textbooks/${bookId}/lessons`;
  const q = query(collection(db, path), limit(250));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as TextbookLessonRecord);
      list.sort((a, b) => a.unitOrder - b.unitOrder || a.lessonOrder - b.lessonOrder);
      onData(list);
    },
    (error) => {
      if (onError && error instanceof Error) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

// ============================================================================
// Chunked / Resumable Private PDF Upload + Integrity Verification
// ============================================================================
async function computeBrowserSha256(file: File): Promise<string> {
  if (!window.crypto?.subtle || file.size > 200 * 1024 * 1024) {
    // Let server streaming SHA-256 handle >200MB files to keep browser memory light
    return '';
  }
  try {
    const buf = await file.arrayBuffer();
    const digest = await window.crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return '';
  }
}

export async function uploadTextbookPdf(params: {
  file: File;
  gradeId: string;
  gradeTitle: string;
  gradeEnglish: string;
  term: 1 | 2;
  academicYear: string;
  subject: string;
  replaceBook?: TextbookRecord;
  onProgress: (percent: number) => void;
}): Promise<TextbookRecord> {
  const user = auth.currentUser;
  if (!user) throw new Error('يجب تسجيل دخول المسؤول أولاً.');

  const expectedSha256 = await computeBrowserSha256(params.file);
  params.onProgress(2);

  const initHeaders = await getAuthHeaders('application/json');
  const initResp = await fetch('/api/admin/textbooks/upload/init', {
    method: 'POST',
    headers: initHeaders,
    body: JSON.stringify({
      replaceBookId: params.replaceBook?.id,
      gradeId: params.gradeId,
      originalFilename: params.file.name,
      totalSizeBytes: params.file.size,
      expectedSha256,
    }),
  });
  const initData = (await initResp.json()) as {
    uploadId?: string;
    bookId?: string;
    chunkSizeBytes?: number;
    error?: string;
  };
  if (!initResp.ok || !initData.uploadId || !initData.bookId) {
    throw new Error(initData.error || 'تعذر بدء رفع الكتاب.');
  }

  const chunkSize = initData.chunkSizeBytes || 2 * 1024 * 1024;
  const totalChunks = Math.max(1, Math.ceil(params.file.size / chunkSize));

  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const end = Math.min(params.file.size, start + chunkSize);
    const slice = params.file.slice(start, end);
    const chunkAuth = await getAuthHeaders('application/octet-stream');

    const chunkResp = await fetch('/api/admin/textbooks/upload/chunk', {
      method: 'POST',
      headers: {
        ...chunkAuth,
        'x-upload-id': initData.uploadId,
        'x-chunk-index': String(i),
      },
      body: slice,
    });
    if (!chunkResp.ok) {
      const errBody = (await chunkResp.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || `فشل رفع الجزء ${i + 1} من ${totalChunks}.`);
    }
    const pct = Math.min(94, Math.round(((i + 1) / totalChunks) * 90) + 4);
    params.onProgress(pct);
  }

  const completeHeaders = await getAuthHeaders('application/json');
  const completeResp = await fetch('/api/admin/textbooks/upload/complete', {
    method: 'POST',
    headers: completeHeaders,
    body: JSON.stringify({ uploadId: initData.uploadId }),
  });
  const verified = (await completeResp.json()) as {
    bookId?: string;
    originalFilename?: string;
    storagePath?: string;
    fileSizeBytes?: number;
    sha256?: string;
    totalPages?: number;
    error?: string;
  };
  if (!completeResp.ok || !verified.bookId || !verified.sha256 || !verified.totalPages) {
    throw new Error(verified.error || 'فشل التحقق من سلامة ملف PDF.');
  }
  params.onProgress(100);

  const bookId = verified.bookId;
  const defaultTitle = clamp(
    `${params.subject} ${params.gradeEnglish} — Term ${params.term}`,
    200
  );

  if (params.replaceBook) {
    // Clean old lessons & approved lessons when replacing textbook PDF
    await clearBookLessonsFromFirestore(bookId);
    const updates = {
      gradeId: clamp(params.gradeId, 32),
      gradeTitle: clamp(params.gradeTitle, 100),
      gradeEnglish: clamp(params.gradeEnglish, 64),
      term: params.term,
      academicYear: clamp(params.academicYear, 32),
      subject: clamp(params.subject, 64),
      bookTitle: defaultTitle,
      originalFilename: clamp(verified.originalFilename || params.file.name, 255),
      storagePath: clamp(verified.storagePath || `private/textbooks/${bookId}.pdf`, 255),
      fileSizeBytes: verified.fileSizeBytes || params.file.size,
      sha256: verified.sha256,
      totalPages: verified.totalPages,
      processingStatus: 'uploaded' as const,
      processingId: '',
      totalChunks: 0,
      completedChunks: 0,
      currentPage: 0,
      currentSection: 0,
      totalSections: 0,
      completedSections: 0,
      failedSections: [] as number[],
      currentPageRange: '',
      lastCheckpoint: '',
      retryAfterIso: '',
      requestsUsed: 0,
      lastError: '',
      totalLessonsCount: 0,
      approvedLessonsCount: 0,
      pendingLessonsCount: 0,
      rejectedLessonsCount: 0,
      lastProcessedAtIso: '',
      updatedAt: serverTimestamp(),
    };
    try {
      await updateDoc(doc(db, 'textbooks', bookId), updates);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `textbooks/${bookId}`);
    }
    return {
      ...params.replaceBook,
      ...updates,
    };
  }

  const record: Omit<TextbookRecord, 'uploadedAt' | 'updatedAt'> = {
    id: bookId,
    gradeId: clamp(params.gradeId, 32),
    gradeTitle: clamp(params.gradeTitle, 100),
    gradeEnglish: clamp(params.gradeEnglish, 64),
    term: params.term,
    academicYear: clamp(params.academicYear, 32),
    subject: clamp(params.subject, 64),
    bookTitle: defaultTitle,
    originalFilename: clamp(verified.originalFilename || params.file.name, 255),
    storagePath: clamp(verified.storagePath || `private/textbooks/${bookId}.pdf`, 255),
    fileSizeBytes: verified.fileSizeBytes || params.file.size,
    sha256: verified.sha256,
    totalPages: verified.totalPages,
    processingStatus: 'uploaded',
    processingId: '',
    totalChunks: 0,
    completedChunks: 0,
    currentPage: 0,
    currentSection: 0,
    totalSections: 0,
    completedSections: 0,
    failedSections: [],
    currentPageRange: '',
    lastCheckpoint: '',
    retryAfterIso: '',
    requestsUsed: 0,
    lastError: '',
    totalLessonsCount: 0,
    approvedLessonsCount: 0,
    pendingLessonsCount: 0,
    rejectedLessonsCount: 0,
    lastProcessedAtIso: '',
    uploadedByUid: user.uid,
  };

  try {
    await setDoc(doc(db, 'textbooks', bookId), {
      ...record,
      uploadedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `textbooks/${bookId}`);
  }

  return record;
}

// ============================================================================
// Persistent Queue, Quota Budget & Checkpoint Syncing
// ============================================================================
export async function fetchQueueOverview(): Promise<QueueOverviewResponse> {
  const headers = await getAuthHeaders();
  const resp = await fetch('/api/admin/queue/overview', { headers });
  const data = (await resp.json()) as QueueOverviewResponse & { error?: string };
  if (!resp.ok || !data.quota) {
    throw new Error(data.error || 'تعذر قراءة حالة طابور المعالجة.');
  }
  return data;
}

export async function updateQuotaBudget(params: {
  dailyLimit: number;
  maxRequestsPerJob: number;
}): Promise<{ quota: QuotaBudgetState }> {
  const headers = await getAuthHeaders('application/json');
  const resp = await fetch('/api/admin/queue/budget', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  const data = (await resp.json()) as { quota?: QuotaBudgetState; error?: string };
  if (!resp.ok || !data.quota) {
    throw new Error(data.error || 'تعذر تحديث إعدادات الميزانية.');
  }
  return { quota: data.quota };
}

export async function startTextbookProcessing(params: {
  book: TextbookRecord;
  startPage?: number;
  endPage?: number;
  resumeFromCompletedChunks?: number;
}): Promise<ProcessingJobStatus> {
  const headers = await getAuthHeaders('application/json');
  const resp = await fetch(`/api/admin/textbooks/${params.book.id}/process`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      gradeId: params.book.gradeId,
      gradeTitle: params.book.gradeTitle,
      gradeEnglish: params.book.gradeEnglish,
      term: params.book.term,
      academicYear: params.book.academicYear,
      subject: params.book.subject,
      startPage: params.startPage,
      endPage: params.endPage,
      resumeFromCompletedChunks: params.resumeFromCompletedChunks,
    }),
  });
  const data = (await resp.json()) as ProcessingJobStatus & { error?: string };
  if (!resp.ok || !data.jobId) {
    throw new Error(data.error || 'تعذر بدء معالجة الكتاب.');
  }

  try {
    await updateDoc(doc(db, 'textbooks', params.book.id), {
      processingStatus: data.status,
      processingId: clamp(data.processingId || data.jobId, 64),
      totalChunks: Math.min(500, Math.max(0, Math.round(data.totalSections || 0))),
      completedChunks: Math.min(500, Math.max(0, Math.round(data.completedSections || 0))),
      currentPage: Math.min(3000, Math.max(0, Math.round(data.currentPage || 0))),
      currentSection: Math.min(500, Math.max(0, Math.round(data.currentSection || 0))),
      totalSections: Math.min(500, Math.max(0, Math.round(data.totalSections || 0))),
      completedSections: Math.min(500, Math.max(0, Math.round(data.completedSections || 0))),
      failedSections: (data.failedSections || []).filter((n) => Number.isInteger(n)).slice(0, 100),
      currentPageRange: clamp(data.currentPageRange, 64),
      lastCheckpoint: clamp(data.lastCheckpoint || '', 200),
      retryAfterIso: clamp(data.retryAfterIso || '', 64),
      requestsUsed: Math.min(10000, Math.max(0, Math.round(data.requestsUsed || 0))),
      lastError: '',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `textbooks/${params.book.id}`);
  }

  return data;
}

export async function pauseTextbookProcessing(book: TextbookRecord): Promise<ProcessingJobStatus> {
  const headers = await getAuthHeaders('application/json');
  const resp = await fetch(`/api/admin/textbooks/${book.id}/pause`, {
    method: 'POST',
    headers,
  });
  const data = (await resp.json()) as ProcessingJobStatus & { error?: string };
  if (!resp.ok || !data.jobId) {
    throw new Error(data.error || 'تعذر إيقاف المعالجة مؤقتاً.');
  }
  await syncJobProgressToFirestore(book, data);
  return data;
}

export async function resumeTextbookProcessing(
  book: TextbookRecord,
  forceClearQuotaPause = true
): Promise<ProcessingJobStatus> {
  const headers = await getAuthHeaders('application/json');
  const resp = await fetch(`/api/admin/textbooks/${book.id}/resume`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      gradeId: book.gradeId,
      gradeTitle: book.gradeTitle,
      gradeEnglish: book.gradeEnglish,
      term: book.term,
      academicYear: book.academicYear,
      subject: book.subject,
      resumeFromCompletedChunks: book.completedSections ?? book.completedChunks ?? 0,
      forceClearQuotaPause,
    }),
  });
  const data = (await resp.json()) as ProcessingJobStatus & { error?: string };
  if (!resp.ok || !data.jobId) {
    throw new Error(data.error || 'تعذر استئناف المعالجة.');
  }
  await syncJobProgressToFirestore(book, data);
  return data;
}

export async function retryFailedSection(book: TextbookRecord): Promise<ProcessingJobStatus> {
  const headers = await getAuthHeaders('application/json');
  const resp = await fetch(`/api/admin/textbooks/${book.id}/retry-section`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      gradeId: book.gradeId,
      gradeTitle: book.gradeTitle,
      gradeEnglish: book.gradeEnglish,
      term: book.term,
      academicYear: book.academicYear,
      subject: book.subject,
      resumeFromCompletedChunks: book.completedSections ?? book.completedChunks ?? 0,
    }),
  });
  const data = (await resp.json()) as ProcessingJobStatus & { error?: string };
  if (!resp.ok || !data.jobId) {
    throw new Error(data.error || 'تعذر إعادة محاولة الجزء المتوقف.');
  }
  await syncJobProgressToFirestore(book, data);
  return data;
}

export async function resumeAllPausedTextbooks(): Promise<{
  resumedCount: number;
  quota: QuotaBudgetState;
  jobs: ProcessingJobStatus[];
}> {
  const headers = await getAuthHeaders('application/json');
  const resp = await fetch('/api/admin/queue/resume-all', {
    method: 'POST',
    headers,
  });
  const data = (await resp.json()) as {
    resumedCount?: number;
    quota?: QuotaBudgetState;
    jobs?: ProcessingJobStatus[];
    error?: string;
  };
  if (!resp.ok || !data.quota) {
    throw new Error(data.error || 'تعذر استئناف الكتب المتوقفة.');
  }
  return {
    resumedCount: data.resumedCount ?? 0,
    quota: data.quota,
    jobs: Array.isArray(data.jobs) ? data.jobs : [],
  };
}

export async function pollProcessingJob(jobId: string): Promise<ProcessingJobStatus> {
  const headers = await getAuthHeaders();
  const resp = await fetch(`/api/admin/jobs/${jobId}`, { headers });
  const data = (await resp.json()) as ProcessingJobStatus & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || 'تعذر متابعة حالة المعالجة.');
  }
  return data;
}

export async function retryProcessingJob(jobId: string): Promise<ProcessingJobStatus> {
  const headers = await getAuthHeaders('application/json');
  const resp = await fetch(`/api/admin/jobs/${jobId}/retry`, {
    method: 'POST',
    headers,
  });
  const data = (await resp.json()) as ProcessingJobStatus & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || 'تعذر إعادة تشغيل المعالجة.');
  }
  return data;
}

export async function syncJobProgressToFirestore(
  book: TextbookRecord,
  job: ProcessingJobStatus
): Promise<void> {
  const existingSnap = await getDocs(
    query(collection(db, 'textbooks', book.id, 'lessons'), limit(250))
  );
  const existingMap = new Map<string, TextbookLessonRecord>();
  for (const d of existingSnap.docs) {
    existingMap.set(d.id, d.data() as TextbookLessonRecord);
  }

  // Merge newly extracted lessons into subcollection (preserving existing Admin review status and prior sections)
  const mergedMap = new Map<string, TextbookLessonRecord>(existingMap);

  for (const extracted of job.lessons) {
    const prev = existingMap.get(extracted.id);
    const nextLesson: TextbookLessonRecord = {
      id: extracted.id,
      bookId: book.id,
      gradeId: book.gradeId,
      gradeTitle: book.gradeTitle,
      gradeEnglish: book.gradeEnglish,
      term: book.term,
      academicYear: book.academicYear,
      subject: book.subject,
      unitOrder: extracted.unitOrder,
      unitTitle: clamp(extracted.unitTitle, 180),
      unitTitleAr: clamp(extracted.unitTitleAr, 180),
      chapterTitle: clamp(extracted.chapterTitle, 180),
      lessonOrder: extracted.lessonOrder,
      title: clamp(extracted.title, 200),
      titleAr: clamp(extracted.titleAr, 200),
      pageRange: clamp(extracted.pageRange, 60),
      objectives: (extracted.objectives || []).slice(0, 10),
      mathematicalConcepts: (extracted.mathematicalConcepts || []).slice(0, 15),
      contentSummary: clamp(extracted.contentSummary, 3000),
      approvalStatus: prev ? prev.approvalStatus : 'pending',
      sourcePageStart: extracted.sourcePageStart,
      sourcePageEnd: extracted.sourcePageEnd,
    };
    mergedMap.set(nextLesson.id, nextLesson);
  }

  const allLessons = Array.from(mergedMap.values());

  // Write in chunks of 180 ops per batch
  const toWrite = job.lessons
    .map((l) => mergedMap.get(l.id))
    .filter((x): x is TextbookLessonRecord => Boolean(x));

  for (let i = 0; i < toWrite.length; i += 180) {
    const batch = writeBatch(db);
    for (const item of toWrite.slice(i, i + 180)) {
      const ref = doc(db, 'textbooks', book.id, 'lessons', item.id);
      batch.set(ref, {
        ...item,
        updatedAt: serverTimestamp(),
      });
      if (item.approvalStatus === 'approved') {
        const pubRef = doc(db, 'approvedLessons', item.id);
        batch.set(pubRef, {
          id: item.id,
          bookId: item.bookId,
          gradeId: item.gradeId,
          gradeTitle: item.gradeTitle,
          gradeEnglish: item.gradeEnglish,
          term: item.term,
          academicYear: item.academicYear,
          subject: item.subject,
          unitOrder: item.unitOrder,
          unitTitle: item.unitTitle,
          unitTitleAr: item.unitTitleAr,
          chapterTitle: item.chapterTitle,
          lessonOrder: item.lessonOrder,
          title: item.title,
          titleAr: item.titleAr,
          pageRange: item.pageRange,
          objectives: item.objectives,
          mathematicalConcepts: item.mathematicalConcepts,
          contentSummary: item.contentSummary,
          approvalStatus: 'approved',
          updatedAt: serverTimestamp(),
        });
      }
    }
    await batch.commit();
  }

  const approvedCount = allLessons.filter((l) => l.approvalStatus === 'approved').length;
  const rejectedCount = allLessons.filter((l) => l.approvalStatus === 'rejected').length;
  const pendingCount = allLessons.filter((l) => l.approvalStatus === 'pending').length;

  await updateDoc(doc(db, 'textbooks', book.id), {
    bookTitle: clamp(job.bookTitle || book.bookTitle || 'Mathematics Textbook', 200),
    processingStatus: job.status,
    processingId: clamp(job.processingId || job.jobId, 64),
    totalChunks: Math.min(500, Math.max(0, Math.round(job.totalSections || job.totalChunks || 0))),
    completedChunks: Math.min(
      500,
      Math.max(0, Math.round(job.completedSections ?? job.completedChunks ?? 0))
    ),
    currentPage: Math.min(3000, Math.max(0, Math.round(job.currentPage || 0))),
    currentSection: Math.min(500, Math.max(0, Math.round(job.currentSection || 0))),
    totalSections: Math.min(500, Math.max(0, Math.round(job.totalSections || job.totalChunks || 0))),
    completedSections: Math.min(
      500,
      Math.max(0, Math.round(job.completedSections ?? job.completedChunks ?? 0))
    ),
    failedSections: (job.failedSections || []).filter((n) => Number.isInteger(n)).slice(0, 100),
    currentPageRange: clamp(job.currentPageRange || '', 64),
    lastCheckpoint: clamp(job.lastCheckpoint || '', 200),
    retryAfterIso: clamp(job.retryAfterIso || '', 64),
    requestsUsed: Math.min(10000, Math.max(0, Math.round(job.requestsUsed || 0))),
    lastError: clamp(job.error || '', 500),
    totalLessonsCount: allLessons.length,
    approvedLessonsCount: approvedCount,
    pendingLessonsCount: pendingCount,
    rejectedLessonsCount: rejectedCount,
    lastProcessedAtIso:
      job.status === 'completed' ? new Date().toISOString() : book.lastProcessedAtIso || '',
    updatedAt: serverTimestamp(),
  });
}

// ============================================================================
// Admin Curriculum Review, Edit, Approve, Reject & Delete
// ============================================================================
async function recountAndUpdateBookStats(bookId: string): Promise<void> {
  const snap = await getDocs(
    query(collection(db, 'textbooks', bookId, 'lessons'), limit(250))
  );
  const lessons = snap.docs.map((d) => d.data() as TextbookLessonRecord);
  const approvedCount = lessons.filter((l) => l.approvalStatus === 'approved').length;
  const rejectedCount = lessons.filter((l) => l.approvalStatus === 'rejected').length;
  const pendingCount = lessons.filter((l) => l.approvalStatus === 'pending').length;

  await updateDoc(doc(db, 'textbooks', bookId), {
    totalLessonsCount: lessons.length,
    approvedLessonsCount: approvedCount,
    pendingLessonsCount: pendingCount,
    rejectedLessonsCount: rejectedCount,
    updatedAt: serverTimestamp(),
  });
}

export async function saveLessonReview(params: {
  lesson: TextbookLessonRecord;
  nextStatus: ApprovalStatus;
}): Promise<void> {
  const { lesson, nextStatus } = params;
  const sanitized: Omit<TextbookLessonRecord, 'updatedAt'> = {
    id: lesson.id,
    bookId: lesson.bookId,
    gradeId: clamp(lesson.gradeId, 32),
    gradeTitle: clamp(lesson.gradeTitle, 100),
    gradeEnglish: clamp(lesson.gradeEnglish, 64),
    term: lesson.term,
    academicYear: clamp(lesson.academicYear, 32),
    subject: clamp(lesson.subject, 64),
    unitOrder: Math.max(1, Math.min(100, Number(lesson.unitOrder) || 1)),
    unitTitle: clamp(lesson.unitTitle, 180),
    unitTitleAr: clamp(lesson.unitTitleAr, 180),
    chapterTitle: clamp(lesson.chapterTitle, 180),
    lessonOrder: Math.max(1, Math.min(500, Number(lesson.lessonOrder) || 1)),
    title: clamp(lesson.title, 200),
    titleAr: clamp(lesson.titleAr, 200),
    pageRange: clamp(lesson.pageRange, 60),
    objectives: (lesson.objectives || []).map((o) => clamp(o, 240)).filter(Boolean).slice(0, 10),
    mathematicalConcepts: (lesson.mathematicalConcepts || [])
      .map((c) => clamp(c, 240))
      .filter(Boolean)
      .slice(0, 15),
    contentSummary: clamp(lesson.contentSummary, 3000),
    approvalStatus: nextStatus,
    sourcePageStart: Math.max(1, Number(lesson.sourcePageStart) || 1),
    sourcePageEnd: Math.max(1, Number(lesson.sourcePageEnd) || 1),
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'textbooks', lesson.bookId, 'lessons', lesson.id), {
      ...sanitized,
      updatedAt: serverTimestamp(),
    });
    const approvedRef = doc(db, 'approvedLessons', lesson.id);
    if (nextStatus === 'approved') {
      batch.set(approvedRef, {
        id: sanitized.id,
        bookId: sanitized.bookId,
        gradeId: sanitized.gradeId,
        gradeTitle: sanitized.gradeTitle,
        gradeEnglish: sanitized.gradeEnglish,
        term: sanitized.term,
        academicYear: sanitized.academicYear,
        subject: sanitized.subject,
        unitOrder: sanitized.unitOrder,
        unitTitle: sanitized.unitTitle,
        unitTitleAr: sanitized.unitTitleAr,
        chapterTitle: sanitized.chapterTitle,
        lessonOrder: sanitized.lessonOrder,
        title: sanitized.title,
        titleAr: sanitized.titleAr,
        pageRange: sanitized.pageRange,
        objectives: sanitized.objectives,
        mathematicalConcepts: sanitized.mathematicalConcepts,
        contentSummary: sanitized.contentSummary,
        approvalStatus: 'approved',
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.delete(approvedRef);
    }
    await batch.commit();
    await recountAndUpdateBookStats(lesson.bookId);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `textbooks/${lesson.bookId}/lessons/${lesson.id}`);
  }
}

export async function bulkApproveBookLessons(
  bookId: string,
  lessons: TextbookLessonRecord[]
): Promise<void> {
  const targets = lessons.filter((l) => l.approvalStatus !== 'approved');
  if (targets.length === 0) return;

  try {
    for (let i = 0; i < targets.length; i += 100) {
      const batch = writeBatch(db);
      for (const l of targets.slice(i, i + 100)) {
        batch.update(doc(db, 'textbooks', bookId, 'lessons', l.id), {
          approvalStatus: 'approved',
          updatedAt: serverTimestamp(),
        });
        batch.set(doc(db, 'approvedLessons', l.id), {
          id: l.id,
          bookId: l.bookId,
          gradeId: l.gradeId,
          gradeTitle: l.gradeTitle,
          gradeEnglish: l.gradeEnglish,
          term: l.term,
          academicYear: l.academicYear,
          subject: l.subject,
          unitOrder: l.unitOrder,
          unitTitle: clamp(l.unitTitle, 180),
          unitTitleAr: clamp(l.unitTitleAr, 180),
          chapterTitle: clamp(l.chapterTitle, 180),
          lessonOrder: l.lessonOrder,
          title: clamp(l.title, 200),
          titleAr: clamp(l.titleAr, 200),
          pageRange: clamp(l.pageRange, 60),
          objectives: (l.objectives || []).slice(0, 10),
          mathematicalConcepts: (l.mathematicalConcepts || []).slice(0, 15),
          contentSummary: clamp(l.contentSummary, 3000),
          approvalStatus: 'approved',
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
    await recountAndUpdateBookStats(bookId);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `textbooks/${bookId}/lessons`);
  }
}

async function clearBookLessonsFromFirestore(bookId: string): Promise<void> {
  const snap = await getDocs(
    query(collection(db, 'textbooks', bookId, 'lessons'), limit(250))
  );
  const docs = snap.docs;
  for (let i = 0; i < docs.length; i += 100) {
    const batch = writeBatch(db);
    for (const d of docs.slice(i, i + 100)) {
      batch.delete(d.ref);
      batch.delete(doc(db, 'approvedLessons', d.id));
    }
    await batch.commit();
  }
}

export async function deleteUploadedTextbook(bookId: string): Promise<void> {
  try {
    const headers = await getAuthHeaders();
    await fetch(`/api/admin/textbooks/${bookId}/file`, {
      method: 'DELETE',
      headers,
    });
    await clearBookLessonsFromFirestore(bookId);
    const batch = writeBatch(db);
    batch.delete(doc(db, 'textbooks', bookId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `textbooks/${bookId}`);
  }
}
