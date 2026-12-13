import { useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { CurriculumExplorer } from './components/CurriculumExplorer';
import { CurriculumManager } from './components/CurriculumManager';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ExamBuilder } from './components/ExamBuilder';
import { Navbar, type AppView } from './components/Navbar';
import { StudentPortal } from './components/StudentPortal';
import { TeacherResults } from './components/TeacherResults';
import {
  auth,
  signInTeacherWithGoogle,
  signOutTeacher,
  testFirestoreConnection,
} from './lib/firebase';
import {
  readCachedApprovedLessons,
  subscribeApprovedLessons,
} from './services/curriculumService';
import { publishExamToFirestore } from './services/examService';
import type {
  ApprovedLessonRecord,
  ExamQuestion,
  GradeMeta,
} from './types/math';

function AppContent() {
  const [authReady, setAuthReady] = useState(false);
  const [teacherUser, setTeacherUser] = useState<User | null>(null);

  const [activeView, setActiveView] = useState<AppView>('curriculum');
  const [studentJoinCode, setStudentJoinCode] = useState('');
  const [studentJoinExamId, setStudentJoinExamId] = useState('');

  // Approved curriculum lessons state (strictly Admin-approved lessons only)
  const [approvedLessons, setApprovedLessons] = useState<ApprovedLessonRecord[]>(() =>
    readCachedApprovedLessons()
  );
  const [loadingCurriculum, setLoadingCurriculum] = useState(false);

  // Teacher selection & generated exam state
  const [selectedGradeId, setSelectedGradeId] = useState<string | null>(null);
  const [selectedGrade, setSelectedGrade] = useState<GradeMeta | null>(null);
  const [selectedLesson, setSelectedLesson] = useState<ApprovedLessonRecord | null>(null);

  const [examTitle, setExamTitle] = useState('');
  const [questions, setQuestions] = useState<ExamQuestion[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState('');

  const [isPublishing, setIsPublishing] = useState(false);
  const [publishError, setPublishError] = useState('');
  const [publishedInfo, setPublishedInfo] = useState<{
    examId: string;
    roomCode: string;
  } | null>(null);
  const [resultsSelectedExamId, setResultsSelectedExamId] = useState<string | null>(null);

  useEffect(() => {
    testFirestoreConnection();

    const params = new URLSearchParams(window.location.search);
    const codeParam = params.get('code');
    const examParam = params.get('exam');
    if (codeParam) {
      setStudentJoinCode(codeParam.trim().toUpperCase());
      setActiveView('student');
    } else if (examParam) {
      setStudentJoinExamId(examParam.trim());
      setActiveView('student');
    }

    const unsub = onAuthStateChanged(auth, (user) => {
      setTeacherUser(user);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  const teacherUid = teacherUser?.uid;

  useEffect(() => {
    if (!authReady || !teacherUid) {
      return;
    }
    setLoadingCurriculum(true);
    const unsub = subscribeApprovedLessons(
      (lessons) => {
        setApprovedLessons(lessons);
        setLoadingCurriculum(false);
      },
      () => {
        setLoadingCurriculum(false);
      }
    );
    return () => unsub();
  }, [authReady, teacherUid]);

  const handleSignIn = async () => {
    try {
      await signInTeacherWithGoogle();
    } catch (error) {
      console.error('Sign in failed:', error);
    }
  };

  const handleSignOut = async () => {
    await signOutTeacher();
    setApprovedLessons([]);
    if (activeView === 'admin') {
      setActiveView('curriculum');
    }
  };

  const handleSelectLesson = (grade: GradeMeta, lesson: ApprovedLessonRecord) => {
    setSelectedGrade(grade);
    setSelectedLesson(lesson);
    setGenerateError('');
  };

  const handleGenerateExam = async (grade: GradeMeta, lesson: ApprovedLessonRecord) => {
    if (lesson.approvalStatus !== 'approved') {
      setGenerateError('لا يمكن إنشاء امتحان لدرس غير معتمد من المسؤول.');
      return;
    }
    setIsGenerating(true);
    setGenerateError('');
    setPublishError('');
    setPublishedInfo(null);

    try {
      const currentUser = auth.currentUser;
      if (!currentUser) {
        throw new Error('يرجى تسجيل دخول المعلم أولاً لإنشاء الامتحان.');
      }
      const idToken = await currentUser.getIdToken();

      const response = await fetch('/api/generate-exam', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          gradeId: grade.id,
          gradeTitle: grade.titleAr,
          gradeEnglish: grade.titleEn,
          academicYear: lesson.academicYear,
          term: lesson.term,
          subject: lesson.subject,
          unitTitle: lesson.unitTitle,
          lesson: {
            id: lesson.id,
            title: lesson.title,
            titleAr: lesson.titleAr,
            chapterTitle: lesson.chapterTitle,
            objectives: lesson.objectives,
            mathematicalConcepts: lesson.mathematicalConcepts,
            pageRange: lesson.pageRange,
            contentSummary: lesson.contentSummary,
            approvalStatus: lesson.approvalStatus,
          },
        }),
      });

      const data = (await response.json()) as {
        questions?: ExamQuestion[];
        error?: string;
      };

      if (!response.ok || !data.questions || data.questions.length !== 30) {
        throw new Error(data.error || 'تعذر توليد 30 سؤالاً، يرجى المحاولة مرة أخرى.');
      }

      setSelectedGrade(grade);
      setSelectedLesson(lesson);
      setExamTitle(`امتحان ${grade.shortLabel}: ${lesson.title}`);
      setQuestions(data.questions);
      setActiveView('builder');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
      setGenerateError(
        error instanceof Error ? error.message : 'حدث خطأ أثناء إنشاء الامتحان.'
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const handlePublishExam = async (): Promise<{ examId: string; roomCode: string } | null> => {
    if (!selectedGrade || !selectedLesson || questions.length !== 30) {
      return null;
    }
    setPublishError('');
    setIsPublishing(true);

    try {
      let currentUser = auth.currentUser;
      if (!currentUser) {
        currentUser = await signInTeacherWithGoogle();
      }
      if (!currentUser) {
        throw new Error('يجب تسجيل دخول المعلم أولاً لنشر الامتحان.');
      }

      const result = await publishExamToFirestore({
        gradeId: selectedGrade.id,
        gradeTitle: selectedGrade.titleAr,
        unitTitle: selectedLesson.unitTitleAr || selectedLesson.unitTitle,
        lessonId: selectedLesson.id,
        lessonTitle: selectedLesson.title,
        title: examTitle || `امتحان ${selectedGrade.shortLabel}: ${selectedLesson.title}`,
        questions,
      });

      setPublishedInfo(result);
      setResultsSelectedExamId(result.examId);
      return result;
    } catch (error) {
      setPublishError(
        error instanceof Error ? error.message : 'تعذر نشر الامتحان، يرجى المحاولة مرة أخرى.'
      );
      return null;
    } finally {
      setIsPublishing(false);
    }
  };

  const handleJoinStudentByCode = (code: string) => {
    setStudentJoinCode(code);
    setStudentJoinExamId('');
    setActiveView('student');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <Navbar
        activeView={activeView}
        onNavigate={(view) => {
          setActiveView(view);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        teacherUser={teacherUser}
        authReady={authReady}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        hasGeneratedExam={questions.length === 30}
      />

      <main className="flex-1">
        {activeView === 'curriculum' && (
          <CurriculumExplorer
            teacherUser={teacherUser}
            authReady={authReady}
            onSignIn={handleSignIn}
            approvedLessons={approvedLessons}
            loadingCurriculum={loadingCurriculum}
            selectedGradeId={selectedGradeId}
            onSelectGrade={(id) => {
              setSelectedGradeId(id);
              setSelectedLesson(null);
            }}
            selectedLessonId={selectedLesson?.id || null}
            onSelectLesson={handleSelectLesson}
            onGenerateExam={handleGenerateExam}
            isGenerating={isGenerating}
            generateError={generateError}
            onJoinStudentCode={handleJoinStudentByCode}
          />
        )}

        {activeView === 'builder' && (
          <ExamBuilder
            grade={selectedGrade}
            unitTitle={selectedLesson?.unitTitleAr || selectedLesson?.unitTitle || ''}
            lesson={selectedLesson}
            questions={questions}
            examTitle={examTitle}
            onChangeExamTitle={setExamTitle}
            onUpdateQuestion={(updated) =>
              setQuestions((prev) =>
                prev.map((item) => (item.id === updated.id ? updated : item))
              )
            }
            onRegenerate={() => {
              if (selectedGrade && selectedLesson) {
                handleGenerateExam(selectedGrade, selectedLesson);
              }
            }}
            isGenerating={isGenerating}
            onPublish={handlePublishExam}
            isPublishing={isPublishing}
            publishedInfo={publishedInfo}
            publishError={publishError}
            onBackToCurriculum={() => setActiveView('curriculum')}
            onGoToResults={(examId) => {
              setResultsSelectedExamId(examId);
              setActiveView('results');
            }}
            onOpenStudentPreview={handleJoinStudentByCode}
          />
        )}

        {activeView === 'student' && (
          <StudentPortal
            initialCode={studentJoinCode}
            initialExamId={studentJoinExamId}
            onExitToHome={() => {
              window.history.replaceState({}, '', window.location.pathname);
              setStudentJoinCode('');
              setStudentJoinExamId('');
              setActiveView('curriculum');
            }}
          />
        )}

        {activeView === 'results' && (
          <TeacherResults
            teacherUser={teacherUser}
            authReady={authReady}
            initialSelectedExamId={resultsSelectedExamId}
            onSignIn={handleSignIn}
            onCreateNewExam={() => setActiveView('curriculum')}
            onOpenStudentPreview={handleJoinStudentByCode}
          />
        )}

        {activeView === 'admin' && (
          <CurriculumManager
            teacherUser={teacherUser}
            onSignIn={handleSignIn}
          />
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white py-6 mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span className="font-display font-semibold text-slate-700" dir="ltr">
            Kids Center Math
          </span>
          <span>منصة اختبارات الرياضيات من الصف الأول الابتدائي حتى الثاني الإعدادي</span>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
