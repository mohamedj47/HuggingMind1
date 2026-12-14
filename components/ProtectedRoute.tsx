import React, { useEffect } from 'react';
import { Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { SupabaseSetupNotice } from './auth/SupabaseSetupNotice';

interface ProtectedRouteProps {
  currentPath: string;
  onNavigate: (path: string) => void;
  children: React.ReactNode;
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  currentPath,
  onNavigate,
  children,
}) => {
  const { isConfigured, configIssues, loading, isAuthenticated } = useAuth();

  useEffect(() => {
    if (isConfigured && !loading && !isAuthenticated) {
      onNavigate(`/login?redirect=${encodeURIComponent(currentPath)}`);
    }
  }, [isConfigured, loading, isAuthenticated, currentPath, onNavigate]);

  if (!isConfigured) {
    return (
      <main className="mx-auto w-full max-w-xl flex-1 px-4 py-12 sm:px-6">
        <div className="mb-4 flex items-center gap-2 text-gray-900">
          <Lock className="h-5 w-5 text-amber-600" />
          <h1 className="text-xl font-bold">Protected Account Area</h1>
        </div>
        <SupabaseSetupNotice issues={configIssues} />
        <div className="mt-6 flex gap-3">
          <button
            type="button"
            onClick={() => onNavigate('/login')}
            className="min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
          >
            Go to Sign In
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/models')}
            className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
          >
            Browse Models Hub
          </button>
        </div>
      </main>
    );
  }

  if (loading) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6">
        <div className="space-y-4">
          <div className="h-8 w-48 animate-pulse rounded-lg bg-gray-200" />
          <div className="h-44 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
        </div>
      </main>
    );
  }

  if (!isAuthenticated) {
    return (
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center px-4 py-16 text-center">
        <Lock className="mb-3 h-8 w-8 text-gray-400" />
        <h1 className="text-lg font-semibold text-gray-900">Sign in required</h1>
        <p className="mt-1 text-sm text-gray-600">
          Redirecting you to sign in before accessing your HuggingMind settings.
        </p>
        <button
          type="button"
          onClick={() => onNavigate(`/login?redirect=${encodeURIComponent(currentPath)}`)}
          className="mt-4 min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
        >
          Sign In
        </button>
      </main>
    );
  }

  return <>{children}</>;
};
