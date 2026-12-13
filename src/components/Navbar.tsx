import type { User } from 'firebase/auth';
import { LogIn, LogOut } from 'lucide-react';
import { ADMIN_EMAIL } from '../data/curriculum';

export type AppView = 'curriculum' | 'builder' | 'student' | 'results' | 'admin';

interface NavbarProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  teacherUser: User | null;
  authReady: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  hasGeneratedExam: boolean;
}

export function Navbar({
  activeView,
  onNavigate,
  teacherUser,
  authReady,
  onSignIn,
  onSignOut,
  hasGeneratedExam,
}: NavbarProps) {
  const isAdmin =
    Boolean(teacherUser?.emailVerified) &&
    teacherUser?.email?.toLowerCase() === ADMIN_EMAIL;

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line Brand Wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('curriculum')}
          className="font-display text-lg sm:text-xl font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 hover:text-blue-600 transition-colors cursor-pointer"
          dir="ltr"
        >
          Kids Center Math
        </button>

        {/* Zone 2: Clean single-line text nav links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-semibold">
          <button
            type="button"
            onClick={() => onNavigate('curriculum')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeView === 'curriculum'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            الصفوف والمنهج
          </button>
          <button
            type="button"
            onClick={() => onNavigate('builder')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeView === 'builder'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {hasGeneratedExam ? 'معاينة الامتحان' : 'إعداد الامتحان'}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('student')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeView === 'student'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            دخول طالب
          </button>
          <button
            type="button"
            onClick={() => onNavigate('results')}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeView === 'results'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            النتائج
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => onNavigate('admin')}
              dir="ltr"
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'admin'
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Curriculum Manager
            </button>
          )}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center shrink-0">
          {!authReady ? (
            <span className="text-xs text-slate-400 whitespace-nowrap">جاري التحميل</span>
          ) : teacherUser ? (
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title={teacherUser.email || ''}
            >
              <span className="max-w-[130px] truncate">
                {teacherUser.displayName || 'حساب المعلم'}
              </span>
              <LogOut className="w-3.5 h-3.5 text-slate-500" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>دخول المعلم</span>
            </button>
          )}
        </div>
      </div>

      {/* Compact mobile navigation row */}
      <div className="md:hidden border-t border-slate-100 px-3 py-2 flex items-center justify-around gap-1 text-xs font-semibold">
        <button
          type="button"
          onClick={() => onNavigate('curriculum')}
          className={`px-2.5 py-1.5 rounded-md whitespace-nowrap ${
            activeView === 'curriculum' ? 'bg-blue-50 text-blue-700' : 'text-slate-600'
          }`}
        >
          المنهج
        </button>
        <button
          type="button"
          onClick={() => onNavigate('builder')}
          className={`px-2.5 py-1.5 rounded-md whitespace-nowrap ${
            activeView === 'builder' ? 'bg-blue-50 text-blue-700' : 'text-slate-600'
          }`}
        >
          الامتحان
        </button>
        <button
          type="button"
          onClick={() => onNavigate('student')}
          className={`px-2.5 py-1.5 rounded-md whitespace-nowrap ${
            activeView === 'student' ? 'bg-blue-50 text-blue-700' : 'text-slate-600'
          }`}
        >
          طالب
        </button>
        <button
          type="button"
          onClick={() => onNavigate('results')}
          className={`px-2.5 py-1.5 rounded-md whitespace-nowrap ${
            activeView === 'results' ? 'bg-blue-50 text-blue-700' : 'text-slate-600'
          }`}
        >
          النتائج
        </button>
        {isAdmin && (
          <button
            type="button"
            onClick={() => onNavigate('admin')}
            className={`px-2.5 py-1.5 rounded-md whitespace-nowrap ${
              activeView === 'admin' ? 'bg-blue-50 text-blue-700' : 'text-slate-600'
            }`}
          >
            إدارة المناهج
          </button>
        )}
      </div>
    </header>
  );
}
