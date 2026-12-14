import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiExplorerPage } from './components/ApiExplorerPage';
import { ChatHub } from './components/ChatHub';
import { DatasetsHub } from './components/DatasetsHub';
import { DocsPage } from './components/DocsPage';
import { ForbiddenPage, NotFoundPage, ServerErrorPage } from './components/ErrorPages';
import { HubResourceModal, type HubResourceTarget } from './components/HubResourceModal';
import { ModelsHub } from './components/ModelsHub';
import { PlatformFooter } from './components/PlatformFooter';
import { PlatformHeader } from './components/PlatformHeader';
import { ProtectedRoute } from './components/ProtectedRoute';
import { SearchPage } from './components/SearchPage';
import { SpacesHub } from './components/SpacesHub';
import { ForgotPasswordPage } from './components/auth/ForgotPasswordPage';
import { LoginPage } from './components/auth/LoginPage';
import { SignupPage } from './components/auth/SignupPage';
import { CollectionDetailPage } from './components/collections/CollectionDetailPage';
import { CollectionsPage } from './components/collections/CollectionsPage';
import { CommunityPage } from './components/community/CommunityPage';
import { ModerationPage } from './components/moderation/ModerationPage';
import { OnboardingChecklist } from './components/onboarding/OnboardingChecklist';
import { ProfilePage } from './components/profile/ProfilePage';
import { HomePage } from './components/public/HomePage';
import {
  AboutPage,
  ContactPage,
  PlatformLimitsPage,
  PricingPage,
  PrivacyPage,
  TermsPage,
} from './components/public/PublicInfoPages';
import { CreateRepositoryPage } from './components/repo/CreateRepositoryPage';
import { RepositoryDetailPage } from './components/repo/RepositoryDetailPage';
import { AccountSettingsPage } from './components/settings/AccountSettingsPage';
import { ApiKeysPage } from './components/settings/ApiKeysPage';
import { ProfileSettingsPage } from './components/settings/ProfileSettingsPage';
import { DownloadManagerPanel } from './components/social/DownloadManagerPanel';
import { useAuth } from './context/AuthContext';
import type { RepositoryType } from './types/database';
import { extractCollectionRoute, extractRepositoryRoute } from './utils/repoRoutes';
import {
  STATIC_IFRAME_PAGES,
  extractProfileUsername,
  isKnownAppPath,
  normalizeAppPath,
} from './utils/routePaths';
import { applyRouteSeoMetadata, resolveRouteSeoMetadata } from './utils/seo';

const NON_MODEL_HF_PREFIXES = new Set<string>([
  'docs',
  'blog',
  'pricing',
  'enterprise',
  'tasks',
  'collections',
  'languages',
  'inference',
  'models',
  'datasets',
  'spaces',
  'chat',
  'join',
  'login',
  'signup',
  'settings',
  'organizations',
  'papers',
  'learn',
  'evaluate',
]);

function parseRepoTypeParam(raw: string | null | undefined): RepositoryType {
  if (raw === 'dataset' || raw === 'space' || raw === 'model') {
    return raw;
  }
  return 'model';
}

function getQueryParam(name: string): string {
  try {
    return new URLSearchParams(window.location.search).get(name) || '';
  } catch {
    return '';
  }
}

