import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, CheckCircle2, Clock, KeyRound, Mail } from 'lucide-react';
import {
  AuthRateLimitError,
  EMAIL_RESEND_COOLDOWN_SECONDS,
  getEmailActionCooldownSeconds,
  isEmailRateLimitError,
  useAuth,
} from '../../context/AuthContext';
import { SupabaseSetupNotice } from './SupabaseSetupNotice';

interface ForgotPasswordPageProps {
  onNavigate: (path: string) => void;
  mode?: 'forgot' | 'reset';
}

export const ForgotPasswordPage: React.FC<ForgotPasswordPageProps> = ({
  onNavigate,
  mode = 'forgot',
}) => {
  const {
    isConfigured,
    configIssues,
    isAuthenticated,
    isPasswordRecovery,
    sendPasswordResetEmail,
    updatePassword,
  } = useAuth();

  const [email, setEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [emailSent, setEmailSent] = useState(false);
  const [passwordUpdated, setPasswordUpdated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rateLimitNotice, setRateLimitNotice] = useState<{ ar: string; en: string } | null>(null);
  const [resetCooldown, setResetCooldown] = useState<number>(() =>
    getEmailActionCooldownSeconds('reset')
  );

  const showResetForm = mode === 'reset' || isPasswordRecovery;

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResetCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resetCooldown]);

  const handleRequestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfigured || submitting || resetCooldown > 0) return;
    setError(null);
    setRateLimitNotice(null);
    setSubmitting(true);

    try {
      await sendPasswordResetEmail(email);
      setEmailSent(true);
      setResetCooldown(
        getEmailActionCooldownSeconds('reset', email) || EMAIL_RESEND_COOLDOWN_SECONDS
      );
    } catch (err) {
      if (err instanceof AuthRateLimitError || isEmailRateLimitError(err)) {
        const wait =
          err instanceof AuthRateLimitError
            ? err.retryAfterSeconds
            : getEmailActionCooldownSeconds('reset', email) || 120;
        setResetCooldown(wait);
        setRateLimitNotice(
          err instanceof AuthRateLimitError
            ? { ar: err.arabicMessage, en: err.englishMessage }
            : {
                ar: 'تم تجاوز حد إرسال رسائل البريد الإلكتروني (over_email_send_rate_limit). يُرجى الانتظار حتى انتهاء العداد قبل المحاولة مجددًا.',
                en: 'Email rate limit exceeded (over_email_send_rate_limit). Please wait until the countdown ends before trying again.',
              }
        );
      } else {
        setError(err instanceof Error ? err.message : 'Unable to send password recovery email.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfigured || submitting) return;
    setError(null);
    setRateLimitNotice(null);

    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      await updatePassword(newPassword);
      setPasswordUpdated(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex flex-1 items-center justify-center bg-gray-50/70 px-4 py-12 sm:px-6">
      <div className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-6 sm:p-8">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-50">
            <KeyRound className="h-5 w-5 text-gray-800" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-gray-900">
              {showResetForm ? 'Set a new password' : 'Reset your password'}
            </h1>
            <p className="text-xs text-gray-600">
              {showResetForm
                ? 'Choose a strong password for your HuggingMind account.'
                : 'Enter your email and we will send you a password recovery link.'}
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
                {resetCooldown > 0 && (
                  <p className="font-semibold text-amber-950">
                    Retry available in {resetCooldown}s / إعادة المحاولة متاحة خلال {resetCooldown} ثانية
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

        {showResetForm ? (
          passwordUpdated ? (
            <div className="space-y-4 text-center">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <p className="text-sm text-gray-700">
                Your HuggingMind password has been updated.
              </p>
              <button
                type="button"
                onClick={() => onNavigate(isAuthenticated ? '/settings/account' : '/login')}
                className="min-h-[42px] w-full rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
              >
                Continue
              </button>
            </div>
          ) : !isAuthenticated && isConfigured ? (
            <div className="space-y-4">
              <p className="text-sm text-gray-600">
                Open the password recovery link sent to your email to verify your session before setting a new password.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/forgot-password')}
                className="min-h-[42px] w-full rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
              >
                Request a new recovery link
              </button>
            </div>
          ) : (
            <form onSubmit={handleUpdatePassword} className="space-y-4">
              <div>
                <label htmlFor="reset-new-password" className="mb-1.5 block text-xs font-semibold text-gray-700">
                  New password
                </label>
                <input
                  id="reset-new-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="reset-confirm-password" className="mb-1.5 block text-xs font-semibold text-gray-700">
                  Confirm new password
                </label>
                <input
                  id="reset-confirm-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your new password"
                  className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={!isConfigured || submitting}
                className="min-h-[44px] w-full rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-50"
              >
                {submitting ? 'Updating password...' : 'Update Password'}
              </button>
            </form>
          )
        ) : emailSent ? (
          <div className="space-y-4 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
              <Mail className="h-5 w-5" />
            </div>
            <p className="text-sm text-gray-700">
              If an account exists for <strong>{email}</strong>, a password reset link is on its way.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('/login')}
              className="min-h-[42px] w-full rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
            >
              Back to Sign In
            </button>
          </div>
        ) : (
          <form onSubmit={handleRequestReset} className="space-y-4">
            <div>
              <label htmlFor="forgot-email" className="mb-1.5 block text-xs font-semibold text-gray-700">
                Email address
              </label>
              <input
                id="forgot-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={!isConfigured || submitting || resetCooldown > 0}
              className="min-h-[44px] w-full rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting
                ? 'Sending recovery link...'
                : resetCooldown > 0
                  ? `Wait ${resetCooldown}s (${resetCooldown}ث)`
                  : 'Send Reset Link'}
            </button>
          </form>
        )}

        <div className="mt-6 border-t border-gray-200 pt-4">
          <button
            type="button"
            onClick={() => onNavigate('/login')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-gray-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Sign In</span>
          </button>
        </div>
      </div>
    </main>
  );
};
