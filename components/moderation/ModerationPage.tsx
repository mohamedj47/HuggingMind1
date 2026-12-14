import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Flag,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  ModerationServiceError,
  fetchModerationQueueClient,
  submitModerationActionClient,
  type ModerationQueueBundle,
} from '../../services/moderationService';
import type {
  ContentReportRow,
  ModerationActionType,
  ReportStatus,
} from '../../types/database';

interface ModerationPageProps {
  onNavigate: (path: string) => void;
}

const STATUS_TABS: Array<{ id: ReportStatus | 'all'; label: string }> = [
  { id: 'all', label: 'All Reports' },
  { id: 'open', label: 'Open' },
  { id: 'reviewing', label: 'Reviewing' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'dismissed', label: 'Dismissed' },
];

export const ModerationPage: React.FC<ModerationPageProps> = ({ onNavigate }) => {
  const [statusFilter, setStatusFilter] = useState<ReportStatus | 'all'>('open');
  const [bundle, setBundle] = useState<ModerationQueueBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyReportId, setBusyReportId] = useState<string | null>(null);
  const [notesByReport, setNotesByReport] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    setSchemaMissing(false);
    try {
      const data = await fetchModerationQueueClient(statusFilter);
      setBundle(data);
    } catch (err) {
      if (err instanceof ModerationServiceError) {
        if (err.statusCode === 403 || err.code === 'FORBIDDEN') {
          setForbidden(true);
        } else if (err.code === 'SCHEMA_MISSING') {
          setSchemaMissing(true);
          setError(err.message);
        } else {
          setError(err.message);
        }
      } else {
        setError(err instanceof Error ? err.message : 'Unable to load moderation queue.');
      }
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const handleAction = async (
    report: ContentReportRow,
    action: ModerationActionType,
    nextStatus: ReportStatus
  ) => {
    setBusyReportId(report.id);
    setError(null);
    setNotice(null);
    try {
      const reason = notesByReport[report.id]?.trim() || undefined;
      await submitModerationActionClient({
        reportId: report.id,
        targetType: report.target_type,
        targetId: report.target_id,
        action,
        reason,
        nextStatus,
      });
      setNotice(`Recorded moderation action "${action}" on ${report.target_type}.`);
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to apply moderation action.');
    } finally {
      setBusyReportId(null);
    }
  };

  if (loading && !bundle) {
    return (
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 sm:px-6">
        <div className="flex items-center gap-2 text-sm text-gray-600">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Verifying moderation permissions and loading safety queue...</span>
        </div>
      </main>
    );
  }

  if (forbidden) {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center px-4 py-16 text-center">
        <ShieldAlert className="mb-3 h-11 w-11 text-red-600" />
        <p className="font-mono text-xs font-semibold tracking-wider text-red-700 uppercase">
          403 · Forbidden
        </p>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">
          Moderator privileges required
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-gray-600">
          This moderation console is restricted on the server to accounts holding a verified{' '}
          <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs text-gray-900">
            moderator
          </code>{' '}
          or{' '}
          <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs text-gray-900">
            admin
          </code>{' '}
          role in <code className="font-mono text-xs">public.profiles</code>. Moderator privileges
          cannot be granted from the browser UI.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
          >
            Back to Home
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/settings/account')}
            className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
          >
            Account Settings
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-gray-200 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-emerald-700" />
            <h1 className="text-2xl font-bold tracking-tight text-gray-900">
              Community Safety &amp; Moderation Console
            </h1>
          </div>
          <p className="mt-1 text-sm text-gray-600">
            Review reported repositories, comments, and user profiles with full server-side audit logging.
            {bundle?.role && (
              <span className="ml-2 font-mono text-xs text-gray-500">
                Role: {bundle.role}
              </span>
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadQueue()}
          disabled={loading}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Queue</span>
        </button>
      </div>

      {schemaMissing && (
        <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-semibold">Moderation migration not applied yet</p>
          <p className="mt-1 text-xs leading-relaxed">
            Run <code className="font-mono">supabase/migrations/202612090001_community_moderation.sql</code> in
            your Supabase SQL Editor before managing reports in production.
          </p>
        </div>
      )}

      {error && !schemaMissing && (
        <div className="mb-5 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="mb-5 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <div className="mb-5 flex flex-wrap items-center gap-2">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setStatusFilter(tab.id)}
            className={`min-h-[36px] rounded-lg border px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              statusFilter === tab.id
                ? 'border-gray-900 bg-gray-900 text-white'
                : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <section aria-label="Content reports queue" className="space-y-4">
        {!bundle || bundle.reports.length === 0 ? (
          <div className="rounded-2xl border border-gray-200 bg-gray-50 p-10 text-center">
            <Flag className="mx-auto mb-2.5 h-8 w-8 text-gray-400" />
            <h2 className="text-base font-semibold text-gray-900">No reports in this view</h2>
            <p className="mt-1 text-xs text-gray-600">
              Try switching status filters or check back later when community members submit reports.
            </p>
          </div>
        ) : (
          bundle.reports.map((report) => {
            const busy = busyReportId === report.id;
            return (
              <article
                key={report.id}
                className="rounded-2xl border border-gray-200 bg-white p-5 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
                      <span className="font-mono font-semibold uppercase text-gray-900">
                        {report.target_type}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-gray-700">
                        Status: <strong className="uppercase">{report.status}</strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Reason:{' '}
                        <strong className="font-semibold text-gray-900">{report.reason}</strong>
                      </span>
                    </div>
                    <h2 className="mt-1 font-mono text-sm font-semibold text-gray-900">
                      {report.target_label || report.target_id}
                    </h2>
                    <p className="mt-0.5 text-xs text-gray-500 tabular-nums">
                      Target ID: <code className="font-mono">{report.target_id}</code> · Reported by{' '}
                      <code className="font-mono">
                        @{report.reporter_username || report.reporter_id.slice(0, 8)}
                      </code>{' '}
                      on {new Date(report.created_at).toLocaleString('en-US')}
                    </p>
                  </div>
                </div>

                {report.details && (
                  <p className="rounded-xl border border-gray-100 bg-gray-50 p-3 text-sm text-gray-800 whitespace-pre-wrap">
                    {report.details}
                  </p>
                )}

                {report.resolution_note && (
                  <p className="text-xs text-gray-600">
                    <span className="font-semibold">Latest resolution note:</span>{' '}
                    {report.resolution_note}
                  </p>
                )}

                <div className="flex flex-col gap-3 border-t border-gray-100 pt-3 sm:flex-row sm:items-center sm:justify-between">
                  <input
                    type="text"
                    value={notesByReport[report.id] || ''}
                    onChange={(e) =>
                      setNotesByReport((prev) => ({ ...prev, [report.id]: e.target.value }))
                    }
                    placeholder="Optional moderator note (recorded in audit log)..."
                    className="h-9 flex-1 rounded-lg border border-gray-200 px-3 text-xs text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
                  />

                  <div className="flex flex-wrap items-center gap-2">
                    {report.target_type === 'repository' && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAction(report, 'hide_repository', 'resolved')}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                        >
                          <EyeOff className="h-3.5 w-3.5" />
                          <span>Hide Repo</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAction(report, 'unhide_repository', 'resolved')}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-60"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Unhide Repo</span>
                        </button>
                      </>
                    )}

                    {report.target_type === 'comment' && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAction(report, 'remove_comment', 'resolved')}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                        >
                          <EyeOff className="h-3.5 w-3.5" />
                          <span>Hide Comment</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAction(report, 'restore_comment', 'resolved')}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-60"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Restore Comment</span>
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAction(report, 'warn', 'resolved')}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60"
                    >
                      <span>Resolve &amp; Warn</span>
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAction(report, 'dismiss', 'dismissed')}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>Dismiss</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </section>

      {bundle && bundle.actions.length > 0 && (
        <section aria-label="Moderation audit log" className="mt-10 rounded-2xl border border-gray-200 bg-white p-5">
          <h2 className="text-base font-bold text-gray-900">Recent Moderation Audit Log</h2>
          <p className="mt-0.5 text-xs text-gray-500">
            Immutable server-side record of moderation decisions.
          </p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-gray-200 text-gray-500">
                  <th className="py-2 pr-4 font-semibold">Timestamp</th>
                  <th className="py-2 pr-4 font-semibold">Moderator</th>
                  <th className="py-2 pr-4 font-semibold">Action</th>
                  <th className="py-2 pr-4 font-semibold">Target</th>
                  <th className="py-2 font-semibold">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 tabular-nums">
                {bundle.actions.map((act) => (
                  <tr key={act.id}>
                    <td className="py-2.5 pr-4 whitespace-nowrap text-gray-600">
                      {new Date(act.created_at).toLocaleString('en-US')}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-gray-900">
                      @{act.moderator_username || act.moderator_id.slice(0, 8)}
                    </td>
                    <td className="py-2.5 pr-4 font-mono font-semibold text-gray-900">
                      {act.action}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-gray-600">
                      {act.target_type}:{act.target_id.slice(0, 8)}
                    </td>
                    <td className="py-2.5 text-gray-700">{act.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  );
};