export default function App() {
  const { settings, loading: authLoading, authCallbackError, clearAuthCallbackError } = useAuth();

  const [currentPath, setCurrentPath] = useState<string>(() =>
    normalizeAppPath(window.location.pathname)
  );
  const [searchQuery, setSearchQuery] = useState<string>(() => getQueryParam('q'));
  const [redirectParam, setRedirectParam] = useState<string>(() => getQueryParam('redirect') || '/');
  const [newRepoTypeParam, setNewRepoTypeParam] = useState<RepositoryType>(() =>
    parseRepoTypeParam(getQueryParam('type'))
  );
  const [chatModelId, setChatModelId] = useState<string | undefined>(() => {
    const m = getQueryParam('model');
    return m || undefined;
  });
  const [iframeResourceTarget, setIframeResourceTarget] = useState<HubResourceTarget | null>(null);
  const [summary, setSummary] = useState<unknown>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const navigate = useCallback((rawTarget: string, nextQuery?: string) => {
    const [targetPathPart, targetQueryPart] = rawTarget.split('?');
    const normalized = normalizeAppPath(targetPathPart);
    const parsedTargetParams = new URLSearchParams(targetQueryPart || '');
    const redirectVal = parsedTargetParams.get('redirect');
    const typeVal = parsedTargetParams.get('type');
    const explicitQ = typeof nextQuery === 'string' ? nextQuery : parsedTargetParams.get('q');
    const modelParam = parsedTargetParams.get('model');
    if (modelParam) {
      setChatModelId(modelParam);
    }
    const hasQ = typeof explicitQ === 'string';
    const queryVal = hasQ ? explicitQ : '';

    setCurrentPath(normalized);
    setRedirectParam(redirectVal || '/');
    if (normalized === '/new') {
      setNewRepoTypeParam(parseRepoTypeParam(typeVal));
    }

    if (hasQ) {
      setSearchQuery(queryVal);
    } else if (
      normalized !== '/models' &&
      normalized !== '/datasets' &&
      normalized !== '/spaces' &&
      normalized !== '/search'
    ) {
      setSearchQuery('');
    }

    const nextParams = new URLSearchParams();
    if (hasQ && queryVal) nextParams.set('q', queryVal);
    if (redirectVal) nextParams.set('redirect', redirectVal);
    if (modelParam) nextParams.set('model', modelParam);
    if (normalized === '/new' && typeVal && parseRepoTypeParam(typeVal) === typeVal) {
      nextParams.set('type', typeVal);
    }
    const nextSearch = nextParams.toString() ? `?${nextParams.toString()}` : '';
    const nextUrl = `${normalized}${nextSearch}`;

    if (window.location.pathname + window.location.search !== nextUrl) {
      window.history.pushState({ path: normalized, q: queryVal }, '', nextUrl);
    }
    window.scrollTo({ top: 0 });
  }, []);

  const handleQueryReset = useCallback(() => {
    setSearchQuery('');
    if (window.location.search) {
      window.history.replaceState({ path: currentPath, q: '' }, '', currentPath);
    }
  }, [currentPath]);

  useEffect(() => {
    const onPopState = () => {
      setCurrentPath(normalizeAppPath(window.location.pathname));
      setSearchQuery(getQueryParam('q'));
      setRedirectParam(getQueryParam('redirect') || '/');
      setNewRepoTypeParam(parseRepoTypeParam(getQueryParam('type')));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (currentPath === '/auth/callback' && !authLoading && !authCallbackError) {
      const nextTarget = getQueryParam('next');
      navigate(nextTarget && nextTarget.startsWith('/') && !nextTarget.startsWith('//') ? nextTarget : '/');
    }
  }, [currentPath, authLoading, authCallbackError, navigate]);

  useEffect(() => {
    if (currentPath === '/artifacts' && !summary) {
      fetch('/api/reports')
        .then(async (r) => {
          const data = await r.json().catch(() => null);
          if (!r.ok) {
            return {
              protected: true,
              status: r.status,
              message: data?.error || 'Internal reports are restricted in production.',
            };
          }
          return data;
        })
        .then(setSummary)
        .catch(() => {});
    }
  }, [currentPath, summary]);

  const staticIframePage = useMemo(
    () => STATIC_IFRAME_PAGES.find((p) => p.path === currentPath),
    [currentPath]
  );

  const profileUsername = useMemo(() => extractProfileUsername(currentPath), [currentPath]);
  const collectionRoute = useMemo(() => extractCollectionRoute(currentPath), [currentPath]);
  const repositoryRoute = useMemo(() => extractRepositoryRoute(currentPath), [currentPath]);

  useEffect(() => {
    const seo = resolveRouteSeoMetadata(currentPath, {
      repository: repositoryRoute,
      collection: collectionRoute,
      profileUsername,
      searchQuery,
    });
    applyRouteSeoMetadata(seo);
  }, [currentPath, profileUsername, collectionRoute, repositoryRoute, searchQuery]);

  const handleOpenChatWithModel = useCallback(
    (modelId: string) => {
      setChatModelId(modelId);
      navigate('/chat');
    },
    [navigate]
  );

  const handleIframeLoad = () => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;

      doc.querySelectorAll('img').forEach((img) => {
        img.addEventListener(
          'error',
          () => {
            if (img.dataset.hmFallbackApplied) return;
            img.dataset.hmFallbackApplied = '1';
            img.src = '/assets/logos/huggingmind-logo.svg';
          },
          { once: true }
        );
      });

      const onKeyDown = (event: KeyboardEvent) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
          event.preventDefault();
          window.dispatchEvent(new Event('huggingmind:focus-search'));
        }
      };

      const onClick = (event: MouseEvent) => {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest('a') as HTMLAnchorElement | null;
        if (!anchor) return;
        const href = anchor.getAttribute('href');
        if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) {
          return;
        }

        try {
          const parsed = new URL(href, window.location.origin);
          const isSameOrigin = parsed.origin === window.location.origin;
          const isHfLink = parsed.hostname === 'huggingface.co' || parsed.hostname === 'hf.co';

          if (isSameOrigin) {
            const mappedPath = normalizeAppPath(parsed.pathname);
            if (isKnownAppPath(mappedPath)) {
              event.preventDefault();
              const q = parsed.searchParams.get('q') || parsed.searchParams.get('search') || undefined;
              navigate(mappedPath, q);
            }
          } else if (isHfLink) {
            const segments = parsed.pathname.split('/').filter(Boolean);
            const firstSeg = segments[0];
            if (
              segments.length === 1 &&
              (firstSeg === 'models' ||
                firstSeg === 'datasets' ||
                firstSeg === 'spaces' ||
                firstSeg === 'chat')
            ) {
              event.preventDefault();
              navigate(`/${firstSeg}`);
            } else if (firstSeg === 'datasets' && segments.length >= 3) {
              event.preventDefault();
              setIframeResourceTarget({
                type: 'datasets',
                id: `${segments[1]}/${segments[2]}`,
                url: parsed.toString(),
                initialTab: 'files',
              });
            } else if (firstSeg === 'spaces' && segments.length >= 3) {
              event.preventDefault();
              setIframeResourceTarget({
                type: 'spaces',
                id: `${segments[1]}/${segments[2]}`,
                url: parsed.toString(),
                initialTab: 'files',
              });
            } else if (segments.length >= 2 && firstSeg && !NON_MODEL_HF_PREFIXES.has(firstSeg)) {
              event.preventDefault();
              setIframeResourceTarget({
                type: 'models',
                id: `${segments[0]}/${segments[1]}`,
                url: parsed.toString(),
                initialTab: 'files',
              });
            } else if (
              firstSeg === 'models' ||
              firstSeg === 'datasets' ||
              firstSeg === 'spaces' ||
              firstSeg === 'chat'
            ) {
              event.preventDefault();
              navigate(`/${firstSeg}`);
            }
          }
        } catch {
          // Leave unhandled links alone
        }
      };

      doc.addEventListener('keydown', onKeyDown);
      doc.addEventListener('click', onClick);
    } catch {
      // Ignore cross-origin iframe access if any
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-white text-gray-900">
      <PlatformHeader
        currentPath={currentPath}
        onNavigate={navigate}
        onOpenExternalResource={(target) =>
          setIframeResourceTarget({
            ...target,
            initialTab: 'files',
          })
        }
        globalSearchQuery={searchQuery}
      />

      {currentPath === '/' ? (
        <>
          <HomePage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/search' ? (
        <>
          <SearchPage
            initialQuery={searchQuery}
            onNavigate={navigate}
            onOpenChatWithModel={handleOpenChatWithModel}
          />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/models' ? (
        <>
          <ModelsHub
            initialQuery={searchQuery}
            onQueryReset={handleQueryReset}
            onOpenChatWithModel={handleOpenChatWithModel}
            onNavigate={navigate}
          />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/datasets' ? (
        <>
          <DatasetsHub
            initialQuery={searchQuery}
            onQueryReset={handleQueryReset}
            onNavigate={navigate}
          />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/spaces' ? (
        <>
          <SpacesHub
            initialQuery={searchQuery}
            onQueryReset={handleQueryReset}
            onNavigate={navigate}
          />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/community' ? (
        <>
          <CommunityPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/collections' ? (
        <>
          <CollectionsPage initialTab="collections" onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/bookmarks' ? (
        <>
          <CollectionsPage initialTab="bookmarks" onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/chat' ? (
        <ChatHub
          initialModelId={chatModelId}
          preferredModelId={settings?.preferred_chat_model || undefined}
        />
      ) : currentPath === '/docs' ? (
        <>
          <DocsPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/api-explorer' ? (
        <>
          <ApiExplorerPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/welcome' ? (
        <>
          <ProtectedRoute currentPath={currentPath} onNavigate={navigate}>
            <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 sm:px-6">
              <OnboardingChecklist mode="page" onNavigate={navigate} />
            </main>
          </ProtectedRoute>
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/about' ? (
        <>
          <AboutPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/pricing' ? (
        <>
          <PricingPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/limits' || currentPath === '/storage' ? (
        <>
          <PlatformLimitsPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/privacy' ? (
        <>
          <PrivacyPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/terms' ? (
        <>
          <TermsPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/contact' ? (
        <>
          <ContactPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/moderation' ? (
        <>
          <ProtectedRoute currentPath={currentPath} onNavigate={navigate}>
            <ModerationPage onNavigate={navigate} />
          </ProtectedRoute>
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/login' ? (
        <>
          <LoginPage onNavigate={navigate} redirectTo={redirectParam} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/signup' ? (
        <>
          <SignupPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/forgot-password' ? (
        <>
          <ForgotPasswordPage onNavigate={navigate} mode="forgot" />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/reset-password' ? (
        <>
          <ForgotPasswordPage onNavigate={navigate} mode="reset" />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/auth/callback' ? (
        <main className="flex flex-1 items-center justify-center p-8 text-center">
          <div className="w-full max-w-md space-y-3 rounded-xl border border-gray-200 bg-white p-6">
            {authCallbackError ? (
              <>
                <h1 className="text-lg font-semibold text-gray-900">Verification could not be completed</h1>
                <p className="text-sm text-red-700">{authCallbackError}</p>
                <div className="flex justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      clearAuthCallbackError();
                      navigate('/login');
                    }}
                    className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      clearAuthCallbackError();
                      navigate('/signup');
                    }}
                    className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
                  >
                    Sign Up
                  </button>
                </div>
              </>
            ) : (
              <>
                <h1 className="text-lg font-semibold text-gray-900">Completing sign-in...</h1>
                <p className="text-sm text-gray-600">Preparing your HuggingMind session.</p>
              </>
            )}
          </div>
        </main>
      ) : currentPath === '/new' ? (
        <>
          <ProtectedRoute currentPath={currentPath} onNavigate={navigate}>
            <CreateRepositoryPage onNavigate={navigate} initialType={newRepoTypeParam} />
          </ProtectedRoute>
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : collectionRoute ? (
        <>
          <CollectionDetailPage
            username={collectionRoute.username}
            slug={collectionRoute.slug}
            onNavigate={navigate}
          />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : repositoryRoute ? (
        <>
          <RepositoryDetailPage
            repoType={repositoryRoute.repoType}
            username={repositoryRoute.username}
            slug={repositoryRoute.slug}
            onNavigate={navigate}
          />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : profileUsername ? (
        <>
          <ProfilePage username={profileUsername} onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/settings/profile' ? (
        <>
          <ProtectedRoute currentPath={currentPath} onNavigate={navigate}>
            <ProfileSettingsPage onNavigate={navigate} />
          </ProtectedRoute>
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/settings/account' ? (
        <>
          <ProtectedRoute currentPath={currentPath} onNavigate={navigate}>
            <AccountSettingsPage onNavigate={navigate} />
          </ProtectedRoute>
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/settings/tokens' ? (
        <>
          <ProtectedRoute currentPath={currentPath} onNavigate={navigate}>
            <ApiKeysPage onNavigate={navigate} />
          </ProtectedRoute>
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/artifacts' ? (
        <>
          <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-xl font-bold text-gray-900">
                  Exported Package Outputs &amp; Reports
                </h1>
                <p className="mt-1 text-sm text-gray-600">
                  Inspect sitemap, asset manifest counts, and reconstructed route metadata for HuggingMind.
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/')}
                className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
              >
                Back to Home
              </button>
            </div>
            <pre className="overflow-auto rounded-xl border border-gray-200 bg-gray-50 p-4 font-mono text-xs text-gray-800">
              {summary ? JSON.stringify(summary, null, 2) : 'Loading package report summary...'}
            </pre>
          </main>
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : staticIframePage ? (
        <iframe
          ref={iframeRef}
          onLoad={handleIframeLoad}
          src={staticIframePage.url}
          title={staticIframePage.title}
          className="h-[calc(100vh-4rem)] w-full flex-1 border-0 bg-white"
        />
      ) : currentPath === '/403' ? (
        <>
          <ForbiddenPage onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      ) : currentPath === '/500' ? (
        <ServerErrorPage onGoHome={() => navigate('/')} onRetry={() => navigate('/')} />
      ) : (
        <>
          <NotFoundPage requestedPath={currentPath} onNavigate={navigate} />
          <PlatformFooter onNavigate={navigate} />
        </>
      )}

      <HubResourceModal
        target={iframeResourceTarget}
        onClose={() => setIframeResourceTarget(null)}
        onOpenChatWithModel={handleOpenChatWithModel}
      />

      <DownloadManagerPanel />
    </div>
  );
}
