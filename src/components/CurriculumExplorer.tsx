import { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  KeyRound,
  Layers,
  Loader2,
  LogIn,
  Sparkles,
} from 'lucide-react';
import { GRADES_CATALOG } from '../data/curriculum';
import type { ApprovedLessonRecord, GradeMeta } from '../types/math';

interface CurriculumExplorerProps {
  teacherUser: User | null;
  authReady: boolean;
  onSignIn: () => void;
  approvedLessons: ApprovedLessonRecord[];
  loadingCurriculum: boolean;
  selectedGradeId: string | null;
  onSelectGrade: (gradeId: string | null) => void;
  selectedLessonId: string | null;
  onSelectLesson: (grade: GradeMeta, lesson: ApprovedLessonRecord) => void;
  onGenerateExam: (grade: GradeMeta, lesson: ApprovedLessonRecord) => void;
  isGenerating: boolean;
  generateError: string;
  onJoinStudentCode: (code: string) => void;
}

interface UnitGroup {
  unitOrder: number;
  unitTitle: string;
  unitTitleAr: string;
  lessons: ApprovedLessonRecord[];
}

export function CurriculumExplorer({
  teacherUser,
  authReady,
  onSignIn,
  approvedLessons,
  loadingCurriculum,
  selectedGradeId,
  onSelectGrade,
  selectedLessonId,
  onSelectLesson,
  onGenerateExam,
  isGenerating,
  generateError,
  onJoinStudentCode,
}: CurriculumExplorerProps) {
  const [stageFilter, setStageFilter] = useState<'all' | 'primary' | 'preparatory'>('all');
  const [selectedTerm, setSelectedTerm] = useState<1 | 2>(1);
  const [selectedYear, setSelectedYear] = useState<string>('');
  const [quickCode, setQuickCode] = useState('');

  const filteredGrades = useMemo(() => {
    if (stageFilter === 'all') return GRADES_CATALOG;
    return GRADES_CATALOG.filter((g) => g.stage === stageFilter);
  }, [stageFilter]);

  const activeGrade = useMemo(
    () => GRADES_CATALOG.find((g) => g.id === selectedGradeId) || null,
    [selectedGradeId]
  );

  // Index approved lesson counts per grade & term
  const gradeStats = useMemo(() => {
    const map = new Map<string, { t1: number; t2: number; total: number }>();
    for (const g of GRADES_CATALOG) {
      map.set(g.id, { t1: 0, t2: 0, total: 0 });
    }
    for (const l of approvedLessons) {
      if (l.approvalStatus !== 'approved') continue;
      const entry = map.get(l.gradeId);
      if (!entry) continue;
      if (l.term === 1) entry.t1 += 1;
      else if (l.term === 2) entry.t2 += 1;
      entry.total += 1;
    }
    return map;
  }, [approvedLessons]);

  const readyGradesCount = useMemo(() => {
    let count = 0;
    for (const stats of gradeStats.values()) {
      if (stats.total > 0) count += 1;
    }
    return count;
  }, [gradeStats]);

  // Approved lessons for activeGrade + selectedTerm
  const lessonsForGradeAndTerm = useMemo(() => {
    if (!activeGrade) return [];
    return approvedLessons.filter(
      (l) =>
        l.approvalStatus === 'approved' &&
        l.gradeId === activeGrade.id &&
        l.term === selectedTerm
    );
  }, [approvedLessons, activeGrade, selectedTerm]);

  // Available academic years for the selected grade + term (sorted newest first)
  const availableYears = useMemo(() => {
    const years = Array.from(
      new Set(lessonsForGradeAndTerm.map((l) => l.academicYear).filter(Boolean))
    );
    years.sort((a, b) => b.localeCompare(a));
    return years;
  }, [lessonsForGradeAndTerm]);

  useEffect(() => {
    if (availableYears.length === 0) {
      setSelectedYear('');
    } else if (!availableYears.includes(selectedYear)) {
      setSelectedYear(availableYears[0]);
    }
  }, [availableYears, selectedYear]);

  // Lessons filtered by selectedYear (if applicable) and grouped by Unit
  const unitGroups = useMemo<UnitGroup[]>(() => {
    const targetLessons = selectedYear
      ? lessonsForGradeAndTerm.filter((l) => l.academicYear === selectedYear)
      : lessonsForGradeAndTerm;

    const groupsMap = new Map<string, UnitGroup>();
    for (const l of targetLessons) {
      const key = `${l.unitOrder}__${l.unitTitle}`;
      const existing = groupsMap.get(key);
      if (existing) {
        existing.lessons.push(l);
      } else {
        groupsMap.set(key, {
          unitOrder: l.unitOrder || 1,
          unitTitle: l.unitTitle || 'Unit',
          unitTitleAr: l.unitTitleAr || l.unitTitle || 'الوحدة',
          lessons: [l],
        });
      }
    }

    const groups = Array.from(groupsMap.values());
    groups.sort((a, b) => a.unitOrder - b.unitOrder);
    for (const g of groups) {
      g.lessons.sort((a, b) => a.lessonOrder - b.lessonOrder);
    }
    return groups;
  }, [lessonsForGradeAndTerm, selectedYear]);

  const selectedLesson = useMemo(() => {
    if (!activeGrade || !selectedLessonId) return null;
    for (const g of unitGroups) {
      const found = g.lessons.find((l) => l.id === selectedLessonId);
      if (found) return found;
    }
    return null;
  }, [activeGrade, selectedLessonId, unitGroups]);

  const handleQuickCodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (quickCode.trim().length >= 4) {
      onJoinStudentCode(quickCode.trim().toUpperCase());
    }
  };

  return (
    <div className="space-y-12 pb-16">
      {/* Hero Section */}
      {!activeGrade && (
        <section className="bg-white border-b border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14">
            <div className="grid lg:grid-cols-12 gap-8 items-stretch">
              <div className="lg:col-span-7 flex flex-col justify-center space-y-6">
                <div className="space-y-3">
                  <p className="text-xs font-semibold text-blue-600">
                    منصة المدرس والطلاب · المناهج المعتمدة لمادة الرياضيات
                  </p>
                  <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold text-slate-900 leading-tight [text-wrap:balance]">
                    اختر الصف والفصل الدراسي وأنشئ امتحان 30 سؤالاً من المنهج المعتمد
                  </h1>
                  <p className="text-base text-slate-600 max-w-2xl leading-relaxed">
                    من الصف الأول الابتدائي حتى الثاني الإعدادي دون الحاجة لرفع أي ملفات PDF من المعلمين. اختر الدرس المعتمد، أنشئ 30 سؤالاً أصيلاً (10 اختياري · 10 أكمل · 10 أجب)، أرسله للطلاب، وتابع النتائج لحظياً.
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-1">
                  <a
                    href="#grades-section"
                    className="inline-flex items-center justify-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>اختيار الصف الدراسي</span>
                    <ArrowLeft className="w-4 h-4" />
                  </a>

                  <form onSubmit={handleQuickCodeSubmit} className="flex items-center gap-2">
                    <div className="relative flex-1 sm:w-44">
                      <KeyRound className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={quickCode}
                        onChange={(e) => setQuickCode(e.target.value.toUpperCase())}
                        placeholder="كود الطالب"
                        dir="ltr"
                        className="w-full font-math text-sm uppercase pr-9 pl-3 py-3 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <button
                      type="submit"
                      className="px-4 py-3 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      دخول طالب
                    </button>
                  </form>
                </div>
              </div>

              <div className="lg:col-span-5">
                <div className="h-64 sm:h-80 lg:h-full rounded-2xl overflow-hidden border border-slate-200 bg-slate-100">
                  <img
                    src="/src/assets/images/hero_math_studio_1797161147404.jpg"
                    alt="أدوات الهندسة والرياضيات في منصة Kids Center Math"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
              </div>
            </div>

            {/* 4-column summary strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 pt-10 mt-10 border-t border-slate-200">
              <div>
                <div className="font-math text-xl font-bold text-slate-900 tabular-nums">
                  {readyGradesCount} / 8 صفوف
                </div>
                <div className="text-xs text-slate-600 mt-1">الصفوف المتاحة حالياً</div>
              </div>
              <div>
                <div className="font-math text-xl font-bold text-slate-900 tabular-nums">
                  {approvedLessons.length} درساً
                </div>
                <div className="text-xs text-slate-600 mt-1">الدروس المعتمدة للامتحانات</div>
              </div>
              <div>
                <div className="font-math text-xl font-bold text-slate-900 tabular-nums">
                  10 · 10 · 10
                </div>
                <div className="text-xs text-slate-600 mt-1">30 سؤالاً (اختياري، أكمل، أجب)</div>
              </div>
              <div>
                <div className="font-math text-xl font-bold text-slate-900">نتائج لحظية</div>
                <div className="text-xs text-slate-600 mt-1">تصحيح تلقائي ومتابعة للمدرس</div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Main Content */}
      <section id="grades-section" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4">
        {!activeGrade ? (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold text-slate-900">
                  1. اختر الصف الدراسي
                </h2>
                <p className="text-sm text-slate-600 mt-1">
                  يظهر أمام كل صف عدد الدروس المعتمدة والجاهزة لإنشاء الامتحانات.
                </p>
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
                <button
                  type="button"
                  onClick={() => setStageFilter('all')}
                  className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    stageFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  كل الصفوف (8)
                </button>
                <button
                  type="button"
                  onClick={() => setStageFilter('primary')}
                  className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    stageFilter === 'primary'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  الابتدائي (1–6)
                </button>
                <button
                  type="button"
                  onClick={() => setStageFilter('preparatory')}
                  className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    stageFilter === 'preparatory'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  الإعدادي (1–2)
                </button>
              </div>
            </div>

            {!authReady ? (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-600">
                جاري التحقق من حالة الحساب...
              </div>
            ) : !teacherUser ? (
              <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    سجّل دخولك كمدرس لاستعراض المناهج المعتمدة
                  </h3>
                  <p className="text-xs text-slate-600 mt-1">
                    تظهر الوحدات والدروس المعتمدة فور تسجيل الدخول، ولا يُطلب من المعلم رفع أي ملفات.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <LogIn className="w-4 h-4" />
                  <span>تسجيل دخول المعلم</span>
                </button>
              </div>
            ) : null}

            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {filteredGrades.map((grade) => {
                const stats = gradeStats.get(grade.id) || { t1: 0, t2: 0, total: 0 };
                const termsReady = (stats.t1 > 0 ? 1 : 0) + (stats.t2 > 0 ? 1 : 0);

                return (
                  <button
                    key={grade.id}
                    type="button"
                    onClick={() => {
                      onSelectGrade(grade.id);
                      setSelectedTerm(stats.t1 > 0 || stats.t2 === 0 ? 1 : 2);
                    }}
                    className="group text-right bg-white border border-slate-200 hover:border-blue-600 rounded-xl p-6 transition-all flex flex-col justify-between gap-4 cursor-pointer"
                  >
                    <div className="space-y-2">
                      <div className="text-xs text-slate-500 flex items-center justify-between gap-2">
                        <span className="font-display font-semibold text-blue-600" dir="ltr">
                          {grade.titleEn}
                        </span>
                        <span className="tabular-nums">
                          {stats.total > 0
                            ? `${termsReady}/2 ترم · ${stats.total} درس`
                            : 'قريباً'}
                        </span>
                      </div>
                      <h3 className="text-lg font-bold text-slate-900 group-hover:text-blue-600 transition-colors">
                        {grade.titleAr}
                      </h3>
                      <p className="text-xs leading-relaxed">
                        {stats.total > 0 ? (
                          <span className="text-emerald-700 font-semibold inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>منهج معتمد ومتاح للامتحانات</span>
                          </span>
                        ) : (
                          <span className="text-slate-500">
                            لم يتم اعتماد دروس لهذا الصف بعد
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-blue-600">
                      <span>الدخول للصف</span>
                      <ChevronLeft className="w-4 h-4 transition-transform group-hover:-translate-x-1" />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          /* Step 2: Approved Units & Lessons for Selected Grade + Term */
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => onSelectGrade(null)}
                  className="text-xs font-semibold text-blue-600 hover:underline inline-flex items-center gap-1 mb-1 cursor-pointer"
                >
                  <span>تغيير الصف الدراسي</span>
                </button>
                <h1 className="text-2xl font-bold text-slate-900">
                  منهج الرياضيات — {activeGrade.titleAr}{' '}
                  <span className="font-display text-slate-500 text-lg" dir="ltr">
                    ({activeGrade.titleEn})
                  </span>
                </h1>
                <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2 pt-0.5">
                  <span>الفصل الدراسي {selectedTerm === 1 ? 'الأول' : 'الثاني'}</span>
                  {selectedYear && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>السنة الدراسية: {selectedYear}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{unitGroups.reduce((acc, u) => acc + u.lessons.length, 0)} درساً معتمداً</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 self-start shrink-0">
                {availableYears.length > 1 && (
                  <select
                    value={selectedYear}
                    onChange={(e) => setSelectedYear(e.target.value)}
                    aria-label="السنة الدراسية"
                    className="px-3 py-2 text-xs font-semibold bg-slate-100 border border-slate-200 rounded-lg text-slate-800"
                  >
                    {availableYears.map((yr) => (
                      <option key={yr} value={yr}>
                        {yr}
                      </option>
                    ))}
                  </select>
                )}

                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setSelectedTerm(1)}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      selectedTerm === 1
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    الفصل الدراسي الأول
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedTerm(2)}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      selectedTerm === 2
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    الفصل الدراسي الثاني
                  </button>
                </div>
              </div>
            </div>

            {!teacherUser ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-4">
                <h2 className="text-lg font-bold text-slate-900">
                  يرجى تسجيل دخول المعلم أولاً
                </h2>
                <p className="text-sm text-slate-600">
                  سجّل الدخول بحساب Google لعرض الوحدات والدروس المعتمدة لهذا الصف وإنشاء امتحانات الـ 30 سؤالاً.
                </p>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="inline-flex items-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg cursor-pointer"
                >
                  <LogIn className="w-4 h-4" />
                  <span>تسجيل الدخول بحساب Google</span>
                </button>
              </div>
            ) : loadingCurriculum ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-600">
                جاري تحميل بيانات المنهج المعتمدة...
              </div>
            ) : unitGroups.length === 0 ? (
              <div className="bg-white border border-amber-200 rounded-2xl p-8">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
                  <div className="space-y-1.5">
                    <h2 className="text-lg font-bold text-slate-900">
                      لا توجد دروس معتمدة لـ {activeGrade.titleAr} (الفصل الدراسي{' '}
                      {selectedTerm === 1 ? 'الأول' : 'الثاني'}) حتى الآن
                    </h2>
                    <p className="text-sm text-slate-600 leading-relaxed">
                      يقوم مسؤول المنصة برفع الكتب الدراسية ومراجعة الدروس واعتمادها قبل ظهورها للمعلمين. لا يُطلب منك كمدرس رفع أي ملفات PDF.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid lg:grid-cols-12 gap-6 items-start">
                {/* Approved Curriculum Units & Lessons List */}
                <div className="lg:col-span-7 space-y-5">
                  {unitGroups.map((unit) => (
                    <div
                      key={`${unit.unitOrder}_${unit.unitTitle}`}
                      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
                    >
                      <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-4">
                        <div>
                          <div className="text-xs text-slate-500 font-semibold">
                            الفصل الدراسي {selectedTerm === 1 ? 'الأول' : 'الثاني'} · {unit.lessons.length} دروس معتمدة
                          </div>
                          <h3 className="text-base font-bold text-slate-900 mt-0.5">
                            {unit.unitTitleAr}
                          </h3>
                          <div className="font-display text-xs text-slate-500 mt-0.5" dir="ltr">
                            {unit.unitTitle}
                          </div>
                        </div>
                        <Layers className="w-5 h-5 text-slate-400 shrink-0" />
                      </div>

                      <div className="divide-y divide-slate-200">
                        {unit.lessons.map((lesson) => {
                          const isSelected = selectedLessonId === lesson.id;
                          return (
                            <button
                              key={lesson.id}
                              type="button"
                              onClick={() => onSelectLesson(activeGrade, lesson)}
                              className={`w-full text-right p-4 sm:p-5 transition-colors flex items-center justify-between gap-4 cursor-pointer ${
                                isSelected ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                              }`}
                            >
                              <div className="space-y-1.5 min-w-0">
                                <div
                                  className={`font-display text-sm sm:text-base font-semibold ${
                                    isSelected ? 'text-blue-700' : 'text-slate-900'
                                  }`}
                                  dir="ltr"
                                >
                                  {lesson.title}
                                </div>
                                <div className="text-sm text-slate-700">{lesson.titleAr}</div>
                                <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
                                  <span>{lesson.chapterTitle}</span>
                                  {lesson.pageRange && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>الصفحات: {lesson.pageRange}</span>
                                    </>
                                  )}
                                </div>
                              </div>
                              <span
                                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 ${
                                  isSelected
                                    ? 'bg-blue-600 text-white'
                                    : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {isSelected ? 'تم الاختيار' : 'اختر الدرس'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Approved Lesson Details & 10-10-10 Exam Generator Deck */}
                <aside className="lg:col-span-5 lg:sticky lg:top-24 bg-white border border-slate-200 rounded-2xl overflow-hidden">
                  <div className="h-44 overflow-hidden bg-slate-100 border-b border-slate-200">
                    <img
                      src="/src/assets/images/curriculum_geometry_craft_1797161146946.jpg"
                      alt="مجسمات هندسية وكسور"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>

                  <div className="p-6 space-y-5">
                    {!selectedLesson ? (
                      <div className="text-center py-6 space-y-2">
                        <BookOpen className="w-8 h-8 text-slate-400 mx-auto" />
                        <h3 className="text-base font-bold text-slate-900">
                          اختر درساً من المنهج المعتمد
                        </h3>
                        <p className="text-xs text-slate-600 leading-relaxed">
                          اضغط على أي درس لعرض أهدافه التعليمية ومفاهيمه ومحتواه المعتمد، ثم إنشاء امتحان من 30 سؤالاً (10 اختياري · 10 أكمل · 10 أجب).
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="space-y-1.5">
                          <div className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>درس معتمد من إدارة المنهج</span>
                          </div>
                          <h3 className="font-display text-lg font-bold text-slate-900" dir="ltr">
                            {selectedLesson.title}
                          </h3>
                          <p className="text-sm text-slate-700">{selectedLesson.titleAr}</p>
                          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2 pt-1">
                            <span>الصفحات: {selectedLesson.pageRange}</span>
                            <span aria-hidden="true">·</span>
                            <span>{selectedLesson.academicYear}</span>
                            <span aria-hidden="true">·</span>
                            <span>{selectedLesson.subject}</span>
                          </div>
                        </div>

                        {selectedLesson.objectives.length > 0 && (
                          <div className="pt-3 border-t border-slate-100 space-y-1.5">
                            <div className="text-xs font-bold text-slate-800">الأهداف التعليمية:</div>
                            <ul className="text-xs text-slate-600 space-y-1 list-disc pr-4">
                              {selectedLesson.objectives.map((obj, idx) => (
                                <li key={idx}>{obj}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {selectedLesson.mathematicalConcepts.length > 0 && (
                          <div className="pt-3 border-t border-slate-100 space-y-1.5">
                            <div className="text-xs font-bold text-slate-800">المفاهيم الرياضية:</div>
                            <ul className="text-xs text-slate-600 space-y-1 list-disc pr-4" dir="ltr">
                              {selectedLesson.mathematicalConcepts.map((concept, idx) => (
                                <li key={idx}>{concept}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        <div className="pt-3 border-t border-slate-100 space-y-1.5">
                          <div className="text-xs font-bold text-slate-800">
                            ملخص المحتوى المعتمد لتوليد الأسئلة:
                          </div>
                          <p className="text-xs text-slate-600 leading-relaxed">
                            {selectedLesson.contentSummary}
                          </p>
                        </div>

                        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-700 font-semibold text-center">
                          هيكل الامتحان المعتمد: 10 اختياري · 10 أكمل · 10 أجب (30 سؤالاً جديداً)
                        </div>

                        {generateError && (
                          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
                            {generateError}
                          </div>
                        )}

                        <button
                          type="button"
                          disabled={isGenerating}
                          onClick={() => onGenerateExam(activeGrade, selectedLesson)}
                          className="w-full inline-flex items-center justify-center gap-2 px-5 py-3.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer"
                        >
                          {isGenerating ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>جاري توليد 30 سؤالاً من محتوى الدرس...</span>
                            </>
                          ) : (
                            <>
                              <Sparkles className="w-4 h-4" />
                              <span>إنشاء امتحان 30 سؤالاً الآن</span>
                            </>
                          )}
                        </button>
                      </>
                    )}
                  </div>
                </aside>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
