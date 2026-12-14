import type {
  ContentReportRow,
  ModerationActionRow,
  ModerationActionType,
  ProfileRole,
  ReportReason,
  ReportStatus,
  ReportTargetType,
} from '../types/database.ts';
import { getSupabaseClient } from '../lib/supabase.ts';

export const REPORT_REASONS: Array<{
  id: ReportReason;
  label: string;
  description: string;
}> = [
  {
    id: 'malware_or_unsafe_weights',
    label: 'Malware or unsafe model files',
    description: 'Malicious payloads, unsafe serialized pickle code, or harmful executable files.',
  },
  {
    id: 'spam',
    label: 'Spam or deceptive content',
    description: 'Automated promotion, misleading placeholders, or SEO manipulation.',
  },
  {
    id: 'harassment',
    label: 'Harassment or abusive conduct',
    description: 'Targeted abuse, hate speech, or personal threats.',
  },
  {
    id: 'copyright',
    label: 'Copyright or license violation',
    description: 'Unauthorized redistribution violating license or IP terms.',
  },
  {
    id: 'misinformation',
    label: 'Impersonation or harmful misinformation',
    description: 'Impersonating an author/organization or deceptive safety claims.',
  },
  {
    id: 'other',
    label: 'Other safety concern',
    description: 'Any other trust, safety, or policy issue.',
  },
];

