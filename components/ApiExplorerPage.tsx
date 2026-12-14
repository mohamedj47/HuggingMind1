import React, { useMemo, useState } from 'react';
import {
  Box,
  Check,
  Code2,
  Copy,
  Database,
  Download,
  FileJson,
  LayoutGrid,
  Play,
  Terminal,
} from 'lucide-react';
import type { HubResourceType } from '../types/hub';
import { loadAndMigrateConversations } from '../utils/chatStorage';
import { HubResourceModal, type HubResourceTarget } from './HubResourceModal';

interface ApiExplorerPageProps {
  onNavigate: (path: string) => void;
}

interface EndpointSpec {
  id: string;
  method: 'GET' | 'POST';
  path: string;
  title: string;
  description: string;
  defaultQuery?: string;
  defaultBody?: string;
}

const API_ENDPOINTS: EndpointSpec[] = [
  {
    id: 'ai-status',
    method: 'GET',
    path: '/api/ai/status',
    title: 'AI Providers Status',
    description: 'Inspect configured live providers, cooldowns, and active availability.',
  },
  {
    id: 'ai-models',
    method: 'GET',
    path: '/api/ai/models',
    title: 'Unified AI Models Catalog',
    description: 'Discover live chat-capable models across Hugging Face, Groq, OpenRouter, and Preview.',
  },
  {
    id: 'ai-chat',
    method: 'POST',
    path: '/api/ai/chat',
    title: 'Unified AI Chat Inference',
    description: 'Send a chat completion request to any configured provider (or Preview mode).',
    defaultBody: JSON.stringify(
      {
        provider: 'preview',
        model: 'preview/local-simulator',
        messages: [{ role: 'user', content: 'Summarize how HuggingMind API works.' }],
        stream: false,
        preview: true,
      },
      null,
      2
    ),
  },
  {
    id: 'hf-repo-files',
    method: 'GET',
    path: '/api/hf/repo-files',
    title: 'Repository Files & Direct Downloads',
    description: 'Fetch file tree, sizes, LFS metadata, and direct CDN download URLs for any model, dataset, or space.',
    defaultQuery: 'type=models&id=black-forest-labs/FLUX.1-schnell',
  },
  {
    id: 'hf-model-files',
    method: 'GET',
    path: '/api/hf/model-files',
    title: 'Model Files Tree',
    description: 'Fetch downloadable model weights, configs, and tokenizers by modelId.',
    defaultQuery: 'modelId=Qwen/Qwen2.5-72B-Instruct',
  },
  {
    id: 'hf-search',
    method: 'GET',
    path: '/api/hf/search',
    title: 'Hub Catalog Search',
    description: 'Search Hugging Face Hub models, datasets, or spaces with sorting and filters.',
    defaultQuery: 'type=datasets&sort=trendingScore&limit=10',
  },
  {
    id: 'hf-chat-models',
    method: 'GET',
    path: '/api/hf/chat-models',
    title: 'Hugging Face Chat Models',
    description: 'List Hugging Face Hub inference-compatible chat models.',
  },
  {
    id: 'supabase-health',
    method: 'GET',
    path: '/api/supabase/health',
    title: 'Supabase & Storage Readiness',
    description: 'Inspect backend database, auth, and storage connection configuration.',
  },
];

