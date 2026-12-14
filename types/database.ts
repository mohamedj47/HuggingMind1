export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type SocialLinks = {
  github?: string;
  x?: string;
  huggingface?: string;
  linkedin?: string;
};

export type ProfileRole = 'user' | 'moderator' | 'admin';

export type ProfileRow = {
  id: string;
  username: string;
  full_name: string | null;
  avatar_url: string | null;
  cover_url: string | null;
  bio: string | null;
  location: string | null;
  website: string | null;
  social_links: SocialLinks;
  is_verified: boolean;
  role?: ProfileRole;
  created_at: string;
  updated_at: string;
};

export type FollowRow = {
  id: string;
  follower_id: string;
  following_id: string;
  created_at: string;
};

export type RepositoryType = 'model' | 'dataset' | 'space';
export type VisibilityType = 'public' | 'private';

export type RepositoryRow = {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  repo_type: RepositoryType;
  visibility: VisibilityType;
  description: string | null;
  task: string | null;
  library: string | null;
  sdk: string | null;
  tags: string[];
  license: string | null;
  likes_count: number;
  downloads_count: number;
  default_branch: string;
  is_hidden?: boolean;
  moderation_note?: string | null;
  created_at: string;
  updated_at: string;
};

export type RepositoryVersionRow = {
  id: string;
  repository_id: string;
  created_by: string;
  version_tag: string;
  commit_hash: string | null;
  commit_message: string | null;
  is_latest: boolean;
  created_at: string;
};

export type RepositoryFileRow = {
  id: string;
  repository_id: string;
  version_id: string | null;
  uploaded_by: string;
  file_path: string;
  storage_path: string;
  size_bytes: number;
  mime_type: string | null;
  sha256: string | null;
  created_at: string;
};

export type LikeRow = {
  id: string;
  user_id: string;
  target_type: 'repository' | 'collection' | 'comment';
  target_id: string;
  repository_id: string | null;
  created_at: string;
};

export type CommentRow = {
  id: string;
  repository_id: string;
  author_id: string;
  parent_id: string | null;
  body: string;
  is_edited: boolean;
  is_hidden?: boolean;
  created_at: string;
  updated_at: string;
};

export type BookmarkRow = {
  id: string;
  user_id: string;
  repository_id: string | null;
  hub_resource_id: string | null;
  resource_type: RepositoryType;
  notes: string | null;
  created_at: string;
};

export type CollectionRow = {
  id: string;
  owner_id: string;
  title: string;
  slug: string;
  description: string | null;
  visibility: VisibilityType;
  created_at: string;
  updated_at: string;
};

export type CollectionItemRow = {
  id: string;
  collection_id: string;
  added_by: string;
  repository_id: string | null;
  hub_resource_id: string | null;
  item_type: RepositoryType;
  note: string | null;
  position: number;
  created_at: string;
};

export type NotificationRow = {
  id: string;
  recipient_id: string;
  actor_id: string | null;
  type: string;
  title: string;
  body: string | null;
  link_url: string | null;
  is_read: boolean;
  read_at: string | null;
  metadata: Json;
  created_at: string;
};

export type UserSettingsRow = {
  user_id: string;
  theme: 'light' | 'dark' | 'system';
  email_notifications: boolean;
  product_updates: boolean;
  show_email_publicly: boolean;
  default_repo_visibility: VisibilityType;
  preferred_chat_model: string | null;
  created_at: string;
  updated_at: string;
};

