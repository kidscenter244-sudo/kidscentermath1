import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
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
  ExamCodeRecord,
  ExamQuestion,
  ExamRecord,
  GradedAnswerItem,
  SubmissionRecord,
} from '../types/math';

function generateId(prefix: string): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let rand = '';
  for (let i = 0; i < 10; i++) {
    rand += chars[Math.floor(Math.random() * chars.length)];
  }
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'KCM';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function clampString(val: string, maxLen: number): string {
  return (val || '').trim().slice(0, maxLen);
}

export interface PublishExamInput {
  gradeId: string;
  gradeTitle: string;
  unitTitle: string;
  lessonId: string;
  lessonTitle: string;
  title: string;
  questions: ExamQuestion[];
}

export async function publishExamToFirestore(
  input: PublishExamInput
): Promise<{ examId: string; roomCode: string }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('يجب تسجيل دخول المعلم بحساب Google أولاً لنشر الامتحان.');
  }
  if (input.questions.length !== 30) {
    throw new Error('يجب أن يحتوي الامتحان على 30 سؤالاً بالضبط.');
  }

  const examId = generateId('ex');
  const roomCode = generateRoomCode();
  const teacherName = clampString(user.displayName || user.email || 'Teacher', 120);
  const title = clampString(input.title, 200);
  const gradeTitle = clampString(input.gradeTitle, 100);
  const unitTitle = clampString(input.unitTitle, 160);
  const lessonTitle = clampString(input.lessonTitle, 200);

  const sanitizedQuestions = input.questions.slice(0, 30).map((q, idx) => ({
    id: `q_${idx + 1}`,
    index: idx + 1,
    type: q.type,
    prompt: clampString(q.prompt, 600),
    options: Array.isArray(q.options) ? q.options.slice(0, 4).map((o) => clampString(o, 200)) : [],
    correctAnswer: clampString(q.correctAnswer, 200),
    marks: typeof q.marks === 'number' && q.marks > 0 ? Math.min(10, Math.round(q.marks)) : 1,
    markingScheme: clampString(q.markingScheme || '', 400),
    solutionSteps: clampString(q.solutionSteps || '', 600),
  }));

  const examPayload = {
    id: examId,
    teacherId: user.uid,
    teacherName,
    gradeId: clampString(input.gradeId, 32),
    gradeTitle,
    unitTitle,
    lessonId: clampString(input.lessonId, 64),
    lessonTitle,
    title,
    roomCode,
    isActive: true,
    totalQuestions: 30,
    questions: sanitizedQuestions,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const codePayload = {
    roomCode,
    examId,
    teacherId: user.uid,
    title,
    gradeTitle,
    lessonTitle,
    isActive: true,
    createdAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'exams', examId), examPayload);
    batch.set(doc(db, 'examCodes', roomCode), codePayload);
    await batch.commit();
    return { examId, roomCode };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `exams/${examId}`);
  }
}

export async function toggleExamActiveStatus(
  examId: string,
  roomCode: string,
  nextActive: boolean
): Promise<void> {
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'exams', examId), {
      isActive: nextActive,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'examCodes', roomCode), {
      isActive: nextActive,
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `exams/${examId}`);
  }
}

export async function deleteTeacherExam(
  examId: string,
  roomCode: string
): Promise<void> {
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'examCodes', roomCode));
    batch.delete(doc(db, 'exams', examId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `exams/${examId}`);
  }
}

export async function fetchTeacherExams(teacherUid: string): Promise<ExamRecord[]> {
  try {
    const q = query(
      collection(db, 'exams'),
      where('teacherId', '==', teacherUid),
      orderBy('createdAt', 'desc'),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as ExamRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'exams');
  }
}

export function subscribeTeacherExams(
  teacherUid: string,
  onData: (exams: ExamRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, 'exams'),
    where('teacherId', '==', teacherUid),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as ExamRecord);
      list.sort((a, b) => {
        const ta = (a.createdAt as { seconds?: number } | undefined)?.seconds ?? 0;
        const tb = (b.createdAt as { seconds?: number } | undefined)?.seconds ?? 0;
        return tb - ta;
      });
      onData(list);
    },
    (error) => {
      if (onError && error instanceof Error) {
        onError(error);
      }
      handleFirestoreError(error, OperationType.LIST, 'exams');
    }
  );
}

