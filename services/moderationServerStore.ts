import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ContentReportRow,
  Database,
  ModerationActionRow,
  ProfileRole,
  ReportStatus,
} from '../types/database.ts';
import {
  ModerationServiceError,
  isSchemaMissingError,
  type ModerationQueueBundle,
  type ModerationStoreAdapter,
  type ValidatedModerationActionInput,
  type ValidatedReportInput,
} from './moderationService.ts';

export function createSupabaseModerationStore(
  adminClient: SupabaseClient<Database>,
  userClient?: SupabaseClient<Database> | null
): ModerationStoreAdapter {
  const reportWriterClient = userClient || adminClient;

  return {
    async getUserRole(userId: string): Promise<ProfileRole | null> {
      const { data, error } = await adminClient
        .from('profiles')
        .select('role')
        .eq('id', userId)
        .maybeSingle();

      if (error) {
        if (isSchemaMissingError(error)) {
          return 'user';
        }
        throw new ModerationServiceError(error.message, 500, 'UNAVAILABLE');
      }

      const role = data?.role;
      if (role === 'admin' || role === 'moderator' || role === 'user') {
        return role;
      }
      return 'user';
    },

    async createReport(reporterId: string, input: ValidatedReportInput): Promise<ContentReportRow> {
      // Check target exists before creating report (fail cleanly with 404 if missing)
      if (input.targetType === 'repository') {
        const { data: repo, error: repoErr } = await adminClient
          .from('repositories')
          .select('id, visibility, owner_id')
          .eq('id', input.targetId)
          .maybeSingle();
        if (repoErr) {
          throw new ModerationServiceError(repoErr.message, 500, 'UNAVAILABLE');
        }
        if (!repo || (repo.visibility === 'private' && repo.owner_id !== reporterId)) {
          throw new ModerationServiceError('Target repository not found.', 404, 'NOT_FOUND');
        }
      } else if (input.targetType === 'comment') {
        const { data: comment, error: commentErr } = await adminClient
          .from('comments')
          .select('id')
          .eq('id', input.targetId)
          .maybeSingle();
        if (commentErr) {
          throw new ModerationServiceError(commentErr.message, 500, 'UNAVAILABLE');
        }
        if (!comment) {
          throw new ModerationServiceError('Target comment not found.', 404, 'NOT_FOUND');
        }
      } else if (input.targetType === 'profile') {
        if (input.targetId === reporterId) {
          throw new ModerationServiceError(
            'You cannot file a moderation report against your own profile.',
            400,
            'INVALID_INPUT'
          );
        }
        const { data: targetProfile, error: profErr } = await adminClient
          .from('profiles')
          .select('id')
          .eq('id', input.targetId)
          .maybeSingle();
        if (profErr) {
          throw new ModerationServiceError(profErr.message, 500, 'UNAVAILABLE');
        }
        if (!targetProfile) {
          throw new ModerationServiceError('Target user profile not found.', 404, 'NOT_FOUND');
        }
      }

      const { data, error } = await reportWriterClient
        .from('content_reports')
        .insert({
          reporter_id: reporterId,
          target_type: input.targetType,
          target_id: input.targetId,
          target_label: input.targetLabel,
          reason: input.reason,
          details: input.details,
        })
        .select('*')
        .single();

      if (error) {
        if (isSchemaMissingError(error)) {
          throw new ModerationServiceError(
            'Moderation schema is not initialized yet. Apply migration 202612090001_community_moderation.sql first.',
            503,
            'SCHEMA_MISSING'
          );
        }
        if (error.code === '23505') {
          throw new ModerationServiceError(
            'You already have an active report under review for this item.',
            409,
            'DUPLICATE_OPEN_REPORT'
          );
        }
        throw new ModerationServiceError(error.message, 500, 'UNAVAILABLE');
      }

      return data;
    },

    async listQueue(statusFilter: ReportStatus | 'all' = 'all') {
      let reportsQuery = adminClient
        .from('content_reports')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);

      if (statusFilter !== 'all') {
        reportsQuery = reportsQuery.eq('status', statusFilter);
      }

      const [reportsRes, actionsRes] = await Promise.all([
        reportsQuery,
        adminClient
          .from('moderation_actions')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(60),
      ]);

      if (reportsRes.error) {
        if (isSchemaMissingError(reportsRes.error)) {
          throw new ModerationServiceError(
            'Moderation schema is not initialized yet. Apply migration 202612090001_community_moderation.sql first.',
            503,
            'SCHEMA_MISSING'
          );
        }
        throw new ModerationServiceError(reportsRes.error.message, 500, 'UNAVAILABLE');
      }

      if (actionsRes.error) {
        if (isSchemaMissingError(actionsRes.error)) {
          throw new ModerationServiceError(
            'Moderation schema is not initialized yet. Apply migration 202612090001_community_moderation.sql first.',
            503,
            'SCHEMA_MISSING'
          );
        }
        throw new ModerationServiceError(actionsRes.error.message, 500, 'UNAVAILABLE');
      }

      const reportsList = reportsRes.data || [];
      const actionsList = actionsRes.data || [];

      const profileIds = Array.from(
        new Set<string>([
          ...reportsList.map((r) => r.reporter_id),
          ...actionsList.map((a) => a.moderator_id),
        ])
      );

      let usernameById = new Map<string, string>();
      if (profileIds.length > 0) {
        const { data: profilesData } = await adminClient
          .from('profiles')
          .select('id, username')
          .in('id', profileIds);
        usernameById = new Map((profilesData || []).map((p) => [p.id, p.username]));
      }

      const reports: ModerationQueueBundle['reports'] = reportsList.map((r) => ({
        ...r,
        reporter_username: usernameById.get(r.reporter_id) ?? null,
      }));
      const actions: ModerationQueueBundle['actions'] = actionsList.map((a) => ({
        ...a,
        moderator_username: usernameById.get(a.moderator_id) ?? null,
      }));

      return { reports, actions };
    },

    async applyAction(
      moderatorId: string,
      input: ValidatedModerationActionInput
    ): Promise<{
      actionRecord: ModerationActionRow;
      updatedReport: ContentReportRow | null;
    }> {
      // Apply content visibility changes if requested
      if (input.action === 'hide_repository') {
        const { error: hideErr } = await adminClient
          .from('repositories')
          .update({
            is_hidden: true,
            moderation_note: input.reason || 'Hidden by platform moderation.',
          })
          .eq('id', input.targetId);
        if (hideErr) {
          if (isSchemaMissingError(hideErr)) {
            throw new ModerationServiceError(
              'Moderation schema migration is required before hiding repositories.',
              503,
              'SCHEMA_MISSING'
            );
          }
          throw new ModerationServiceError(hideErr.message, 500, 'UNAVAILABLE');
        }
      } else if (input.action === 'unhide_repository') {
        const { error: unhideErr } = await adminClient
          .from('repositories')
          .update({
            is_hidden: false,
            moderation_note: null,
          })
          .eq('id', input.targetId);
        if (unhideErr) {
          if (isSchemaMissingError(unhideErr)) {
            throw new ModerationServiceError(
              'Moderation schema migration is required before updating repository visibility.',
              503,
              'SCHEMA_MISSING'
            );
          }
          throw new ModerationServiceError(unhideErr.message, 500, 'UNAVAILABLE');
        }
      } else if (input.action === 'remove_comment') {
        const { error: commentErr } = await adminClient
          .from('comments')
          .update({ is_hidden: true })
          .eq('id', input.targetId);
        if (commentErr) {
          if (isSchemaMissingError(commentErr)) {
            throw new ModerationServiceError(
              'Moderation schema migration is required before moderating comments.',
              503,
              'SCHEMA_MISSING'
            );
          }
          throw new ModerationServiceError(commentErr.message, 500, 'UNAVAILABLE');
        }
      } else if (input.action === 'restore_comment') {
        const { error: commentErr } = await adminClient
          .from('comments')
          .update({ is_hidden: false })
          .eq('id', input.targetId);
        if (commentErr) {
          if (isSchemaMissingError(commentErr)) {
            throw new ModerationServiceError(
              'Moderation schema migration is required before restoring comments.',
              503,
              'SCHEMA_MISSING'
            );
          }
          throw new ModerationServiceError(commentErr.message, 500, 'UNAVAILABLE');
        }
      }

      const { data: actionRecord, error: actionErr } = await adminClient
        .from('moderation_actions')
        .insert({
          report_id: input.reportId,
          moderator_id: moderatorId,
          action: input.action,
          target_type: input.targetType,
          target_id: input.targetId,
          reason: input.reason,
        })
        .select('*')
        .single();

      if (actionErr) {
        if (isSchemaMissingError(actionErr)) {
          throw new ModerationServiceError(
            'Moderation audit log table is not initialized yet.',
            503,
            'SCHEMA_MISSING'
          );
        }
        throw new ModerationServiceError(actionErr.message, 500, 'UNAVAILABLE');
      }

      let updatedReport: ContentReportRow | null = null;
      if (input.reportId) {
        const nowIso = new Date().toISOString();
        const isTerminal = input.nextStatus === 'resolved' || input.nextStatus === 'dismissed';
        const { data: reportRow, error: reportErr } = await adminClient
          .from('content_reports')
          .update({
            status: input.nextStatus,
            resolved_by: isTerminal ? moderatorId : null,
            resolved_at: isTerminal ? nowIso : null,
            resolution_note: input.reason,
          })
          .eq('id', input.reportId)
          .select('*')
          .maybeSingle();

        if (reportErr) {
          throw new ModerationServiceError(reportErr.message, 500, 'UNAVAILABLE');
        }
        updatedReport = reportRow ?? null;
      }

      return { actionRecord, updatedReport };
    },
  };
}
