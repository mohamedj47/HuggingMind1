import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Flag, Loader2, LogIn, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ModerationServiceError,
  REPORT_REASONS,
  submitContentReport,
} from '../../services/moderationService';
import type { ReportReason, ReportTargetType } from '../../types/database';

interface ReportContentModalProps {
  isOpen: boolean;
  targetType: ReportTargetType;
  targetId: string;
  targetLabel: string;
  redirectPath: string;
  onClose: () => void;
  onNavigate: (path: string) => void;
}

const TARGET_NOUN: Record<ReportTargetType, string> = {
  repository: 'Repository',
  comment: 'Comment',
  profile: 'User Profile',
};

export const ReportContentModal: React.FC<ReportContentModalProps> = ({
  isOpen,
  targetType,
  targetId,
  targetLabel,
  redirectPath,
  onClose,
  onNavigate,
}) => {
  const { isAuthenticated } = useAuth();
  const [reason, setReason] = useState<ReportReason>('spam');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setReason('spam');
    setDetails('');
    setError(null);
    setSubmitted(false);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, targetId, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || submitted) return;
    setSubmitting(true);
    setError(null);

    try {
      await submitContentReport({
        targetType,
        targetId,
        targetLabel,
        reason,
        details: details.trim() || undefined,
      });
      setSubmitted(true);
    } catch (err) {
      if (err instanceof ModerationServiceError) {
        if (err.code === 'DUPLICATE_OPEN_REPORT') {
          setError('You already have an open report under review for this item.');
        } else if (err.code === 'SCHEMA_MISSING') {
          setError(
            'Community moderation database migration (202612090001_community_moderation.sql) has not been applied yet.'
          );
        } else {
          setError(err.message);
        }
      } else {
        setError(err instanceof Error ? err.message : 'Unable to submit report.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/50 p-4"
    >
      <div className="w-full max-w-lg rounded-2xl border border-gray-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <Flag className="h-4 w-4 text-red-600" />
            <h2 id="report-modal-title" className="text-base font-bold text-gray-900">
              Report {TARGET_NOUN[targetType]}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close report dialog"
            className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5">
          <p className="mb-4 text-xs text-gray-600">
            Target:{' '}
            <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-gray-900">
              {targetLabel}
            </code>
          </p>

          {!isAuthenticated ? (
            <div className="space-y-4 rounded-xl border border-gray-200 bg-gray-50 p-4">
              <p className="text-sm text-gray-700">
                Sign in with your HuggingMind account so moderation teams can verify and track your report.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigate(`/login?redirect=${encodeURIComponent(redirectPath)}`);
                  }}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-gray-800"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>Sign In</span>
                </button>
              </div>
            </div>
          ) : submitted ? (
            <div className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
                <div>
                  <p className="font-semibold">Report submitted for moderation review</p>
                  <p className="mt-1 text-xs text-emerald-800">
                    Thank you for helping keep HuggingMind safe. Moderators review open reports in the safety queue.
                  </p>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[36px] rounded-lg bg-gray-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-gray-800"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              <fieldset className="space-y-2">
                <legend className="text-xs font-semibold tracking-wider text-gray-500 uppercase">
                  Select a reason
                </legend>
                <div className="space-y-2 pt-1">
                  {REPORT_REASONS.map((option) => (
                    <label
                      key={option.id}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors ${
                        reason === option.id
                          ? 'border-gray-900 bg-gray-50'
                          : 'border-gray-200 hover:bg-gray-50/70'
                      }`}
                    >
                      <input
                        type="radio"
                        name="report-reason"
                        value={option.id}
                        checked={reason === option.id}
                        onChange={() => setReason(option.id)}
                        className="mt-0.5 h-4 w-4 text-gray-900"
                      />
                      <div className="min-w-0">
                        <span className="block text-sm font-medium text-gray-900">
                          {option.label}
                        </span>
                        <span className="block text-xs text-gray-500">{option.description}</span>
                      </div>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div>
                <label
                  htmlFor="report-details-input"
                  className="mb-1.5 block text-xs font-semibold text-gray-700"
                >
                  Additional context (optional)
                </label>
                <textarea
                  id="report-details-input"
                  rows={3}
                  maxLength={1000}
                  value={details}
                  onChange={(e) => setDetails(e.target.value)}
                  placeholder="Describe what appears unsafe, misleading, or against guidelines..."
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
                />
                <p className="mt-1 text-right text-[11px] text-gray-400 tabular-nums">
                  {details.length}/1000
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={onClose}
                  className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-red-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Submitting...</span>
                    </>
                  ) : (
                    <>
                      <Flag className="h-3.5 w-3.5" />
                      <span>Submit Report</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
