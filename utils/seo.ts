export interface RouteSeoMetadata {
  title: string;
  description: string;
  canonicalPath: string;
  ogType: 'website' | 'profile' | 'article';
  robots?: string;
}

const DEFAULT_DESCRIPTION =
  'HuggingMind is an open AI platform to host and run models, datasets, and Spaces in your browser, locally with Ollama, or via unified API gateway.';

export function resolveRouteSeoMetadata(
  pathname: string,
  context?: {
    repository?: { username: string; slug: string; repoType: string } | null;
    collection?: { username: string; slug: string } | null;
    profileUsername?: string | null;
    searchQuery?: string;
  }
): RouteSeoMetadata {
  if (context?.repository) {
    const label = `${context.repository.username}/${context.repository.slug}`;
    return {
      title: `${label} (${context.repository.repoType}) – HuggingMind`,
      description: `Inspect ${label} files, model cards, versions, and run or download directly on HuggingMind.`,
      canonicalPath: pathname,
      ogType: 'article',
    };
  }

  if (context?.collection) {
    const label = `${context.collection.username}/${context.collection.slug}`;
    return {
      title: `${label} Collection – HuggingMind`,
      description: `Curated HuggingMind collection ${label} of open-source AI models, datasets, and Spaces.`,
      canonicalPath: pathname,
      ogType: 'article',
    };
  }

  if (context?.profileUsername) {
    return {
      title: `@${context.profileUsername} – HuggingMind`,
      description: `Explore repositories, collections, and community activity from @${context.profileUsername} on HuggingMind.`,
      canonicalPath: pathname,
      ogType: 'profile',
    };
  }

  const staticSeoMap: Record<string, RouteSeoMetadata> = {
    '/': {
      title: 'HuggingMind – Open AI Platform, Models, Datasets & Spaces',
      description: DEFAULT_DESCRIPTION,
      canonicalPath: '/',
      ogType: 'website',
    },
    '/models': {
      title: 'Models Hub – HuggingMind',
      description:
        'Discover native and federated open-source AI models, inspect weights, and chat via Browser AI, Ollama, or API gateway.',
      canonicalPath: '/models',
      ogType: 'website',
    },
    '/datasets': {
      title: 'Datasets Hub – HuggingMind',
      description:
        'Explore and preview CSV, JSONL, and Parquet datasets across HuggingMind and external AI hubs.',
      canonicalPath: '/datasets',
      ogType: 'website',
    },
    '/spaces': {
      title: 'Spaces Hub – HuggingMind',
      description:
        'Run interactive static HTML and Gradio Lite / Pyodide AI Spaces safely on HuggingMind.',
      canonicalPath: '/spaces',
      ogType: 'website',
    },
    '/search': {
      title: context?.searchQuery
        ? `Search "${context.searchQuery}" – HuggingMind`
        : 'Global Search – HuggingMind',
      description:
        'Search across HuggingMind models, datasets, Spaces, community builders, and curated collections.',
      canonicalPath: '/search',
      ogType: 'website',
    },
    '/community': {
      title: 'Community Hub – HuggingMind',
      description:
        'Connect with open-source AI builders, trending repositories, and curated collections on HuggingMind.',
      canonicalPath: '/community',
      ogType: 'website',
    },
    '/collections': {
      title: 'Collections – HuggingMind',
      description: 'Organize and share public or private collections of models, datasets, and Spaces.',
      canonicalPath: '/collections',
      ogType: 'website',
    },
    '/bookmarks': {
      title: 'Saved Bookmarks – HuggingMind',
      description: 'Manage your bookmarked AI models, datasets, and Spaces on HuggingMind.',
      canonicalPath: '/bookmarks',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/chat': {
      title: 'AI Chat & Runtime Studio – HuggingMind',
      description:
        'Run AI chat using WebGPU/WASM in your browser, local Ollama models, or configured server inference providers.',
      canonicalPath: '/chat',
      ogType: 'website',
    },
    '/docs': {
      title: 'Developer Documentation – HuggingMind',
      description:
        'Documentation for HuggingMind API Keys, /api/v1 OpenAI gateway, Browser WebGPU, Local Ollama, and R2 storage.',
      canonicalPath: '/docs',
      ogType: 'article',
    },
    '/api-explorer': {
      title: 'API & Downloads Console – HuggingMind',
      description: 'Inspect catalog endpoints and manage HuggingMind repository downloads.',
      canonicalPath: '/api-explorer',
      ogType: 'website',
    },
    '/welcome': {
      title: 'Getting Started – HuggingMind',
      description: 'Complete your HuggingMind onboarding checklist for repositories, API tokens, and local AI.',
      canonicalPath: '/welcome',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/about': {
      title: 'About – HuggingMind',
      description:
        'Learn how HuggingMind integrates native repositories, federated discovery, and local-first AI runtimes.',
      canonicalPath: '/about',
      ogType: 'website',
    },
    '/pricing': {
      title: 'Pricing & Tiers – HuggingMind',
      description:
        'Transparent community, bring-your-own-provider, and self-hosted tiers on HuggingMind.',
      canonicalPath: '/pricing',
      ogType: 'website',
    },
    '/limits': {
      title: 'Platform Limits & Storage – HuggingMind',
      description:
        'Review HuggingMind file storage limits (Supabase 50 MiB vs optional Cloudflare R2), API rate limits, and browser runtimes.',
      canonicalPath: '/limits',
      ogType: 'website',
    },
    '/storage': {
      title: 'Storage & Limits – HuggingMind',
      description:
        'Review HuggingMind storage backends, SHA-256 verification, and file size boundaries.',
      canonicalPath: '/limits',
      ogType: 'website',
    },
    '/privacy': {
      title: 'Privacy Policy – HuggingMind',
      description: 'How HuggingMind handles authentication, repositories, API tokens, and local inference.',
      canonicalPath: '/privacy',
      ogType: 'article',
    },
    '/terms': {
      title: 'Terms of Service – HuggingMind',
      description: 'Terms governing acceptable use, model safety, and licensing on HuggingMind.',
      canonicalPath: '/terms',
      ogType: 'article',
    },
    '/contact': {
      title: 'Contact & Safety – HuggingMind',
      description: 'Contact HuggingMind platform operators or submit community moderation reports.',
      canonicalPath: '/contact',
      ogType: 'website',
    },
    '/moderation': {
      title: 'Moderation Console – HuggingMind',
      description: 'Community safety queue and audit console.',
      canonicalPath: '/moderation',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/login': {
      title: 'Sign In – HuggingMind',
      description: 'Sign in to your HuggingMind account.',
      canonicalPath: '/login',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/signup': {
      title: 'Create Account – HuggingMind',
      description: 'Create a free HuggingMind account to publish repositories and manage API keys.',
      canonicalPath: '/signup',
      ogType: 'website',
    },
    '/forgot-password': {
      title: 'Reset Password – HuggingMind',
      description: 'Reset your HuggingMind account password.',
      canonicalPath: '/forgot-password',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/reset-password': {
      title: 'Set New Password – HuggingMind',
      description: 'Choose a new password for your HuggingMind account.',
      canonicalPath: '/reset-password',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/new': {
      title: 'Create Repository – HuggingMind',
      description: 'Publish a new model, dataset, or Space repository on HuggingMind.',
      canonicalPath: '/new',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/settings/profile': {
      title: 'Profile Settings – HuggingMind',
      description: 'Customize your public HuggingMind profile.',
      canonicalPath: '/settings/profile',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/settings/account': {
      title: 'Account & Security Center – HuggingMind',
      description: 'Manage account email, session security, and runtime preferences.',
      canonicalPath: '/settings/account',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/settings/tokens': {
      title: 'API Keys – HuggingMind',
      description: 'Create and revoke scoped HuggingMind API keys.',
      canonicalPath: '/settings/tokens',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/403': {
      title: '403 Forbidden – HuggingMind',
      description: 'Access denied.',
      canonicalPath: '/403',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
    '/404': {
      title: '404 Page Not Found – HuggingMind',
      description: 'The requested page could not be found on HuggingMind.',
      canonicalPath: '/404',
      ogType: 'website',
      robots: 'noindex,nofollow',
    },
  };

  return (
    staticSeoMap[pathname] || {
      title: 'Page Not Found – HuggingMind',
      description: 'The requested page could not be found on HuggingMind.',
      canonicalPath: pathname || '/404',
      ogType: 'website',
      robots: 'noindex,nofollow',
    }
  );
}

function upsertMetaTag(attrName: 'name' | 'property', attrValue: string, content: string): void {
  if (typeof document === 'undefined') return;
  let el = document.querySelector(`meta[${attrName}="${attrValue}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonicalLink(href: string): void {
  if (typeof document === 'undefined') return;
  let link = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

export function applyRouteSeoMetadata(meta: RouteSeoMetadata): void {
  if (typeof document === 'undefined') return;
  document.title = meta.title;

  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://huggingmind.app';
  const canonicalUrl = `${origin}${meta.canonicalPath}`;

  upsertMetaTag('name', 'description', meta.description);
  upsertMetaTag('name', 'robots', meta.robots || 'index,follow');
  upsertMetaTag('property', 'og:type', meta.ogType);
  upsertMetaTag('property', 'og:site_name', 'HuggingMind');
  upsertMetaTag('property', 'og:title', meta.title);
  upsertMetaTag('property', 'og:description', meta.description);
  upsertMetaTag('property', 'og:url', canonicalUrl);
  upsertMetaTag('name', 'twitter:card', 'summary_large_image');
  upsertMetaTag('name', 'twitter:title', meta.title);
  upsertMetaTag('name', 'twitter:description', meta.description);
  upsertCanonicalLink(canonicalUrl);
}
