import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  Bookmark,
  Box,
  ChevronDown,
  Compass,
  Database,
  FileCode2,
  KeyRound,
  LayoutGrid,
  Loader2,
  LogIn,
  LogOut,
  Menu,
  MessageSquare,
  Plus,
  Search,
  Settings,
  Sparkles,
  Terminal,
  User,
  UserPlus,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  fetchQuickSearchSuggestions,
  type QuickSuggestionItem,
} from '../services/searchService';
import type { HubResourceType } from '../types/hub';
import { NotificationsMenu } from './social/NotificationsMenu';

export interface RouteNavItem {
  path: string;
  label: string;
}

interface PlatformHeaderProps {
  currentPath: string;
  onNavigate: (path: string, initialQuery?: string) => void;
  onOpenExternalResource?: (target: {
    type: HubResourceType;
    id: string;
    url: string;
  }) => void;
  globalSearchQuery?: string;
}

const HUB_NAV: Array<{
  path: string;
  label: string;
  hoverClass: string;
  activeClass: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    path: '/models',
    label: 'Models',
    hoverClass: 'hover:text-indigo-600',
    activeClass: 'text-indigo-600 font-semibold',
    icon: Box,
  },
  {
    path: '/datasets',
    label: 'Datasets',
    hoverClass: 'hover:text-red-600',
    activeClass: 'text-red-600 font-semibold',
    icon: Database,
  },
  {
    path: '/spaces',
    label: 'Spaces',
    hoverClass: 'hover:text-blue-600',
    activeClass: 'text-blue-600 font-semibold',
    icon: LayoutGrid,
  },
  {
    path: '/community',
    label: 'Community',
    hoverClass: 'hover:text-emerald-700',
    activeClass: 'text-emerald-700 font-semibold',
    icon: Compass,
  },
];

const PLATFORM_PAGES: RouteNavItem[] = [
  { path: '/', label: 'Home' },
  { path: '/search', label: 'Global Search' },
  { path: '/welcome', label: 'Getting Started' },
  { path: '/community', label: 'Community Hub' },
  { path: '/collections', label: 'Collections' },
  { path: '/bookmarks', label: 'Saved Bookmarks' },
  { path: '/docs', label: 'Developer Docs' },
  { path: '/limits', label: 'Limits & Storage' },
  { path: '/pricing', label: 'Pricing' },
  { path: '/about', label: 'About' },
  { path: '/contact', label: 'Contact' },
  { path: '/api-explorer', label: 'API Console' },
];

