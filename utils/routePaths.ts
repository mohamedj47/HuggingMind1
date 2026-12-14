import {
  extractCollectionRoute,
  extractRepositoryRoute,
} from './repoRoutes.ts';

export const STATIC_IFRAME_PAGES: Array<{
  path: string;
  title: string;
  url: string;
}> = [
  { path: '/tasks', title: 'Tasks – HuggingMind', url: '/pages/tasks.html' },
  { path: '/languages', title: 'Languages – HuggingMind', url: '/pages/languages.html' },
];

export const KNOWN_STATIC_PATHS = new Set<string>([
  '/',
  '/models',
  '/datasets',
  '/spaces',
  '/search',
  '/community',
  '/collections',
  '/bookmarks',
  '/chat',
  '/docs',
  '/api-explorer',
  '/artifacts',
  '/welcome',
  '/about',
  '/pricing',
  '/limits',
  '/storage',
  '/privacy',
  '/terms',
  '/contact',
  '/moderation',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/auth/callback',
  '/new',
  '/settings/profile',
  '/settings/account',
  '/settings/tokens',
  '/403',
  '/404',
  '/500',
  ...STATIC_IFRAME_PAGES.map((p) => p.path),
]);

export function extractProfileUsername(pathname: string): string | null {
  const match = pathname.match(/^\/profile\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]) : null;
}

export function isKnownAppPath(cleanPath: string): boolean {
  if (KNOWN_STATIC_PATHS.has(cleanPath)) return true;
  if (extractProfileUsername(cleanPath)) return true;
  if (extractCollectionRoute(cleanPath)) return true;
  if (extractRepositoryRoute(cleanPath)) return true;
  return false;
}

/**
 * Normalizes incoming paths without swallowing unknown URLs into '/'.
 * Unknown paths remain as-is (or resolve to '/404' if unrecognized /pages/*.html)
 * so the router renders the real NotFoundPage instead of silently displaying Home.
 */
export function normalizeAppPath(rawPath: string): string {
  const clean = (rawPath || '/').split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  if (clean.startsWith('/pages/')) {
    const slug = clean.replace(/^\/pages\//, '').replace(/\.html$/i, '');
    const mapped = slug === 'index' ? '/' : `/${slug}`;
    return isKnownAppPath(mapped) ? mapped : '/404';
  }
  return clean;
}
