import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  KeyRound,
  Send,
  UserCheck,
  XCircle,
} from 'lucide-react';
import {
  loadExamById,
  loadExamByRoomCode,
  submitStudentExam,
} from '../services/examService';
import type {
  ExamQuestion,
  ExamRecord,
  GradedAnswerItem,
  QuestionType,
  SubmissionRecord,
} from '../types/math';

interface StudentPortalProps {
  initialCode?: string;
  initialExamId?: string;
  onExitToHome: () => void;
}

const MATH_SYMBOLS = ['×', '÷', '+', '-', '=', '/', '²', '³', '√', 'π', '<', '>'];

function normalizeBasicMath(val: string): string {
  return (val || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/,/g, '')
    .replace(/\.0+$/, '');
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getSectionTitle(type: QuestionType): string {
  if (type === 'choice') return 'Choose the correct answer';
  if (type === 'complete') return 'Complete the following';
  return 'Answer the following';
}

export function StudentPortal({
  initialCode = '',
  initialExamId = '',
  onExitToHome,
}: StudentPortalProps) {
  const [roomCode, setRoomCode] = useState(initialCode);
  const [studentName, setStudentName] = useState('');
  const [exam, setExam] = useState<ExamRecord | null>(null);
  const [loadingExam, setLoadingExam] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [hasStarted, setHasStarted] = useState(false);

  const [answersMap, setAnswersMap] = useState<Record<string, string>>({});
  const [activeFilter, setActiveFilter] = useState<'all' | QuestionType>('all');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submissionResult, setSubmissionResult] = useState<SubmissionRecord | null>(null);
  const [focusedQuestionId, setFocusedQuestionId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function autoLoad() {
      if (!initialCode && !initialExamId) return;
      setLoadingExam(true);
      setLookupError('');
      try {
        const found = initialExamId
          ? await loadExamById(initialExamId)
          : await loadExamByRoomCode(initialCode);
        if (!active) return;
        if (!found || !found.isActive) {
          setLookupError('لم يتم العثور على امتحان نشط بهذا الكود، يرجى التأكد من الكود من المدرس.');
        } else {
          setExam(found);
          setRoomCode(found.roomCode);
        }
      } catch {
        if (active) {
          setLookupError('تعذر تحميل الامتحان، يرجى التأكد من اتصالك بالإنترنت.');
        }
      } finally {
        if (active) setLoadingExam(false);
      }
    }
    autoLoad();
    return () => {
      active = false;
    };
  }, [initialCode, initialExamId]);

  useEffect(() => {
    if (!hasStarted || submissionResult) return;
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasStarted, submissionResult]);

  const answeredCount = useMemo(() => {
    if (!exam) return 0;
    return exam.questions.filter((q) => (answersMap[q.id] || '').trim().length > 0).length;
  }, [exam, answersMap]);

  const filteredQuestions = useMemo(() => {
    if (!exam) return [];
    if (activeFilter === 'all') return exam.questions;
    return exam.questions.filter((q) => q.type === activeFilter);
  }, [exam, activeFilter]);

  const handleJoinExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError('');
    if (studentName.trim().length < 2) {
      setLookupError('يرجى كتابة اسمك بالكامل أولاً.');
      return;
    }

    if (exam) {
      setHasStarted(true);
      return;
    }

    if (roomCode.trim().length < 6) {
      setLookupError('يرجى إدخال كود الامتحان المكون من 6-7 أحرف.');
      return;
    }

    setLoadingExam(true);
    try {
      const found = await loadExamByRoomCode(roomCode);
      if (!found || !found.isActive) {
        setLookupError('كود الامتحان غير صحيح أو تم إغلاق الامتحان من المدرس.');
        return;
      }
      setExam(found);
      setHasStarted(true);
    } catch {
      setLookupError('حدث خطأ أثناء البحث عن الامتحان.');
    } finally {
      setLoadingExam(false);
    }
  };

  const handleInsertSymbol = (sym: string) => {
    if (!focusedQuestionId) return;
    setAnswersMap((prev) => ({
      ...prev,
      [focusedQuestionId]: (prev[focusedQuestionId] || '') + sym,
    }));
  };

  const handleSubmitExam = async () => {
    if (!exam) return;
    setSubmitError('');
    setSubmitting(true);

    try {
      const gradedItems: GradedAnswerItem[] = [];
      const openQuestionsToGrade: Array<{
        questionId: string;
        prompt: string;
        expectedAnswer: string;
        solutionSteps?: string;
        studentAnswer: string;
      }> = [];

      for (const q of exam.questions) {
        const studentAns = (answersMap[q.id] || '').trim();
        if (q.type === 'choice') {
          const ok = normalizeBasicMath(studentAns) === normalizeBasicMath(q.correctAnswer);
          gradedItems.push({
            questionId: q.id,
            index: q.index,
            type: q.type,
            prompt: q.prompt,
            studentAnswer: studentAns,
            correctAnswer: q.correctAnswer,
            isCorrect: ok,
            feedback: ok ? 'إجابة صحيحة' : 'إجابة غير صحيحة',
          });
        } else {
          const exactMatch =
            studentAns.length > 0 &&
            normalizeBasicMath(studentAns) === normalizeBasicMath(q.correctAnswer);
          if (exactMatch) {
            gradedItems.push({
              questionId: q.id,
              index: q.index,
              type: q.type,
              prompt: q.prompt,
              studentAnswer: studentAns,
              correctAnswer: q.correctAnswer,
              isCorrect: true,
              feedback: 'إجابة صحيحة',
            });
          } else {
            openQuestionsToGrade.push({
              questionId: q.id,
              prompt: q.prompt,
              expectedAnswer: q.correctAnswer,
              solutionSteps: q.solutionSteps,
              studentAnswer: studentAns,
            });
            gradedItems.push({
              questionId: q.id,
              index: q.index,
              type: q.type,
              prompt: q.prompt,
              studentAnswer: studentAns,
              correctAnswer: q.correctAnswer,
              isCorrect: false,
              feedback: studentAns ? '' : 'لم يتم إدخال إجابة',
            });
          }
        }
      }

      if (openQuestionsToGrade.length > 0) {
        const nonEmptyToGrade = openQuestionsToGrade.filter((x) => x.studentAnswer.length > 0);
        if (nonEmptyToGrade.length > 0) {
          const resp = await fetch('/api/grade-answers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items: nonEmptyToGrade }),
          });
          if (resp.ok) {
            const data = (await resp.json()) as {
              results: Array<{ questionId: string; isCorrect: boolean; feedback: string }>;
            };
            const map = new Map(data.results.map((r) => [r.questionId, r]));
            for (const item of gradedItems) {
              const aiRes = map.get(item.questionId);
              if (aiRes) {
                item.isCorrect = aiRes.isCorrect;
                item.feedback = aiRes.feedback;
              }
            }
          }
        }
      }

      const choiceCorrect = gradedItems.filter((a) => a.type === 'choice' && a.isCorrect).length;
      const completeCorrect = gradedItems.filter(
        (a) => a.type === 'complete' && a.isCorrect
      ).length;
      const answerCorrect = gradedItems.filter((a) => a.type === 'answer' && a.isCorrect).length;
      const totalScore = choiceCorrect + completeCorrect + answerCorrect;

      const saved = await submitStudentExam({
        examId: exam.id,
        studentName: studentName.trim(),
        score: totalScore,
        choiceCorrect,
        completeCorrect,
        answerCorrect,
        durationSeconds: elapsedSeconds,
        answers: gradedItems,
      });

      setSubmissionResult(saved);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : 'تعذر إرسال الإجابات، يرجى المحاولة مرة أخرى.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  // Screen 3: Student Instant Result Summary
  if (submissionResult && exam) {
    const passed = submissionResult.percentage >= 50;
    return (
      <section className="max-w-4xl mx-auto px-4 sm:px-6 py-10 space-y-8">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-10">
          <div className="flex flex-col sm:flex-row items-center gap-6 pb-8 border-b border-slate-200">
            <div className="w-24 h-24 rounded-xl overflow-hidden bg-blue-950 shrink-0 border border-slate-200">
              <img
                src="/src/assets/images/student_achievement_crest_1797161148106.jpg"
                alt="شعار التميز في الماث"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="flex-1 text-center sm:text-right">
              <p className="text-xs font-semibold text-slate-500 mb-1">
                {exam.gradeTitle} · {exam.lessonTitle}
              </p>
              <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 mb-2">
                تم تسليم امتحانك بنجاح يا {submissionResult.studentName}
              </h1>
              <p className="text-sm text-slate-600">
                تم إرسال نتيجتك وتفاصيل إجاباتك إلى المدرس فوراً.
              </p>
            </div>
            <div className="text-center bg-slate-50 border border-slate-200 rounded-xl px-6 py-4 shrink-0">
              <div className="font-math text-3xl font-bold text-blue-700 tabular-nums" dir="ltr">
                {submissionResult.score} / 30
              </div>
              <div className="text-xs font-semibold mt-1 flex items-center justify-center gap-1.5">
                {passed ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span className="text-emerald-700">
                      ناجح ({submissionResult.percentage}%)
                    </span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-4 h-4 text-amber-600" />
                    <span className="text-amber-700">
                      يحتاج مراجعة ({submissionResult.percentage}%)
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Breakdown Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-6 border-b border-slate-200 text-center">
            <div>
              <div className="text-xs text-slate-500 mb-1">الاختياري (Choice)</div>
              <div className="font-math text-lg font-bold text-slate-900 tabular-nums" dir="ltr">
                {submissionResult.choiceCorrect} /{' '}
                {exam.questions.filter((q) => q.type === 'choice').length}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 mb-1">التكملة (Complete)</div>
              <div className="font-math text-lg font-bold text-slate-900 tabular-nums" dir="ltr">
                {submissionResult.completeCorrect} /{' '}
                {exam.questions.filter((q) => q.type === 'complete').length}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 mb-1">المسائل (Answer)</div>
              <div className="font-math text-lg font-bold text-slate-900 tabular-nums" dir="ltr">
                {submissionResult.answerCorrect} /{' '}
                {exam.questions.filter((q) => q.type === 'answer').length}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 mb-1">الوقت المستغرق</div>
              <div className="font-math text-lg font-bold text-slate-900 tabular-nums" dir="ltr">
                {formatTimer(submissionResult.durationSeconds)}
              </div>
            </div>
          </div>

          {/* 30-Question Detailed Answer Key Review */}
          <div className="pt-6 space-y-4">
            <h2 className="text-lg font-bold text-slate-900">مراجعة الإجابات (30 سؤالاً)</h2>
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
              {submissionResult.answers.map((ans) => {
                const origQ = exam.questions.find((q) => q.id === ans.questionId);
                return (
                  <div key={ans.questionId} className="p-4 sm:p-5 bg-white">
                    <div className="flex items-start justify-between gap-4 mb-2">
                      <div className="text-xs text-slate-500 font-semibold">
                        سؤال {ans.index} · {ans.type === 'choice' ? 'اختياري' : ans.type === 'complete' ? 'تكملة' : 'Answer'}
                      </div>
                      <div className="flex items-center gap-1.5 text-xs font-semibold shrink-0">
                        {ans.isCorrect ? (
                          <>
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                            <span className="text-emerald-700">إجابة صحيحة</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="w-4 h-4 text-red-600" />
                            <span className="text-red-700">إجابة غير صحيحة</span>
                          </>
                        )}
                      </div>
                    </div>
                    <p
                      className="font-math text-sm sm:text-base text-slate-900 font-medium mb-3"
                      dir="ltr"
                    >
                      {ans.prompt}
                    </p>
                    <div className="grid sm:grid-cols-2 gap-3 text-sm">
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                        <span className="text-xs text-slate-500 block mb-1">إجابتك:</span>
                        <span className="font-math font-semibold text-slate-900" dir="ltr">
                          {ans.studentAnswer || '— بدون إجابة —'}
                        </span>
                      </div>
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                        <span className="text-xs text-slate-500 block mb-1">الإجابة الصحيحة:</span>
                        <span className="font-math font-semibold text-emerald-700" dir="ltr">
                          {ans.correctAnswer}
                        </span>
                      </div>
                    </div>
                    {origQ?.solutionSteps && (
                      <div className="mt-2.5 text-xs text-slate-600 bg-slate-50 px-3 py-2 rounded-lg" dir="ltr">
                        <span className="font-semibold text-slate-700">Steps: </span>
                        {origQ.solutionSteps}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="pt-8 flex justify-end">
            <button
              type="button"
              onClick={onExitToHome}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-slate-900 text-white text-sm font-semibold rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <span>العودة للصفحة الرئيسية</span>
              <ArrowLeft className="w-4 h-4" />
            </button>
          </div>
        </div>
      </section>
    );
  }

  // Screen 1: Student Join Form (Room Code + Student Name)
  if (!hasStarted || !exam) {
    return (
      <section className="max-w-xl mx-auto px-4 sm:px-6 py-12">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8">
          <div className="mb-6">
            <p className="text-xs font-semibold text-blue-600 mb-1">بوابة الطالب · Kids Center Math</p>
            <h1 className="text-2xl font-bold text-slate-900 mb-2">
              {exam ? exam.title : 'الدخول إلى امتحان الماث'}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {exam
                ? `${exam.gradeTitle} · ${exam.lessonTitle} · 30 سؤالاً`
                : 'أدخل كود الامتحان الذي أرسله لك المدرس واكتب اسمك للبدء فوراً.'}
            </p>
          </div>

          {loadingExam ? (
            <div className="py-10 text-center text-sm text-slate-600">
              جاري تحميل أسئلة الامتحان...
            </div>
          ) : (
            <form onSubmit={handleJoinExam} className="space-y-5">
              {!exam && (
                <div>
                  <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                    كود الامتحان
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={roomCode}
                      onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                      placeholder="مثال: KCM4829"
                      dir="ltr"
                      className="w-full font-math text-base uppercase tracking-wider pr-10 pl-4 py-3 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                  اسم الطالب بالكامل
                </label>
                <div className="relative">
                  <UserCheck className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={studentName}
                    onChange={(e) => setStudentName(e.target.value)}
                    placeholder="اكتب اسمك هنا (مثال: يوسف أحمد محمود)"
                    className="w-full text-sm pr-10 pl-4 py-3 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                    required
                  />
                </div>
              </div>

              {lookupError && (
                <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
                  {lookupError}
                </div>
              )}

              <div className="flex items-center justify-between gap-4 pt-2">
                <button
                  type="button"
                  onClick={onExitToHome}
                  className="px-4 py-2.5 text-sm font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  رجوع
                </button>
                <button
                  type="submit"
                  className="px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  ابدأ الامتحان (30 سؤالاً)
                </button>
              </div>
            </form>
          )}
        </div>
      </section>
    );
  }

  // Screen 2: Active 30-Question Student Exam Interface
  return (
    <section className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      {/* Exam Header Summary */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-slate-500 mb-1">
            {exam.gradeTitle} · {exam.lessonTitle} · الطالب: {studentName}
          </p>
          <h1 className="text-xl font-bold text-slate-900">{exam.title}</h1>
        </div>
        <div className="flex items-center gap-6 shrink-0">
          <div className="text-center">
            <span className="text-xs text-slate-500 block">تم حل</span>
            <span className="font-math text-base font-bold text-blue-700 tabular-nums" dir="ltr">
              {answeredCount} / 30
            </span>
          </div>
          <div className="text-center">
            <span className="text-xs text-slate-500 block">الوقت</span>
            <span
              className="font-math text-base font-bold text-slate-800 inline-flex items-center gap-1 tabular-nums"
              dir="ltr"
            >
              <Clock className="w-3.5 h-3.5 text-slate-500" />
              {formatTimer(elapsedSeconds)}
            </span>
          </div>
        </div>
      </div>

      {/* Section Filter Tabs & Math Symbol Helper */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveFilter('all')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeFilter === 'all'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            كل الأسئلة (30)
          </button>
          <button
            type="button"
            onClick={() => setActiveFilter('choice')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeFilter === 'choice'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            اختياري ({exam.questions.filter((q) => q.type === 'choice').length})
          </button>
          <button
            type="button"
            onClick={() => setActiveFilter('complete')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeFilter === 'complete'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            تكملة ({exam.questions.filter((q) => q.type === 'complete').length})
          </button>
          <button
            type="button"
            onClick={() => setActiveFilter('answer')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeFilter === 'answer'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Answer ({exam.questions.filter((q) => q.type === 'answer').length})
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap" dir="ltr">
          <span className="text-xs text-slate-500 mr-1">Math Symbols:</span>
          {MATH_SYMBOLS.map((sym) => (
            <button
              key={sym}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                handleInsertSymbol(sym);
              }}
              className="w-8 h-8 rounded border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 font-math text-sm text-slate-800 transition-colors cursor-pointer"
              title={`إدراج رمز ${sym}`}
            >
              {sym}
            </button>
          ))}
        </div>
      </div>

      {/* Questions List */}
      <div className="space-y-4">
        {filteredQuestions.map((q: ExamQuestion) => {
          const currentVal = answersMap[q.id] || '';
          const isAnswered = currentVal.trim().length > 0;
          return (
            <div
              key={q.id}
              className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 transition-colors"
            >
              <div className="flex items-center justify-between gap-4 mb-3">
                <div className="text-xs font-semibold text-slate-500">
                  سؤال {q.index} من 30 · {getSectionTitle(q.type)}
                </div>
                <div className="text-xs font-semibold text-slate-500">
                  {isAnswered ? (
                    <span className="text-emerald-700 inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      تمت الإجابة
                    </span>
                  ) : (
                    <span>في انتظار الحل</span>
                  )}
                </div>
              </div>

              <p
                className="font-math text-base sm:text-lg font-medium text-slate-900 mb-4 leading-relaxed"
                dir="ltr"
              >
                {q.prompt}
              </p>

              {q.type === 'choice' && q.options && (
                <div className="grid sm:grid-cols-2 gap-3" dir="ltr">
                  {q.options.map((opt, idx) => {
                    const selected = currentVal === opt;
                    const letters = ['A', 'B', 'C', 'D'];
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() =>
                          setAnswersMap((prev) => ({
                            ...prev,
                            [q.id]: opt,
                          }))
                        }
                        className={`text-left px-4 py-3 rounded-lg border text-sm font-math transition-colors flex items-center gap-3 cursor-pointer ${
                          selected
                            ? 'bg-blue-600 text-white border-blue-600 font-semibold'
                            : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        <span
                          className={`w-6 h-6 rounded flex items-center justify-center text-xs font-bold shrink-0 ${
                            selected
                              ? 'bg-white/20 text-white'
                              : 'bg-white border border-slate-300 text-slate-700'
                          }`}
                        >
                          {letters[idx] || idx + 1}
                        </span>
                        <span className="break-words">{opt}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {q.type === 'complete' && (
                <div dir="ltr">
                  <input
                    type="text"
                    value={currentVal}
                    onFocus={() => setFocusedQuestionId(q.id)}
                    onChange={(e) =>
                      setAnswersMap((prev) => ({
                        ...prev,
                        [q.id]: e.target.value,
                      }))
                    }
                    placeholder="Type your final answer here..."
                    className="w-full sm:max-w-md font-math text-base px-4 py-3 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  />
                </div>
              )}

              {q.type === 'answer' && (
                <div dir="ltr">
                  <textarea
                    rows={3}
                    value={currentVal}
                    onFocus={() => setFocusedQuestionId(q.id)}
                    onChange={(e) =>
                      setAnswersMap((prev) => ({
                        ...prev,
                        [q.id]: e.target.value,
                      }))
                    }
                    placeholder="Write your solution steps and final answer here..."
                    className="w-full font-math text-sm sm:text-base px-4 py-3 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Submit Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="text-sm text-slate-600">
          أجبت على <span className="font-bold text-slate-900 tabular-nums">{answeredCount}</span> من
          أصل <span className="font-bold text-slate-900">30</span> سؤالاً.
          {submitError && (
            <span className="block text-red-600 font-semibold mt-1">{submitError}</span>
          )}
        </div>
        <button
          type="button"
          disabled={submitting}
          onClick={handleSubmitExam}
          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-7 py-3 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
        >
          <Send className="w-4 h-4" />
          <span>{submitting ? 'جاري تصحيح وإرسال الامتحان...' : 'تسليم الامتحان وعرض النتيجة'}</span>
        </button>
      </div>
    </section>
  );
}