export function subscribeExamSubmissions(
  examId: string,
  onData: (submissions: SubmissionRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `exams/${examId}/submissions`;
  const q = query(collection(db, path), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as SubmissionRecord);
      list.sort((a, b) => {
        const ta = (a.createdAt as { seconds?: number } | undefined)?.seconds ?? 0;
        const tb = (b.createdAt as { seconds?: number } | undefined)?.seconds ?? 0;
        return tb - ta;
      });
      onData(list);
    },
    (error) => {
      if (onError && error instanceof Error) {
        onError(error);
      }
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function loadExamByRoomCode(roomCodeInput: string): Promise<ExamRecord | null> {
  const code = roomCodeInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length < 6 || code.length > 12) {
    return null;
  }

  try {
    const codeSnap = await getDoc(doc(db, 'examCodes', code));
    if (!codeSnap.exists()) {
      return null;
    }
    const codeData = codeSnap.data() as ExamCodeRecord;
    if (!codeData.isActive) {
      return null;
    }
    const examSnap = await getDoc(doc(db, 'exams', codeData.examId));
    if (!examSnap.exists()) {
      return null;
    }
    return examSnap.data() as ExamRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `examCodes/${code}`);
  }
}

export async function loadExamById(examId: string): Promise<ExamRecord | null> {
  const cleanId = examId.trim();
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(cleanId)) {
    return null;
  }
  try {
    const examSnap = await getDoc(doc(db, 'exams', cleanId));
    if (!examSnap.exists()) {
      return null;
    }
    return examSnap.data() as ExamRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `exams/${cleanId}`);
  }
}

export async function submitStudentExam(params: {
  examId: string;
  studentName: string;
  score: number;
  choiceCorrect: number;
  completeCorrect: number;
  answerCorrect: number;
  durationSeconds: number;
  answers: GradedAnswerItem[];
}): Promise<SubmissionRecord> {
  const submissionId = generateId('sub');
  const cleanName = clampString(params.studentName, 80);
  if (cleanName.length < 2) {
    throw new Error('يرجى كتابة اسم الطالب بشكل صحيح (حرفين على الأقل).');
  }

  const maxScore = 30;
  const boundedScore = Math.max(0, Math.min(30, Math.round(params.score)));
  const percentage = Math.round((boundedScore / maxScore) * 100);
  const boundedDuration = Math.max(0, Math.min(14400, Math.round(params.durationSeconds)));

  const sanitizedAnswers = params.answers.slice(0, 30).map((a, idx) => ({
    questionId: a.questionId || `q_${idx + 1}`,
    index: a.index || idx + 1,
    type: a.type,
    prompt: clampString(a.prompt, 500),
    studentAnswer: clampString(a.studentAnswer || '', 400),
    correctAnswer: clampString(a.correctAnswer || '', 200),
    isCorrect: Boolean(a.isCorrect),
    feedback: clampString(a.feedback || '', 200),
  }));

  const payload = {
    id: submissionId,
    examId: params.examId,
    studentName: cleanName,
    score: boundedScore,
    maxScore,
    percentage,
    choiceCorrect: Math.max(0, Math.min(30, params.choiceCorrect)),
    completeCorrect: Math.max(0, Math.min(30, params.completeCorrect)),
    answerCorrect: Math.max(0, Math.min(30, params.answerCorrect)),
    durationSeconds: boundedDuration,
    answers: sanitizedAnswers,
    createdAt: serverTimestamp(),
  };

  const path = `exams/${params.examId}/submissions/${submissionId}`;
  try {
    await setDoc(doc(db, 'exams', params.examId, 'submissions', submissionId), payload);
    return {
      ...payload,
      createdAt: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function teacherToggleAnswerGrade(
  examId: string,
  submission: SubmissionRecord,
  questionId: string,
  nextCorrect: boolean
): Promise<void> {
  const updatedAnswers = submission.answers.map((ans) =>
    ans.questionId === questionId
      ? {
          ...ans,
          isCorrect: nextCorrect,
          feedback: nextCorrect ? 'تم الاعتماد من المعلم.' : 'تم التعديل من المعلم.',
        }
      : ans
  );
  const score = updatedAnswers.filter((a) => a.isCorrect).length;
  const answerCorrect = updatedAnswers.filter(
    (a) => a.type === 'answer' && a.isCorrect
  ).length;
  const percentage = Math.round((score / 30) * 100);

  const path = `exams/${examId}/submissions/${submission.id}`;
  try {
    await updateDoc(doc(db, 'exams', examId, 'submissions', submission.id), {
      answers: updatedAnswers,
      score,
      answerCorrect,
      percentage,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
