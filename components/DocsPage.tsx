import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Check,
  Code2,
  Copy,
  Cpu,
  Database,
  HardDrive,
  KeyRound,
  Layers,
  LayoutGrid,
  Lock,
  MessageSquare,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Zap,
} from 'lucide-react';
import { getOllamaSetupGuidance } from '../services/ollamaRuntime';
import type { AIModelsResponse, ModelCapabilityMetadata, ProviderHealthSnapshot } from '../types/ai';
import { VERIFIED_BROWSER_MODELS } from '../utils/modelCompatibility';

interface DocsPageProps {
  onNavigate: (path: string, initialQuery?: string) => void;
}

type SnippetLang = 'python' | 'js' | 'curl';

const PARAMETER_SPECS = [
  {
    name: 'model',
    type: 'string (required)',
    description:
      'Qualified ID ("groq/<id>", "openrouter/<id>", "huggingface/<id>") or unqualified live model ID from GET /api/v1/models.',
  },
  {
    name: 'messages',
    type: 'array (required)',
    description:
      'Up to 64 messages with role ("system", "developer", "user", "assistant") and string or text-part array content.',
  },
  {
    name: 'temperature',
    type: 'number (0 – 2)',
    description: 'Sampling randomness forwarded to the resolved upstream provider.',
  },
  {
    name: 'top_p',
    type: 'number ((0, 1])',
    description: 'Nucleus sampling probability cutoff.',
  },
  {
    name: 'max_tokens',
    type: 'integer (1 – 32768)',
    description: 'Upper bound on generated completion tokens when supported by the provider.',
  },
  {
    name: 'max_completion_tokens',
    type: 'integer (1 – 32768)',
    description:
      'OpenAI-standard completion token limit (automatically mapped when providers expect max_tokens).',
  },
  {
    name: 'stop',
    type: 'string | string[]',
    description: 'Up to 4 stop sequences that halt generation early.',
  },
  {
    name: 'stream',
    type: 'boolean',
    description:
      'When true, streams OpenAI chat.completion.chunk SSE frames ending with "data: [DONE]".',
  },
  {
    name: 'stream_options.include_usage',
    type: 'boolean',
    description: 'Includes token usage counters on the terminal SSE completion chunk when available.',
  },
] as const;

const ERROR_REFERENCE = [
  {
    status: '401',
    type: 'authentication_error',
    code: 'invalid_api_key',
    cause:
      'Missing Bearer token, malformed token, unknown hash, or an external provider key (hf_..., gsk_..., sk-or-...) was sent.',
  },
  {
    status: '401',
    type: 'authentication_error',
    code: 'token_revoked / token_expired',
    cause: 'The HuggingMind token was revoked by its owner or passed its expiration timestamp.',
  },
  {
    status: '403',
    type: 'permission_error',
    code: 'insufficient_scope',
    cause:
      'Valid hm_live_... token lacks "read:inference" (for completions) or "read:inference" / "read:models" (for model listing).',
  },
  {
    status: '400 / 404',
    type: 'invalid_request_error',
    code: 'model_not_supported',
    cause:
      'Model is non-chat, unavailable on the target provider, preview-only simulator, or rejects streaming.',
  },
  {
    status: '402',
    type: 'insufficient_quota',
    code: 'credits_exhausted',
    cause: 'Configured upstream provider account reported zero credits or billing exhaustion.',
  },
  {
    status: '429',
    type: 'rate_limit_error',
    code: 'rate_limit_exceeded',
    cause: 'Per-token gateway rate limit or upstream provider RPM/TPM quota exceeded. Check Retry-After.',
  },
  {
    status: '503',
    type: 'server_error',
    code: 'provider_not_configured',
    cause:
      'Target live provider API key is not configured on the server. Gateway never silently swaps providers or falls back to Preview.',
  },
] as const;

