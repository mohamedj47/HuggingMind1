import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  HardDrive,
  KeyRound,
  LogOut,
  Mail,
  Settings,
  ShieldCheck,
  Sparkles,
  User,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  loadPersistedBrowserAISettings,
  savePersistedBrowserAISettings,
} from '../../services/browserAiRuntime';
import { downloadManager } from '../../services/downloadManager';
import {
  DEFAULT_OLLAMA_BASE_URL,
  loadPersistedOllamaSettings,
  savePersistedOllamaSettings,
  validateOllamaBaseUrl,
} from '../../services/ollamaRuntime';
import type { VisibilityType } from '../../types/database';
import type { BrowserExecutionBackend } from '../../utils/modelCompatibility';

interface AccountSettingsPageProps {
  onNavigate: (path: string) => void;
}

interface ServiceStatusSnapshot {
  supabaseConnected: boolean | null;
  supabaseConfigured: boolean | null;
  liveProvidersCount: number | null;
  activeStorageProvider: string | null;
  externalStorageConfigured: boolean | null;
  maxUploadMiB: number | null;
}

export const AccountSettingsPage: React.FC<AccountSettingsPageProps> = ({ onNavigate }) => {
  const {
    user,
    session,
    profile,
    settings,
    updatePassword,
    updateEmail,
    updateUserSettings,
    signOut,
  } = useAuth();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);

  const [newEmail, setNewEmail] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);

  const [emailNotifications, setEmailNotifications] = useState(true);
  const [productUpdates, setProductUpdates] = useState(false);
  const [showEmailPublicly, setShowEmailPublicly] = useState(false);
  const [defaultRepoVisibility, setDefaultRepoVisibility] = useState<VisibilityType>('public');
  const [preferredChatModel, setPreferredChatModel] = useState('Qwen/Qwen2.5-72B-Instruct');
  const [browserBackend, setBrowserBackend] = useState<'auto' | BrowserExecutionBackend>(() =>
    loadPersistedBrowserAISettings().preferredBackend
  );
  const [ollamaUrl, setOllamaUrl] = useState<string>(() =>
    loadPersistedOllamaSettings().baseUrl
  );

  const [downloadConcurrency, setDownloadConcurrency] = useState<number>(
    () => downloadManager.getPreferences().maxConcurrent
  );
  const [verifyDownloadSha256, setVerifyDownloadSha256] = useState<boolean>(
    () => downloadManager.getPreferences().verifySha256
  );

  const [settingsBusy, setSettingsBusy] = useState(false);
  const [serviceStatus, setServiceStatus] = useState<ServiceStatusSnapshot>({
    supabaseConnected: null,
    supabaseConfigured: null,
    liveProvidersCount: null,
    activeStorageProvider: null,
    externalStorageConfigured: null,
    maxUploadMiB: null,
  });

  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    setEmailNotifications(settings.email_notifications);
    setProductUpdates(settings.product_updates);
    setShowEmailPublicly(settings.show_email_publicly);
    setDefaultRepoVisibility(settings.default_repo_visibility);
    setPreferredChatModel(settings.preferred_chat_model || 'Qwen/Qwen2.5-72B-Instruct');
  }, [settings]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      fetch('/api/supabase/health')
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch('/api/ai/status')
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch('/api/storage/capabilities')
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]).then(([sb, ai, storage]) => {
      if (!active) return;
      const providers = Array.isArray(ai?.providers) ? ai.providers : [];
      const liveCount = providers.filter(
        (p: { configured?: boolean; isLive?: boolean }) => Boolean(p?.configured && p?.isLive)
      ).length;
      const maxBytes = typeof storage?.maxFileSizeBytes === 'number' ? storage.maxFileSizeBytes : null;
      setServiceStatus({
        supabaseConnected: typeof sb?.connected === 'boolean' ? sb.connected : null,
        supabaseConfigured: typeof sb?.configured === 'boolean' ? sb.configured : null,
        liveProvidersCount: ai ? liveCount : null,
        activeStorageProvider:
          typeof storage?.activeProvider === 'string' ? storage.activeProvider : null,
        externalStorageConfigured:
          typeof storage?.externalStorageConfigured === 'boolean'
            ? storage.externalStorageConfigured
            : null,
        maxUploadMiB: maxBytes ? Math.round(maxBytes / (1024 * 1024)) : null,
      });
    });

    return () => {
      active = false;
    };
  }, []);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (passwordBusy) return;
    setError(null);
    setMessage(null);

    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setPasswordBusy(true);
    try {
      await updatePassword(newPassword);
      setNewPassword('');
      setConfirmPassword('');
      setMessage('Password updated successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setPasswordBusy(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (emailBusy) return;
    setError(null);
    setMessage(null);

    const cleaned = newEmail.trim().toLowerCase();
    if (!cleaned || cleaned === (user?.email || '').toLowerCase()) {
      setError('Enter a different valid email address to update.');
      return;
    }

    setEmailBusy(true);
    try {
      const res = await updateEmail(cleaned);
      setNewEmail('');
      setMessage(
        `Confirmation link requested for ${res.email}. Confirm via email to complete the change.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update email address.');
    } finally {
      setEmailBusy(false);
    }
  };

  const handleSettingsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (settingsBusy) return;
    setError(null);
    setMessage(null);

    const ollamaCheck = validateOllamaBaseUrl(ollamaUrl || DEFAULT_OLLAMA_BASE_URL);
    if (!ollamaCheck.valid) {
      setError(ollamaCheck.reason || 'Invalid Ollama URL.');
      return;
    }

    setSettingsBusy(true);
    try {
      await updateUserSettings({
        email_notifications: emailNotifications,
        product_updates: productUpdates,
        show_email_publicly: showEmailPublicly,
        default_repo_visibility: defaultRepoVisibility,
        preferred_chat_model: preferredChatModel.trim() || 'Qwen/Qwen2.5-72B-Instruct',
      });

      const currentBrowser = loadPersistedBrowserAISettings();
      savePersistedBrowserAISettings({
        ...currentBrowser,
        preferredBackend: browserBackend,
      });

      const currentOllama = loadPersistedOllamaSettings();
      savePersistedOllamaSettings({
        ...currentOllama,
        baseUrl: ollamaCheck.normalizedUrl,
      });

      downloadManager.setPreferences({
        maxConcurrent: downloadConcurrency,
        verifySha256: verifyDownloadSha256,
      });

      setMessage('Account, runtime, and download preferences saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save preferences.');
    } finally {
      setSettingsBusy(false);
    }
  };

  const handleSignOut = async () => {
    await signOut();
    onNavigate('/');
  };

  const provider = String(user?.app_metadata?.provider || 'email');
  const isVerified = Boolean(user?.email_confirmed_at);
  const sessionExpiryText =
    typeof session?.expires_at === 'number'
      ? new Date(session.expires_at * 1000).toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : 'Active session';

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-gray-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Account &amp; Security Center</h1>
          <p className="mt-1 text-sm text-gray-600">
            Manage authentication, privacy, preferred AI runtimes, download behavior, and API access.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('/settings/profile')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            <User className="h-4 w-4" />
            <span>Profile</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/settings/account')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 py-1.5 text-sm font-medium text-white whitespace-nowrap"
          >
            <Settings className="h-4 w-4" />
            <span>Account</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/settings/tokens')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3.5 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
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

      {error && (
        <div className="mb-5 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {message && (
        <div className="mb-5 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
          <span>{message}</span>
        </div>
      )}

      <div className="space-y-6">
        {/* Session & Auth Identity */}
        <section className="rounded-xl border border-gray-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-base font-semibold text-gray-900">
              <ShieldCheck className="h-5 w-5 text-emerald-700" />
              <h2>Identity &amp; Active Session</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/welcome')}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-600" />
              <span>Onboarding Guide</span>
            </button>
          </div>

          <dl className="mt-4 grid grid-cols-1 gap-4 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs text-gray-500">Email</dt>
              <dd className="mt-0.5 truncate font-medium text-gray-900">{user?.email || '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-gray-500">Verification Status</dt>
              <dd className="mt-0.5 font-medium text-gray-900">
                {isVerified ? 'Verified email' : 'Pending verification'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-gray-500">Sign-In Provider</dt>
              <dd className="mt-0.5 font-medium capitalize text-gray-900">{provider}</dd>
            </div>
            <div>
              <dt className="text-xs text-gray-500">Token Expires</dt>
              <dd className="mt-0.5 font-mono text-xs font-medium text-gray-900 tabular-nums">
                {sessionExpiryText}
              </dd>
            </div>
          </dl>

          <p className="mt-4 text-xs text-gray-500">
            Authentication tokens are issued by Supabase Auth for this browser session. Signing out
            clears your active local session immediately.
          </p>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigate('/settings/tokens')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>Manage API Keys</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/docs')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50"
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>Developer Docs</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign Out</span>
            </button>
          </div>
        </section>

        {/* Connected Platform Services Overview */}
        <section className="rounded-xl border border-gray-200 bg-white p-6">
          <div className="flex items-center gap-2 text-base font-semibold text-gray-900">
            <HardDrive className="h-5 w-5 text-gray-700" />
            <h2>Connected Platform Services</h2>
          </div>
          <p className="mt-1 text-xs text-gray-500">
            Read-only operational status for your workspace services.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 text-xs">
              <p className="font-semibold text-gray-900">Supabase Auth &amp; Database</p>
              <p className="mt-1 text-gray-600">
                {serviceStatus.supabaseConnected === null
                  ? 'Checking...'
                  : serviceStatus.supabaseConnected
                    ? 'Connected'
                    : serviceStatus.supabaseConfigured
                      ? 'Configured (unreachable)'
                      : 'Not configured'}
              </p>
            </div>
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 text-xs">
              <p className="font-semibold text-gray-900">AI Inference Backends</p>
              <p className="mt-1 text-gray-600 tabular-nums">
                {serviceStatus.liveProvidersCount === null
                  ? 'Checking...'
                  : serviceStatus.liveProvidersCount > 0
                    ? `${serviceStatus.liveProvidersCount} server provider(s) active`
                    : 'Browser AI & Ollama ready (server providers optional)'}
              </p>
            </div>
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 text-xs">
              <p className="font-semibold text-gray-900">Repository File Storage</p>
              <p className="mt-1 text-gray-600 tabular-nums">
                {serviceStatus.activeStorageProvider === 'cloudflare-r2'
                  ? `Cloudflare R2 connected`
                  : `Supabase Storage (${serviceStatus.maxUploadMiB ?? 50} MiB/file cap)`}
              </p>
            </div>
          </div>
        </section>

        {/* Workspace, AI Runtime & Download Preferences */}
        <form onSubmit={handleSettingsSubmit} className="space-y-5 rounded-xl border border-gray-200 bg-white p-6">
          <h2 className="text-base font-semibold text-gray-900">
            Workspace, Runtime &amp; Download Preferences
          </h2>

          <div className="space-y-3 pt-1">
            <label className="flex items-start gap-3 text-sm text-gray-800">
              <input
                type="checkbox"
                checked={emailNotifications}
                onChange={(e) => setEmailNotifications(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300"
              />
              <span>
                <span className="font-medium">Email &amp; activity notifications</span>
                <span className="block text-xs text-gray-500">
                  Receive notifications for followers, repository comments, and likes.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 text-sm text-gray-800">
              <input
                type="checkbox"
                checked={productUpdates}
                onChange={(e) => setProductUpdates(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300"
              />
              <span>
                <span className="font-medium">Product updates</span>
                <span className="block text-xs text-gray-500">
                  Occasional announcements about new HuggingMind capabilities.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 text-sm text-gray-800">
              <input
                type="checkbox"
                checked={showEmailPublicly}
                onChange={(e) => setShowEmailPublicly(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300"
              />
              <span>
                <span className="font-medium">Public contact preference</span>
                <span className="block text-xs text-gray-500">
                  Allow showing public contact preference on your profile card when enabled.
                </span>
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-gray-200 pt-4 sm:grid-cols-2">
            <div>
              <label htmlFor="default-visibility" className="mb-1.5 block text-xs font-semibold text-gray-700">
                Default Repository Visibility
              </label>
              <select
                id="default-visibility"
                value={defaultRepoVisibility}
                onChange={(e) => setDefaultRepoVisibility(e.target.value as VisibilityType)}
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              >
                <option value="public">Public</option>
                <option value="private">Private</option>
              </select>
            </div>

            <div>
              <label htmlFor="preferred-chat-model" className="mb-1.5 block text-xs font-semibold text-gray-700">
                Preferred Gateway / Chat Model
              </label>
              <input
                id="preferred-chat-model"
                type="text"
                value={preferredChatModel}
                onChange={(e) => setPreferredChatModel(e.target.value)}
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 font-mono text-xs text-gray-900 focus:border-gray-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="browser-ai-backend" className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-gray-700">
                <Cpu className="h-3.5 w-3.5 text-gray-500" />
                <span>Browser AI Execution Backend</span>
              </label>
              <select
                id="browser-ai-backend"
                value={browserBackend}
                onChange={(e) =>
                  setBrowserBackend(e.target.value as 'auto' | BrowserExecutionBackend)
                }
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              >
                <option value="auto">Auto (WebGPU when supported, else WASM)</option>
                <option value="webgpu">Prefer WebGPU</option>
                <option value="wasm">Force WebAssembly (CPU)</option>
              </select>
            </div>

            <div>
              <label htmlFor="ollama-base-url" className="mb-1.5 block text-xs font-semibold text-gray-700">
                Local Ollama Endpoint URL
              </label>
              <input
                id="ollama-base-url"
                type="url"
                value={ollamaUrl}
                onChange={(e) => setOllamaUrl(e.target.value)}
                placeholder={DEFAULT_OLLAMA_BASE_URL}
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 font-mono text-xs text-gray-900 focus:border-gray-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="download-concurrency" className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-gray-700">
                <Download className="h-3.5 w-3.5 text-gray-500" />
                <span>Concurrent File Downloads</span>
              </label>
              <select
                id="download-concurrency"
                value={downloadConcurrency}
                onChange={(e) => setDownloadConcurrency(Number(e.target.value))}
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              >
                <option value={1}>1 concurrent file</option>
                <option value={2}>2 concurrent files (default)</option>
                <option value={3}>3 concurrent files</option>
                <option value={4}>4 concurrent files</option>
              </select>
            </div>

            <div className="flex items-end pb-1">
              <label className="flex items-start gap-2.5 text-sm text-gray-800">
                <input
                  type="checkbox"
                  checked={verifyDownloadSha256}
                  onChange={(e) => setVerifyDownloadSha256(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300"
                />
                <span>
                  <span className="font-medium">Verify SHA-256 checksums</span>
                  <span className="block text-xs text-gray-500">
                    Block saving files if expected SHA-256 digest mismatches.
                  </span>
                </span>
              </label>
            </div>
          </div>

          <div className="flex justify-end border-t border-gray-200 pt-4">
            <button
              type="submit"
              disabled={settingsBusy}
              className="min-h-[40px] rounded-lg bg-gray-900 px-5 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-50"
            >
              {settingsBusy ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        </form>

        {/* Update Email Address */}
        <form onSubmit={handleEmailSubmit} className="space-y-4 rounded-xl border border-gray-200 bg-white p-6">
          <div className="flex items-center gap-2 text-base font-semibold text-gray-900">
            <Mail className="h-5 w-5 text-gray-700" />
            <h2>Update Email Address</h2>
          </div>
          <p className="text-xs text-gray-600">
            Supabase Auth sends confirmation to verify ownership before switching your account email.
          </p>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div>
              <label htmlFor="account-new-email" className="mb-1.5 block text-xs font-semibold text-gray-700">
                New email address
              </label>
              <input
                id="account-new-email"
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="new-email@example.com"
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={emailBusy || !newEmail.trim()}
              className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap"
            >
              {emailBusy ? 'Sending...' : 'Request Email Change'}
            </button>
          </div>
        </form>

        {/* Update Password */}
        <form onSubmit={handlePasswordSubmit} className="space-y-4 rounded-xl border border-gray-200 bg-white p-6">
          <div className="flex items-center gap-2 text-base font-semibold text-gray-900">
            <KeyRound className="h-5 w-5 text-gray-700" />
            <h2>Update Password</h2>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="account-new-password" className="mb-1.5 block text-xs font-semibold text-gray-700">
                New password
              </label>
              <input
                id="account-new-password"
                type="password"
                minLength={8}
                required
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="account-confirm-password" className="mb-1.5 block text-xs font-semibold text-gray-700">
                Confirm password
              </label>
              <input
                id="account-confirm-password"
                type="password"
                minLength={8}
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex justify-end border-t border-gray-200 pt-4">
            <button
              type="submit"
              disabled={passwordBusy}
              className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-50"
            >
              {passwordBusy ? 'Updating...' : 'Change Password'}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
};
