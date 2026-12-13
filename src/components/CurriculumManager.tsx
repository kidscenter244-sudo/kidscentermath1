import { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  FileText,
  FileUp,
  Gauge,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  ACADEMIC_YEARS,
  ADMIN_EMAIL,
  GRADES_CATALOG,
  SUBJECT_OPTIONS,
} from '../data/curriculum';
import {
  bulkApproveBookLessons,
  deleteUploadedTextbook,
  fetchQueueOverview,
  pauseTextbookProcessing,
  pollProcessingJob,
  resumeAllPausedTextbooks,
  resumeTextbookProcessing,
  retryFailedSection,
  saveLessonReview,
  startTextbookProcessing,
  subscribeAdminTextbooks,
  subscribeTextbookLessons,
  syncJobProgressToFirestore,
  updateQuotaBudget,
  uploadTextbookPdf,
} from '../services/curriculumService';
import type {
  ProcessingJobStatus,
  QuotaBudgetState,
  TextbookLessonRecord,
  TextbookRecord,
} from '../types/math';

interface CurriculumManagerProps {
  teacherUser: User | null;
  onSignIn: () => void;
}

interface QueuedPdfItem {
  localId: string;
  file: File;
  gradeId: string;
  term: 1 | 2;
  academicYear: string;
  subject: string;
  status: 'queued' | 'uploading' | 'processing' | 'done' | 'error';
  uploadProgress: number;
  error: string;
}

function guessGradeAndTerm(filename: string): { gradeId: string; term: 1 | 2 } {
  const lower = filename.toLowerCase();
  let gradeId = 'p1';
  if (/prep\s*2|pe2|prp2|prepratory\s*2|preparatory\s*2/.test(lower)) gradeId = 'prep2';
  else if (/prep\s*1|pe1|prp1|prepratory\s*1|preparatory\s*1/.test(lower)) gradeId = 'prep1';
  else if (/prim\s*6|p6|6\s*prim/.test(lower)) gradeId = 'p6';
  else if (/prim\s*5|p5|5\s*prim/.test(lower)) gradeId = 'p5';
  else if (/prim\s*4|p4|4\s*prim/.test(lower)) gradeId = 'p4';
  else if (/prim\s*3|p3|3\s*prim/.test(lower)) gradeId = 'p3';
  else if (/prim\s*2|p2|2\s*prim/.test(lower)) gradeId = 'p2';
  else if (/prim\s*1|p1|1\s*prim/.test(lower)) gradeId = 'p1';

  const term: 1 | 2 = /t2|tr2|term\s*2/.test(lower) ? 2 : 1;
  return { gradeId, term };
}

function formatBytesMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatIsoDate(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRetryCountdown(targetIso: string, nowMs: number): string {
  if (!targetIso) return '';
  const target = Date.parse(targetIso);
  if (Number.isNaN(target)) return '';
  const diffSec = Math.max(0, Math.ceil((target - nowMs) / 1000));
  if (diffSec === 0) return 'جاهز الآن للاستئناف';
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hrs > 0) return `بعد ${hrs} س ${mins} د`;
  if (mins > 0) return `بعد ${mins} د ${secs} ث`;
  return `بعد ${secs} ثانية`;
}