export const DocsPage: React.FC<DocsPageProps> = ({ onNavigate }) => {
  const [sdkLang, setSdkLang] = useState<SnippetLang>('python');
  const [copiedBlock, setCopiedBlock] = useState<string | null>(null);
  const [loadingModels, setLoadingModels] = useState(true);
  const [liveModels, setLiveModels] = useState<ModelCapabilityMetadata[]>([]);
  const [providers, setProviders] = useState<ProviderHealthSnapshot[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const loadLiveCatalog = async (forceRefresh = false) => {
    setLoadingModels(true);
    setCatalogError(null);
    try {
      const res = await fetch(forceRefresh ? '/api/ai/models?refresh=1' : '/api/ai/models');
      const data: AIModelsResponse | null = await res.json().catch(() => null);
      if (!res.ok || !data) {
        throw new Error('Unable to fetch live model availability from the server.');
      }
      setProviders(Array.isArray(data.providers) ? data.providers : []);
      if (data.liveAvailable && Array.isArray(data.models)) {
        setLiveModels(data.models.filter((m) => m.isLive && m.chatCapable));
      } else {
        setLiveModels([]);
      }
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : 'Unable to check provider status.');
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    void loadLiveCatalog(false);
  }, []);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-huggingmind-host';
  const baseUrl = `${origin}/api/v1`;
  const sampleModel = liveModels[0]
    ? `${liveModels[0].provider}/${liveModels[0].id}`
    : '<provider>/<model_id>';

  const sdkExamples = useMemo(() => {
    return {
      python: [
        'from openai import OpenAI',
        '',
        'client = OpenAI(',
        `    base_url="${baseUrl}",`,
        '    api_key="hm_live_YOUR_API_KEY",',
        ')',
        '',
        '# 1. Discover runnable models across configured live providers',
        'models = client.models.list()',
        'print([m.id for m in models.data[:5]])',
        '',
        '# 2. Standard Chat Completion',
        'completion = client.chat.completions.create(',
        `    model="${sampleModel}",`,
        '    messages=[',
        '        {"role": "system", "content": "Be concise and accurate."},',
        '        {"role": "user", "content": "Summarize how HuggingMind API tokens work."},',
        '    ],',
        '    temperature=0.4,',
        '    max_tokens=256,',
        ')',
        'print(completion.choices[0].message.content)',
      ].join('\n'),
      js: [
        'import OpenAI from "openai";',
        '',
        'const client = new OpenAI({',
        `  baseURL: "${baseUrl}",`,
        '  apiKey: "hm_live_YOUR_API_KEY",',
        '});',
        '',
        'const completion = await client.chat.completions.create({',
        `  model: "${sampleModel}",`,
        '  messages: [',
        '    { role: "user", content: "Summarize how HuggingMind API tokens work." },',
        '  ],',
        '  temperature: 0.4,',
        '  max_tokens: 256,',
        '});',
        '',
        'console.log(completion.choices[0]?.message?.content);',
      ].join('\n'),
      curl: [
        '# 1. List live runnable models (requires read:inference or read:models)',
        `curl -s "${baseUrl}/models" \\`,
        '  -H "Authorization: Bearer hm_live_YOUR_API_KEY"',
        '',
        '# 2. Call Chat Completions (requires read:inference)',
        `curl -X POST "${baseUrl}/chat/completions" \\`,
        '  -H "Content-Type: application/json" \\',
        '  -H "Authorization: Bearer hm_live_YOUR_API_KEY" \\',
        '  -d \'{',
        `    "model": "${sampleModel}",`,
        '    "messages": [',
        '      {"role": "user", "content": "Summarize how HuggingMind API tokens work."}',
        '    ],',
        '    "temperature": 0.4,',
        '    "max_tokens": 256,',
        '    "stream": false',
        '  }\'',
      ].join('\n'),
    };
  }, [baseUrl, sampleModel]);

  const streamingExample = useMemo(
    () =>
      [
        `curl -N -X POST "${baseUrl}/chat/completions" \\`,
        '  -H "Content-Type: application/json" \\',
        '  -H "Authorization: Bearer hm_live_YOUR_API_KEY" \\',
        '  -d \'{',
        `    "model": "${sampleModel}",`,
        '    "messages": [{"role": "user", "content": "Stream a short response."}],',
        '    "stream": true,',
        '    "stream_options": {"include_usage": true}',
        '  }\'',
      ].join('\n'),
    [baseUrl, sampleModel]
  );

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBlock(key);
      window.setTimeout(() => setCopiedBlock((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const configuredProvidersCount = providers.filter((p) => p.configured && p.isLive).length;

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
      {/* Page Header */}
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4 border-b border-gray-200 pb-6">
        <div className="max-w-3xl space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-indigo-600 uppercase">
            <BookOpen className="h-4 w-4" />
            <span>Universal Inference Gateway · API Documentation</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
            HuggingMind API &amp; OpenAI-Compatible Inference
          </h1>
          <p className="text-sm leading-relaxed text-gray-600">
            Use native <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs text-gray-900">hm_live_...</code>{' '}
            API keys to list runnable models and invoke live chat completions from Python, JavaScript, or any
            OpenAI-compatible client against{' '}
            <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs text-gray-900">{baseUrl}</code>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('/settings/tokens')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
          >
            <KeyRound className="h-4 w-4" />
            <span>Manage API Keys</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/models')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 whitespace-nowrap"
          >
            <span>Browse Models</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Layout Grid */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[220px_minmax(0,1fr)]">
        {/* Sidebar TOC */}
        <aside className="hidden lg:block">
          <nav aria-label="Documentation sections" className="sticky top-24 space-y-1 text-sm">
            <p className="mb-2 px-2 text-xs font-semibold tracking-wide text-gray-500 uppercase">
              On This Page
            </p>
            {[
              { href: '#tokens', label: '1. Native API Tokens' },
              { href: '#chat-completions', label: '2. Chat Completions' },
              { href: '#streaming', label: '3. SSE Streaming' },
              { href: '#models-discovery', label: '4. Live Model Discovery' },
              { href: '#scopes-errors', label: '5. Scopes & Errors' },
              { href: '#limits-billing', label: '6. Rate Limits & Credits' },
              { href: '#runtimes-guide', label: '7. AI Runtimes Guide' },
              { href: '#ollama-guide', label: '8. Local Ollama Setup' },
              { href: '#browser-compatibility', label: '9. Browser AI Compatibility' },
              { href: '#storage-uploads', label: '10. Repo Storage & Uploads' },
              { href: '#dataset-formats', label: '11. Dataset Formats' },
              { href: '#spaces-runtime', label: '12. Spaces Runtime Guide' },
            ].map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="block rounded-lg px-2.5 py-1.5 text-gray-600 hover:bg-gray-100 hover:text-gray-900"
              >
                {item.label}
              </a>
            ))}
          </nav>
        </aside>

        {/* Main Content */}
        <div className="min-w-0 space-y-10">
          {/* Section 1: Tokens */}
          <section id="tokens" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <Lock className="h-5 w-5 text-gray-700" />
                <h2 className="text-lg font-semibold text-gray-900">1. Issuing Native HuggingMind Tokens</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('/settings/tokens')}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-gray-200 px-3 py-1 text-xs font-semibold text-gray-800 hover:bg-gray-50 whitespace-nowrap shrink-0"
              >
                <span>Open Settings → API Keys</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <p className="text-sm leading-relaxed text-gray-600">
              HuggingMind API keys use the <code className="font-mono text-gray-900">hm_live_...</code> prefix and are
              strictly scoped to your HuggingMind account. External provider credentials (
              <code className="font-mono text-gray-900">hf_...</code>,{' '}
              <code className="font-mono text-gray-900">gsk_...</code>,{' '}
              <code className="font-mono text-gray-900">sk-or-...</code>) are kept server-side and are{' '}
              <strong className="font-semibold text-gray-900">rejected</strong> by the Inference Gateway.
            </p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5">
                <p className="text-xs font-semibold text-gray-900">One-Time Reveal</p>
                <p className="mt-1 text-xs text-gray-600">
                  Plaintext tokens are shown once at creation and stored strictly as HMAC-SHA-256 digests.
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5">
                <p className="text-xs font-semibold text-gray-900">Required Scope</p>
                <p className="mt-1 text-xs text-gray-600">
                  Include <code className="font-mono font-semibold text-gray-900">read:inference</code> for chat
                  completions (also grants <code className="font-mono">GET /api/v1/models</code>).
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5">
                <p className="text-xs font-semibold text-gray-900">Authorization Header</p>
                <p className="mt-1 font-mono text-[11px] text-gray-800 break-all">
                  Authorization: Bearer hm_live_...
                </p>
              </div>
            </div>
          </section>

          {/* Section 2: OpenAI SDK & Chat Completions */}
          <section id="chat-completions" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Code2 className="h-5 w-5 text-gray-700" />
                <h2 className="text-lg font-semibold text-gray-900">
                  2. Chat Completions (<code className="font-mono text-base">POST /api/v1/chat/completions</code>)
                </h2>
              </div>
              <span className="text-xs font-mono text-gray-500">Base URL: {baseUrl}</span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 rounded-lg bg-gray-100 p-1">
                {(
                  [
                    { id: 'python', label: 'Python (OpenAI SDK)' },
                    { id: 'js', label: 'JavaScript' },
                    { id: 'curl', label: 'cURL' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSdkLang(tab.id)}
                    className={`min-h-[32px] rounded-md px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                      sdkLang === tab.id
                        ? 'bg-white text-gray-900 shadow-xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => handleCopy(`sdk-${sdkLang}`, sdkExamples[sdkLang])}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
              >
                {copiedBlock === `sdk-${sdkLang}` ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    <span className="text-emerald-700">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy code</span>
                  </>
                )}
              </button>
            </div>

            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900 text-gray-100">
              <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed">
                <code>{sdkExamples[sdkLang]}</code>
              </pre>
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold text-gray-900">Supported Request Parameters</h3>
              <div className="overflow-x-auto rounded-lg border border-gray-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-gray-200 bg-gray-50 text-gray-600">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Field</th>
                      <th className="px-3 py-2 font-semibold">Type</th>
                      <th className="px-3 py-2 font-semibold">Behavior</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 bg-white text-gray-700">
                    {PARAMETER_SPECS.map((param) => (
                      <tr key={param.name}>
                        <td className="px-3 py-2 font-mono font-medium text-gray-900 whitespace-nowrap">
                          {param.name}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-gray-500 whitespace-nowrap">
                          {param.type}
                        </td>
                        <td className="px-3 py-2 leading-relaxed">{param.description}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {/* Section 3: SSE Streaming */}
          <section id="streaming" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Zap className="h-5 w-5 text-gray-700" />
                <h2 className="text-lg font-semibold text-gray-900">3. Server-Sent Events (SSE) Streaming</h2>
              </div>
              <button
                type="button"
                onClick={() => handleCopy('sse-curl', streamingExample)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
              >
                {copiedBlock === 'sse-curl' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    <span className="text-emerald-700">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy cURL</span>
                  </>
                )}
              </button>
            </div>

            <p className="text-sm leading-relaxed text-gray-600">
              Setting <code className="font-mono text-gray-900">&quot;stream&quot;: true</code> returns{' '}
              <code className="font-mono text-gray-900">text/event-stream</code> frames formatted as standard OpenAI{' '}
              <code className="font-mono text-gray-900">chat.completion.chunk</code> payloads and ends cleanly with{' '}
              <code className="font-mono text-gray-900">data: [DONE]</code>. Disconnecting the client socket immediately
              aborts the upstream provider stream.
            </p>

            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900 text-gray-100">
              <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed">
                <code>{streamingExample}</code>
              </pre>
            </div>
          </section>

          {/* Section 4: Live Model Discovery */}
          <section id="models-discovery" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Server className="h-5 w-5 text-gray-700" />
                  <h2 className="text-lg font-semibold text-gray-900">
                    4. Live Model Discovery (<code className="font-mono text-base">GET /api/v1/models</code>)
                  </h2>
                </div>
                <p className="mt-1 text-sm text-gray-600">
                  Returns only models currently runnable on configured live backends (Groq, OpenRouter, or Hugging Face
                  Inference). Local Preview simulator models are excluded.
                </p>
              </div>
              <button
                type="button"
                onClick={() => loadLiveCatalog(true)}
                disabled={loadingModels}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
                <span>Refresh Live Catalog</span>
              </button>
            </div>

            {catalogError && (
              <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{catalogError}</span>
              </div>
            )}

            {/* Configured Providers Summary */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {providers.map((p) => (
                <div key={p.id} className="rounded-lg border border-gray-200 bg-gray-50 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-900">{p.label}</span>
                    <span
                      className={`text-xs font-semibold ${
                        p.available
                          ? 'text-emerald-700'
                          : p.configured
                            ? 'text-amber-700'
                            : 'text-gray-500'
                      }`}
                    >
                      {p.available ? 'Configured' : p.configured ? 'Cooldown' : 'Unconfigured'}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-gray-600 tabular-nums">
                    Prefix: <code className="font-mono text-gray-900">{p.id}/&lt;model&gt;</code> ·{' '}
                    {p.modelsCount} cached
                  </p>
                </div>
              ))}
            </div>

            {/* Live Models Table */}
            {loadingModels ? (
              <div className="space-y-2 py-2">
                <div className="h-10 animate-pulse rounded-lg bg-gray-100" />
                <div className="h-10 animate-pulse rounded-lg bg-gray-100" />
              </div>
            ) : liveModels.length === 0 ? (
              <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 p-5 text-xs leading-relaxed text-gray-700">
                <p className="font-semibold text-gray-900">
                  {configuredProvidersCount === 0
                    ? 'No live server inference providers are configured yet.'
                    : 'Configured providers did not return live chat models right now.'}
                </p>
                <p className="mt-1">
                  Configure <code className="font-mono">GROQ_API_KEY</code>,{' '}
                  <code className="font-mono">OPENROUTER_API_KEY</code>, or{' '}
                  <code className="font-mono">HF_API_TOKEN</code> on the server to populate{' '}
                  <code className="font-mono">GET /api/v1/models</code>. Until then, local AI Chat continues to work via
                  the browser Preview Simulator, while <code className="font-mono">/api/v1/chat/completions</code>{' '}
                  strictly returns <code className="font-mono">503 provider_not_configured</code> rather than faking live
                  inference.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-gray-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-gray-200 bg-gray-50 text-gray-600">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Gateway Model ID</th>
                      <th className="px-3 py-2 font-semibold">Provider</th>
                      <th className="px-3 py-2 font-semibold">Tier</th>
                      <th className="px-3 py-2 font-semibold">Streaming</th>
                      <th className="px-3 py-2 font-semibold">Copy</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 bg-white text-gray-700">
                    {liveModels.slice(0, 18).map((m) => {
                      const gwId = `${m.provider}/${m.id}`;
                      const copyKey = `model-${gwId}`;
                      return (
                        <tr key={gwId}>
                          <td className="px-3 py-2 font-mono text-gray-900">{gwId}</td>
                          <td className="px-3 py-2 whitespace-nowrap capitalize">{m.provider}</td>
                          <td className="px-3 py-2 whitespace-nowrap capitalize">{m.tier}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {m.streamingSupported ? 'SSE Yes' : 'Non-stream'}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleCopy(copyKey, gwId)}
                              className="inline-flex items-center gap-1 rounded border border-gray-200 px-2 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                            >
                              {copiedBlock === copyKey ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              <span>{copiedBlock === copyKey ? 'Copied' : 'Copy ID'}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <p className="text-xs text-gray-500">
              Routing guarantees: Qualified IDs (<code className="font-mono">provider/model</code>) always target that
              provider directly. Unqualified IDs resolve against matching configured live catalogs and never silently
              fail over across providers.
            </p>
          </section>

          {/* Section 5: Scopes & Error Codes */}
          <section id="scopes-errors" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-gray-700" />
              <h2 className="text-lg font-semibold text-gray-900">5. Token Scopes &amp; OpenAI Error Reference</h2>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 text-xs">
                <p className="font-mono font-semibold text-gray-900">read:inference</p>
                <p className="mt-1 text-gray-600">
                  Authorizes <code className="font-mono">POST /api/v1/chat/completions</code> and{' '}
                  <code className="font-mono">GET /api/v1/models</code>.
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 text-xs">
                <p className="font-mono font-semibold text-gray-900">read:models</p>
                <p className="mt-1 text-gray-600">
                  Authorizes <code className="font-mono">GET /api/v1/models</code> discovery only (returns{' '}
                  <code className="font-mono">403 insufficient_scope</code> on inference completions).
                </p>
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-gray-200 bg-gray-50 text-gray-600">
                  <tr>
                    <th className="px-3 py-2 font-semibold">HTTP</th>
                    <th className="px-3 py-2 font-semibold">error.type</th>
                    <th className="px-3 py-2 font-semibold">error.code</th>
                    <th className="px-3 py-2 font-semibold">Meaning</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white text-gray-700">
                  {ERROR_REFERENCE.map((row) => (
                    <tr key={`${row.status}-${row.code}`}>
                      <td className="px-3 py-2 font-mono font-semibold text-gray-900 tabular-nums whitespace-nowrap">
                        {row.status}
                      </td>
                      <td className="px-3 py-2 font-mono whitespace-nowrap">{row.type}</td>
                      <td className="px-3 py-2 font-mono text-gray-900 whitespace-nowrap">{row.code}</td>
                      <td className="px-3 py-2 leading-relaxed">{row.cause}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Section 6: Rate Limits & Free vs Credits Tiers */}
          <section id="limits-billing" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex items-center gap-2">
              <Layers className="h-5 w-5 text-gray-700" />
              <h2 className="text-lg font-semibold text-gray-900">
                6. Rate Limits, Free Tiers &amp; Provider Credits
              </h2>
            </div>

            <p className="text-sm leading-relaxed text-gray-600">
              Requests on <code className="font-mono text-gray-900">/api/v1/*</code> are rate-limited per{' '}
              <code className="font-mono text-gray-900">hm_live_...</code> token ID and include{' '}
              <code className="font-mono text-gray-900">X-RateLimit-Limit</code> and{' '}
              <code className="font-mono text-gray-900">X-RateLimit-Remaining</code> response headers.
            </p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-xs">
                <p className="font-semibold text-gray-900">Free &amp; Rate-Limited Backends</p>
                <p className="mt-1 leading-relaxed text-gray-600">
                  Groq developer tiers and OpenRouter <code className="font-mono">:free</code> routes allow zero-credit
                  experimentation subject to upstream requests-per-minute and tokens-per-minute quotas.
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-xs">
                <p className="font-semibold text-gray-900">Provider Credits &amp; Paid Routes</p>
                <p className="mt-1 leading-relaxed text-gray-600">
                  Paid OpenRouter routes and Hugging Face Inference Providers consume credits on the configured provider
                  account. Exhausted balances return <code className="font-mono">402 credits_exhausted</code> cleanly.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => onNavigate('/chat')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 whitespace-nowrap"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>Open Interactive AI Chat</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/api-explorer')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 whitespace-nowrap"
              >
                <Terminal className="h-3.5 w-3.5" />
                <span>Open API Explorer</span>
              </button>
            </div>
          </section>

          {/* Section 7: AI Runtimes Guide */}
          <section id="runtimes-guide" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex items-center gap-2">
              <Cpu className="h-5 w-5 text-gray-700" />
              <h2 className="text-lg font-semibold text-gray-900">7. Choosing an AI Execution Runtime</h2>
            </div>

            <p className="text-sm leading-relaxed text-gray-600">
              HuggingMind separates inference execution into clear, non-overlapping tiers so you never
              mistake simulated previews for live model outputs.
            </p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-xs">
                <p className="font-semibold text-gray-900">Browser AI Runtime (WebGPU / WASM)</p>
                <p className="mt-1 leading-relaxed text-gray-600">
                  Runs quantized ONNX models inside a dedicated Web Worker in your browser via Transformers.js.
                  Zero data leaves your device after weight download; ideal for compact models (&le; 1.5B).
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-xs">
                <p className="font-semibold text-gray-900">Local Ollama Runtime</p>
                <p className="mt-1 leading-relaxed text-gray-600">
                  Connects directly from your browser to <code className="font-mono">http://localhost:11434</code>{' '}
                  (<code className="font-mono">/api/tags</code> &amp; <code className="font-mono">/api/chat</code>).
                  Runs larger GGUF models on your own GPU/CPU with zero cloud traffic.
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-xs">
                <p className="font-semibold text-gray-900">Universal Inference Gateway (/api/v1)</p>
                <p className="mt-1 leading-relaxed text-gray-600">
                  Server-side routing authenticated by <code className="font-mono">hm_live_...</code> keys
                  targeting configured Groq, OpenRouter, or Hugging Face Inference backends.
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-xs">
                <p className="font-semibold text-gray-900">Preview Simulator (UI Sandbox)</p>
                <p className="mt-1 leading-relaxed text-gray-600">
                  Clearly labeled deterministic UI testing mode available in AI Chat when no live backend is
                  selected. Excluded from <code className="font-mono">/api/v1/*</code> gateway APIs.
                </p>
              </div>
            </div>
          </section>

          {/* Section 8: Local Ollama Setup */}
          <section id="ollama-guide" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex items-center gap-2">
              <Terminal className="h-5 w-5 text-gray-700" />
              <h2 className="text-lg font-semibold text-gray-900">8. Local Ollama Integration &amp; CORS Setup</h2>
            </div>

            <p className="text-sm leading-relaxed text-gray-600">
              Because HuggingMind talks to your local Ollama daemon straight from your browser, Ollama must allow
              requests from <code className="font-mono text-gray-900">{origin}</code> via{' '}
              <code className="font-mono text-gray-900">OLLAMA_ORIGINS</code>. Configure your startup command below:
            </p>

            {(() => {
              const guidance = getOllamaSetupGuidance(origin);
              const rows = [
                { id: 'ollama-linux', label: 'Linux / WSL', cmd: guidance.linuxCommand },
                { id: 'ollama-mac', label: 'macOS', cmd: guidance.macCommand },
                { id: 'ollama-win', label: 'Windows (PowerShell)', cmd: guidance.windowsPowershellCommand },
              ];
              return (
                <div className="space-y-3">
                  {rows.map((item) => (
                    <div key={item.id} className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-gray-900">{item.label}</span>
                        <button
                          type="button"
                          onClick={() => handleCopy(item.id, item.cmd)}
                          className="inline-flex items-center gap-1 rounded border border-gray-200 bg-white px-2 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-100"
                        >
                          {copiedBlock === item.id ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-600" />
                              <span className="text-emerald-700">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="overflow-x-auto font-mono text-xs text-gray-800">
                        <code>{item.cmd}</code>
                      </pre>
                    </div>
                  ))}
                </div>
              );
            })()}
          </section>

          {/* Section 9: Browser Model Compatibility */}
          <section id="browser-compatibility" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex items-center gap-2">
              <Cpu className="h-5 w-5 text-gray-700" />
              <h2 className="text-lg font-semibold text-gray-900">9. Browser ONNX Compatibility Rules</h2>
            </div>

            <p className="text-sm leading-relaxed text-gray-600">
              In-browser execution requires quantized <code className="font-mono text-gray-900">.onnx</code> weights
              plus <code className="font-mono text-gray-900">config.json</code> and{' '}
              <code className="font-mono text-gray-900">tokenizer.json</code>. PyTorch{' '}
              <code className="font-mono">.safetensors</code> or <code className="font-mono">.gguf</code> weights
              without an ONNX export cannot run directly in the browser worker (use Local Ollama or a server API
              instead).
            </p>

            <div className="overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-gray-200 bg-gray-50 text-gray-600">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Verified Browser Model</th>
                    <th className="px-3 py-2 font-semibold">Params</th>
                    <th className="px-3 py-2 font-semibold">Backends</th>
                    <th className="px-3 py-2 font-semibold">Recommended RAM</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white text-gray-700">
                  {VERIFIED_BROWSER_MODELS.map((spec) => (
                    <tr key={spec.id}>
                      <td className="px-3 py-2 font-mono text-gray-900">{spec.id}</td>
                      <td className="px-3 py-2 whitespace-nowrap tabular-nums">{spec.parameterCountLabel}</td>
                      <td className="px-3 py-2 font-mono whitespace-nowrap">
                        {spec.supportedBackends.join(', ')}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                        {spec.minRecommendedMemoryGb}+ GiB
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Section 10: Repository Uploads & Downloads */}
          <section id="storage-uploads" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex items-center gap-2">
              <HardDrive className="h-5 w-5 text-gray-700" />
              <h2 className="text-lg font-semibold text-gray-900">
                10. Repository Uploads, Versioning &amp; Checksum Downloads
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-4">
                <p className="font-semibold text-gray-900">Upload Storage &amp; Size Caps</p>
                <p className="mt-1 leading-relaxed text-gray-600">
                  Standard deployments store repository files in Supabase Storage capped at{' '}
                  <strong className="text-gray-900">50 MiB per file</strong>. When optional Cloudflare R2
                  credentials are configured on the server, files exceeding 50 MiB route automatically via
                  presigned PUT URLs (<code className="font-mono">/api/storage/r2/presign-upload</code>).
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-4">
                <p className="font-semibold text-gray-900">Smart Download &amp; SHA-256</p>
                <p className="mt-1 leading-relaxed text-gray-600">
                  Browser downloads support pause/resume (when origin returns HTTP 206 Partial Content),
                  configurable concurrency (1–4 in Account Settings), and automatic SHA-256 checksum
                  verification before saving files to disk.
                </p>
              </div>
            </div>
          </section>

          {/* Section 11: Dataset Formats */}
          <section id="dataset-formats" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex items-center gap-2">
              <Database className="h-5 w-5 text-gray-700" />
              <h2 className="text-lg font-semibold text-gray-900">11. Dataset Formats &amp; Interactive Previews</h2>
            </div>

            <p className="text-sm leading-relaxed text-gray-600">
              Dataset repositories include a client-side Dataset Preview inspector supporting tabular &amp; text
              inspection directly from repository files:
            </p>
            <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-gray-600">
              <li>
                <strong className="text-gray-900">CSV &amp; TSV</strong>: Automatic delimiter detection, column
                type inference, client-side filtering, and row pagination.
              </li>
              <li>
                <strong className="text-gray-900">JSON &amp; JSONL</strong>: Line-by-line record flattening into
                searchable preview tables with safe truncation for large files.
              </li>
              <li>
                <strong className="text-gray-900">Apache Parquet</strong>: Binary footer/magic-byte verification
                and schema/metadata inspection without claiming full server-side SQL execution.
              </li>
            </ul>
          </section>

          {/* Section 12: Spaces Runtime */}
          <section id="spaces-runtime" className="scroll-mt-24 space-y-4 rounded-xl border border-gray-200 bg-white p-6">
            <div className="flex items-center gap-2">
              <LayoutGrid className="h-5 w-5 text-gray-700" />
              <h2 className="text-lg font-semibold text-gray-900">12. Spaces Runtime &amp; Sandboxing</h2>
            </div>

            <p className="text-sm leading-relaxed text-gray-600">
              Space repositories support interactive browser sandboxes isolated inside restricted{' '}
              <code className="font-mono text-gray-900">&lt;iframe sandbox&gt;</code> environments:
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5">
                <p className="font-semibold text-gray-900">Static HTML / JS</p>
                <p className="mt-1 text-gray-600">
                  Bundles <code className="font-mono">index.html</code> and assets with strict CSP &amp; relative path
                  resolution inside a sandboxed frame.
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5">
                <p className="font-semibold text-gray-900">Gradio Lite / Pyodide</p>
                <p className="mt-1 text-gray-600">
                  Runs Python WebAssembly UIs directly inside the user’s browser without requiring remote GPU pods.
                </p>
              </div>
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5">
                <p className="font-semibold text-gray-900">Docker / External Apps</p>
                <p className="mt-1 text-gray-600">
                  Dockerfile-based Spaces display repository configuration &amp; deployment docs cleanly without fake
                  server-side container execution claims.
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
};

