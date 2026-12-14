import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Circle,
  Cpu,
  FolderPlus,
  KeyRound,
  MessageSquare,
  RotateCcw,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

export const ONBOARDING_STORAGE_KEY = 'huggingmind_onboarding_v1';

export interface OnboardingState {
  completedStepIds: string[];
  dismissed: boolean;
  updatedAt: string;
}

export interface OnboardingStepDefinition {
  id: string;
  title: string;
  description: string;
  actionLabel: string;
  targetPath: string;
  icon: React.ComponentType<{ className?: string }>;
}

export const ONBOARDING_STEPS: OnboardingStepDefinition[] = [
  {
    id: 'profile',
    title: 'Complete your profile & username',
    description:
      'Set your @username, display name, and bio so collaborators recognize your repositories and collections.',
    actionLabel: 'Profile Settings',
    targetPath: '/settings/profile',
    icon: UserCheck,
  },
  {
    id: 'create-repo',
    title: 'Create your first repository',
    description:
      'Start a Model, Dataset, or Space repository with version history and README card support.',
    actionLabel: 'New Repository',
    targetPath: '/new',
    icon: FolderPlus,
  },
  {
    id: 'upload-explore',
    title: 'Upload weights, datasets, or Space apps',
    description:
      'Upload up to 50 MiB/file directly (or larger weights when optional R2 storage is connected) and inspect CSV/Parquet/SafeTensors/ONNX files.',
    actionLabel: 'Browse Models Hub',
    targetPath: '/models',
    icon: BookOpen,
  },
  {
    id: 'ai-chat',
    title: 'Run AI Chat (Browser, Ollama, or Gateway)',
    description:
      'Test local WebGPU/WASM execution in your browser, connect your own local Ollama instance, or use configured server AI providers.',
    actionLabel: 'Open AI Chat',
    targetPath: '/chat',
    icon: MessageSquare,
  },
  {
    id: 'api-key',
    title: 'Issue a HuggingMind API Token',
    description:
      'Generate a scoped hm_live_... API key for external OpenAI-compatible clients calling /api/v1/chat/completions.',
    actionLabel: 'API Keys',
    targetPath: '/settings/tokens',
    icon: KeyRound,
  },
  {
    id: 'docs-runtime',
    title: 'Review Runtime & SDK Documentation',
    description:
      'See Python/JS/cURL examples, Ollama CORS commands, browser ONNX compatibility rules, and storage limits.',
    actionLabel: 'Read Docs',
    targetPath: '/docs',
    icon: Cpu,
  },
];

function getStorageKeyForUser(userId?: string | null): string {
  return `${ONBOARDING_STORAGE_KEY}:${userId || 'guest'}`;
}

