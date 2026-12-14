import type { HubItem, HubResourceType } from '../types/hub.ts';
import { isChatCompatibleHubMetadata } from '../services/ai/providers/hfCompatibility.ts';

export const ALLOWED_HUB_RESOURCE_TYPES = new Set([
  'model',
  'models',
  'dataset',
  'datasets',
  'space',
  'spaces',
]);

export const ALLOWED_HUB_SORTS = new Set([
  'trendingScore',
  'downloads',
  'likes',
  'lastModified',
]);

export function isSupportedResourceType(rawType?: string): boolean {
  if (!rawType) return true;
  return ALLOWED_HUB_RESOURCE_TYPES.has(rawType.toLowerCase().trim());
}

export function normalizeResourceType(rawType?: string): HubResourceType {
  const value = (rawType || 'models').toLowerCase().trim();
  if (value === 'dataset' || value === 'datasets') return 'datasets';
  if (value === 'space' || value === 'spaces') return 'spaces';
  return 'models';
}

export function extractNextCursor(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(',');
  for (const part of parts) {
    if (part.includes('rel="next"') || part.includes("rel='next'")) {
      const match = part.match(/<([^>]+)>/);
      if (match?.[1]) {
        try {
          const parsed = new URL(match[1]);
          return parsed.searchParams.get('cursor');
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function normalizeHubItem(raw: any, resourceType: HubResourceType): HubItem {
  const id = String(raw?.id || raw?.modelId || 'unknown/item');
  const slashIdx = id.indexOf('/');
  const derivedAuthor = slashIdx > 0 ? id.slice(0, slashIdx) : 'huggingface';
  const derivedName = slashIdx > 0 ? id.slice(slashIdx + 1) : id;
  const tags: string[] = Array.isArray(raw?.tags) ? raw.tags.map(String) : [];

  let task: string | undefined = typeof raw?.pipeline_tag === 'string' ? raw.pipeline_tag : undefined;
  if (!task && resourceType === 'datasets') {
    const taskTag = tags.find((t) => t.startsWith('task_categories:'));
    if (taskTag) task = taskTag.replace('task_categories:', '');
  }

  const cardData = raw?.cardData && typeof raw.cardData === 'object' ? raw.cardData : {};
  const sdk =
    typeof raw?.sdk === 'string'
      ? raw.sdk
      : typeof cardData.sdk === 'string'
        ? cardData.sdk
        : undefined;
  const title =
    typeof cardData.title === 'string' && cardData.title.trim()
      ? cardData.title.trim()
      : derivedName;
  const description =
    typeof cardData.short_description === 'string' && cardData.short_description.trim()
      ? cardData.short_description.trim()
      : typeof raw?.description === 'string' && raw.description.trim()
        ? raw.description.trim().slice(0, 220)
        : undefined;

  const basePath = resourceType === 'models' ? '' : `${resourceType}/`;

  return {
    id,
    name: resourceType === 'spaces' ? title : derivedName,
    author: typeof raw?.author === 'string' && raw.author.trim() ? raw.author : derivedAuthor,
    type: resourceType,
    downloads: typeof raw?.downloads === 'number' ? raw.downloads : 0,
    likes: typeof raw?.likes === 'number' ? raw.likes : 0,
    trendingScore: typeof raw?.trendingScore === 'number' ? raw.trendingScore : undefined,
    lastModified:
      typeof raw?.lastModified === 'string'
        ? raw.lastModified
        : typeof raw?.createdAt === 'string'
          ? raw.createdAt
          : undefined,
    task,
    library: typeof raw?.library_name === 'string' ? raw.library_name : undefined,
    sdk,
    emoji: typeof cardData.emoji === 'string' ? cardData.emoji : undefined,
    colorFrom: typeof cardData.colorFrom === 'string' ? cardData.colorFrom : undefined,
    colorTo: typeof cardData.colorTo === 'string' ? cardData.colorTo : undefined,
    description,
    tags: tags.slice(0, 12),
    url: `https://huggingface.co/${basePath}${id}`,
    private: Boolean(raw?.private),
    chatCompatible: resourceType === 'models' ? isChatCompatibleHubMetadata(task, tags) : undefined,
  };
}

export function redactHfSecrets(text: string): string {
  return String(text || '')
    .replace(/hf_[a-zA-Z0-9_-]{6,}/g, 'hf_[REDACTED]')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(/postgresql:\/\/[^@\s]+@/gi, 'postgresql://[REDACTED]@')
    .replace(/sbp_[a-zA-Z0-9_-]+/g, 'sbp_[REDACTED]')
    .replace(/sb_secret_[a-zA-Z0-9_-]+/g, 'sb_secret_[REDACTED]')
    .replace(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, '[REDACTED_JWT]');
}

export function parseRetryAfterSeconds(headers: Headers): number | undefined {
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const num = Number(retryAfter.trim());
    if (Number.isFinite(num) && num > 0) {
      return Math.ceil(num);
    }
    const parsedDate = Date.parse(retryAfter);
    if (!Number.isNaN(parsedDate)) {
      const diffSec = Math.ceil((parsedDate - Date.now()) / 1000);
      if (diffSec > 0) return diffSec;
    }
  }

  const rateLimitHeader = headers.get('ratelimit') || headers.get('x-ratelimit-reset');
  if (rateLimitHeader) {
    const tMatch = rateLimitHeader.match(/(?:^|[,;\s])t=(\d+)/i);
    const rawSec = tMatch?.[1] ? Number(tMatch[1]) : Number(rateLimitHeader.trim());
    if (Number.isFinite(rawSec) && rawSec > 0) {
      return Math.ceil(rawSec);
    }
  }

  return undefined;
}

export interface BuildHfSearchUrlInput {
  type?: string;
  query?: string;
  sort?: string;
  direction?: string;
  filter?: string;
  limit?: number;
  cursor?: string;
}

export function buildHuggingFaceHubSearchUrl(
  hubApiUrl: string,
  params: BuildHfSearchUrlInput
): {
  url: string;
  resourceType: HubResourceType;
  query: string;
  sort: string;
  direction: string;
  filter: string;
  limit: number;
  cursor: string;
} {
  const resourceType = normalizeResourceType(params.type);
  const parsedLimit = Number.isFinite(Number(params.limit)) ? Math.floor(Number(params.limit)) : 24;
  const limit = Math.min(Math.max(parsedLimit || 24, 1), 50);

  const sort = params.sort && ALLOWED_HUB_SORTS.has(params.sort) ? params.sort : 'trendingScore';
  const direction = params.direction === '1' ? '1' : '-1';
  const query = (params.query || '').trim().slice(0, 160);
  const filter = (params.filter || '').trim().slice(0, 200);
  const cursor = (params.cursor || '').trim().slice(0, 512);

  const base = hubApiUrl.replace(/\/+$/, '');
  const url = new URL(`${base}/${resourceType}`);
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('full', 'true');

  if (cursor) url.searchParams.set('cursor', cursor);
  if (query) url.searchParams.set('search', query);
  if (filter) url.searchParams.set('filter', filter);

  if (!(resourceType === 'spaces' && sort === 'downloads')) {
    url.searchParams.set('sort', sort);
    url.searchParams.set('direction', direction);
  } else {
    url.searchParams.set('sort', 'likes');
    url.searchParams.set('direction', direction);
  }

  return {
    url: url.toString(),
    resourceType,
    query,
    sort,
    direction,
    filter,
    limit,
    cursor,
  };
}
