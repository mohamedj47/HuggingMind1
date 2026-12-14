import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, Clock, Eye, EyeOff, Mail } from 'lucide-react';
import {
  AuthRateLimitError,
  EMAIL_RESEND_COOLDOWN_SECONDS,
  getEmailActionCooldownSeconds,
  isEmailRateLimitError,
  useAuth,
} from '../../context/AuthContext';
import { SupabaseSetupNotice } from './SupabaseSetupNotice';

interface LoginPageProps {
  onNavigate: (path: string) => void;
  redirectTo?: string;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onNavigate, redirectTo = '/' }) => {
  const {
    isConfigured,
    configIssues,
    isAuthenticated,
    googleAuthEnabled,
    signInWithEmail,
    signInWithGoogle,
    resendVerificationEmail,
  } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);
  const [resendCooldown, setResendCooldown] = useState<number>(() =>
    getEmailActionCooldownSeconds('resend')
  );
  const [error, setError] = useState<string | null>(null);
  const [rateLimitNotice, setRateLimitNotice] = useState<{ ar: string; en: string } | null>(null);

  useEffect(() => {
    if (isAuthenticated) {
      const target = redirectTo.startsWith('/') && redirectTo !== '/login' ? redirectTo : '/';
      onNavigate(target);
    }
  }, [isAuthenticated, redirectTo, onNavigate]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfigured || submitting) return;

    setError(null);
    setResendSuccess(false);
    setSubmitting(true);

    try {
      await signInWithEmail(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (!isConfigured || googleSubmitting) return;
    setError(null);
    setGoogleSubmitting(true);
    try {
      await signInWithGoogle(redirectTo);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Google sign-in.');
      setGoogleSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    if (!email.trim() || resending || resendCooldown > 0) return;
    setResending(true);
    setResendSuccess(false);
    setRateLimitNotice(null);
    try {
      await resendVerificationEmail(email);
      setResendSuccess(true);
      setResendCooldown(
        getEmailActionCooldownSeconds('resend', email) || EMAIL_RESEND_COOLDOWN_SECONDS
      );
    } catch (err) {
      if (err instanceof AuthRateLimitError || isEmailRateLimitError(err)) {
        const wait =
          err instanceof AuthRateLimitError
            ? err.retryAfterSeconds
            : getEmailActionCooldownSeconds('resend', email) || 120;
        setResendCooldown(wait);
        setRateLimitNotice(
          err instanceof AuthRateLimitError
            ? { ar: err.arabicMessage, en: err.englishMessage }
            : {
                ar: 'تم تجاوز حد إرسال رسائل البريد الإلكتروني (over_email_send_rate_limit). يُرجى الانتظار حتى انتهاء العداد قبل إعادة الإرسال.',
                en: 'Email rate limit exceeded (over_email_send_rate_limit). Please wait until the countdown ends before resending.',
              }
        );
      } else {
        setError(err instanceof Error ? err.message : 'Unable to resend verification email.');
      }
    } finally {
      setResending(false);
    }
  };

  const showVerifyHint = error?.toLowerCase().includes('email not confirmed');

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
              Sign in to HuggingMind
            </h1>
            <p className="text-xs text-gray-600">
              Access your profile, repositories, collections, and account settings.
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
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-2">
                <p>{error}</p>
                {showVerifyHint && email.trim() && (
                  <button
                    type="button"
                    disabled={resending || resendCooldown > 0}
                    onClick={handleResendVerification}
                    className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 py-1 font-semibold text-red-900 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <Mail className="h-3.5 w-3.5" />
                    <span>
                      {resending
                        ? 'Sending...'
                        : resendCooldown > 0
                          ? `Wait ${resendCooldown}s (${resendCooldown}ث)`
                          : 'Resend verification email'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {resendSuccess && (
          <div className="mb-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
            <span>Verification link sent. Please check your inbox.</span>
          </div>
        )}

        {googleAuthEnabled && (
          <>
            <button
              type="button"
              disabled={!isConfigured || googleSubmitting}
              onClick={handleGoogleSignIn}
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
              <span>{googleSubmitting ? 'Connecting to Google...' : 'Continue with Google'}</span>
            </button>

            <div className="my-5 flex items-center gap-3 text-xs text-gray-400">
              <div className="h-px flex-1 bg-gray-200" />
              <span>or continue with email</span>
              <div className="h-px flex-1 bg-gray-200" />
            </div>
          </>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="login-email" className="mb-1.5 block text-xs font-semibold text-gray-700">
              Email address
            </label>
            <input
              id="login-email"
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
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="login-password" className="block text-xs font-semibold text-gray-700">
                Password
              </label>
              <button
                type="button"
                onClick={() => onNavigate('/forgot-password')}
                className="text-xs font-medium text-indigo-600 hover:underline"
              >
                Forgot password?
              </button>
            </div>
            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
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
            disabled={!isConfigured || submitting}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span>{submitting ? 'Signing in...' : 'Sign In'}</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>

        <p className="mt-6 text-center text-xs text-gray-600">
          New to HuggingMind?{' '}
          <a
            href="/signup"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/signup');
            }}
            className="font-semibold text-gray-900 hover:underline"
          >
            Create an account
          </a>
        </p>
      </div>
    </main>
  );
};
