import type { RepositoryType } from '../types/database';

export type HubSegment = 'models' | 'datasets' | 'spaces';

const SEGMENT_TO_REPO_TYPE: Record<HubSegment, RepositoryType> = {
  models: 'model',
  datasets: 'dataset',
  spaces: 'space',
};

const REPO_TYPE_TO_SEGMENT: Record<RepositoryType, HubSegment> = {
  model: 'models',
  dataset: 'datasets',
  space: 'spaces',
};

export interface ParsedRepositoryRoute {
  hubSegment: HubSegment;
  repoType: RepositoryType;
  username: string;
  slug: string;
}

export function repoTypeToHubSegment(repoType: RepositoryType): HubSegment {
  return REPO_TYPE_TO_SEGMENT[repoType];
}

export function getRepositoryDetailPath(
  repoType: RepositoryType,
  username: string,
  slug: string
): string {
  const segment = REPO_TYPE_TO_SEGMENT[repoType];
  return `/${segment}/${encodeURIComponent(username.trim().toLowerCase())}/${encodeURIComponent(
    slug.trim().toLowerCase()
  )}`;
}

export function extractRepositoryRoute(pathname: string): ParsedRepositoryRoute | null {
  const clean = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '');
  const match = clean.match(/^\/(models|datasets|spaces)\/([^/]+)\/([^/]+)$/);
  if (!match) return null;

  const hubSegment = match[1] as HubSegment;
  let username = '';
  let slug = '';
  try {
    username = decodeURIComponent(match[2]).trim().toLowerCase();
    slug = decodeURIComponent(match[3]).trim().toLowerCase();
  } catch {
    return null;
  }

  if (!username || !slug) return null;

  return {
    hubSegment,
    repoType: SEGMENT_TO_REPO_TYPE[hubSegment],
    username,
    slug,
  };
}

export interface ParsedCollectionRoute {
  username: string;
  slug: string;
}

export function extractCollectionRoute(pathname: string): ParsedCollectionRoute | null {
  const clean = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '');
  const match = clean.match(/^\/collections\/([^/]+)\/([^/]+)$/);
  if (!match) return null;

  let username = '';
  let slug = '';
  try {
    username = decodeURIComponent(match[1]).trim().toLowerCase();
    slug = decodeURIComponent(match[2]).trim().toLowerCase();
  } catch {
    return null;
  }

  if (!username || !slug) return null;
  return { username, slug };
}

