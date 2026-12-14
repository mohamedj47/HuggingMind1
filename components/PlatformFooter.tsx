import React from 'react';

interface PlatformFooterProps {
  onNavigate: (path: string) => void;
}

const FOOTER_LINKS = [
  { path: '/models', label: 'Models' },
  { path: '/datasets', label: 'Datasets' },
  { path: '/spaces', label: 'Spaces' },
  { path: '/search', label: 'Search' },
  { path: '/community', label: 'Community' },
  { path: '/chat', label: 'AI Chat' },
  { path: '/docs', label: 'Docs' },
  { path: '/limits', label: 'Limits & Storage' },
  { path: '/pricing', label: 'Pricing' },
  { path: '/about', label: 'About' },
  { path: '/privacy', label: 'Privacy' },
  { path: '/terms', label: 'Terms' },
  { path: '/contact', label: 'Contact' },
];

export const PlatformFooter: React.FC<PlatformFooterProps> = ({ onNavigate }) => {
  return (
    <footer className="mt-auto border-t border-gray-200 bg-gray-50">
      <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-4 px-4 py-6 sm:flex-row sm:items-center sm:px-6">
        <div className="flex items-center gap-2.5">
          <img
            src="/assets/logos/huggingmind-logo.svg"
            alt="HuggingMind"
            className="h-5 w-5 shrink-0"
          />
          <div className="text-xs text-gray-600">
            <span className="font-semibold text-gray-900">HuggingMind</span>
            <span aria-hidden="true"> · </span>
            <span>Open AI models, datasets, Spaces &amp; unified inference</span>
          </div>
        </div>

        <nav aria-label="Footer navigation" className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {FOOTER_LINKS.map((link) => (
            <button
              key={link.path}
              type="button"
              onClick={() => onNavigate(link.path)}
              className="text-xs font-medium text-gray-600 transition-colors hover:text-gray-900 whitespace-nowrap"
            >
              {link.label}
            </button>
          ))}
        </nav>
      </div>
    </footer>
  );
};