export function CurriculumManager({ teacherUser, onSignIn }: CurriculumManagerProps) {
  const isAdmin =
    Boolean(teacherUser?.emailVerified) &&
    teacherUser?.email?.toLowerCase() === ADMIN_EMAIL;

  const [textbooks, setTextbooks] = useState<TextbookRecord[]>([]);
  const [loadingBooks, setLoadingBooks] = useState(true);

  // Multi-file Upload Queue
  const [uploadQueue, setUploadQueue] = useState<QueuedPdfItem[]>([]);
  const [isRunningQueue, setIsRunningQueue] = useState(false);

  // Active background jobs tracked by bookId -> ProcessingJobStatus
  const [activeJobs, setActiveJobs] = useState<Record<string, ProcessingJobStatus | undefined>>({});
  const [quotaState, setQuotaState] = useState<QuotaBudgetState | null>(null);
  const [budgetDailyInput, setBudgetDailyInput] = useState(20);
  const [budgetPerJobInput, setBudgetPerJobInput] = useState(12);
  const [savingBudget, setSavingBudget] = useState(false);
  const [resumingAll, setResumingAll] = useState(false);
  const [busyBookId, setBusyBookId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const pollTimersRef = useRef<Record<string, number>>({});
  const lastSyncedSignatureRef = useRef<Record<string, string>>({});
  const textbooksRef = useRef<TextbookRecord[]>([]);
  textbooksRef.current = textbooks;

  // Replace file state
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replaceTargetBook, setReplaceTargetBook] = useState<TextbookRecord | null>(null);
  const [replaceProgress, setReplaceProgress] = useState<number | null>(null);

  // Selected textbook for Curriculum Review & Approval
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [bookLessons, setBookLessons] = useState<TextbookLessonRecord[]>([]);
  const [loadingLessons, setLoadingLessons] = useState(false);
  const [lessonStatusFilter, setLessonStatusFilter] = useState<
    'all' | 'pending' | 'approved' | 'rejected'
  >('all');

  // Reprocess selected pages state
  const [reprocessStart, setReprocessStart] = useState(1);
  const [reprocessEnd, setReprocessEnd] = useState(12);

  // Edit lesson modal/inline state
  const [editingLesson, setEditingLesson] = useState<TextbookLessonRecord | null>(null);
  const [editObjectivesText, setEditObjectivesText] = useState('');
  const [editConceptsText, setEditConceptsText] = useState('');
  const [savingLessonId, setSavingLessonId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState('');
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    if (!isAdmin) return;
    setLoadingBooks(true);
    const unsub = subscribeAdminTextbooks(
      (list) => {
        setTextbooks(list);
        setLoadingBooks(false);
      },
      () => setLoadingBooks(false)
    );
    return () => unsub();
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin || !selectedBookId) {
      setBookLessons([]);
      return;
    }
    setLoadingLessons(true);
    const unsub = subscribeTextbookLessons(
      selectedBookId,
      (list) => {
        setBookLessons(list);
        setLoadingLessons(false);
      },
      () => setLoadingLessons(false)
    );
    return () => unsub();
  }, [isAdmin, selectedBookId]);

  useEffect(() => {
    return () => {
      Object.values(pollTimersRef.current).forEach((t) => window.clearTimeout(t));
    };
  }, []);

  const syncOverviewFromServer = async (syncBudgetInputs = false) => {
    if (!isAdmin) return;
    try {
      const overview = await fetchQueueOverview();
      setQuotaState(overview.quota);
      if (syncBudgetInputs) {
        setBudgetDailyInput(overview.quota.dailyLimit);
        setBudgetPerJobInput(overview.quota.maxRequestsPerJob);
      }

      const nextMap: Record<string, ProcessingJobStatus> = {};
      for (const job of overview.jobs) {
        nextMap[job.bookId] = job;
        const matchingBook = textbooksRef.current.find((b) => b.id === job.bookId);
        if (matchingBook) {
          const sig = `${job.status}|${job.completedSections}|${job.currentSection}|${job.lessons.length}|${job.error}|${job.requestsUsed}|${job.retryAfterIso}`;
          if (lastSyncedSignatureRef.current[job.bookId] !== sig) {
            lastSyncedSignatureRef.current[job.bookId] = sig;
            void syncJobProgressToFirestore(matchingBook, job).catch(() => {});
          }
        }
      }
      setActiveJobs(nextMap);
    } catch {
      // Ignore transient poll errors; next tick retries cleanly
    }
  };

  useEffect(() => {
    if (!isAdmin) return;
    void syncOverviewFromServer(true);
  }, [isAdmin]);

  const hasActiveQueueWork = useMemo(() => {
    const jobList = Object.values(activeJobs).filter(Boolean) as ProcessingJobStatus[];
    if (
      jobList.some(
        (j) => j.status === 'pending' || j.status === 'uploading' || j.status === 'processing'
      )
    ) {
      return true;
    }
    return textbooks.some(
      (b) =>
        b.processingStatus === 'pending' ||
        b.processingStatus === 'uploading' ||
        b.processingStatus === 'processing'
    );
  }, [activeJobs, textbooks]);

  const hasPausedCooldown = useMemo(() => {
    if (quotaState?.globalPausedUntilIso) return true;
    return Object.values(activeJobs).some((j) => Boolean(j?.retryAfterIso));
  }, [quotaState?.globalPausedUntilIso, activeJobs]);

  useEffect(() => {
    if (!isAdmin || (!hasActiveQueueWork && !hasPausedCooldown)) return;
    const intervalMs = hasActiveQueueWork ? 4000 : 12000;
    const timer = window.setInterval(() => {
      void syncOverviewFromServer(false);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isAdmin, hasActiveQueueWork, hasPausedCooldown]);

  useEffect(() => {
    if (!hasPausedCooldown) return;
    const ticker = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(ticker);
  }, [hasPausedCooldown]);

  const selectedBook = useMemo(
    () => textbooks.find((b) => b.id === selectedBookId) || null,
    [textbooks, selectedBookId]
  );

  useEffect(() => {
    if (selectedBook) {
      setReprocessStart(1);
      setReprocessEnd(Math.min(selectedBook.totalPages, 45));
    }
  }, [selectedBook?.id]);

  // Administrator Statistics (combining Firestore state with live persistent queue)
  const stats = useMemo(() => {
    const totalBooks = textbooks.length;
    let processedBooks = 0;
    let processingBooks = 0;
    let pausedBooks = 0;
    let failedJobs = 0;
    let totalSectionsAll = 0;
    let completedSectionsAll = 0;

    for (const b of textbooks) {
      const live = activeJobs[b.id];
      const st = live?.status || b.processingStatus;
      if (st === 'completed') processedBooks += 1;
      else if (st === 'processing' || st === 'pending' || st === 'uploading') processingBooks += 1;
      else if (st === 'paused_quota') pausedBooks += 1;
      else if (st === 'failed') failedJobs += 1;

      const totSec = live?.totalSections ?? b.totalSections ?? b.totalChunks ?? 0;
      const doneSec = live?.completedSections ?? b.completedSections ?? b.completedChunks ?? 0;
      totalSectionsAll += totSec;
      completedSectionsAll += Math.min(totSec, doneSec);
    }

    const remainingSectionsAll = Math.max(0, totalSectionsAll - completedSectionsAll);
    const approvedLessons = textbooks.reduce((s, b) => s + (b.approvedLessonsCount || 0), 0);
    const pendingLessons = textbooks.reduce((s, b) => s + (b.pendingLessonsCount || 0), 0);

    const dates = textbooks
      .map((b) => b.lastProcessedAtIso)
      .filter(Boolean)
      .sort()
      .reverse();
    const lastProcessedIso = dates[0] || '';

    const byGrade = GRADES_CATALOG.map((g) => ({
      grade: g,
      count: textbooks.filter((b) => b.gradeId === g.id).length,
      approved: textbooks
        .filter((b) => b.gradeId === g.id)
        .reduce((s, b) => s + (b.approvedLessonsCount || 0), 0),
    }));

    const term1Count = textbooks.filter((b) => b.term === 1).length;
    const term2Count = textbooks.filter((b) => b.term === 2).length;

    const latestPausedJob = Object.values(activeJobs).find(
      (j) => j && (j.status === 'paused_quota' || j.status === 'failed') && j.error
    );
    const lastError =
      quotaState?.lastError ||
      latestPausedJob?.error ||
      textbooks.find((b) => b.lastError)?.lastError ||
      '';
    const nextRetryIso =
      quotaState?.globalPausedUntilIso ||
      latestPausedJob?.retryAfterIso ||
      textbooks.find((b) => b.retryAfterIso)?.retryAfterIso ||
      '';

    return {
      totalBooks,
      processedBooks,
      processingBooks,
      pausedBooks,
      failedJobs,
      totalSectionsAll,
      completedSectionsAll,
      remainingSectionsAll,
      approvedLessons,
      pendingLessons,
      lastProcessedIso,
      byGrade,
      term1Count,
      term2Count,
      lastError,
      nextRetryIso,
    };
  }, [textbooks, activeJobs, quotaState]);

  const startPollingJob = (book: TextbookRecord, jobId: string) => {
    const tick = async () => {
      try {
        const job = await pollProcessingJob(jobId);
        setActiveJobs((prev) => ({ ...prev, [book.id]: job }));
        await syncJobProgressToFirestore(book, job);

        if (job.status === 'pending' || job.status === 'uploading' || job.status === 'processing') {
          pollTimersRef.current[book.id] = window.setTimeout(tick, 3500);
        } else {
          delete pollTimersRef.current[book.id];
          void syncOverviewFromServer(false);
        }
      } catch {
        pollTimersRef.current[book.id] = window.setTimeout(tick, 6000);
      }
    };
    if (pollTimersRef.current[book.id]) {
      window.clearTimeout(pollTimersRef.current[book.id]);
    }
    pollTimersRef.current[book.id] = window.setTimeout(tick, 2000);
  };

  const handleSelectFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const items: QueuedPdfItem[] = [];
    for (const file of Array.from(files)) {
      if (!file.name.toLowerCase().endsWith('.pdf')) continue;
      const guess = guessGradeAndTerm(file.name);
      items.push({
        localId: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        gradeId: guess.gradeId,
        term: guess.term,
        academicYear: ACADEMIC_YEARS[0],
        subject: SUBJECT_OPTIONS[0].id,
        status: 'queued',
        uploadProgress: 0,
        error: '',
      });
    }
    setUploadQueue((prev) => [...prev, ...items]);
  };

  const updateQueueItem = (localId: string, patch: Partial<QueuedPdfItem>) => {
    setUploadQueue((prev) =>
      prev.map((item) => (item.localId === localId ? { ...item, ...patch } : item))
    );
  };

  const handleUploadAndProcessQueue = async () => {
    const pending = uploadQueue.filter((q) => q.status === 'queued' || q.status === 'error');
    if (pending.length === 0) return;

    setIsRunningQueue(true);
    setActionError('');
    setActionMessage('');

    for (const item of pending) {
      const gradeMeta = GRADES_CATALOG.find((g) => g.id === item.gradeId);
      if (!gradeMeta) continue;

      try {
        updateQueueItem(item.localId, { status: 'uploading', uploadProgress: 0, error: '' });
        const savedBook = await uploadTextbookPdf({
          file: item.file,
          gradeId: gradeMeta.id,
          gradeTitle: gradeMeta.titleAr,
          gradeEnglish: gradeMeta.titleEn,
          term: item.term,
          academicYear: item.academicYear,
          subject: item.subject,
          onProgress: (pct) => updateQueueItem(item.localId, { uploadProgress: pct }),
        });

        updateQueueItem(item.localId, { status: 'processing', uploadProgress: 100 });
        const initialJob = await startTextbookProcessing({ book: savedBook });
        setActiveJobs((prev) => ({ ...prev, [savedBook.id]: initialJob }));
        startPollingJob(savedBook, initialJob.jobId);
        setSelectedBookId(savedBook.id);

        updateQueueItem(item.localId, { status: 'done' });
      } catch (err) {
        updateQueueItem(item.localId, {
          status: 'error',
          error: err instanceof Error ? err.message : 'تعذر رفع أو معالجة الكتاب.',
        });
      }
    }

    setIsRunningQueue(false);
    void syncOverviewFromServer(false);
  };

  const handleProcessOrRetryBook = async (
    book: TextbookRecord,
    customStart?: number,
    customEnd?: number
  ) => {
    setActionError('');
    setActionMessage('');
    setBusyBookId(book.id);
    try {
      const liveJob = activeJobs[book.id];
      const st = liveJob?.status || book.processingStatus;

      if (!customStart && (st === 'paused_quota' || st === 'failed')) {
        const resumed = await resumeTextbookProcessing(book, true);
        setActiveJobs((prev) => ({ ...prev, [book.id]: resumed }));
        startPollingJob(book, resumed.jobId);
        setActionMessage(
          `تم استئناف معالجة كتاب ${book.originalFilename} من آخر نقطة حفظ (الجزء ${resumed.currentSection} من ${resumed.totalSections}).`
        );
        return;
      }

      const job = await startTextbookProcessing({
        book,
        startPage: customStart,
        endPage: customEnd,
      });
      setActiveJobs((prev) => ({ ...prev, [book.id]: job }));
      startPollingJob(book, job.jobId);
      setActionMessage(
        customStart && customEnd
          ? `جاري إعادة تحليل الصفحات (${customStart} إلى ${customEnd}) بالاستخراج المحلي والذكي...`
          : `أضيف الكتاب (${book.totalPages} صفحة) إلى قائمة المعالجة الذكية في ${job.totalSections} أجزاء بدلاً من طلبات صغيرة متكررة.`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر تشغيل المعالجة.');
    } finally {
      setBusyBookId(null);
      void syncOverviewFromServer(false);
    }
  };

  const handlePauseBook = async (book: TextbookRecord) => {
    setActionError('');
    setActionMessage('');
    setBusyBookId(book.id);
    try {
      const paused = await pauseTextbookProcessing(book);
      setActiveJobs((prev) => ({ ...prev, [book.id]: paused }));
      setActionMessage(`تم إيقاف معالجة ${book.originalFilename} مؤقتاً مع حفظ التقدم حتى الآن.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر إيقاف المعالجة.');
    } finally {
      setBusyBookId(null);
      void syncOverviewFromServer(false);
    }
  };

  const handleRetryFailedSectionBook = async (book: TextbookRecord) => {
    setActionError('');
    setActionMessage('');
    setBusyBookId(book.id);
    try {
      const job = await retryFailedSection(book);
      setActiveJobs((prev) => ({ ...prev, [book.id]: job }));
      startPollingJob(book, job.jobId);
      setActionMessage(
        `تمت إعادة جدولة الجزء المتوقف (${job.currentSection} من ${job.totalSections}) مع الاحتفاظ بجميع الأجزاء المكتملة سابقاً.`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر إعادة محاولة الجزء المتوقف.');
    } finally {
      setBusyBookId(null);
      void syncOverviewFromServer(false);
    }
  };

  const handleResumeAllPaused = async () => {
    setActionError('');
    setActionMessage('');
    setResumingAll(true);
    try {
      const result = await resumeAllPausedTextbooks();
      setQuotaState(result.quota);
      const nextJobs: Record<string, ProcessingJobStatus> = {};
      for (const j of result.jobs) {
        nextJobs[j.bookId] = j;
        const matched = textbooks.find((b) => b.id === j.bookId);
        if (matched && (j.status === 'pending' || j.status === 'processing')) {
          startPollingJob(matched, j.jobId);
        }
      }
      setActiveJobs(nextJobs);

      // Also enqueue any Firestore paused/failed books that didn't exist in memory before restart
      let recoveredLegacy = 0;
      for (const b of textbooks) {
        if (
          (b.processingStatus === 'paused_quota' || b.processingStatus === 'failed') &&
          !nextJobs[b.id]
        ) {
          try {
            const job = await resumeTextbookProcessing(b, true);
            startPollingJob(b, job.jobId);
            recoveredLegacy += 1;
          } catch {
            // Continue resuming others cleanly
          }
        }
      }
      const totalResumed = result.resumedCount + recoveredLegacy;
      setActionMessage(
        totalResumed > 0
          ? `تم استئناف ${totalResumed} كتاباً متوقفاً من نقاط الحفظ الخاصة بها بالتسلسل.`
          : 'لا توجد كتب متوقفة مؤقتاً حالياً للاستئناف.'
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر استئناف الكتب المتوقفة.');
    } finally {
      setResumingAll(false);
      void syncOverviewFromServer(false);
    }
  };

  const handleSaveQuotaBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBudget(true);
    setActionError('');
    setActionMessage('');
    try {
      const res = await updateQuotaBudget({
        dailyLimit: budgetDailyInput,
        maxRequestsPerJob: budgetPerJobInput,
      });
      setQuotaState(res.quota);
      setActionMessage(
        `تم تحديث ميزانية الحماية: ${res.quota.dailyLimit} طلب يومياً و ${res.quota.maxRequestsPerJob} طلب كحد أقصى لكل كتاب (على الباقة المجانية ${res.quota.model}).`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر تحديث إعدادات الميزانية.');
    } finally {
      setSavingBudget(false);
    }
  };

  const handleReplaceFileSelected = async (file: File | null) => {
    if (!file || !replaceTargetBook) return;
    const book = replaceTargetBook;
    setActionError('');
    setActionMessage('');
    setReplaceProgress(1);
    try {
      const updated = await uploadTextbookPdf({
        file,
        gradeId: book.gradeId,
        gradeTitle: book.gradeTitle,
        gradeEnglish: book.gradeEnglish,
        term: book.term,
        academicYear: book.academicYear,
        subject: book.subject,
        replaceBook: book,
        onProgress: setReplaceProgress,
      });
      const job = await startTextbookProcessing({ book: updated });
      setActiveJobs((prev) => ({ ...prev, [updated.id]: job }));
      startPollingJob(updated, job.jobId);
      setSelectedBookId(updated.id);
      setActionMessage(`تم استبدال ملف الكتاب (${file.name}) وبدأت معالجة النسخة الجديدة.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر استبدال ملف الكتاب.');
    } finally {
      setReplaceProgress(null);
      setReplaceTargetBook(null);
    }
  };

  const handleDeleteBook = async (bookId: string) => {
    setActionError('');
    setActionMessage('');
    try {
      await deleteUploadedTextbook(bookId);
      if (selectedBookId === bookId) setSelectedBookId(null);
      setConfirmDeleteId(null);
      setActionMessage('تم حذف الكتاب وملفه الخاص وجميع دروسه بنجاح.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر حذف الكتاب.');
    }
  };

  const handleOpenEditLesson = (lesson: TextbookLessonRecord) => {
    setEditingLesson({ ...lesson });
    setEditObjectivesText((lesson.objectives || []).join('\n'));
    setEditConceptsText((lesson.mathematicalConcepts || []).join('\n'));
  };

  const handleSaveEditedLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLesson) return;
    setSavingLessonId(editingLesson.id);
    try {
      const updated: TextbookLessonRecord = {
        ...editingLesson,
        objectives: editObjectivesText
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        mathematicalConcepts: editConceptsText
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      };
      await saveLessonReview({
        lesson: updated,
        nextStatus: updated.approvalStatus,
      });
      setEditingLesson(null);
    } finally {
      setSavingLessonId(null);
    }
  };

  const handleReviewStatusChange = async (
    lesson: TextbookLessonRecord,
    nextStatus: 'approved' | 'rejected' | 'pending'
  ) => {
    setSavingLessonId(lesson.id);
    try {
      await saveLessonReview({ lesson, nextStatus });
    } finally {
      setSavingLessonId(null);
    }
  };

  const filteredLessons = useMemo(() => {
    if (lessonStatusFilter === 'all') return bookLessons;
    return bookLessons.filter((l) => l.approvalStatus === lessonStatusFilter);
  }, [bookLessons, lessonStatusFilter]);

  const groupedUnits = useMemo(() => {
    const map = new Map<
      string,
      { unitOrder: number; unitTitle: string; unitTitleAr: string; lessons: TextbookLessonRecord[] }
    >();
    for (const lesson of filteredLessons) {
      const key = `${lesson.unitOrder}_${lesson.unitTitle}`;
      const existing = map.get(key);
      if (existing) {
        existing.lessons.push(lesson);
      } else {
        map.set(key, {
          unitOrder: lesson.unitOrder,
          unitTitle: lesson.unitTitle,
          unitTitleAr: lesson.unitTitleAr,
          lessons: [lesson],
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.unitOrder - b.unitOrder);
  }, [filteredLessons]);

  if (!teacherUser) {
    return (
      <section className="max-w-xl mx-auto px-4 sm:px-6 py-16">
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <h1 className="text-xl font-bold text-slate-900 mb-2">
            إدارة المناهج الدراسية (Curriculum Manager) — للمسؤول فقط
          </h1>
          <p className="text-sm text-slate-600 mb-6">
            يرجى تسجيل الدخول بحساب المسؤول لإدارة كتب الرياضيات الرسمية ومراجعة واعتماد الدروس للمعلمين.
          </p>
          <button
            type="button"
            onClick={onSignIn}
            className="px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg cursor-pointer"
          >
            تسجيل الدخول بحساب Google
          </button>
        </div>
      </section>
    );
  }

  if (!isAdmin) {
    return (
      <section className="max-w-xl mx-auto px-4 sm:px-6 py-16">
        <div className="bg-white border border-red-200 rounded-2xl p-8 text-center space-y-3">
          <ShieldAlert className="w-8 h-8 text-red-600 mx-auto" />
          <h1 className="text-xl font-bold text-slate-900">صلاحية غير متاحة</h1>
          <p className="text-sm text-slate-600">
            صفحة Curriculum Manager مخصصة لمسؤول النظام فقط ({ADMIN_EMAIL}). يمكن للمدرسين استعراض الدروس المعتمدة وإنشاء الامتحانات مباشرة دون الحاجة لرفع أي ملفات PDF.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Hidden input for replacing an existing textbook PDF */}
      <input
        ref={replaceInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0] || null;
          e.target.value = '';
          handleReplaceFileSelected(f);
        }}
      />

      {/* Header & Administrator Statistics */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 pb-5">
          <div>
            <p className="text-xs font-semibold text-blue-600 mb-1">
              لوحة المسؤول الحصرية · إدارة الكتب الدراسية والاعتماد
            </p>
            <h1 className="text-2xl font-bold text-slate-900 font-display" dir="ltr">
              Curriculum Manager
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              رفع كتب الرياضيات بصيغة PDF وتخزينها بشكل خاص دائم، وتحليل كامل صفحاتها عبر Gemini، ثم مراجعة الدروس واعتمادها للمعلمين.
            </p>
          </div>
          <div className="text-xs text-slate-500 text-left shrink-0">
            <span>آخر معالجة مكتملة:</span>
            <strong className="block font-math text-slate-800 mt-0.5" dir="ltr">
              {formatIsoDate(stats.lastProcessedIso)}
            </strong>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="text-xs text-slate-500">إجمالي الكتب المرفوعة</div>
            <div className="font-math text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {stats.totalBooks}
            </div>
          </div>
          <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4">
            <div className="text-xs text-emerald-800">كتب مكتملة</div>
            <div className="font-math text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
              {stats.processedBooks}
            </div>
          </div>
          <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-4">
            <div className="text-xs text-blue-800">جاري المعالجة حالياً</div>
            <div className="font-math text-2xl font-bold text-blue-700 mt-1 tabular-nums">
              {stats.processingBooks}
            </div>
          </div>
          <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4">
            <div className="text-xs text-amber-800">متوقفة مؤقتاً (الحصة)</div>
            <div className="font-math text-2xl font-bold text-amber-700 mt-1 tabular-nums">
              {stats.pausedBooks}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="text-xs text-slate-500">الأجزاء (مكتمل / متبقي)</div>
            <div className="font-math text-lg font-bold text-slate-900 mt-1.5 tabular-nums">
              {stats.completedSectionsAll} / {stats.remainingSectionsAll}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="text-xs text-slate-500">الدروس (معتمد / معلق)</div>
            <div className="font-math text-lg font-bold text-slate-900 mt-1.5 tabular-nums">
              <span className="text-emerald-700">{stats.approvedLessons}</span>
              {' / '}
              <span className="text-amber-700">{stats.pendingLessons}</span>
            </div>
          </div>
        </div>

        {/* Last Error & Retry Countdown Strip */}
        {(stats.lastError || stats.nextRetryIso) && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1 text-xs">
              <div className="font-bold text-amber-900 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-amber-700 shrink-0" />
                <span>حالة الحصة والتوقف التلقائي</span>
              </div>
              {stats.lastError && <p className="text-amber-800">{stats.lastError}</p>}
              {stats.nextRetryIso && (
                <p className="text-amber-900 font-semibold font-math" dir="ltr">
                  Next Auto-Retry: {formatIsoDate(stats.nextRetryIso)} (
                  {formatRetryCountdown(stats.nextRetryIso, nowMs)})
                </p>
              )}
            </div>
            {(stats.pausedBooks > 0 || stats.failedJobs > 0) && (
              <button
                type="button"
                disabled={resumingAll}
                onClick={handleResumeAllPaused}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-amber-700 hover:bg-amber-800 disabled:bg-amber-400 text-white text-xs font-semibold rounded-lg cursor-pointer shrink-0"
              >
                {resumingAll ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Play className="w-4 h-4" />
                )}
                <span>استئناف كل الكتب المتوقفة من نقطة الحفظ</span>
              </button>
            )}
          </div>
        )}

        {/* Quota & Cost Protection Panel */}
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0" />
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  حماية الحصة والتكلفة (Free Tier Quota & Cost Guard)
                </h3>
                <p className="text-xs text-slate-600">
                  التبديل الذكي مقفل حصرياً على نماذج الباقة المجانية{' '}
                  <span className="font-math font-bold text-slate-800" dir="ltr">
                    {(quotaState?.freeModelsPool || ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']).join(' → ')}
                  </span>{' '}
                  دون الحاجة لأي خطة مدفوعة (النموذج النشط الآن:{' '}
                  <span className="font-math font-bold text-emerald-700" dir="ltr">
                    {quotaState?.model || 'gemini-3.5-flash-lite'}
                  </span>
                  ).
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void syncOverviewFromServer(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded-lg cursor-pointer self-start"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>تحديث حالة الطابور</span>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-slate-500">طلبات اليوم (Pacific)</div>
              <div className="font-math text-lg font-bold text-slate-900 mt-0.5 tabular-nums">
                {quotaState?.requestsToday ?? 0} / {quotaState?.dailyLimit ?? 250}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-slate-500">المتبقي في الميزانية اليومية</div>
              <div className="font-math text-lg font-bold text-emerald-700 mt-0.5 tabular-nums">
                {Math.max(0, (quotaState?.dailyLimit ?? 250) - (quotaState?.requestsToday ?? 0))}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-slate-500">إجمالي أخطاء 429 / API</div>
              <div className="font-math text-lg font-bold text-red-700 mt-0.5 tabular-nums">
                {quotaState?.quota429Count ?? 0} / {quotaState?.apiErrorsCount ?? 0}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-slate-500">طابور الانتظار النشط</div>
              <div className="font-math text-lg font-bold text-blue-700 mt-0.5 tabular-nums">
                {quotaState?.queuedBookIds.length ?? 0} كتاب
              </div>
            </div>
          </div>

          <form
            onSubmit={handleSaveQuotaBudget}
            className="flex flex-wrap items-end gap-3 pt-1 border-t border-slate-200 text-xs"
          >
            <label className="space-y-1">
              <span className="block font-semibold text-slate-700">الحد اليومي للطلبات</span>
              <input
                type="number"
                min={1}
                max={2000}
                value={budgetDailyInput}
                onChange={(e) => setBudgetDailyInput(Math.max(1, Number(e.target.value) || 250))}
                className="w-28 font-math px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              />
            </label>
            <label className="space-y-1">
              <span className="block font-semibold text-slate-700">أقصى طلبات لكل كتاب</span>
              <input
                type="number"
                min={1}
                max={200}
                value={budgetPerJobInput}
                onChange={(e) => setBudgetPerJobInput(Math.max(1, Number(e.target.value) || 40))}
                className="w-28 font-math px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              />
            </label>
            <button
              type="submit"
              disabled={savingBudget}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white font-semibold rounded-lg cursor-pointer"
            >
              <Gauge className="w-3.5 h-3.5" />
              <span>{savingBudget ? 'جاري الحفظ...' : 'حفظ حدود الميزانية'}</span>
            </button>
          </form>
        </div>

        {/* Grade Breakdown Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 pt-2">
          {stats.byGrade.map(({ grade, count, approved }) => (
            <div
              key={grade.id}
              className="border border-slate-200 rounded-lg px-3 py-2 bg-white text-xs"
            >
              <div className="font-bold text-slate-800 truncate">{grade.shortLabel}</div>
              <div className="text-slate-500 mt-0.5 tabular-nums">
                {count} كتاب · {approved} معتمد
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Multi-PDF Textbook Uploader */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              رفع كتب PDF الدراسية (متعدد الملفات)
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              يدعم الرفع المجزأ للملفات الكبيرة، مع فحص البصمة (SHA-256) وتخزين الملف الأصلي في مساحة خاصة لا تظهر للطلاب أو المعلمين.
            </p>
          </div>
          <label className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl cursor-pointer shrink-0">
            <FileUp className="w-4 h-4" />
            <span>اختيار ملف أو عدة ملفات PDF</span>
            <input
              type="file"
              multiple
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => {
                handleSelectFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {uploadQueue.length > 0 && (
          <div className="space-y-4">
            <div className="border border-slate-200 rounded-xl divide-y divide-slate-200 overflow-hidden">
              {uploadQueue.map((item) => (
                <div key={item.localId} className="p-4 bg-slate-50/50 space-y-3">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <FileText className="w-5 h-5 text-blue-600 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-math text-sm font-semibold text-slate-900 truncate" dir="ltr">
                          {item.file.name}
                        </div>
                        <div className="font-math text-xs text-slate-500" dir="ltr">
                          {formatBytesMb(item.file.size)}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 flex-1 max-w-2xl">
                      <select
                        disabled={item.status === 'uploading' || item.status === 'processing'}
                        value={item.gradeId}
                        onChange={(e) => updateQueueItem(item.localId, { gradeId: e.target.value })}
                        className="text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        {GRADES_CATALOG.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.titleAr}
                          </option>
                        ))}
                      </select>

                      <select
                        disabled={item.status === 'uploading' || item.status === 'processing'}
                        value={item.term}
                        onChange={(e) =>
                          updateQueueItem(item.localId, { term: Number(e.target.value) as 1 | 2 })
                        }
                        className="text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value={1}>الفصل الأول (Term 1)</option>
                        <option value={2}>الفصل الثاني (Term 2)</option>
                      </select>

                      <select
                        disabled={item.status === 'uploading' || item.status === 'processing'}
                        value={item.academicYear}
                        onChange={(e) =>
                          updateQueueItem(item.localId, { academicYear: e.target.value })
                        }
                        className="font-math text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                        dir="ltr"
                      >
                        {ACADEMIC_YEARS.map((y) => (
                          <option key={y} value={y}>
                            {y}
                          </option>
                        ))}
                      </select>

                      <select
                        disabled={item.status === 'uploading' || item.status === 'processing'}
                        value={item.subject}
                        onChange={(e) => updateQueueItem(item.localId, { subject: e.target.value })}
                        className="text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        {SUBJECT_OPTIONS.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.labelAr}
                          </option>
                        ))}
                      </select>
                    </div>

                    <button
                      type="button"
                      disabled={item.status === 'uploading'}
                      onClick={() =>
                        setUploadQueue((prev) => prev.filter((q) => q.localId !== item.localId))
                      }
                      className="p-1.5 text-slate-400 hover:text-red-600 self-end lg:self-center cursor-pointer"
                      title="إزالة من القائمة"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Upload progress bar */}
                  {(item.status === 'uploading' || item.status === 'processing' || item.status === 'done') && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-700">
                          {item.status === 'uploading'
                            ? 'جاري الرفع المجزأ والتحقق...'
                            : item.status === 'processing'
                            ? 'تم الرفع · بدأت معالجة الصفحات عبر Gemini'
                            : 'اكتمل الرفع وبدأت المعالجة بالخلفية'}
                        </span>
                        <span className="font-math tabular-nums">{item.uploadProgress}%</span>
                      </div>
                      <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all ${
                            item.status === 'done' ? 'bg-emerald-600' : 'bg-blue-600'
                          }`}
                          style={{ width: `${item.uploadProgress}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {item.error && (
                    <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      {item.error}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between gap-4">
              <button
                type="button"
                disabled={isRunningQueue}
                onClick={() => setUploadQueue([])}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                مسح القائمة
              </button>
              <button
                type="button"
                disabled={
                  isRunningQueue ||
                  !uploadQueue.some((q) => q.status === 'queued' || q.status === 'error')
                }
                onClick={handleUploadAndProcessQueue}
                className="inline-flex items-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-semibold rounded-xl cursor-pointer"
              >
                {isRunningQueue ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>جاري الرفع وبدء التحليل...</span>
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4" />
                    <span>رفع وتحليل الكتب عبر Gemini</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {actionMessage && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-800">
          {actionMessage}
        </div>
      )}
      {actionError && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">
          {actionError}
        </div>
      )}
      {replaceProgress !== null && (
        <div className="p-4 bg-blue-50 border border-blue-200 rounded-xl text-sm text-blue-800 flex items-center justify-between">
          <span>جاري رفع الكتاب البديل والتحقق منه...</span>
          <span className="font-math font-bold tabular-nums">{replaceProgress}%</span>
        </div>
      )}

      {/* Uploaded Textbooks Library Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              الكتب الدراسية المرفوعة ({textbooks.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              اختر أي كتاب لمراجعة الوحدات والدروس المستخرجة واعتمادها قبل ظهورها للمعلمين.
            </p>
          </div>
        </div>

        {loadingBooks ? (
          <div className="p-10 text-center text-sm text-slate-500">جاري تحميل الكتب...</div>
        ) : textbooks.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            لم يتم رفع أي كتب PDF بعد. استخدم أداة الرفع أعلاه لإضافة كتب الرياضيات للصفوف الدراسية.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4 font-semibold">الصف والترم</th>
                  <th className="py-3 px-4 font-semibold">الملف والصفحات</th>
                  <th className="py-3 px-4 font-semibold">حالة المعالجة</th>
                  <th className="py-3 px-4 font-semibold">الدروس (معتمد / معلق)</th>
                  <th className="py-3 px-4 font-semibold">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {textbooks.map((book) => {
                  const liveJob = activeJobs[book.id];
                  const status = liveJob?.status || book.processingStatus;
                  const totalSections = liveJob?.totalSections ?? book.totalSections ?? book.totalChunks ?? 0;
                  const completedSections =
                    liveJob?.completedSections ?? book.completedSections ?? book.completedChunks ?? 0;
                  const currentSection = liveJob?.currentSection ?? book.currentSection ?? completedSections + 1;
                  const currentPage = liveJob?.currentPage ?? book.currentPage ?? 0;
                  const failedSections = liveJob?.failedSections ?? book.failedSections ?? [];
                  const pageRange = liveJob?.currentPageRange || book.currentPageRange;
                  const checkpointText = liveJob?.lastCheckpoint || book.lastCheckpoint || '';
                  const retryIso = liveJob?.retryAfterIso || book.retryAfterIso || '';
                  const reqUsed = liveJob?.requestsUsed ?? book.requestsUsed ?? 0;
                  const errText = liveJob?.error || book.lastError;
                  const pct =
                    totalSections > 0 ? Math.round((completedSections / totalSections) * 100) : 0;
                  const isSelected = selectedBookId === book.id;
                  const isRowBusy = busyBookId === book.id;
                  const firstFailedSec = failedSections[0] || currentSection || completedSections + 1;

                  return (
                    <tr
                      key={book.id}
                      className={isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50/70'}
                    >
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-slate-900">
                          {book.gradeTitle} · الترم {book.term === 1 ? 'الأول' : 'الثاني'}
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          {book.academicYear} · {book.subject}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-math text-slate-800 max-w-[200px] truncate" dir="ltr">
                          {book.originalFilename}
                        </div>
                        <div className="font-math text-slate-500 mt-0.5 tabular-nums" dir="ltr">
                          {formatBytesMb(book.fileSizeBytes)} · {book.totalPages} pages
                        </div>
                      </td>
                      <td className="py-3.5 px-4 min-w-[240px]">
                        {status === 'completed' ? (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>
                                مكتمل ({completedSections || totalSections}/{totalSections || 1} أجزاء)
                              </span>
                            </span>
                            {reqUsed > 0 && (
                              <div className="text-[11px] text-slate-500 font-math">
                                طلبات Gemini: {reqUsed}
                              </div>
                            )}
                          </div>
                        ) : status === 'processing' || status === 'pending' || status === 'uploading' ? (
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-blue-700 font-semibold">
                              <span className="inline-flex items-center gap-1">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>
                                  {status === 'pending'
                                    ? `في الطابور (الجزء ${currentSection}/${totalSections || '?'})`
                                    : status === 'uploading'
                                    ? 'جاري الرفع...'
                                    : `الجزء ${currentSection}/${totalSections || '?'} · ص ${pageRange || currentPage || 1}`}
                                </span>
                              </span>
                              <span className="font-math tabular-nums">{pct}%</span>
                            </div>
                            <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-blue-600 transition-all"
                                style={{ width: `${Math.max(6, pct)}%` }}
                              />
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center justify-between gap-2">
                              <span className="truncate">{checkpointText || 'جاري التحليل'}</span>
                              <span className="font-math shrink-0">طلبات: {reqUsed}</span>
                            </div>
                          </div>
                        ) : status === 'paused_quota' ? (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1 font-semibold text-amber-800">
                              <Clock className="w-3.5 h-3.5" />
                              <span>
                                متوقف مؤقتاً (انتهت الحصة) · الجزء {firstFailedSec}/
                                {totalSections || '?'}
                              </span>
                            </span>
                            {totalSections > 0 && (
                              <div className="text-[11px] text-slate-600 font-math">
                                مكتمل {completedSections}/{totalSections} ({pct}%) · {checkpointText}
                              </div>
                            )}
                            {retryIso && (
                              <div className="text-[11px] text-amber-800 font-semibold">
                                الاستئناف التلقائي: {formatRetryCountdown(retryIso, nowMs)}
                              </div>
                            )}
                            {errText && (
                              <div className="text-[11px] text-amber-700 truncate max-w-[240px]" title={errText}>
                                {errText}
                              </div>
                            )}
                          </div>
                        ) : status === 'failed' ? (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>
                                فشل عند الجزء {firstFailedSec} (حُفظت الأجزاء {completedSections})
                              </span>
                            </span>
                            {errText && (
                              <div className="text-red-600 truncate max-w-[240px]" title={errText}>
                                {errText}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-600 font-semibold">مرفوع · بانتظار التحليل</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-math tabular-nums">
                        <span className="text-emerald-700 font-bold">{book.approvedLessonsCount}</span>
                        {' / '}
                        <span className="text-amber-700 font-bold">{book.pendingLessonsCount}</span>
                        <span className="text-slate-400"> (إجمالي {book.totalLessonsCount})</span>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedBookId(isSelected ? null : book.id)}
                            className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer ${
                              isSelected
                                ? 'bg-blue-600 text-white'
                                : 'bg-slate-900 hover:bg-slate-800 text-white'
                            }`}
                          >
                            {isSelected ? 'إخفاء المراجعة' : 'مراجعة الدروس'}
                          </button>

                          {(status === 'processing' || status === 'pending') && (
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => handlePauseBook(book)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-amber-300 text-amber-800 hover:bg-amber-50 rounded-md font-semibold cursor-pointer"
                            >
                              <Pause className="w-3.5 h-3.5" />
                              <span>إيقاف مؤقت</span>
                            </button>
                          )}

                          {(status === 'paused_quota' || status === 'failed') && (
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => handleProcessOrRetryBook(book)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-emerald-300 text-emerald-800 hover:bg-emerald-50 rounded-md font-semibold cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5" />
                              <span>استئناف من نقطة الحفظ</span>
                            </button>
                          )}

                          {(failedSections.length > 0 || status === 'failed' || status === 'paused_quota') && (
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => handleRetryFailedSectionBook(book)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-blue-300 text-blue-700 hover:bg-blue-50 rounded-md font-semibold cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>إعادة الجزء {firstFailedSec}</span>
                            </button>
                          )}

                          {status === 'uploaded' && (
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => handleProcessOrRetryBook(book)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-blue-300 text-blue-700 hover:bg-blue-50 rounded-md font-semibold cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>تحليل ذكي</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              setReplaceTargetBook(book);
                              replaceInputRef.current?.click();
                            }}
                            className="px-2.5 py-1.5 border border-slate-300 hover:bg-slate-100 text-slate-700 rounded-md font-semibold cursor-pointer"
                          >
                            استبدال PDF
                          </button>

                          {confirmDeleteId === book.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeleteBook(book.id)}
                                className="px-2 py-1 bg-red-600 text-white rounded font-semibold cursor-pointer"
                              >
                                تأكيد الحذف
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 border border-slate-300 rounded text-slate-600 cursor-pointer"
                              >
                                إلغاء
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(book.id)}
                              className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                              title="حذف الكتاب"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Curriculum Review, Editing, Approval & Page-Range Reprocessing Panel */}
      {selectedBook && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200 pb-5">
            <div>
              <p className="text-xs font-semibold text-blue-600 mb-1">
                مراجعة واعتماد المنهج المستخرج
              </p>
              <h2 className="text-xl font-bold text-slate-900">
                {selectedBook.bookTitle} ({selectedBook.gradeTitle} · الترم {selectedBook.term})
              </h2>
              <p className="font-math text-xs text-slate-500 mt-1" dir="ltr">
                File: {selectedBook.originalFilename} · {selectedBook.totalPages} pages · SHA-256:{' '}
                {selectedBook.sha256.slice(0, 12)}...
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {selectedBook.pendingLessonsCount > 0 && (
                <button
                  type="button"
                  onClick={() => bulkApproveBookLessons(selectedBook.id, bookLessons)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>اعتماد كل الدروس المعلقة ({selectedBook.pendingLessonsCount})</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => handleProcessOrRetryBook(selectedBook)}
                className="inline-flex items-center gap-2 px-4 py-2.5 border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>إعادة تحليل الكتاب كاملاً</span>
              </button>
            </div>
          </div>

          {/* Reprocess Selected Pages Tool + Filter Tabs */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-bold text-slate-800">إعادة معالجة صفحات محددة:</span>
              <label className="inline-flex items-center gap-1.5">
                <span>من</span>
                <input
                  type="number"
                  min={1}
                  max={selectedBook.totalPages}
                  value={reprocessStart}
                  onChange={(e) => setReprocessStart(Math.max(1, Number(e.target.value) || 1))}
                  className="w-16 font-math px-2 py-1.5 border border-slate-300 rounded bg-white text-center"
                />
              </label>
              <label className="inline-flex items-center gap-1.5">
                <span>إلى</span>
                <input
                  type="number"
                  min={reprocessStart}
                  max={selectedBook.totalPages}
                  value={reprocessEnd}
                  onChange={(e) =>
                    setReprocessEnd(
                      Math.min(selectedBook.totalPages, Math.max(reprocessStart, Number(e.target.value) || reprocessStart))
                    )
                  }
                  className="w-16 font-math px-2 py-1.5 border border-slate-300 rounded bg-white text-center"
                />
              </label>
              <button
                type="button"
                onClick={() => handleProcessOrRetryBook(selectedBook, reprocessStart, reprocessEnd)}
                className="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg cursor-pointer"
              >
                إعادة تحليل النطاق عبر Gemini
              </button>
            </div>

            <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg self-start">
              {(
                [
                  { id: 'all', label: `الكل (${bookLessons.length})` },
                  { id: 'pending', label: `بانتظار الاعتماد (${selectedBook.pendingLessonsCount})` },
                  { id: 'approved', label: `معتمد (${selectedBook.approvedLessonsCount})` },
                  { id: 'rejected', label: `مرفوض (${selectedBook.rejectedLessonsCount})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setLessonStatusFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                    lessonStatusFilter === tab.id
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {loadingLessons ? (
            <div className="py-10 text-center text-sm text-slate-500">
              جاري تحميل الدروس المستخرجة...
            </div>
          ) : groupedUnits.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              لا توجد دروس مطابقة للتصفية الحالية. إذا كانت المعالجة جارية، ستظهر الدروس تدريجياً فور انتهاء كل جزء من الكتاب.
            </div>
          ) : (
            <div className="space-y-5">
              {groupedUnits.map((unit) => (
                <div
                  key={`${unit.unitOrder}_${unit.unitTitle}`}
                  className="border border-slate-200 rounded-xl overflow-hidden"
                >
                  <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-bold text-sm text-slate-900">
                        الوحدة {unit.unitOrder}: {unit.unitTitleAr}
                      </div>
                      <div className="font-display text-xs text-slate-500" dir="ltr">
                        {unit.unitTitle}
                      </div>
                    </div>
                    <Layers className="w-4 h-4 text-slate-400 shrink-0" />
                  </div>

                  <div className="divide-y divide-slate-200">
                    {unit.lessons.map((lesson) => {
                      const isEditing = editingLesson?.id === lesson.id;
                      const isBusy = savingLessonId === lesson.id;

                      return (
                        <div key={lesson.id} className="p-5 bg-white space-y-3">
                          {isEditing && editingLesson ? (
                            <form onSubmit={handleSaveEditedLesson} className="space-y-4">
                              <div className="grid sm:grid-cols-2 gap-3">
                                <div>
                                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                                    عنوان الدرس (English)
                                  </label>
                                  <input
                                    type="text"
                                    dir="ltr"
                                    value={editingLesson.title}
                                    onChange={(e) =>
                                      setEditingLesson({ ...editingLesson, title: e.target.value })
                                    }
                                    className="w-full font-display text-sm px-3 py-2 border border-slate-300 rounded-lg"
                                    required
                                  />
                                </div>
                                <div>
                                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                                    عنوان الدرس (بالعربية)
                                  </label>
                                  <input
                                    type="text"
                                    value={editingLesson.titleAr}
                                    onChange={(e) =>
                                      setEditingLesson({ ...editingLesson, titleAr: e.target.value })
                                    }
                                    className="w-full text-sm px-3 py-2 border border-slate-300 rounded-lg"
                                    required
                                  />
                                </div>
                                <div>
                                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                                    اسم الوحدة (بالعربية)
                                  </label>
                                  <input
                                    type="text"
                                    value={editingLesson.unitTitleAr}
                                    onChange={(e) =>
                                      setEditingLesson({
                                        ...editingLesson,
                                        unitTitleAr: e.target.value,
                                      })
                                    }
                                    className="w-full text-sm px-3 py-2 border border-slate-300 rounded-lg"
                                    required
                                  />
                                </div>
                                <div>
                                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                                    نطاق الصفحات (Page Range)
                                  </label>
                                  <input
                                    type="text"
                                    dir="ltr"
                                    value={editingLesson.pageRange}
                                    onChange={(e) =>
                                      setEditingLesson({
                                        ...editingLesson,
                                        pageRange: e.target.value,
                                      })
                                    }
                                    className="w-full font-math text-sm px-3 py-2 border border-slate-300 rounded-lg"
                                    required
                                  />
                                </div>
                              </div>

                              <div className="grid sm:grid-cols-2 gap-3">
                                <div>
                                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                                    الأهداف التعليمية (سطر لكل هدف)
                                  </label>
                                  <textarea
                                    rows={3}
                                    value={editObjectivesText}
                                    onChange={(e) => setEditObjectivesText(e.target.value)}
                                    className="w-full text-xs p-2.5 border border-slate-300 rounded-lg"
                                  />
                                </div>
                                <div>
                                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                                    المفاهيم والقواعد الرياضية (سطر لكل مفهوم)
                                  </label>
                                  <textarea
                                    rows={3}
                                    value={editConceptsText}
                                    onChange={(e) => setEditConceptsText(e.target.value)}
                                    className="w-full text-xs p-2.5 border border-slate-300 rounded-lg"
                                  />
                                </div>
                              </div>

                              <div>
                                <label className="block text-xs font-semibold text-slate-700 mb-1">
                                  ملخص المحتوى التعليمي لتوليد الأسئلة
                                </label>
                                <textarea
                                  rows={3}
                                  value={editingLesson.contentSummary}
                                  onChange={(e) =>
                                    setEditingLesson({
                                      ...editingLesson,
                                      contentSummary: e.target.value,
                                    })
                                  }
                                  className="w-full text-xs p-2.5 border border-slate-300 rounded-lg"
                                  required
                                />
                              </div>

                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEditingLesson(null)}
                                  className="px-4 py-2 text-xs font-semibold text-slate-600 border border-slate-300 rounded-lg cursor-pointer"
                                >
                                  إلغاء
                                </button>
                                <button
                                  type="submit"
                                  disabled={isBusy}
                                  className="px-5 py-2 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded-lg cursor-pointer"
                                >
                                  {isBusy ? 'جاري الحفظ...' : 'حفظ التعديلات'}
                                </button>
                              </div>
                            </form>
                          ) : (
                            <>
                              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                                <div className="space-y-1 min-w-0">
                                  <div className="flex flex-wrap items-center gap-2 text-xs">
                                    <span
                                      className={`font-bold ${
                                        lesson.approvalStatus === 'approved'
                                          ? 'text-emerald-700'
                                          : lesson.approvalStatus === 'rejected'
                                          ? 'text-red-700'
                                          : 'text-amber-700'
                                      }`}
                                    >
                                      {lesson.approvalStatus === 'approved'
                                        ? 'معتمد للمعلمين'
                                        : lesson.approvalStatus === 'rejected'
                                        ? 'مرفوض'
                                        : 'بانتظار الاعتماد'}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-slate-500">{lesson.chapterTitle}</span>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-math text-slate-600" dir="ltr">
                                      p. {lesson.pageRange}
                                    </span>
                                  </div>

                                  <h3
                                    className="font-display text-base font-bold text-slate-900"
                                    dir="ltr"
                                  >
                                    {lesson.title}
                                  </h3>
                                  <div className="text-sm font-semibold text-slate-700">
                                    {lesson.titleAr}
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 shrink-0">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleOpenEditLesson(lesson)}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg cursor-pointer"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                    <span>تعديل</span>
                                  </button>

                                  {lesson.approvalStatus !== 'approved' && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleReviewStatusChange(lesson, 'approved')}
                                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                      <span>اعتماد</span>
                                    </button>
                                  )}

                                  {lesson.approvalStatus !== 'rejected' && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleReviewStatusChange(lesson, 'rejected')}
                                      className="inline-flex items-center gap-1 px-3 py-1.5 border border-red-200 hover:bg-red-50 text-red-700 text-xs font-semibold rounded-lg cursor-pointer"
                                    >
                                      <XCircle className="w-3.5 h-3.5" />
                                      <span>رفض</span>
                                    </button>
                                  )}
                                </div>
                              </div>

                              <p className="text-xs text-slate-600 leading-relaxed">
                                {lesson.contentSummary}
                              </p>

                              {(lesson.objectives.length > 0 ||
                                lesson.mathematicalConcepts.length > 0) && (
                                <div className="grid sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100 text-xs">
                                  {lesson.objectives.length > 0 && (
                                    <div>
                                      <div className="font-bold text-slate-800 mb-1 flex items-center gap-1">
                                        <BookOpen className="w-3.5 h-3.5 text-blue-600" />
                                        <span>الأهداف التعليمية:</span>
                                      </div>
                                      <ul className="list-disc pr-4 text-slate-600 space-y-0.5">
                                        {lesson.objectives.map((obj, idx) => (
                                          <li key={idx}>{obj}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                  {lesson.mathematicalConcepts.length > 0 && (
                                    <div>
                                      <div className="font-bold text-slate-800 mb-1">
                                        المفاهيم والقواعد:
                                      </div>
                                      <ul className="list-disc pr-4 text-slate-600 space-y-0.5">
                                        {lesson.mathematicalConcepts.map((c, idx) => (
                                          <li key={idx}>{c}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
