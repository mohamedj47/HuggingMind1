export type HubResourceType = 'models' | 'datasets' | 'spaces';

export interface HubItem {
  id: string;
  name: string;
  author: string;
  type: HubResourceType;
  downloads: number;
  likes: number;
  trendingScore?: number;
  lastModified?: string;
  task?: string;
  library?: string;
  sdk?: string;
  emoji?: string;
  colorFrom?: string;
  colorTo?: string;
  description?: string;
  tags: string[];
  url: string;
  private: boolean;
  chatCompatible?: boolean;
}

export interface ChatModelOption {
  id: string;
  ownedBy: string;
  inputModalities: string[];
  outputModalities: string[];
  chatCapable: true;
  taskLabel: string;
  providersCount: number;
}

export interface ChatModelsResponse {
  available: boolean;
  source: 'hf-router' | 'hf-hub' | 'preview' | 'unavailable';
  liveAvailable?: boolean;
  previewOnly?: boolean;
  defaultModel: string | null;
  models: ChatModelOption[];
  error?: string;
}

export type HubErrorCode =
  | 'missing_token'
  | 'invalid_token'
  | 'rate_limited'
  | 'timeout'
  | 'network_error'
  | 'upstream_error'
  | 'proxy_error';

export interface HubSearchResponse {
  mode: 'live' | 'fallback';
  source: 'huggingface-hub' | 'local-preview';
  type: HubResourceType;
  query: string;
  sort: string;
  filter: string;
  items: HubItem[];
  nextCursor: string | null;
  hasMore: boolean;
  cached?: boolean;
  upstreamStatus?: number;
  errorCode?: HubErrorCode;
  retryAfterSeconds?: number;
  error?: string;
}

export interface HfStatusResponse {
  mode: 'live-ready' | 'local-preview' | 'credits-exhausted';
  hubApiUrl: string;
  inferenceConfigured: boolean;
  requiresApiKey: boolean;
  isPreview?: boolean;
  activeProvider?: 'huggingface' | 'groq' | 'openrouter' | 'local-preview';
  creditsExhausted?: boolean;
  fallbackProviders?: string[];
  configuredProviders?: string[];
}

export function formatCompactNumber(value?: number): string {
  if (typeof value !== 'number' || Number.isNaN(value)) return '0';
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2).replace(/\.00$/, '')}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2).replace(/\.00$/, '')}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(value);
}

export interface RepoFileEntry {
  path: string;
  fileName: string;
  size: number;
  isLfs: boolean;
  downloadUrl: string;
}

export type ModelFileEntry = RepoFileEntry;

export interface RepoFilesResponse {
  available: boolean;
  repoType: HubResourceType;
  repoId: string;
  modelId: string;
  revision: string;
  totalFiles: number;
  totalSizeBytes: number;
  files: RepoFileEntry[];
  fallbackUrl: string;
  upstreamStatus?: number;
  errorCode?: HubErrorCode;
  retryAfterSeconds?: number;
  error?: string;
}

export type ModelFilesResponse = RepoFilesResponse;

export function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${idx === 0 ? value : value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[idx]}`;
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return 'Recently';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Recently';
  const diffMs = Date.now() - date.getTime();
  const diffMins = Math.floor(diffMs / 60_000);
  if (diffMins < 1) return 'just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
