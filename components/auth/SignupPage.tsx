import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, Clock, Eye, EyeOff, Mail } from 'lucide-react';
import {
  AuthRateLimitError,
  EMAIL_RESEND_COOLDOWN_SECONDS,
  getEmailActionCooldownSeconds,
  isEmailRateLimitError,
  useAuth,
  USERNAME_REGEX,
} from '../../context/AuthContext';
import { SupabaseSetupNotice } from './SupabaseSetupNotice';

interface SignupPageProps {
  onNavigate: (path: string) => void;
}

export const SignupPage: React.FC<SignupPageProps> = ({ onNavigate }) => {
  const {
    isConfigured,
    configIssues,
    isAuthenticated,
    googleAuthEnabled,
    signUpWithEmail,
    signInWithGoogle,
    checkUsernameAvailable,
    resendVerificationEmail,
  } = useAuth();

  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [usernameStatus, setUsernameStatus] = useState<
    'idle' | 'checking' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rateLimitNotice, setRateLimitNotice] = useState<{ ar: string; en: string } | null>(null);
  const [verificationSentTo, setVerificationSentTo] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);
  const [signupCooldown, setSignupCooldown] = useState<number>(() =>
    getEmailActionCooldownSeconds('signup')
  );
  const [resendCooldown, setResendCooldown] = useState<number>(() =>
    getEmailActionCooldownSeconds('resend')
  );

  useEffect(() => {
    if (isAuthenticated) {
      onNavigate('/');
    }
  }, [isAuthenticated, onNavigate]);

  useEffect(() => {
    if (signupCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setSignupCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [signupCooldown]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    const cleaned = username.trim().toLowerCase();
    if (!cleaned) {
      setUsernameStatus('idle');
      return;
    }
    if (!USERNAME_REGEX.test(cleaned)) {
      setUsernameStatus('invalid');
      return;
    }
    if (!isConfigured) {
      setUsernameStatus('idle');
      return;
    }

    setUsernameStatus('checking');
    const timer = window.setTimeout(async () => {
      try {
        const available = await checkUsernameAvailable(cleaned);
        setUsernameStatus(available ? 'available' : 'taken');
      } catch {
        setUsernameStatus('idle');
      }
    }, 350);

    return () => window.clearTimeout(timer);
  }, [username, isConfigured, checkUsernameAvailable]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfigured || submitting || signupCooldown > 0) return;

    setError(null);
    setRateLimitNotice(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (!USERNAME_REGEX.test(username.trim().toLowerCase())) {
      setError(
        'Username must be 3–39 characters, start with a letter or number, and use lowercase letters, numbers, hyphens, or underscores.'
      );
      return;
    }

    setSubmitting(true);
    try {
      const result = await signUpWithEmail({
        email,
        password,
        username,
        fullName,
      });
      if (result.needsEmailVerification) {
        setVerificationSentTo(result.email);
        setResendCooldown(
          getEmailActionCooldownSeconds('resend', result.email) || EMAIL_RESEND_COOLDOWN_SECONDS
        );
      } else {
        onNavigate('/settings/profile');
      }
    } catch (err) {
      if (err instanceof AuthRateLimitError || isEmailRateLimitError(err)) {
        const wait =
          err instanceof AuthRateLimitError
            ? err.retryAfterSeconds
            : getEmailActionCooldownSeconds('signup', email) || 120;
        setSignupCooldown(wait);
        setRateLimitNotice(
          err instanceof AuthRateLimitError
            ? { ar: err.arabicMessage, en: err.englishMessage }
            : {
                ar: 'تم تجاوز حد إرسال رسائل البريد الإلكتروني (over_email_send_rate_limit). يُرجى الانتظار حتى انتهاء العداد قبل المحاولة مجددًا.',
                en: 'Email rate limit exceeded (over_email_send_rate_limit). Please wait until the countdown finishes before trying again.',
              }
        );
      } else {
        setError(err instanceof Error ? err.message : 'Unable to create account.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignup = async () => {
    if (!isConfigured || googleSubmitting) return;
    setError(null);
    setRateLimitNotice(null);
    setGoogleSubmitting(true);
    try {
      await signInWithGoogle('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Google sign-up.');
      setGoogleSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (!verificationSentTo || resending || resendCooldown > 0) return;
    setError(null);
    setRateLimitNotice(null);
    setResendSuccess(false);
    setResending(true);
    try {
      await resendVerificationEmail(verificationSentTo);
      setResendSuccess(true);
      setResendCooldown(
        getEmailActionCooldownSeconds('resend', verificationSentTo) || EMAIL_RESEND_COOLDOWN_SECONDS
      );
    } catch (err) {
      if (err instanceof AuthRateLimitError || isEmailRateLimitError(err)) {
        const wait =
          err instanceof AuthRateLimitError
            ? err.retryAfterSeconds
            : getEmailActionCooldownSeconds('resend', verificationSentTo) || 120;
        setResendCooldown(wait);
        setRateLimitNotice(
          err instanceof AuthRateLimitError
            ? { ar: err.arabicMessage, en: err.englishMessage }
            : {
                ar: 'تم تجاوز حد إرسال رسائل البريد الإلكتروني (over_email_send_rate_limit). يُرجى الانتظار حتى انتهاء العداد قبل إعادة الإرسال.',
                en: 'Email rate limit exceeded (over_email_send_rate_limit). Please wait until the countdown finishes before resending.',
              }
        );
      } else {
        setError(err instanceof Error ? err.message : 'Unable to resend verification email.');
      }
    } finally {
      setResending(false);
    }
  };

  if (verificationSentTo) {
    return (
      <main className="flex flex-1 items-center justify-center bg-gray-50/70 px-4 py-12 sm:px-6">
        <div className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-6 text-center sm:p-8">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50">
            <Mail className="h-6 w-6 text-emerald-700" />
          </div>
          <h1 className="text-xl font-bold text-gray-900">Verify your email address</h1>
          <p className="mt-2 text-sm leading-relaxed text-gray-600">
            We sent a confirmation link to <strong className="text-gray-900">{verificationSentTo}</strong>.
            Open the link in your inbox to activate your HuggingMind profile.
          </p>

          {rateLimitNotice && (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-left text-xs text-amber-950">
              <div className="flex items-start gap-2">
                <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div className="space-y-1.5">
                  <p dir="rtl" className="text-right font-medium leading-relaxed">
                    {rateLimitNotice.ar}
                  </p>
                  <p className="leading-relaxed text-amber-900">{rateLimitNotice.en}</p>
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-left text-xs text-red-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {resendSuccess && (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-left text-xs text-emerald-900">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>A new verification email has been sent. Please check your inbox.</span>
            </div>
          )}

          <div className="mt-6 flex flex-col gap-2.5">
            <button
              type="button"
              disabled={resending || resendCooldown > 0}
              onClick={handleResend}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {resendCooldown > 0 && <Clock className="h-4 w-4 shrink-0 text-gray-500" />}
              <span>
                {resending
                  ? 'Sending confirmation link...'
                  : resendCooldown > 0
                    ? `Resend available in ${resendCooldown}s (${resendCooldown}ث)`
                    : 'Resend verification email'}
              </span>
            </button>
            <a
              href="/login"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/login');
              }}
              className="flex min-h-[42px] w-full items-center justify-center rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
            >
              Back to Sign In
            </a>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="flex flex-1 items-center justify-center bg-gray-50/70 px-4 py-12 sm:px-6">
      <div className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-6 sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <img
            src="/assets/logos/huggingmind-logo.svg"
            alt="HuggingMind"
            className="h-9 w-9 shrink-0"
          />
          <div>
            <h1 className="text-xl font-bold tracking-tight text-gray-900">
              Create a HuggingMind account
            </h1>
            <p className="text-xs text-gray-600">
              Join the community to customize your profile and manage AI assets.
            </p>
          </div>
        </div>

        {!isConfigured && (
          <div className="mb-5">
            <SupabaseSetupNotice issues={configIssues} compact />
          </div>
        )}

        {rateLimitNotice && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950">
            <div className="flex items-start gap-2">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div className="space-y-1.5">
                <p dir="rtl" className="text-right font-medium leading-relaxed">
                  {rateLimitNotice.ar}
                </p>
                <p className="leading-relaxed text-amber-900">{rateLimitNotice.en}</p>
                {signupCooldown > 0 && (
                  <p className="font-semibold text-amber-950">
                    Retry available in {signupCooldown}s / إعادة المحاولة متاحة خلال {signupCooldown} ثانية
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {googleAuthEnabled && (
          <>
            <button
              type="button"
              disabled={!isConfigured || googleSubmitting}
              onClick={handleGoogleSignup}
              className="flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
              <span>{googleSubmitting ? 'Connecting to Google...' : 'Sign up with Google'}</span>
            </button>

            <div className="my-5 flex items-center gap-3 text-xs text-gray-400">
              <div className="h-px flex-1 bg-gray-200" />
              <span>or register with email</span>
              <div className="h-px flex-1 bg-gray-200" />
            </div>
          </>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="signup-username" className="mb-1.5 block text-xs font-semibold text-gray-700">
              Username
            </label>
            <input
              id="signup-username"
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value.toLowerCase())}
              placeholder="jane_doe"
              className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 font-mono text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
            />
            <div className="mt-1 min-h-[16px] text-[11px]">
              {usernameStatus === 'checking' && (
                <span className="text-gray-500">Checking availability...</span>
              )}
              {usernameStatus === 'available' && (
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <CheckCircle2 className="h-3 w-3" />
                  Username is available
                </span>
              )}
              {usernameStatus === 'taken' && (
                <span className="text-red-600">This username is already taken.</span>
              )}
              {usernameStatus === 'invalid' && (
                <span className="text-amber-700">
                  Use 3–39 lowercase letters, numbers, hyphens, or underscores.
                </span>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="signup-fullname" className="mb-1.5 block text-xs font-semibold text-gray-700">
              Full name <span className="font-normal text-gray-400">(optional)</span>
            </label>
            <input
              id="signup-fullname"
              type="text"
              autoComplete="name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Jane Doe"
              className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="signup-email" className="mb-1.5 block text-xs font-semibold text-gray-700">
              Email address
            </label>
            <input
              id="signup-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="signup-password" className="mb-1.5 block text-xs font-semibold text-gray-700">
              Password
            </label>
            <div className="relative">
              <input
                id="signup-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="h-11 w-full rounded-lg border border-gray-300 bg-white pr-10 pl-3 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded text-gray-400 hover:text-gray-700"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={!isConfigured || submitting || signupCooldown > 0 || usernameStatus === 'taken'}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span>
              {submitting
                ? 'Creating account...'
                : signupCooldown > 0
                  ? `Wait ${signupCooldown}s (${signupCooldown}ث)`
                  : 'Create Account'}
            </span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>

        <p className="mt-6 text-center text-xs text-gray-600">
          Already have an account?{' '}
          <a
            href="/login"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/login');
            }}
            className="font-semibold text-gray-900 hover:underline"
          >
            Sign in
          </a>
        </p>
      </div>
    </main>
  );
};
