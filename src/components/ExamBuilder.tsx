import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Edit3,
  Eye,
  RefreshCw,
  Send,
  Share2,
} from 'lucide-react';
import type {
  ApprovedLessonRecord,
  ExamQuestion,
  GradeMeta,
  QuestionType,
} from '../types/math';

interface ExamBuilderProps {
  grade: GradeMeta | null;
  unitTitle: string;
  lesson: ApprovedLessonRecord | null;
  questions: ExamQuestion[];
  examTitle: string;
  onChangeExamTitle: (val: string) => void;
  onUpdateQuestion: (updated: ExamQuestion) => void;
  onRegenerate: () => void;
  isGenerating: boolean;
  onPublish: () => Promise<{ examId: string; roomCode: string } | null>;
  isPublishing: boolean;
  publishedInfo: { examId: string; roomCode: string } | null;
  publishError: string;
  onBackToCurriculum: () => void;
  onGoToResults: (examId: string) => void;
  onOpenStudentPreview: (roomCode: string) => void;
}

export function ExamBuilder({
  grade,
  unitTitle,
  lesson,
  questions,
  examTitle,
  onChangeExamTitle,
  onUpdateQuestion,
  onRegenerate,
  isGenerating,
  onPublish,
  isPublishing,
  publishedInfo,
  publishError,
  onBackToCurriculum,
  onGoToResults,
  onOpenStudentPreview,
}: ExamBuilderProps) {
  const [filterType, setFilterType] = useState<'all' | QuestionType>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [copiedType, setCopiedType] = useState<'link' | 'code' | null>(null);

  const filteredQuestions = useMemo(() => {
    if (filterType === 'all') return questions;
    return questions.filter((q) => q.type === filterType);
  }, [questions, filterType]);

  const counts = useMemo(() => {
    const totalMarks = questions.reduce((acc, q) => acc + (Number(q.marks) || 1), 0);
    return {
      choice: questions.filter((q) => q.type === 'choice').length,
      complete: questions.filter((q) => q.type === 'complete').length,
      answer: questions.filter((q) => q.type === 'answer').length,
      totalMarks,
    };
  }, [questions]);

  const handleCopy = async (kind: 'link' | 'code', text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedType(kind);
    window.setTimeout(() => setCopiedType(null), 2000);
  };

  if (!grade || !lesson || questions.length === 0) {
    return (
      <section className="max-w-3xl mx-auto px-4 sm:px-6 py-16">
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <h1 className="text-xl font-bold text-slate-900 mb-2">لم يتم تجهيز امتحان بعد</h1>
          <p className="text-sm text-slate-600 mb-6">
            اختر الصف الدراسي أولاً ثم اختر الدرس المعتمد لتوليد امتحان من 30 سؤالاً تلقائياً.
          </p>
          <button
            type="button"
            onClick={onBackToCurriculum}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <ArrowRight className="w-4 h-4" />
            <span>الانتقال لاختيار الصف والدرس</span>
          </button>
        </div>
      </section>
    );
  }

  const shareUrl = publishedInfo
    ? `${window.location.origin}/?code=${publishedInfo.roomCode}`
    : '';

  return (
    <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      {/* Published Share Banner */}
      {publishedInfo && (
        <div className="bg-white border border-emerald-300 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold text-emerald-700 mb-1">
                تم نشر الامتحان بنجاح وهو متاح الآن للطلاب
              </p>
              <h2 className="text-2xl font-bold text-slate-900">
                أرسل الكود أو الرابط للطلاب لبدء الحل فوراً
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onOpenStudentPreview(publishedInfo.roomCode)}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                <Eye className="w-4 h-4" />
                <span>تجربة الامتحان كطالب</span>
              </button>
              <button
                type="button"
                onClick={() => onGoToResults(publishedInfo.examId)}
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                متابعة نتائج الطلاب مباشرة
              </button>
            </div>
          </div>

          <div className="grid md:grid-cols-3 gap-4 pt-2">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-3">
              <div>
                <span className="text-xs text-slate-500 block mb-1">كود الامتحان للطلاب</span>
                <span className="font-math text-2xl font-bold text-blue-700 tracking-wider" dir="ltr">
                  {publishedInfo.roomCode}
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleCopy('code', publishedInfo.roomCode)}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg text-xs font-semibold text-slate-700 cursor-pointer"
              >
                {copiedType === 'code' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>نُسخ</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>نسخ الكود</span>
                  </>
                )}
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="text-xs text-slate-500 block mb-1">رابط الدخول المباشر</span>
                <span className="font-math text-xs text-slate-800 block truncate" dir="ltr">
                  {shareUrl}
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleCopy('link', shareUrl)}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg text-xs font-semibold text-slate-700 shrink-0 cursor-pointer"
              >
                {copiedType === 'link' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>نُسخ</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>نسخ الرابط</span>
                  </>
                )}
              </button>
            </div>

            <a
              href={`https://wa.me/?text=${encodeURIComponent(
                `امتحان ${examTitle} (${grade.titleAr})\nافتح الرابط التالي واكتب اسمك للبدء:\n${shareUrl}\nأو ادخل بكود الامتحان: ${publishedInfo.roomCode}`
              )}`}
              target="_blank"
              rel="noreferrer"
              className="bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl p-4 flex items-center justify-center gap-2 text-sm font-semibold transition-colors"
            >
              <Share2 className="w-4 h-4" />
              <span>إرسال الامتحان على واتساب</span>
            </a>
          </div>
        </div>
      )}

      {/* Header & Actions */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex-1">
            <div className="text-xs text-slate-500 mb-1.5 flex flex-wrap items-center gap-2">
              <span>{grade.titleAr}</span>
              <span aria-hidden="true">·</span>
              <span>الترم {lesson.term === 1 ? 'الأول' : 'الثاني'}</span>
              <span aria-hidden="true">·</span>
              <span>{lesson.academicYear}</span>
              <span aria-hidden="true">·</span>
              <span>{unitTitle}</span>
              <span aria-hidden="true">·</span>
              <span dir="ltr">{lesson.title}</span>
            </div>
            <input
              type="text"
              value={examTitle}
              onChange={(e) => onChangeExamTitle(e.target.value)}
              className="w-full text-xl sm:text-2xl font-bold text-slate-900 bg-transparent border-b border-transparent hover:border-slate-300 focus:border-blue-600 focus:outline-none py-1"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onBackToCurriculum}
              className="px-4 py-2.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
            >
              تغيير الدرس
            </button>
            <button
              type="button"
              disabled={isGenerating || isPublishing}
              onClick={onRegenerate}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-slate-700 border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isGenerating ? 'animate-spin' : ''}`} />
              <span>{isGenerating ? 'جاري التوليد...' : 'توليد أسئلة جديدة'}</span>
            </button>
            {!publishedInfo && (
              <button
                type="button"
                disabled={isPublishing || isGenerating}
                onClick={onPublish}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer"
              >
                <Send className="w-4 h-4" />
                <span>{isPublishing ? 'جاري إرسال الامتحان...' : 'إرسال الامتحان للطلاب'}</span>
              </button>
            )}
          </div>
        </div>

        {publishError && (
          <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
            {publishError}
          </div>
        )}

        {/* Section Filter */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-3 border-t border-slate-100">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
            <button
              type="button"
              onClick={() => setFilterType('all')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterType === 'all'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              الكل ({questions.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterType('choice')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterType === 'choice'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              اختياري ({counts.choice})
            </button>
            <button
              type="button"
              onClick={() => setFilterType('complete')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterType === 'complete'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              تكملة ({counts.complete})
            </button>
            <button
              type="button"
              onClick={() => setFilterType('answer')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterType === 'answer'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Answer ({counts.answer})
            </button>
          </div>
          <div className="text-xs text-slate-500">
            إجمالي الدرجات: <strong className="text-slate-800">{counts.totalMarks}</strong> · يمكنك تعديل أي سؤال أو نموذج التصحيح قبل الإرسال.
          </div>
        </div>
      </div>

      {/* 30 Questions Preview List */}
      <div className="space-y-4">
        {filteredQuestions.map((q) => {
          const isEditing = editingId === q.id;
          const marks = typeof q.marks === 'number' && q.marks > 0 ? q.marks : 1;
          return (
            <div key={q.id} className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
              <div className="flex items-center justify-between gap-4 mb-3">
                <div className="text-xs font-semibold text-slate-500 flex items-center gap-2">
                  <span>
                    سؤال {q.index} من 30 ·{' '}
                    {q.type === 'choice'
                      ? 'Choice (اختياري)'
                      : q.type === 'complete'
                      ? 'Complete (تكملة)'
                      : 'Answer (مسألة / مقالي)'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="text-slate-700">{marks} درجة</span>
                </div>
                {!publishedInfo && (
                  <button
                    type="button"
                    onClick={() => setEditingId(isEditing ? null : q.id)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>{isEditing ? 'حفظ التعديل' : 'تعديل'}</span>
                  </button>
                )}
              </div>

              {isEditing ? (
                <div className="space-y-3" dir="ltr">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Question Prompt
                    </label>
                    <textarea
                      rows={2}
                      value={q.prompt}
                      onChange={(e) =>
                        onUpdateQuestion({ ...q, prompt: e.target.value })
                      }
                      className="w-full font-math text-sm p-2.5 border border-slate-300 rounded-lg"
                    />
                  </div>
                  {q.type === 'choice' && q.options && (
                    <div className="grid sm:grid-cols-2 gap-2">
                      {q.options.map((opt, idx) => (
                        <input
                          key={idx}
                          type="text"
                          value={opt}
                          onChange={(e) => {
                            const nextOpts = [...(q.options || [])];
                            const oldVal = nextOpts[idx];
                            nextOpts[idx] = e.target.value;
                            onUpdateQuestion({
                              ...q,
                              options: nextOpts,
                              correctAnswer:
                                q.correctAnswer === oldVal ? e.target.value : q.correctAnswer,
                            });
                          }}
                          className="font-math text-sm p-2 border border-slate-300 rounded-lg"
                        />
                      ))}
                    </div>
                  )}
                  <div className="grid sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Correct Answer
                      </label>
                      <input
                        type="text"
                        value={q.correctAnswer}
                        onChange={(e) =>
                          onUpdateQuestion({ ...q, correctAnswer: e.target.value })
                        }
                        className="w-full font-math text-sm p-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Marks
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={marks}
                        onChange={(e) =>
                          onUpdateQuestion({
                            ...q,
                            marks: Math.max(1, Math.min(10, Number(e.target.value) || 1)),
                          })
                        }
                        className="w-full font-math text-sm p-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Marking Scheme
                    </label>
                    <input
                      type="text"
                      value={q.markingScheme || ''}
                      onChange={(e) =>
                        onUpdateQuestion({ ...q, markingScheme: e.target.value })
                      }
                      className="w-full font-math text-sm p-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Solution Steps
                    </label>
                    <input
                      type="text"
                      value={q.solutionSteps || ''}
                      onChange={(e) =>
                        onUpdateQuestion({ ...q, solutionSteps: e.target.value })
                      }
                      className="w-full font-math text-sm p-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
              ) : (
                <>
                  <p className="font-math text-base text-slate-900 font-medium mb-3" dir="ltr">
                    {q.prompt}
                  </p>

                  {q.type === 'choice' && q.options && (
                    <div className="grid sm:grid-cols-2 gap-2.5 mb-3" dir="ltr">
                      {q.options.map((opt, idx) => {
                        const isCorrect = opt === q.correctAnswer;
                        const letters = ['A', 'B', 'C', 'D'];
                        return (
                          <div
                            key={idx}
                            className={`px-3.5 py-2.5 rounded-lg border text-sm font-math flex items-center gap-2.5 ${
                              isCorrect
                                ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-semibold'
                                : 'bg-slate-50 border-slate-200 text-slate-700'
                            }`}
                          >
                            <span className="text-xs font-bold text-slate-500">
                              {letters[idx]})
                            </span>
                            <span>{opt}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="text-xs text-slate-600 space-y-1 pt-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <span>
                        الإجابة الصحيحة:{' '}
                        <strong className="font-math text-emerald-700" dir="ltr">
                          {q.correctAnswer}
                        </strong>
                      </span>
                      {q.solutionSteps && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-math text-slate-500" dir="ltr">
                            {q.solutionSteps}
                          </span>
                        </>
                      )}
                    </div>
                    {q.markingScheme && (
                      <div className="text-slate-500 font-math" dir="ltr">
                        Marking Scheme: {q.markingScheme}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
