import { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Check,
  CheckCircle2,
  Copy,
  Eye,
  LogIn,
  Share2,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  deleteTeacherExam,
  subscribeExamSubmissions,
  subscribeTeacherExams,
  teacherToggleAnswerGrade,
  toggleExamActiveStatus,
} from '../services/examService';
import type { ExamRecord, SubmissionRecord } from '../types/math';

interface TeacherResultsProps {
  teacherUser: User | null;
  authReady: boolean;
  initialSelectedExamId?: string | null;
  onSignIn: () => void;
  onCreateNewExam: () => void;
  onOpenStudentPreview: (roomCode: string) => void;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function TeacherResults({
  teacherUser,
  authReady,
  initialSelectedExamId,
  onSignIn,
  onCreateNewExam,
  onOpenStudentPreview,
}: TeacherResultsProps) {
  const [exams, setExams] = useState<ExamRecord[]>([]);
  const [loadingExams, setLoadingExams] = useState(false);
  const [selectedExamId, setSelectedExamId] = useState<string | null>(
    initialSelectedExamId || null
  );
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [reviewSubmission, setReviewSubmission] = useState<SubmissionRecord | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  useEffect(() => {
    if (initialSelectedExamId) {
      setSelectedExamId(initialSelectedExamId);
    }
  }, [initialSelectedExamId]);

  const teacherUid = teacherUser?.uid;

  useEffect(() => {
    if (!authReady || !teacherUid) {
      setExams([]);
      return;
    }
    setLoadingExams(true);
    const unsub = subscribeTeacherExams(
      teacherUid,
      (list) => {
        setExams(list);
        setLoadingExams(false);
        if (list.length > 0 && !selectedExamId) {
          setSelectedExamId(list[0].id);
        } else if (
          selectedExamId &&
          list.length > 0 &&
          !list.some((e) => e.id === selectedExamId)
        ) {
          setSelectedExamId(list[0].id);
        }
      },
      () => {
        setLoadingExams(false);
      }
    );
    return () => unsub();
  }, [authReady, teacherUid]);

  useEffect(() => {
    if (!authReady || !teacherUid || !selectedExamId) {
      setSubmissions([]);
      return;
    }
    const unsub = subscribeExamSubmissions(selectedExamId, (list) => {
      setSubmissions(list);
      setReviewSubmission((prev) =>
        prev ? list.find((item) => item.id === prev.id) || null : null
      );
    });
    return () => unsub();
  }, [authReady, teacherUid, selectedExamId]);

  const selectedExam = useMemo(
    () => exams.find((e) => e.id === selectedExamId) || null,
    [exams, selectedExamId]
  );

  const stats = useMemo(() => {
    if (submissions.length === 0) {
      return { total: 0, avg: '0.0', max: 0, passRate: 0 };
    }
    const sum = submissions.reduce((acc, s) => acc + s.score, 0);
    const max = Math.max(...submissions.map((s) => s.score));
    const passed = submissions.filter((s) => s.percentage >= 50).length;
    return {
      total: submissions.length,
      avg: (sum / submissions.length).toFixed(1),
      max,
      passRate: Math.round((passed / submissions.length) * 100),
    };
  }, [submissions]);

  const handleCopyShareLink = async (roomCode: string) => {
    const shareUrl = `${window.location.origin}/?code=${roomCode}`;
    await navigator.clipboard.writeText(shareUrl);
    setCopiedCode(roomCode);
    window.setTimeout(() => setCopiedCode(null), 2000);
  };

  const handleToggleActive = async (exam: ExamRecord) => {
    setBusyAction(exam.id);
    try {
      await toggleExamActiveStatus(exam.id, exam.roomCode, !exam.isActive);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteExam = async (exam: ExamRecord) => {
    setBusyAction(exam.id);
    try {
      await deleteTeacherExam(exam.id, exam.roomCode);
      if (selectedExamId === exam.id) {
        setSelectedExamId(null);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleQuestionGrade = async (questionId: string, nextCorrect: boolean) => {
    if (!selectedExam || !reviewSubmission) return;
    await teacherToggleAnswerGrade(
      selectedExam.id,
      reviewSubmission,
      questionId,
      nextCorrect
    );
  };

  if (!authReady) {
    return (
      <section className="max-w-5xl mx-auto px-4 sm:px-6 py-16 text-center text-sm text-slate-600">
        جاري التحقق من الحساب...
      </section>
    );
  }

  if (!teacherUser) {
    return (
      <section className="max-w-xl mx-auto px-4 sm:px-6 py-16">
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <h1 className="text-2xl font-bold text-slate-900 mb-3">
            لوحة نتائج الطلاب للمدرس
          </h1>
          <p className="text-sm text-slate-600 mb-6 leading-relaxed">
            سجّل الدخول بحساب Google لمشاهدة الامتحانات التي قمت بإرسالها ومتابعة درجات الطلاب وإجاباتهم مباشرة.
          </p>
          <button
            type="button"
            onClick={onSignIn}
            className="inline-flex items-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            <span>تسجيل دخول المعلم بحساب Google</span>
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">نتائج الطلاب والامتحانات المرسلة</h1>
          <p className="text-sm text-slate-600 mt-1">
            تصل نتائج الطلاب هنا تلقائياً فور تسليم أي طالب للامتحان.
          </p>
        </div>
        <button
          type="button"
          onClick={onCreateNewExam}
          className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          إنشاء امتحان جديد
        </button>
      </div>

      {loadingExams ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-600">
          جاري تحميل الامتحانات...
        </div>
      ) : exams.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center">
          <h2 className="text-lg font-bold text-slate-900 mb-2">لا توجد امتحانات منشورة حتى الآن</h2>
          <p className="text-sm text-slate-600 mb-6">
            اختر الصف الدراسي والدرس، ثم أنشئ امتحان الـ 30 سؤالاً وأرسله للطلاب لتظهر نتائجهم هنا.
          </p>
          <button
            type="button"
            onClick={onCreateNewExam}
            className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
          >
            اختيار الصف والدرس
          </button>
        </div>
      ) : (
        <div className="grid lg:grid-cols-12 gap-6 items-start">
          {/* Exams Sidebar */}
          <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 text-sm font-bold text-slate-900">
              الامتحانات المرسلة ({exams.length})
            </div>
            <div className="divide-y divide-slate-200 max-h-[600px] overflow-y-auto">
              {exams.map((ex) => {
                const active = ex.id === selectedExamId;
                return (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => setSelectedExamId(ex.id)}
                    className={`w-full text-right p-4 transition-colors cursor-pointer ${
                      active ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="font-math text-xs font-bold text-blue-700" dir="ltr">
                        {ex.roomCode}
                      </span>
                      <span
                        className={`text-xs font-semibold ${
                          ex.isActive ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {ex.isActive ? 'نشط · يستقبل إجابات' : 'مغلق'}
                      </span>
                    </div>
                    <div className="text-sm font-bold text-slate-900 truncate">{ex.title}</div>
                    <div className="text-xs text-slate-500 mt-1 truncate">
                      {ex.gradeTitle} · {ex.lessonTitle}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Selected Exam Results Panel */}
          <div className="lg:col-span-8 space-y-6">
            {selectedExam && (
              <>
                <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
                  <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 pb-5 border-b border-slate-200">
                    <div>
                      <div className="text-xs font-semibold text-slate-500 mb-1">
                        {selectedExam.gradeTitle} · {selectedExam.unitTitle}
                      </div>
                      <h2 className="text-xl font-bold text-slate-900">{selectedExam.title}</h2>
                      <div className="mt-2 text-xs text-slate-600 flex flex-wrap items-center gap-2">
                        <span>كود الدخول:</span>
                        <span className="font-math font-bold text-slate-900" dir="ltr">
                          {selectedExam.roomCode}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>30 سؤالاً</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopyShareLink(selectedExam.roomCode)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg transition-colors cursor-pointer"
                      >
                        {copiedCode === selectedExam.roomCode ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            <span>تم نسخ الرابط</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>نسخ رابط الطلاب</span>
                          </>
                        )}
                      </button>

                      <a
                        href={`https://wa.me/?text=${encodeURIComponent(
                          `امتحان ماث (${selectedExam.gradeTitle} - ${selectedExam.lessonTitle})\nكود الامتحان: ${selectedExam.roomCode}\nرابط الدخول: ${window.location.origin}/?code=${selectedExam.roomCode}`
                        )}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg transition-colors"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>إرسال واتساب</span>
                      </a>

                      <button
                        type="button"
                        onClick={() => onOpenStudentPreview(selectedExam.roomCode)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg transition-colors cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>دخول كطالب</span>
                      </button>

                      <button
                        type="button"
                        disabled={busyAction === selectedExam.id}
                        onClick={() => handleToggleActive(selectedExam)}
                        className="px-3 py-2 text-xs font-semibold border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg transition-colors cursor-pointer"
                      >
                        {selectedExam.isActive ? 'إغلاق الاستقبال' : 'إعادة تفعيل'}
                      </button>

                      <button
                        type="button"
                        disabled={busyAction === selectedExam.id}
                        onClick={() => handleDeleteExam(selectedExam)}
                        className="p-2 text-slate-500 hover:text-red-600 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
                        title="حذف الامتحان"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* KPI Row */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                      <div className="text-xs text-slate-500 mb-1">عدد الطلاب</div>
                      <div className="font-math text-xl font-bold text-slate-900 tabular-nums">
                        {stats.total}
                      </div>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                      <div className="text-xs text-slate-500 mb-1">متوسط الدرجات</div>
                      <div className="font-math text-xl font-bold text-blue-700 tabular-nums" dir="ltr">
                        {stats.avg} / 30
                      </div>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                      <div className="text-xs text-slate-500 mb-1">أعلى درجة</div>
                      <div className="font-math text-xl font-bold text-slate-900 tabular-nums" dir="ltr">
                        {stats.max} / 30
                      </div>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                      <div className="text-xs text-slate-500 mb-1">نسبة النجاح</div>
                      <div className="font-math text-xl font-bold text-emerald-700 tabular-nums" dir="ltr">
                        {stats.passRate}%
                      </div>
                    </div>
                  </div>
                </div>

                {/* Submissions Table */}
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                    <h3 className="text-base font-bold text-slate-900">
                      قائمة درجات الطلاب ({submissions.length})
                    </h3>
                  </div>

                  {submissions.length === 0 ? (
                    <div className="p-10 text-center text-sm text-slate-600">
                      لم يقم أي طالب بتسليم الامتحان بعد. انسخ رابط الامتحان أو الكود{' '}
                      <span className="font-math font-bold text-slate-900" dir="ltr">
                        {selectedExam.roomCode}
                      </span>{' '}
                      وأرسله للطلاب لتظهر درجاتهم هنا مباشرة.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-right text-sm">
                        <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="py-3 px-4 font-semibold">اسم الطالب</th>
                            <th className="py-3 px-4 font-semibold">الدرجة</th>
                            <th className="py-3 px-4 font-semibold">النسبة</th>
                            <th className="py-3 px-4 font-semibold">اختياري</th>
                            <th className="py-3 px-4 font-semibold">تكملة</th>
                            <th className="py-3 px-4 font-semibold">Answer</th>
                            <th className="py-3 px-4 font-semibold">الوقت</th>
                            <th className="py-3 px-4 font-semibold">التفاصيل</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {submissions.map((sub) => (
                            <tr key={sub.id} className="hover:bg-slate-50/70">
                              <td className="py-3.5 px-4 font-semibold text-slate-900">
                                {sub.studentName}
                              </td>
                              <td className="py-3.5 px-4 font-math font-bold text-blue-700 tabular-nums" dir="ltr">
                                {sub.score} / 30
                              </td>
                              <td className="py-3.5 px-4 font-math tabular-nums" dir="ltr">
                                <span
                                  className={`font-semibold ${
                                    sub.percentage >= 50 ? 'text-emerald-700' : 'text-red-700'
                                  }`}
                                >
                                  {sub.percentage}%
                                </span>
                              </td>
                              <td className="py-3.5 px-4 font-math text-slate-700 tabular-nums">
                                {sub.choiceCorrect}
                              </td>
                              <td className="py-3.5 px-4 font-math text-slate-700 tabular-nums">
                                {sub.completeCorrect}
                              </td>
                              <td className="py-3.5 px-4 font-math text-slate-700 tabular-nums">
                                {sub.answerCorrect}
                              </td>
                              <td className="py-3.5 px-4 font-math text-slate-600 tabular-nums" dir="ltr">
                                {formatDuration(sub.durationSeconds)}
                              </td>
                              <td className="py-3.5 px-4">
                                <button
                                  type="button"
                                  onClick={() => setReviewSubmission(sub)}
                                  className="text-xs font-semibold text-blue-600 hover:underline cursor-pointer whitespace-nowrap"
                                >
                                  مراجعة الإجابات
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Teacher Detailed Answer Review Modal */}
      {reviewSubmission && selectedExam && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-3xl w-full max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  ورقة إجابة الطالب: {reviewSubmission.studentName}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  الدرجة الكلية: {reviewSubmission.score} / 30 ({reviewSubmission.percentage}%) · يمكن للمدرس تعديل تقييم أي سؤال
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewSubmission(null)}
                className="p-2 text-slate-500 hover:text-slate-800 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto divide-y divide-slate-200 space-y-4">
              {reviewSubmission.answers.map((ans) => (
                <div key={ans.questionId} className="pt-4 first:pt-0">
                  <div className="flex items-center justify-between gap-4 mb-2">
                    <span className="text-xs font-semibold text-slate-500">
                      سؤال {ans.index} ·{' '}
                      {ans.type === 'choice'
                        ? 'اختياري'
                        : ans.type === 'complete'
                        ? 'تكملة'
                        : 'Answer'}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleQuestionGrade(ans.questionId, !ans.isCorrect)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                          ans.isCorrect
                            ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            : 'bg-red-50 text-red-700 hover:bg-red-100'
                        }`}
                      >
                        {ans.isCorrect ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>صحيح (اضغط لتعديل)</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="w-3.5 h-3.5" />
                            <span>خطأ (اضغط للاعتماد)</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                  <p className="font-math text-sm font-medium text-slate-900 mb-2" dir="ltr">
                    {ans.prompt}
                  </p>
                  <div className="grid sm:grid-cols-2 gap-3 text-xs">
                    <div className="bg-slate-50 p-2.5 rounded border border-slate-200">
                      <span className="text-slate-500 block mb-0.5">إجابة الطالب:</span>
                      <span className="font-math font-semibold text-slate-900" dir="ltr">
                        {ans.studentAnswer || '— لم يجب —'}
                      </span>
                    </div>
                    <div className="bg-slate-50 p-2.5 rounded border border-slate-200">
                      <span className="text-slate-500 block mb-0.5">نموذج الإجابة:</span>
                      <span className="font-math font-semibold text-emerald-700" dir="ltr">
                        {ans.correctAnswer}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