export type ApiKeyRow = {
  id: string;
  user_id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  scopes: string[];
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

export type ReportTargetType = 'repository' | 'comment' | 'profile';
export type ReportReason =
  | 'spam'
  | 'harassment'
  | 'malware_or_unsafe_weights'
  | 'copyright'
  | 'misinformation'
  | 'other';
export type ReportStatus = 'open' | 'reviewing' | 'resolved' | 'dismissed';
export type ModerationActionType =
  | 'dismiss'
  | 'warn'
  | 'hide_repository'
  | 'unhide_repository'
  | 'remove_comment'
  | 'restore_comment'
  | 'note';

export type ContentReportRow = {
  id: string;
  reporter_id: string;
  target_type: ReportTargetType;
  target_id: string;
  target_label: string | null;
  reason: ReportReason;
  details: string | null;
  status: ReportStatus;
  resolved_by: string | null;
  resolution_note: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ModerationActionRow = {
  id: string;
  report_id: string | null;
  moderator_id: string;
  action: ModerationActionType;
  target_type: ReportTargetType;
  target_id: string;
  reason: string | null;
  created_at: string;
};

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: '12';
  };
  public: {
    Tables: {
      profiles: {
        Row: ProfileRow;
        Insert: Partial<Omit<ProfileRow, 'created_at' | 'updated_at'>> & {
          id: string;
          username: string;
        };
        Update: Partial<Omit<ProfileRow, 'id' | 'created_at' | 'updated_at'>>;
        Relationships: [];
      };
      follows: {
        Row: FollowRow;
        Insert: { id?: string; follower_id: string; following_id: string };
        Update: { follower_id?: string; following_id?: string };
        Relationships: [];
      };
      repositories: {
        Row: RepositoryRow;
        Insert: Partial<Omit<RepositoryRow, 'created_at' | 'updated_at'>> & {
          owner_id: string;
          name: string;
          slug: string;
          repo_type: RepositoryType;
        };
        Update: Partial<Omit<RepositoryRow, 'id' | 'owner_id' | 'created_at' | 'updated_at'>>;
        Relationships: [];
      };
      repository_versions: {
        Row: RepositoryVersionRow;
        Insert: Partial<Omit<RepositoryVersionRow, 'created_at'>> & {
          repository_id: string;
          created_by: string;
          version_tag: string;
        };
        Update: Partial<Omit<RepositoryVersionRow, 'id' | 'repository_id' | 'created_by' | 'created_at'>>;
        Relationships: [];
      };
      repository_files: {
        Row: RepositoryFileRow;
        Insert: Partial<Omit<RepositoryFileRow, 'created_at'>> & {
          repository_id: string;
          uploaded_by: string;
          file_path: string;
          storage_path: string;
        };
        Update: Partial<Omit<RepositoryFileRow, 'id' | 'repository_id' | 'uploaded_by' | 'created_at'>>;
        Relationships: [];
      };
      likes: {
        Row: LikeRow;
        Insert: {
          id?: string;
          user_id: string;
          target_type: 'repository' | 'collection' | 'comment';
          target_id: string;
          repository_id?: string | null;
        };
        Update: { target_id?: string };
        Relationships: [];
      };
      comments: {
        Row: CommentRow;
        Insert: {
          id?: string;
          repository_id: string;
          author_id: string;
          parent_id?: string | null;
          body: string;
        };
        Update: { body?: string; is_edited?: boolean; is_hidden?: boolean };
        Relationships: [];
      };
      bookmarks: {
        Row: BookmarkRow;
        Insert: {
          id?: string;
          user_id: string;
          repository_id?: string | null;
          hub_resource_id?: string | null;
          resource_type: RepositoryType;
          notes?: string | null;
        };
        Update: { notes?: string | null };
        Relationships: [];
      };
      collections: {
        Row: CollectionRow;
        Insert: Partial<Omit<CollectionRow, 'created_at' | 'updated_at'>> & {
          owner_id: string;
          title: string;
          slug: string;
        };
        Update: Partial<Omit<CollectionRow, 'id' | 'owner_id' | 'created_at' | 'updated_at'>>;
        Relationships: [];
      };
      collection_items: {
        Row: CollectionItemRow;
        Insert: Partial<Omit<CollectionItemRow, 'created_at'>> & {
          collection_id: string;
          added_by: string;
          item_type: RepositoryType;
        };
        Update: Partial<Omit<CollectionItemRow, 'id' | 'collection_id' | 'added_by' | 'created_at'>>;
        Relationships: [];
      };
      notifications: {
        Row: NotificationRow;
        Insert: Partial<Omit<NotificationRow, 'created_at'>> & {
          recipient_id: string;
          type: string;
          title: string;
        };
        Update: { is_read?: boolean; read_at?: string | null };
        Relationships: [];
      };
      user_settings: {
        Row: UserSettingsRow;
        Insert: Partial<Omit<UserSettingsRow, 'created_at' | 'updated_at'>> & {
          user_id: string;
        };
        Update: Partial<Omit<UserSettingsRow, 'user_id' | 'created_at' | 'updated_at'>>;
        Relationships: [];
      };
      api_keys: {
        Row: ApiKeyRow;
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          key_prefix: string;
          key_hash: string;
          scopes: string[];
          last_used_at?: string | null;
          expires_at?: string | null;
          revoked_at?: string | null;
        };
        Update: {
          name?: string;
          scopes?: string[];
          last_used_at?: string | null;
          expires_at?: string | null;
          revoked_at?: string | null;
        };
        Relationships: [];
      };
      content_reports: {
        Row: ContentReportRow;
        Insert: {
          id?: string;
          reporter_id: string;
          target_type: ReportTargetType;
          target_id: string;
          target_label?: string | null;
          reason: ReportReason;
          details?: string | null;
          status?: ReportStatus;
        };
        Update: {
          status?: ReportStatus;
          resolved_by?: string | null;
          resolution_note?: string | null;
          resolved_at?: string | null;
        };
        Relationships: [];
      };
      moderation_actions: {
        Row: ModerationActionRow;
        Insert: {
          id?: string;
          report_id?: string | null;
          moderator_id: string;
          action: ModerationActionType;
          target_type: ReportTargetType;
          target_id: string;
          reason?: string | null;
        };
        Update: never;
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      create_repository_with_initial_version: {
        Args: {
          p_name: string;
          p_slug: string;
          p_repo_type: RepositoryType;
          p_visibility?: VisibilityType;
          p_description?: string | null;
          p_task?: string | null;
          p_library?: string | null;
          p_sdk?: string | null;
          p_tags?: string[];
          p_license?: string | null;
          p_default_branch?: string;
          p_initial_commit_message?: string | null;
        };
        Returns: Json;
      };
      is_moderator_or_admin: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      switch_repository_latest_version: {
        Args: {
          p_repository_id: string;
          p_version_id: string;
        };
        Returns: RepositoryVersionRow;
      };
      verify_api_key_by_hash: {
        Args: {
          p_key_hash: string;
        };
        Returns: Array<{
          id: string;
          user_id: string;
          name: string;
          key_prefix: string;
          scopes: string[];
          expires_at: string | null;
          revoked_at: string | null;
          last_used_at: string | null;
          created_at: string;
          is_valid: boolean;
          invalid_reason: string | null;
        }>;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};
