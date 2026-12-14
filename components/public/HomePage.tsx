import React, { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Box,
  Cpu,
  Database,
  HardDrive,
  KeyRound,
  LayoutGrid,
  MessageSquare,
  Search,
  Server,
  Terminal,
  Users,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { OnboardingChecklist } from '../onboarding/OnboardingChecklist';

interface HomePageProps {
  onNavigate: (path: string, initialQuery?: string) => void;
}

export const HomePage: React.FC<HomePageProps> = ({ onNavigate }) => {
  const { isAuthenticated } = useAuth();
  const [heroQuery, setHeroQuery] = useState('');

  const handleHeroSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = heroQuery.trim();
    onNavigate(cleaned ? `/search?q=${encodeURIComponent(cleaned)}` : '/search', cleaned);
  };

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 sm:px-6 lg:py-14">
      {/* Dismissible First-Time Onboarding Checklist (signed-in users only, zero modal overlay) */}
      {isAuthenticated && (
        <div className="mb-8">
          <OnboardingChecklist mode="banner" onNavigate={onNavigate} />
        </div>
      )}

      {/* Hero Section */}
      <section className="rounded-2xl border border-gray-200 bg-white p-6 sm:p-10">
        <div className="max-w-3xl">
          <div className="inline-flex items-center gap-2 text-xs font-semibold tracking-wider text-gray-500 uppercase">
            <img
              src="/assets/logos/huggingmind-logo.svg"
              alt="HuggingMind"
              className="h-4 w-4"
            />
            <span>HuggingMind AI Platform</span>
          </div>

          <h1 className="mt-3 text-3xl font-bold tracking-tight text-gray-900 sm:text-4xl">
            Build, host, and run open-source AI models, datasets, and Spaces.
          </h1>

          <p className="mt-3 text-base leading-relaxed text-gray-600">
            Publish versioned repositories on HuggingMind, search native and external catalogs
            together, and run models directly in your browser via WebGPU/WASM, locally with Ollama,
            or through the OpenAI-compatible Inference Gateway.
          </p>

          <form onSubmit={handleHeroSearch} className="mt-6 flex flex-col gap-2.5 sm:flex-row">
            <div className="relative flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-gray-400"
              />
              <input
                type="search"
                value={heroQuery}
                onChange={(e) => setHeroQuery(e.target.value)}
                placeholder="Search models, datasets, Spaces, users, or collections..."
                aria-label="Search HuggingMind catalog"
                className="h-11 w-full rounded-xl border border-gray-300 bg-white pr-4 pl-10 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-gray-900 px-5 text-sm font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
            >
              <span>Search Hub</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('/chat')}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-gray-950 hover:bg-amber-300"
            >
              <MessageSquare className="h-4 w-4" />
              <span>Open AI Chat</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate(isAuthenticated ? '/new' : '/signup')}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-900 hover:bg-gray-50"
            >
              <span>{isAuthenticated ? 'Create Repository' : 'Create Free Account'}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/docs')}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100"
            >
              <BookOpen className="h-4 w-4" />
              <span>API &amp; Runtime Docs</span>
            </button>
          </div>
        </div>
      </section>

      {/* Core Hubs */}
      <section aria-label="Core Hubs" className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        {[
          {
            title: 'Models Hub',
            path: '/models',
            icon: Box,
            accent: 'text-indigo-700',
            description:
              'Host model weights, SafeTensors, ONNX & GGUF metadata, inspect compatibility, and launch Browser/Ollama or Gateway chat.',
          },
          {
            title: 'Datasets Hub',
            path: '/datasets',
            icon: Database,
            accent: 'text-red-700',
            description:
              'Explore CSV/TSV, JSON/JSONL, and Parquet datasets with in-browser tabular previews and versioned storage.',
          },
          {
            title: 'Spaces Hub',
            path: '/spaces',
            icon: LayoutGrid,
            accent: 'text-blue-700',
            description:
              'Run sandboxed Static HTML/JS and Gradio Lite / Pyodide web apps natively alongside external Hub demos.',
          },
          {
            title: 'Community & Collections',
            path: '/community',
            icon: Users,
            accent: 'text-emerald-700',
            description:
              'Follow builders, bookmark repositories, curate public or private collections, and join nested discussions.',
          },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.path}
              type="button"
              onClick={() => onNavigate(card.path)}
              className="group flex flex-col justify-between rounded-2xl border border-gray-200 bg-white p-5 text-left transition-colors hover:border-gray-400"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <Icon className={`h-5 w-5 ${card.accent}`} />
                  <ArrowRight className="h-4 w-4 text-gray-400 transition-transform group-hover:translate-x-0.5 group-hover:text-gray-900" />
                </div>
                <h2 className="mt-3 text-base font-bold text-gray-900">{card.title}</h2>
                <p className="mt-1.5 text-xs leading-relaxed text-gray-600">{card.description}</p>
              </div>
            </button>
          );
        })}
      </section>

      {/* Three Independent Execution Paths */}
      <section
        aria-label="Model execution runtimes"
        className="mt-10 rounded-2xl border border-gray-200 bg-gray-50 p-6 sm:p-8"
      >
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-gray-200 pb-4">
          <div>
            <p className="text-xs font-semibold tracking-wider text-gray-500 uppercase">
              Three Independent Execution Paths
            </p>
            <h2 className="mt-1 text-xl font-bold text-gray-900">
              Run inference in your browser, on your machine, or via API token
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/limits')}
            className="text-xs font-semibold text-gray-800 underline hover:text-gray-950"
          >
            View storage &amp; runtime limits
          </button>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <Cpu className="h-5 w-5 text-emerald-700" />
            <h3 className="mt-3 text-sm font-bold text-gray-900">1. Browser AI (WebGPU &amp; WASM)</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-gray-600">
              Executes verified ONNX/Transformers.js models locally inside your browser tab. Zero
              API keys needed and prompts stay on-device after download.
            </p>
          </div>

          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <Terminal className="h-5 w-5 text-indigo-700" />
            <h3 className="mt-3 text-sm font-bold text-gray-900">2. Local Ollama Runtime</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-gray-600">
              Connect directly from your browser to a local Ollama daemon (default port 11434) to
              list, pull, and chat with GGUF models on your own hardware.
            </p>
          </div>

          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <Server className="h-5 w-5 text-amber-700" />
            <h3 className="mt-3 text-sm font-bold text-gray-900">
              3. Universal Inference Gateway
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-gray-600">
              Call <code className="font-mono text-gray-900">/api/v1/chat/completions</code> with
              scoped <code className="font-mono text-gray-900">hm_live_</code> API tokens from
              OpenAI SDKs, Python, or curl across configured server providers.
            </p>
          </div>
        </div>
      </section>

      {/* Developer Quick Strip */}
      <section className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex items-start justify-between gap-4 rounded-2xl border border-gray-200 bg-white p-5">
          <div>
            <KeyRound className="h-5 w-5 text-gray-800" />
            <h2 className="mt-2.5 text-base font-bold text-gray-900">Scoped API Keys</h2>
            <p className="mt-1 text-xs leading-relaxed text-gray-600">
              Issue SHA-256 HMAC-hashed access tokens with granular scopes, expiration dates, and
              instant revocation.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('/settings/tokens')}
              className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-gray-900 hover:underline"
            >
              <span>Manage API Keys</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-start justify-between gap-4 rounded-2xl border border-gray-200 bg-white p-5">
          <div>
            <HardDrive className="h-5 w-5 text-gray-800" />
            <h2 className="mt-2.5 text-base font-bold text-gray-900">
              Transparent Storage &amp; Limits
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-gray-600">
              Supabase Storage covers files up to 50 MiB out of the box, with optional Cloudflare R2
              presigned uploads for multi-gigabyte weights when configured.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('/limits')}
              className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-gray-900 hover:underline"
            >
              <span>Read Platform Limits</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>
    </main>
  );
};
