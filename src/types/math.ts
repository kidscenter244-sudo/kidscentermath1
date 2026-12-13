export type QuestionType = 'choice' | 'complete' | 'answer';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export type ProcessingStatus =
  | 'pending'
  | 'uploaded'
  | 'uploading'
  | 'processing'
  | 'paused_quota'
  | 'completed'
  | 'failed';

export interface GradeMeta {
  id: string;
  stage: 'primary' | 'preparatory';
  order: number;
  titleAr: string;
  titleEn: string;
  shortLabel: string;
}

export interface TextbookRecord {
  id: string;
  gradeId: string;
  gradeTitle: string;
  gradeEnglish: string;
  term: 1 | 2;
  academicYear: string;
  subject: string;
  bookTitle: string;
  originalFilename: string;
  storagePath: string;
  fileSizeBytes: number;
  sha256: string;
  totalPages: number;
  processingStatus: ProcessingStatus;
  totalChunks: number;
  completedChunks: number;
  currentPageRange: string;
  lastError: string;
  totalLessonsCount: number;
  approvedLessonsCount: number;
  pendingLessonsCount: number;
  rejectedLessonsCount: number;
  lastProcessedAtIso: string;
  uploadedByUid: string;
  processingId?: string;
  currentPage?: number;
  currentSection?: number;
  totalSections?: number;
  completedSections?: number;
  failedSections?: number[];
  lastCheckpoint?: string;
  retryAfterIso?: string;
  requestsUsed?: number;
  uploadedAt?: unknown;
  updatedAt?: unknown;
}

export interface TextbookLessonRecord {
  id: string;
  bookId: string;
  gradeId: string;
  gradeTitle: string;
  gradeEnglish: string;
  term: 1 | 2;
  academicYear: string;
  subject: string;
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
  approvalStatus: ApprovalStatus;
  sourcePageStart: number;
  sourcePageEnd: number;
  updatedAt?: unknown;
}

export interface ApprovedLessonRecord {
  id: string;
  bookId: string;
  gradeId: string;
  gradeTitle: string;
  gradeEnglish: string;
  term: 1 | 2;
  academicYear: string;
  subject: string;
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
  approvalStatus: 'approved';
  updatedAt?: unknown;
}

export interface ExtractedLessonDraft {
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

export interface ProcessingJobStatus {
  jobId: string;
  processingId: string;
  bookId: string;
  status: ProcessingStatus;
  totalPages: number;
  currentPage: number;
  currentSection: number;
  totalSections: number;
  completedSections: number;
  failedSections: number[];
  totalChunks: number;
  completedChunks: number;
  currentPageRange: string;
  lastCheckpoint: string;
  retryAfterIso: string;
  estimatedRetrySeconds: number;
  requestsUsed: number;
  maxRequestsBudget: number;
  activeModel?: string;
  extractionMode: 'local_text' | 'pdf_vision' | 'hybrid';
  manualPaused: boolean;
  bookTitle?: string;
  error: string;
  lessons: ExtractedLessonDraft[];
  updatedAt: string;
}

export interface QuotaBudgetState {
  model: string;
  freeModelsPool?: string[];
  modelPausedUntilIso?: Record<string, string>;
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

export interface QueueOverviewResponse {
  quota: QuotaBudgetState;
  jobs: ProcessingJobStatus[];
}

export interface ExamQuestion {
  id: string;
  index: number;
  type: QuestionType;
  prompt: string;
  options?: string[];
  correctAnswer: string;
  marks?: number;
  markingScheme?: string;
  solutionSteps?: string;
}

export interface ExamRecord {
  id: string;
  teacherId: string;
  teacherName: string;
  gradeId: string;
  gradeTitle: string;
  unitTitle: string;
  lessonId: string;
  lessonTitle: string;
  title: string;
  roomCode: string;
  isActive: boolean;
  totalQuestions: number;
  questions: ExamQuestion[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExamCodeRecord {
  roomCode: string;
  examId: string;
  teacherId: string;
  title: string;
  gradeTitle: string;
  lessonTitle: string;
  isActive: boolean;
  createdAt?: unknown;
}

export interface GradedAnswerItem {
  questionId: string;
  index: number;
  type: QuestionType;
  prompt: string;
  studentAnswer: string;
  correctAnswer: string;
  isCorrect: boolean;
  feedback?: string;
}

export interface SubmissionRecord {
  id: string;
  examId: string;
  studentName: string;
  score: number;
  maxScore: number;
  percentage: number;
  choiceCorrect: number;
  completeCorrect: number;
  answerCorrect: number;
  durationSeconds: number;
  answers: GradedAnswerItem[];
  createdAt?: unknown;
}