function downloadBlob(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const ApiExplorerPage: React.FC<ApiExplorerPageProps> = ({ onNavigate }) => {
  const [quickType, setQuickType] = useState<HubResourceType>('models');
  const [quickRepoId, setQuickRepoId] = useState('black-forest-labs/FLUX.1-schnell');
  const [modalTarget, setModalTarget] = useState<HubResourceTarget | null>(null);

  const [selectedEndpointId, setSelectedEndpointId] = useState<string>(API_ENDPOINTS[0].id);
  const [queryString, setQueryString] = useState<string>(API_ENDPOINTS[0].defaultQuery || '');
  const [requestBody, setRequestBody] = useState<string>(API_ENDPOINTS[0].defaultBody || '');
  const [snippetTab, setSnippetTab] = useState<'curl' | 'js' | 'python'>('curl');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [running, setRunning] = useState(false);
  const [responseState, setResponseState] = useState<{
    status: number;
    durationMs: number;
    url: string;
    body: string;
  } | null>(null);

  const selectedEndpoint = useMemo(
    () => API_ENDPOINTS.find((ep) => ep.id === selectedEndpointId) || API_ENDPOINTS[0],
    [selectedEndpointId]
  );

  const storedChatSummary = useMemo(() => {
    try {
      const state = loadAndMigrateConversations(window.localStorage, {
        provider: 'legacy-unknown',
        model: '',
      });
      const totalMessages = state.conversations.reduce((acc, c) => acc + c.messages.length, 0);
      return {
        conversations: state.conversations,
        count: state.conversations.length,
        messagesCount: totalMessages,
      };
    } catch {
      return { conversations: [], count: 0, messagesCount: 0 };
    }
  }, []);

  const handleSelectEndpoint = (ep: EndpointSpec) => {
    setSelectedEndpointId(ep.id);
    setQueryString(ep.defaultQuery || '');
    setRequestBody(ep.defaultBody || '');
    setResponseState(null);
  };

  const fullRelativeUrl = useMemo(() => {
    const trimmedQ = queryString.trim().replace(/^\?+/, '');
    return trimmedQ ? `${selectedEndpoint.path}?${trimmedQ}` : selectedEndpoint.path;
  }, [selectedEndpoint.path, queryString]);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-huggingmind-host';

  const codeSnippet = useMemo(() => {
    const absUrl = `${origin}${fullRelativeUrl}`;
    if (snippetTab === 'curl') {
      if (selectedEndpoint.method === 'POST') {
        const singleLineBody = requestBody.replace(/\s+/g, ' ').trim();
        return `curl -X POST "${absUrl}" \\\n  -H "Content-Type: application/json" \\\n  -d '${singleLineBody}'`;
      }
      return `curl -s "${absUrl}"`;
    }
    if (snippetTab === 'js') {
      if (selectedEndpoint.method === 'POST') {
        return `const res = await fetch("${absUrl}", {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify(${requestBody || '{}'}),\n});\nconsole.log(await res.json());`;
      }
      return `const res = await fetch("${absUrl}");\nconsole.log(await res.json());`;
    }
    if (selectedEndpoint.method === 'POST') {
      return `import requests\n\nres = requests.post(\n    "${absUrl}",\n    json=${requestBody || '{}'},\n    timeout=60,\n)\nprint(res.json())`;
    }
    return `import requests\n\nres = requests.get("${absUrl}", timeout=30)\nprint(res.json())`;
  }, [origin, fullRelativeUrl, snippetTab, selectedEndpoint.method, requestBody]);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    } catch {
      // Clipboard blocked
    }
  };

  const handleSendRequest = async () => {
    if (running) return;
    setRunning(true);
    const startedAt = performance.now();
    try {
      const init: RequestInit = { method: selectedEndpoint.method };
      if (selectedEndpoint.method === 'POST') {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = requestBody;
      }
      const res = await fetch(fullRelativeUrl, init);
      const raw = await res.text();
      let formatted = raw;
      try {
        formatted = JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        // leave plain text
      }
      setResponseState({
        status: res.status,
        durationMs: Math.round(performance.now() - startedAt),
        url: fullRelativeUrl,
        body: formatted,
      });
    } catch (err) {
      setResponseState({
        status: 0,
        durationMs: Math.round(performance.now() - startedAt),
        url: fullRelativeUrl,
        body: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setRunning(false);
    }
  };

  const handleOpenQuickRepo = (initialTab: 'files' | 'api') => {
    const cleanId = quickRepoId.trim();
    if (!cleanId) return;
    setModalTarget({
      type: quickType,
      id: cleanId,
      initialTab,
    });
  };

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6">
      <div className="mb-8 border-b border-gray-200 pb-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <Terminal className="h-6 w-6 text-indigo-600" aria-hidden="true" />
              <h1 className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
                API &amp; Downloads Console
              </h1>
            </div>
            <p className="mt-1 text-sm text-gray-600">
              Download any model, dataset, or space repository directly, test every HuggingMind API endpoint, and export your data.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('/models')}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
            >
              <Box className="h-3.5 w-3.5 text-indigo-600" />
              <span>Models</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/datasets')}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
            >
              <Database className="h-3.5 w-3.5 text-red-600" />
              <span>Datasets</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/spaces')}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
            >
              <LayoutGrid className="h-3.5 w-3.5 text-blue-600" />
              <span>Spaces</span>
            </button>
          </div>
        </div>
      </div>

      {/* Quick Any-Repository Downloader */}
      <section className="mb-8 rounded-2xl border border-gray-200 bg-gray-50/70 p-5 sm:p-6">
        <h2 className="text-base font-bold text-gray-900">
          Direct Repository Downloader &amp; API Inspector
        </h2>
        <p className="mt-1 text-xs text-gray-600">
          Enter any Hugging Face repository identifier (model, dataset, or space) to browse files, download weights/data, export batch scripts, or generate API code.
        </p>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex items-center gap-1 rounded-lg bg-gray-200/70 p-1">
            {(
              [
                { id: 'models', label: 'Model' },
                { id: 'datasets', label: 'Dataset' },
                { id: 'spaces', label: 'Space' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setQuickType(opt.id);
                  if (opt.id === 'models') setQuickRepoId('black-forest-labs/FLUX.1-schnell');
                  if (opt.id === 'datasets') setQuickRepoId('fka/awesome-chatgpt-prompts');
                  if (opt.id === 'spaces') setQuickRepoId('black-forest-labs/FLUX.1-schnell');
                }}
                className={`min-h-[34px] rounded-md px-3 py-1 text-xs font-semibold whitespace-nowrap transition-colors ${
                  quickType === opt.id
                    ? 'bg-white text-gray-900 shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <input
            type="text"
            value={quickRepoId}
            onChange={(e) => setQuickRepoId(e.target.value)}
            placeholder="owner/repository-name"
            aria-label="Repository identifier"
            className="h-10 flex-1 rounded-lg border border-gray-300 bg-white px-3 font-mono text-xs text-gray-900 placeholder:text-gray-400 focus:border-indigo-500 focus:outline-none"
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleOpenQuickRepo('files')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-xs font-semibold whitespace-nowrap text-white hover:bg-gray-800"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Download Files</span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenQuickRepo('api')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-4 py-2 text-xs font-semibold whitespace-nowrap text-gray-800 hover:bg-gray-100"
            >
              <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Get API Code</span>
            </button>
          </div>
        </div>
      </section>

      {/* Endpoint Explorer + Workspace Export */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <aside className="space-y-2 lg:col-span-4">
          <h2 className="mb-2 text-xs font-semibold tracking-wider text-gray-500 uppercase">
            Live HuggingMind Endpoints
          </h2>
          <div className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
            {API_ENDPOINTS.map((ep) => {
              const active = ep.id === selectedEndpoint.id;
              return (
                <button
                  key={ep.id}
                  type="button"
                  onClick={() => handleSelectEndpoint(ep)}
                  className={`flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors ${
                    active ? 'bg-indigo-50/70' : 'hover:bg-gray-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-gray-900">{ep.title}</span>
                    <span
                      className={`font-mono text-[11px] font-bold ${
                        ep.method === 'POST' ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {ep.method}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[11px] text-gray-500">{ep.path}</div>
                </button>
              );
            })}
          </div>

          <div className="mt-6 rounded-xl border border-gray-200 bg-white p-4 space-y-3">
            <div className="flex items-center gap-2">
              <FileJson className="h-4 w-4 text-gray-700" />
              <h3 className="text-sm font-semibold text-gray-900">Your Local Data Ownership</h3>
            </div>
            <p className="text-xs text-gray-600 tabular-nums">
              {storedChatSummary.count} saved AI chat conversations ({storedChatSummary.messagesCount} total messages) stored in your browser.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadBlob(
                    `huggingmind-conversations-${new Date().toISOString().slice(0, 10)}.json`,
                    JSON.stringify(storedChatSummary.conversations, null, 2),
                    'application/json;charset=utf-8'
                  )
                }
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export Chat JSON</span>
              </button>
            </div>
          </div>
        </aside>

        <section className="space-y-4 lg:col-span-8">
          <div className="rounded-xl border border-gray-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 font-mono text-xs">
                  <span
                    className={`font-bold ${
                      selectedEndpoint.method === 'POST' ? 'text-amber-700' : 'text-emerald-700'
                    }`}
                  >
                    {selectedEndpoint.method}
                  </span>
                  <span className="font-semibold text-gray-900">{selectedEndpoint.path}</span>
                </div>
                <p className="mt-1 text-xs text-gray-600">{selectedEndpoint.description}</p>
              </div>

              <button
                type="button"
                onClick={handleSendRequest}
                disabled={running}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold whitespace-nowrap text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{running ? 'Sending...' : 'Send Live Request'}</span>
              </button>
            </div>

            {selectedEndpoint.method === 'GET' && (
              <div>
                <label
                  htmlFor="api-explorer-query"
                  className="mb-1 block text-xs font-medium text-gray-700"
                >
                  Query Parameters
                </label>
                <div className="flex items-center rounded-lg border border-gray-300 bg-gray-50 px-3">
                  <span className="font-mono text-xs text-gray-500">{selectedEndpoint.path}?</span>
                  <input
                    id="api-explorer-query"
                    type="text"
                    value={queryString}
                    onChange={(e) => setQueryString(e.target.value)}
                    placeholder="Optional query parameters..."
                    className="h-9 w-full bg-transparent pl-1 font-mono text-xs text-gray-900 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {selectedEndpoint.method === 'POST' && (
              <div>
                <label
                  htmlFor="api-explorer-body"
                  className="mb-1 block text-xs font-medium text-gray-700"
                >
                  JSON Request Body
                </label>
                <textarea
                  id="api-explorer-body"
                  rows={8}
                  value={requestBody}
                  onChange={(e) => setRequestBody(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 bg-gray-50 p-3 font-mono text-xs text-gray-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
            )}

            <div className="border-t border-gray-200 pt-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 rounded-lg bg-gray-100 p-1">
                  {(
                    [
                      { id: 'curl', label: 'cURL' },
                      { id: 'js', label: 'JavaScript' },
                      { id: 'python', label: 'Python' },
                    ] as const
                  ).map((lang) => (
                    <button
                      key={lang.id}
                      type="button"
                      onClick={() => setSnippetTab(lang.id)}
                      className={`min-h-[30px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                        snippetTab === lang.id
                          ? 'bg-white text-gray-900 shadow-xs'
                          : 'text-gray-600 hover:text-gray-900'
                      }`}
                    >
                      {lang.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => handleCopy(`snippet-${snippetTab}`, codeSnippet)}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                >
                  {copiedKey === `snippet-${snippetTab}` ? (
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

              <pre className="overflow-x-auto rounded-lg border border-gray-800 bg-gray-900 p-3.5 font-mono text-xs text-gray-100">
                <code>{codeSnippet}</code>
              </pre>
            </div>

            {responseState && (
              <div className="border-t border-gray-200 pt-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 font-mono tabular-nums">
                    <span
                      className={`font-semibold ${
                        responseState.status >= 200 && responseState.status < 300
                          ? 'text-emerald-700'
                          : 'text-red-700'
                      }`}
                    >
                      HTTP {responseState.status || 'ERR'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-gray-500">{responseState.durationMs} ms</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate text-gray-700">{responseState.url}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopy('resp-body', responseState.body)}
                      className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                    >
                      {copiedKey === 'resp-body' ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span>Copy JSON</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadBlob(
                          `huggingmind-${selectedEndpoint.id}.json`,
                          responseState.body,
                          'application/json;charset=utf-8'
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Save JSON</span>
                    </button>
                  </div>
                </div>

                <pre className="max-h-96 overflow-auto rounded-lg border border-gray-200 bg-gray-50 p-3.5 font-mono text-xs text-gray-800">
                  {responseState.body}
                </pre>
              </div>
            )}
          </div>
        </section>
      </div>

      <HubResourceModal
        target={modalTarget}
        onClose={() => setModalTarget(null)}
        onOpenChatWithModel={(modelId) => {
          onNavigate(`/chat?q=${encodeURIComponent(modelId)}`);
        }}
      />
    </main>
  );
};
