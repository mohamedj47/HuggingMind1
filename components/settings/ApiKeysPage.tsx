import React from 'react';
import { ExternalLink, KeyRound, Settings, User } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { ApiKeysSection } from './ApiKeysSection';

interface ApiKeysPageProps {
  onNavigate: (path: string) => void;
}

export const ApiKeysPage: React.FC<ApiKeysPageProps> = ({ onNavigate }) => {
  const { profile } = useAuth();

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-gray-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">HuggingMind API Keys</h1>
          <p className="mt-1 text-sm text-gray-600">
            Issue and manage native HuggingMind API keys for authenticating platform API requests.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('/settings/profile')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
          >
            <User className="h-4 w-4" />
            <span>Profile</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/settings/account')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
          >
            <Settings className="h-4 w-4" />
            <span>Account</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/settings/tokens')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 py-1.5 text-sm font-medium text-white whitespace-nowrap"
          >
            <KeyRound className="h-4 w-4" />
            <span>API Keys</span>
          </button>
          {profile?.username && (
            <button
              type="button"
              onClick={() => onNavigate(`/profile/${profile.username}`)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
            >
              <span>Public Profile</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <ApiKeysSection onNavigate={onNavigate} />
    </main>
  );
};