export const VALID_TARGET_TYPES = new Set<ReportTargetType>(['repository', 'comment', 'profile']);
export const VALID_REPORT_REASONS = new Set<ReportReason>(REPORT_REASONS.map((r) => r.id));
export const VALID_MODERATION_ACTIONS = new Set<ModerationActionType>([
  'dismiss',
  'warn',
  'hide_repository',
  'unhide_repository',
  'remove_comment',
  'restore_comment',
  'note',
]);
export const VALID_REPORT_STATUSES = new Set<ReportStatus>([
  'open',
  'reviewing',
  'resolved',
  'dismissed',
]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class ModerationServiceError extends Error {
  public readonly statusCode: number;
  public readonly code:
    | 'INVALID_INPUT'
    | 'FORBIDDEN'
    | 'SCHEMA_MISSING'
    | 'DUPLICATE_OPEN_REPORT'
    | 'NOT_FOUND'
    | 'UNAVAILABLE';

  constructor(
    message: string,
    statusCode: number,
    code: ModerationServiceError['code']
  ) {
    super(message);
    this.name = 'ModerationServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function canModerateRole(role: unknown): boolean {
  return role === 'moderator' || role === 'admin';
}

export interface ValidatedReportInput {
  targetType: ReportTargetType;
  targetId: string;
  targetLabel: string | null;
  reason: ReportReason;
  details: string | null;
}

export function validateReportPayload(raw: unknown): ValidatedReportInput {
  const payload = (raw && typeof raw === 'object' ? raw : {}) as {
    targetType?: unknown;
    targetId?: unknown;
    targetLabel?: unknown;
    reason?: unknown;
    details?: unknown;
  };

  const targetType = typeof payload.targetType === 'string' ? payload.targetType.trim() : '';
  if (!VALID_TARGET_TYPES.has(targetType as ReportTargetType)) {
    throw new ModerationServiceError(
      'Invalid report target type. Expected repository, comment, or profile.',
      400,
      'INVALID_INPUT'
    );
  }

  const targetId = typeof payload.targetId === 'string' ? payload.targetId.trim() : '';
  if (!UUID_REGEX.test(targetId)) {
    throw new ModerationServiceError(
      'Invalid targetId UUID format.',
      400,
      'INVALID_INPUT'
    );
  }

  const reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
  if (!VALID_REPORT_REASONS.has(reason as ReportReason)) {
    throw new ModerationServiceError(
      'Invalid report reason selected.',
      400,
      'INVALID_INPUT'
    );
  }

  const rawLabel = typeof payload.targetLabel === 'string' ? payload.targetLabel.trim() : '';
  const targetLabel = rawLabel ? rawLabel.slice(0, 240) : null;

  const rawDetails = typeof payload.details === 'string' ? payload.details.trim() : '';
  if (rawDetails.length > 1000) {
    throw new ModerationServiceError(
      'Report details must be 1000 characters or fewer.',
      400,
      'INVALID_INPUT'
    );
  }

  return {
    targetType: targetType as ReportTargetType,
    targetId,
    targetLabel,
    reason: reason as ReportReason,
    details: rawDetails || null,
  };
}

export interface ValidatedModerationActionInput {
  reportId: string | null;
  targetType: ReportTargetType;
  targetId: string;
  action: ModerationActionType;
  reason: string | null;
  nextStatus: ReportStatus;
}

export function validateModerationActionPayload(raw: unknown): ValidatedModerationActionInput {
  const payload = (raw && typeof raw === 'object' ? raw : {}) as {
    reportId?: unknown;
    targetType?: unknown;
    targetId?: unknown;
    action?: unknown;
    reason?: unknown;
    nextStatus?: unknown;
  };

  const action = typeof payload.action === 'string' ? payload.action.trim() : '';
  if (!VALID_MODERATION_ACTIONS.has(action as ModerationActionType)) {
    throw new ModerationServiceError('Unsupported moderation action.', 400, 'INVALID_INPUT');
  }

  const targetType = typeof payload.targetType === 'string' ? payload.targetType.trim() : '';
  if (!VALID_TARGET_TYPES.has(targetType as ReportTargetType)) {
    throw new ModerationServiceError('Invalid moderation target type.', 400, 'INVALID_INPUT');
  }

  const targetId = typeof payload.targetId === 'string' ? payload.targetId.trim() : '';
  if (!UUID_REGEX.test(targetId)) {
    throw new ModerationServiceError('Invalid moderation target UUID.', 400, 'INVALID_INPUT');
  }

  let reportId: string | null = null;
  if (typeof payload.reportId === 'string' && payload.reportId.trim()) {
    const cleaned = payload.reportId.trim();
    if (!UUID_REGEX.test(cleaned)) {
      throw new ModerationServiceError('Invalid reportId UUID.', 400, 'INVALID_INPUT');
    }
    reportId = cleaned;
  }

  if (
    (action === 'hide_repository' || action === 'unhide_repository') &&
    targetType !== 'repository'
  ) {
    throw new ModerationServiceError(
      'Repository visibility actions require a repository target.',
      400,
      'INVALID_INPUT'
    );
  }

  if (
    (action === 'remove_comment' || action === 'restore_comment') &&
    targetType !== 'comment'
  ) {
    throw new ModerationServiceError(
      'Comment moderation actions require a comment target.',
      400,
      'INVALID_INPUT'
    );
  }

  const reasonRaw = typeof payload.reason === 'string' ? payload.reason.trim() : '';
  if (reasonRaw.length > 1000) {
    throw new ModerationServiceError(
      'Moderation note must be 1000 characters or fewer.',
      400,
      'INVALID_INPUT'
    );
  }

  let nextStatus: ReportStatus =
    action === 'dismiss' ? 'dismissed' : action === 'note' ? 'reviewing' : 'resolved';
  if (
    typeof payload.nextStatus === 'string' &&
    VALID_REPORT_STATUSES.has(payload.nextStatus.trim() as ReportStatus)
  ) {
    nextStatus = payload.nextStatus.trim() as ReportStatus;
  }

  return {
    reportId,
    targetType: targetType as ReportTargetType,
    targetId,
    action: action as ModerationActionType,
    reason: reasonRaw || null,
    nextStatus,
  };
}

export interface ModerationQueueBundle {
  role: ProfileRole;
  reports: Array<
    ContentReportRow & {
      reporter_username?: string | null;
    }
  >;
  actions: Array<
    ModerationActionRow & {
      moderator_username?: string | null;
    }
  >;
}

export interface ModerationStoreAdapter {
  getUserRole(userId: string): Promise<ProfileRole | null>;
  createReport(
    reporterId: string,
    input: ValidatedReportInput
  ): Promise<ContentReportRow>;
  listQueue(statusFilter?: ReportStatus | 'all'): Promise<{
    reports: ModerationQueueBundle['reports'];
    actions: ModerationQueueBundle['actions'];
  }>;
  applyAction(
    moderatorId: string,
    input: ValidatedModerationActionInput
  ): Promise<{
    actionRecord: ModerationActionRow;
    updatedReport: ContentReportRow | null;
  }>;
}

export function isSchemaMissingError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === '42P01' || err.code === '42703' || err.code === 'PGRST205') {
    return true;
  }
  const msg = (err.message || '').toLowerCase();
  return (
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

async function getBrowserAccessToken(): Promise<string> {
  const client = getSupabaseClient();
  if (!client) {
    throw new ModerationServiceError(
      'Supabase client is not configured in this preview.',
      503,
      'UNAVAILABLE'
    );
  }
  const {
    data: { session },
  } = await client.auth.getSession();
  if (!session?.access_token) {
    throw new ModerationServiceError(
      'Please sign in to perform this action.',
      401,
      'FORBIDDEN'
    );
  }
  return session.access_token;
}

export async function submitContentReport(input: {
  targetType: ReportTargetType;
  targetId: string;
  targetLabel?: string;
  reason: ReportReason;
  details?: string;
}): Promise<ContentReportRow> {
  const validated = validateReportPayload(input);
  const accessToken = await getBrowserAccessToken();

  const response = await fetch('/api/reports', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(validated),
  });

  const payload = (await response.json().catch(() => ({}))) as {
    report?: ContentReportRow;
    error?: string;
    code?: ModerationServiceError['code'];
  };

  if (!response.ok || !payload.report) {
    throw new ModerationServiceError(
      payload.error || 'Unable to submit content report.',
      response.status,
      payload.code || (response.status === 409 ? 'DUPLICATE_OPEN_REPORT' : 'UNAVAILABLE')
    );
  }

  return payload.report;
}

export async function fetchModerationQueueClient(
  statusFilter: ReportStatus | 'all' = 'all'
): Promise<ModerationQueueBundle> {
  const accessToken = await getBrowserAccessToken();
  const params = new URLSearchParams();
  if (statusFilter !== 'all') {
    params.set('status', statusFilter);
  }
  const query = params.toString() ? `?${params.toString()}` : '';
  const response = await fetch(`/api/moderation/reports${query}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  const payload = (await response.json().catch(() => ({}))) as Partial<ModerationQueueBundle> & {
    error?: string;
    code?: ModerationServiceError['code'];
  };

  if (!response.ok) {
    throw new ModerationServiceError(
      payload.error || 'Access denied: moderator privileges required.',
      response.status,
      payload.code || (response.status === 403 ? 'FORBIDDEN' : 'UNAVAILABLE')
    );
  }

  return {
    role: payload.role || 'moderator',
    reports: Array.isArray(payload.reports) ? payload.reports : [],
    actions: Array.isArray(payload.actions) ? payload.actions : [],
  };
}

export async function submitModerationActionClient(input: {
  reportId?: string | null;
  targetType: ReportTargetType;
  targetId: string;
  action: ModerationActionType;
  reason?: string;
  nextStatus?: ReportStatus;
}): Promise<{
  actionRecord: ModerationActionRow;
  updatedReport: ContentReportRow | null;
}> {
  const validated = validateModerationActionPayload(input);
  const accessToken = await getBrowserAccessToken();

  const response = await fetch('/api/moderation/actions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(validated),
  });

  const payload = (await response.json().catch(() => ({}))) as {
    actionRecord?: ModerationActionRow;
    updatedReport?: ContentReportRow | null;
    error?: string;
    code?: ModerationServiceError['code'];
  };

  if (!response.ok || !payload.actionRecord) {
    throw new ModerationServiceError(
      payload.error || 'Unable to execute moderation action.',
      response.status,
      payload.code || (response.status === 403 ? 'FORBIDDEN' : 'UNAVAILABLE')
    );
  }

  return {
    actionRecord: payload.actionRecord,
    updatedReport: payload.updatedReport ?? null,
  };
}
