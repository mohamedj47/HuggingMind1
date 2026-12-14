import React from 'react';
import { AlertTriangle, Lock } from 'lucide-react';

interface SupabaseSetupNoticeProps {
  issues: string[];
  compact?: boolean;
}

export const SupabaseSetupNotice: React.FC<SupabaseSetupNoticeProps> = ({
  issues,
  compact = false,
}) => {
  return (
    <div
      role="status"
      className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="font-semibold">Supabase Credentials Required</p>
          <p className="text-xs leading-relaxed text-amber-900">
            {issues[0] ||
              'Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in your environment and apply the SQL migrations in supabase/migrations/ to enable authentication, profiles, and avatar storage.'}
          </p>
          {!compact && (
            <div className="rounded-lg border border-amber-200 bg-white/80 p-3 font-mono text-[11px] text-amber-950">
              <div>VITE_SUPABASE_URL=https://your-project-ref.supabase.co</div>
              <div>VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...</div>
            </div>
          )}
          <div className="flex items-center gap-1.5 text-[11px] text-amber-800">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            <span>
              Never expose <code className="font-mono">service_role</code> or secret keys in client environment variables.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