export function loadOnboardingState(userId?: string | null): OnboardingState {
  const empty: OnboardingState = {
    completedStepIds: [],
    dismissed: false,
    updatedAt: new Date(0).toISOString(),
  };
  if (typeof window === 'undefined' || !window.localStorage) return empty;
  try {
    const raw = window.localStorage.getItem(getStorageKeyForUser(userId));
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<OnboardingState>;
    return {
      completedStepIds: Array.isArray(parsed.completedStepIds)
        ? parsed.completedStepIds.filter((s): s is string => typeof s === 'string')
        : [],
      dismissed: Boolean(parsed.dismissed),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return empty;
  }
}

export function saveOnboardingState(
  state: OnboardingState,
  userId?: string | null
): OnboardingState {
  const next: OnboardingState = {
    completedStepIds: Array.from(new Set(state.completedStepIds)),
    dismissed: Boolean(state.dismissed),
    updatedAt: new Date().toISOString(),
  };
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(getStorageKeyForUser(userId), JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }
  return next;
}

interface OnboardingChecklistProps {
  mode: 'page' | 'banner';
  onNavigate: (path: string) => void;
}

export const OnboardingChecklist: React.FC<OnboardingChecklistProps> = ({
  mode,
  onNavigate,
}) => {
  const { user, profile, isAuthenticated } = useAuth();
  const [state, setState] = useState<OnboardingState>(() => loadOnboardingState(user?.id));

  useEffect(() => {
    setState(loadOnboardingState(user?.id));
  }, [user?.id]);

  // Automatically mark profile step complete once user sets bio or full_name on their profile
  useEffect(() => {
    if (!isAuthenticated || !profile) return;
    const hasCompletedProfile = Boolean(profile.username && (profile.full_name || profile.bio));
    if (hasCompletedProfile && !state.completedStepIds.includes('profile')) {
      setState((prev) =>
        saveOnboardingState(
          {
            ...prev,
            completedStepIds: [...prev.completedStepIds, 'profile'],
          },
          user?.id
        )
      );
    }
  }, [isAuthenticated, profile, state.completedStepIds, user?.id]);

  const toggleStep = (stepId: string) => {
    setState((prev) => {
      const exists = prev.completedStepIds.includes(stepId);
      const nextIds = exists
        ? prev.completedStepIds.filter((id) => id !== stepId)
        : [...prev.completedStepIds, stepId];
      return saveOnboardingState({ ...prev, completedStepIds: nextIds }, user?.id);
    });
  };

  const handleDismiss = () => {
    setState((prev) => saveOnboardingState({ ...prev, dismissed: true }, user?.id));
  };

  const handleResume = () => {
    setState((prev) => saveOnboardingState({ ...prev, dismissed: false }, user?.id));
  };

  const handleReset = () => {
    setState(
      saveOnboardingState(
        {
          completedStepIds: [],
          dismissed: false,
          updatedAt: new Date().toISOString(),
        },
        user?.id
      )
    );
  };

  const completedCount = state.completedStepIds.length;
  const totalCount = ONBOARDING_STEPS.length;
  const progressPercent = Math.round((completedCount / totalCount) * 100);

  if (mode === 'banner' && (state.dismissed || completedCount === totalCount)) {
    return null;
  }

  return (
    <section
      aria-label="Getting started onboarding checklist"
      className={
        mode === 'page'
          ? 'mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6'
          : 'rounded-2xl border border-gray-200 bg-white p-5 sm:p-6'
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-gray-200 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-amber-700 uppercase">
            <Sparkles className="h-3.5 w-3.5" />
            <span>Getting Started · HuggingMind Workspace</span>
          </div>
          {mode === 'page' ? (
            <h1 className="text-2xl font-bold tracking-tight text-gray-900">
              Platform Onboarding &amp; Setup Guide
            </h1>
          ) : (
            <h2 className="text-lg font-bold tracking-tight text-gray-900">
              Quick Workspace Checklist
            </h2>
          )}
          <p className="text-sm text-gray-600">
            Follow these steps at your own pace. You can dismiss or resume this guide anytime from your
            account menu.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-semibold text-gray-700 tabular-nums">
            {completedCount}/{totalCount} ({progressPercent}%)
          </span>

          {mode === 'page' && state.dismissed && (
            <button
              type="button"
              onClick={handleResume}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1 text-xs font-semibold text-gray-800 hover:bg-gray-50"
            >
              <span>Show on Home</span>
            </button>
          )}

          {mode === 'page' && completedCount > 0 && (
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>
          )}

          {mode === 'banner' && (
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Dismiss onboarding checklist"
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50 hover:text-gray-900"
            >
              <X className="h-3.5 w-3.5" />
              <span>Skip for now</span>
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-gray-100">
        <div
          className="h-full bg-gray-900 transition-all duration-300"
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {/* Steps Grid */}
      <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
        {ONBOARDING_STEPS.map((step) => {
          const isDone = state.completedStepIds.includes(step.id);
          const StepIcon = step.icon;
          return (
            <div
              key={step.id}
              className={`flex flex-col justify-between rounded-xl border p-4 transition-colors ${
                isDone ? 'border-emerald-200 bg-emerald-50/40' : 'border-gray-200 bg-white'
              }`}
            >
              <div className="flex items-start gap-3">
                <button
                  type="button"
                  onClick={() => toggleStep(step.id)}
                  aria-label={isDone ? `Mark "${step.title}" incomplete` : `Mark "${step.title}" complete`}
                  className="mt-0.5 shrink-0 text-gray-400 hover:text-gray-900"
                >
                  {isDone ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                  ) : (
                    <Circle className="h-5 w-5" />
                  )}
                </button>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <StepIcon className="h-3.5 w-3.5 shrink-0 text-gray-500" />
                    <h3
                      className={`text-sm font-semibold ${
                        isDone ? 'text-gray-600 line-through' : 'text-gray-900'
                      }`}
                    >
                      {step.title}
                    </h3>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-gray-600">{step.description}</p>
                </div>
              </div>

              <div className="mt-3 flex items-center justify-end gap-2 border-t border-gray-100 pt-2.5">
                <button
                  type="button"
                  onClick={() => toggleStep(step.id)}
                  className="text-xs font-medium text-gray-500 hover:text-gray-900"
                >
                  {isDone ? 'Undo' : 'Mark done'}
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate(step.targetPath)}
                  className="inline-flex min-h-[32px] items-center rounded-lg border border-gray-300 bg-white px-3 py-1 text-xs font-semibold text-gray-900 hover:bg-gray-50"
                >
                  {step.actionLabel}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