export const PlatformHeader: React.FC<PlatformHeaderProps> = ({
  currentPath,
  onNavigate,
  onOpenExternalResource,
  globalSearchQuery = '',
}) => {
  const { isAuthenticated, profile, user, signOut } = useAuth();
  const [searchValue, setSearchValue] = useState(globalSearchQuery);
  const [suggestions, setSuggestions] = useState<QuickSuggestionItem[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSearchValue(globalSearchQuery);
  }, [globalSearchQuery]);

  useEffect(() => {
    const trimmed = searchValue.trim();
    if (!searchFocused || trimmed.length < 2) {
      setSuggestions([]);
      setSuggestionsLoading(false);
      return;
    }

    const controller = new AbortController();
    setSuggestionsLoading(true);
    const timer = window.setTimeout(() => {
      void fetchQuickSearchSuggestions(trimmed, controller.signal)
        .then((items) => {
          if (!controller.signal.aborted) {
            setSuggestions(items);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSuggestions([]);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setSuggestionsLoading(false);
          }
        });
    }, 200);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchValue, searchFocused]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
      if (e.key === 'Escape') {
        setMoreOpen(false);
        setAccountOpen(false);
        setMobileOpen(false);
        setSearchFocused(false);
      }
    };
    const handleFocusRequest = () => {
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('huggingmind:focus-search', handleFocusRequest);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('huggingmind:focus-search', handleFocusRequest);
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchFocused(false);
      }
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) {
        setAccountOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = searchValue.trim();
    setSearchFocused(false);
    setMobileOpen(false);
    onNavigate(cleaned ? `/search?q=${encodeURIComponent(cleaned)}` : '/search', cleaned);
  };

  const handleSelectSuggestion = (item: QuickSuggestionItem) => {
    setSearchFocused(false);
    setMobileOpen(false);
    if (item.detailPath) {
      onNavigate(item.detailPath);
      return;
    }
    if (item.externalTarget && onOpenExternalResource) {
      onOpenExternalResource(item.externalTarget);
      return;
    }
    onNavigate(`/search?q=${encodeURIComponent(item.title)}`, item.title);
  };

  const handleSignOut = async () => {
    setAccountOpen(false);
    setMobileOpen(false);
    await signOut();
    onNavigate('/');
  };

  const displayName = profile?.full_name || profile?.username || user?.email?.split('@')[0] || 'Account';
  const avatarInitials = displayName.slice(0, 2).toUpperCase();
  const showQuickDropdown = searchFocused && searchValue.trim().length >= 2;

  return (
    <header className="sticky top-0 z-30 border-b border-gray-200 bg-white">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:gap-8">
        <div className="flex min-w-0 flex-1 items-center gap-4 lg:gap-6">
          <button
            type="button"
            onClick={() => {
              onNavigate('/');
              setMobileOpen(false);
            }}
            className="flex shrink-0 items-center gap-2.5 text-left whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900"
          >
            <img
              src="/assets/logos/huggingmind-logo.svg"
              alt="HuggingMind"
              className="h-7 w-7 shrink-0"
            />
            <span className="text-lg font-bold tracking-tight text-gray-900">HuggingMind</span>
          </button>

          <div ref={searchBoxRef} className="relative hidden max-w-xs flex-1 sm:block xl:max-w-sm">
            <form onSubmit={handleSearchSubmit} className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gray-400"
              />
              <input
                ref={searchInputRef}
                type="search"
                value={searchValue}
                onFocus={() => setSearchFocused(true)}
                onChange={(e) => {
                  setSearchValue(e.target.value);
                  setSearchFocused(true);
                }}
                placeholder="Search models, datasets, users..."
                aria-label="Search HuggingMind"
                className="h-10 w-full rounded-lg border border-gray-200 bg-gray-50 pr-14 pl-9 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-400 focus:bg-white focus:outline-none"
              />
              <kbd
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 rounded border border-gray-200 bg-white px-1.5 py-0.5 font-mono text-[11px] text-gray-400"
              >
                Ctrl K
              </kbd>
            </form>

            {showQuickDropdown && (
              <div
                role="region"
                aria-label="Quick search suggestions"
                className="absolute right-0 left-0 z-40 mt-1.5 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-lg"
              >
                {suggestionsLoading ? (
                  <div className="flex items-center gap-2 px-3.5 py-3 text-xs text-gray-500">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Searching HuggingMind...</span>
                  </div>
                ) : suggestions.length === 0 ? (
                  <div className="px-3.5 py-3 text-xs text-gray-500">
                    No instant matches. Press Enter for full search.
                  </div>
                ) : (
                  <div className="max-h-80 divide-y divide-gray-100 overflow-y-auto">
                    {suggestions.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => handleSelectSuggestion(item)}
                        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-gray-50"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-mono text-xs font-semibold text-gray-900">
                            {item.title}
                          </p>
                          <p className="truncate text-[11px] text-gray-500">{item.subtitle}</p>
                        </div>
                        <span className="shrink-0 text-[10px] font-medium text-gray-500 uppercase">
                          {item.sourceLabel}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    const cleaned = searchValue.trim();
                    setSearchFocused(false);
                    onNavigate(
                      cleaned ? `/search?q=${encodeURIComponent(cleaned)}` : '/search',
                      cleaned
                    );
                  }}
                  className="flex w-full items-center justify-between border-t border-gray-200 bg-gray-50 px-3.5 py-2 text-xs font-semibold text-gray-900 hover:bg-gray-100"
                >
                  <span className="truncate">View all results for &ldquo;{searchValue.trim()}&rdquo;</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                </button>
              </div>
            )}
          </div>
        </div>

        <nav aria-label="Main navigation" className="hidden items-center gap-1 lg:flex">
          {HUB_NAV.map((item) => {
            const Icon = item.icon;
            const isActive =
              currentPath === item.path || currentPath.startsWith(`${item.path}/`);
            return (
              <button
                key={item.path}
                type="button"
                onClick={() => onNavigate(item.path)}
                className={`flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm whitespace-nowrap transition-colors ${
                  isActive
                    ? `bg-gray-100 ${item.activeClass}`
                    : `text-gray-700 hover:bg-gray-50 ${item.hoverClass}`
                }`}
              >
                <Icon className="h-4 w-4 shrink-0 opacity-75" />
                <span>{item.label}</span>
              </button>
            );
          })}

          <div className="relative" ref={dropdownRef}>
            <button
              type="button"
              onClick={() => setMoreOpen((prev) => !prev)}
              aria-expanded={moreOpen}
              className={`flex h-10 shrink-0 items-center gap-1 rounded-lg px-3 text-sm whitespace-nowrap transition-colors ${
                PLATFORM_PAGES.some((p) => p.path === currentPath && p.path !== '/')
                  ? 'bg-gray-100 font-semibold text-gray-900'
                  : 'text-gray-700 hover:bg-gray-50 hover:text-gray-900'
              }`}
            >
              <span>Platform</span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${moreOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {moreOpen && (
              <div className="absolute right-0 mt-1.5 w-52 rounded-xl border border-gray-200 bg-white py-1.5 shadow-lg">
                {PLATFORM_PAGES.map((page) => (
                  <button
                    key={page.path}
                    type="button"
                    onClick={() => {
                      onNavigate(page.path);
                      setMoreOpen(false);
                    }}
                    className={`flex min-h-[38px] w-full items-center justify-between px-3.5 py-2 text-left text-sm transition-colors ${
                      currentPath === page.path
                        ? 'bg-gray-100 font-semibold text-gray-900'
                        : 'text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    <span>{page.label}</span>
                    {page.path === '/api-explorer' && (
                      <Terminal className="h-3.5 w-3.5 text-gray-400" />
                    )}
                    {page.path === '/artifacts' && (
                      <FileCode2 className="h-3.5 w-3.5 text-gray-400" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onNavigate('/chat')}
            className={`flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm whitespace-nowrap transition-colors ${
              currentPath === '/chat'
                ? 'bg-amber-50 font-semibold text-amber-800'
                : 'text-gray-700 hover:bg-gray-50 hover:text-amber-700'
            }`}
          >
            <MessageSquare className="h-4 w-4 shrink-0 opacity-75" />
            <span>AI Chat</span>
          </button>

          <div className="mx-1.5 h-5 w-px bg-gray-200" aria-hidden="true" />

          {isAuthenticated ? (
            <div className="flex shrink-0 items-center gap-2">
              <NotificationsMenu onNavigate={onNavigate} />

              <div className="relative" ref={accountRef}>
                <button
                  type="button"
                  onClick={() => setAccountOpen((prev) => !prev)}
                  aria-expanded={accountOpen}
                  aria-label="Account menu"
                  className="flex h-10 shrink-0 items-center gap-2 rounded-lg border border-gray-200 bg-white px-2.5 text-sm font-medium text-gray-900 whitespace-nowrap hover:bg-gray-50"
                >
                  {profile?.avatar_url ? (
                    <img
                      src={profile.avatar_url}
                      alt={displayName}
                      referrerPolicy="no-referrer"
                      className="h-6 w-6 rounded-md object-cover"
                    />
                  ) : (
                    <span className="flex h-6 w-6 items-center justify-center rounded-md bg-gray-900 text-[11px] font-bold text-amber-400">
                      {avatarInitials}
                    </span>
                  )}
                  <span className="max-w-[110px] truncate">{profile?.username || displayName}</span>
                  <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
                </button>

                {accountOpen && (
                  <div className="absolute right-0 mt-1.5 w-56 rounded-xl border border-gray-200 bg-white py-1.5 shadow-lg">
                    <div className="border-b border-gray-100 px-3.5 py-2">
                      <p className="truncate text-xs font-semibold text-gray-900">{displayName}</p>
                      <p className="truncate text-[11px] text-gray-500">{user?.email}</p>
                    </div>

                    {profile?.username && (
                      <button
                        type="button"
                        onClick={() => {
                          onNavigate(`/profile/${profile.username}`);
                          setAccountOpen(false);
                        }}
                        className="flex min-h-[38px] w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
                      >
                        <User className="h-4 w-4 text-gray-400" />
                        <span>Public Profile</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('/collections');
                        setAccountOpen(false);
                      }}
                      className="flex min-h-[38px] w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
                    >
                      <BookMarked className="h-4 w-4 text-gray-400" />
                      <span>Collections</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('/bookmarks');
                        setAccountOpen(false);
                      }}
                      className="flex min-h-[38px] w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
                    >
                      <Bookmark className="h-4 w-4 text-gray-400" />
                      <span>Saved Bookmarks</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('/new');
                        setAccountOpen(false);
                      }}
                      className="flex min-h-[38px] w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
                    >
                      <Plus className="h-4 w-4 text-gray-400" />
                      <span>Create repository</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('/settings/profile');
                        setAccountOpen(false);
                      }}
                      className="flex min-h-[38px] w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
                    >
                      <User className="h-4 w-4 text-gray-400" />
                      <span>Edit Profile</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('/settings/account');
                        setAccountOpen(false);
                      }}
                      className="flex min-h-[38px] w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
                    >
                      <Settings className="h-4 w-4 text-gray-400" />
                      <span>Account Settings</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('/settings/tokens');
                        setAccountOpen(false);
                      }}
                      className="flex min-h-[38px] w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
                    >
                      <KeyRound className="h-4 w-4 text-gray-400" />
                      <span>API Keys</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('/welcome');
                        setAccountOpen(false);
                      }}
                      className="flex min-h-[38px] w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
                    >
                      <Sparkles className="h-4 w-4 text-gray-400" />
                      <span>Getting Started</span>
                    </button>

                    <div className="my-1 border-t border-gray-100" />

                    <button
                      type="button"
                      onClick={handleSignOut}
                      className="flex min-h-[38px] w-full items-center gap-2 px-3.5 py-2 text-left text-sm text-red-700 hover:bg-red-50"
                    >
                      <LogOut className="h-4 w-4" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex shrink-0 items-center gap-2">
              <a
                href="/login"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/login');
                }}
                className={`flex h-10 shrink-0 items-center gap-1.5 rounded-lg border px-3.5 text-sm font-medium whitespace-nowrap transition-colors ${
                  currentPath === '/login'
                    ? 'border-gray-900 bg-gray-100 font-semibold text-gray-900'
                    : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50'
                }`}
              >
                <LogIn className="h-4 w-4 shrink-0" />
                <span>Sign In</span>
              </a>
              <a
                href="/signup"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/signup');
                }}
                className={`flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium whitespace-nowrap transition-colors ${
                  currentPath === '/signup'
                    ? 'bg-amber-500 font-semibold text-gray-950'
                    : 'bg-gray-900 text-white hover:bg-gray-800'
                }`}
              >
                <UserPlus className="h-4 w-4 shrink-0" />
                <span>Sign Up</span>
              </a>
            </div>
          )}
        </nav>

        <div className="flex items-center gap-2 lg:hidden">
          {isAuthenticated && <NotificationsMenu onNavigate={onNavigate} />}
          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="border-t border-gray-200 bg-white px-4 py-4 lg:hidden">
          <form onSubmit={handleSearchSubmit} className="relative mb-3">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gray-400"
            />
            <input
              type="search"
              value={searchValue}
              onChange={(e) => setSearchValue(e.target.value)}
              placeholder="Search models, datasets, spaces..."
              className="h-11 w-full rounded-lg border border-gray-200 bg-gray-50 pr-4 pl-9 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-400 focus:bg-white focus:outline-none"
            />
          </form>

          <div className="grid grid-cols-2 gap-2">
            {[
              ...HUB_NAV,
              {
                path: '/chat',
                label: 'AI Chat',
                hoverClass: '',
                activeClass: '',
                icon: MessageSquare,
              },
            ].map((item) => {
              const Icon = item.icon;
              const isActive = currentPath === item.path;
              return (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => {
                    onNavigate(item.path);
                    setMobileOpen(false);
                  }}
                  className={`flex min-h-[44px] items-center gap-2 rounded-lg border px-3 py-2 text-sm whitespace-nowrap ${
                    isActive
                      ? 'border-gray-900 bg-gray-900 font-semibold text-white'
                      : 'border-gray-200 bg-white text-gray-800 hover:bg-gray-50'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-3 border-t border-gray-100 pt-3">
            <p className="mb-2 text-xs font-semibold text-gray-500">Account</p>
            {isAuthenticated ? (
              <div className="grid grid-cols-2 gap-2">
                {profile?.username && (
                  <button
                    type="button"
                    onClick={() => {
                      onNavigate(`/profile/${profile.username}`);
                      setMobileOpen(false);
                    }}
                    className="min-h-[40px] rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-800"
                  >
                    Public Profile
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onNavigate('/collections');
                    setMobileOpen(false);
                  }}
                  className="min-h-[40px] rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-800"
                >
                  Collections
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onNavigate('/bookmarks');
                    setMobileOpen(false);
                  }}
                  className="min-h-[40px] rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-800"
                >
                  Saved Bookmarks
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onNavigate('/new');
                    setMobileOpen(false);
                  }}
                  className="min-h-[40px] rounded-lg border border-gray-200 px-3 py-1.5 text-sm font-medium text-gray-900"
                >
                  Create repository
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onNavigate('/settings/profile');
                    setMobileOpen(false);
                  }}
                  className="min-h-[40px] rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-800"
                >
                  Profile Settings
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onNavigate('/settings/account');
                    setMobileOpen(false);
                  }}
                  className="min-h-[40px] rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-800"
                >
                  Account Settings
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onNavigate('/settings/tokens');
                    setMobileOpen(false);
                  }}
                  className="min-h-[40px] rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-800"
                >
                  API Keys
                </button>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="min-h-[40px] rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-sm font-medium text-red-700"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <a
                  href="/login"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/login');
                    setMobileOpen(false);
                  }}
                  className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium whitespace-nowrap ${
                    currentPath === '/login'
                      ? 'border-gray-900 bg-gray-100 font-semibold text-gray-900'
                      : 'border-gray-300 bg-white text-gray-900 hover:bg-gray-50'
                  }`}
                >
                  <LogIn className="h-4 w-4 shrink-0" />
                  <span>Sign In</span>
                </a>
                <a
                  href="/signup"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/signup');
                    setMobileOpen(false);
                  }}
                  className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold whitespace-nowrap ${
                    currentPath === '/signup'
                      ? 'bg-amber-500 text-gray-950'
                      : 'bg-gray-900 text-white hover:bg-gray-800'
                  }`}
                >
                  <UserPlus className="h-4 w-4 shrink-0" />
                  <span>Sign Up</span>
                </a>
              </div>
            )}
          </div>

          <div className="mt-3 border-t border-gray-100 pt-3">
            <p className="mb-2 text-xs font-semibold text-gray-500">Platform Pages</p>
            <div className="flex flex-wrap gap-2">
              {PLATFORM_PAGES.map((page) => (
                <button
                  key={page.path}
                  type="button"
                  onClick={() => {
                    onNavigate(page.path);
                    setMobileOpen(false);
                  }}
                  className={`min-h-[40px] rounded-lg border px-3 py-1.5 text-sm whitespace-nowrap ${
                    currentPath === page.path
                      ? 'border-gray-900 bg-gray-100 font-semibold text-gray-900'
                      : 'border-gray-200 text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {page.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </header>
  );
};
