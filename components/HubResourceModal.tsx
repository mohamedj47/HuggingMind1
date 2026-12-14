import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BookOpen,
  Box,
  Check,
  Code2,
  Copy,
  Database,
  Download,
  FileCode2,
  FileText,
  HardDrive,
  Laptop,
  LayoutGrid,
  MessageSquare,
  Monitor,
  Play,
  RotateCcw,
  Search,
  Terminal,
  X,
} from 'lucide-react';
import { downloadManager } from '../services/downloadManager';
import {
  discoverOllamaModels,
  loadPersistedOllamaSettings,
} from '../services/ollamaRuntime';
import type { AIModelsResponse, ModelCapabilityMetadata } from '../types/ai';
import {
  formatBytes,
  type HubResourceType,
  type RepoFileEntry,
  type RepoFilesResponse,
} from '../types/hub';
import { evaluateModelCompatibility } from '../utils/modelCompatibility';

export interface HubResourceTarget {
  type: HubResourceType;
  id: string;
  name?: string;
  url?: string;
  task?: string;
  library?: string;
  sdk?: string;
  chatCompatible?: boolean;
  provider?: string;
  availabilityStatus?: 'live' | 'catalog-only' | 'credits-required' | 'unavailable';
  tier?: string;
  pricingNote?: string;
  initialTab?: 'files' | 'api';
}

interface HubResourceModalProps {
  target: HubResourceTarget | null;
  onClose: () => void;
  onOpenChatWithModel?: (modelId: string) => void;
  onNavigate?: (path: string) => void;
}

const WEIGHT_FILE_REGEX = /\.(safetensors|gguf|bin|pt|pth|ckpt|onnx|h5|msgpack|tflite)$/i;
const DATASET_FILE_REGEX = /\.(parquet|jsonl|json|csv|tsv|arrow|tar|zip|gz|zst|xlsx|sqlite|db)$/i;
const SPACE_ENTRY_REGEX =
  /(^|\/)(app\.py|main\.py|server\.py|index\.html|Dockerfile|requirements\.txt|package\.json)|\.(py|ts|tsx|js|yaml|yml)$/i;

function isPrimaryFile(type: HubResourceType, file: RepoFileEntry): boolean {
  if (type === 'datasets') return DATASET_FILE_REGEX.test(file.path);
  if (type === 'spaces') return SPACE_ENTRY_REGEX.test(file.path);
  return WEIGHT_FILE_REGEX.test(file.path);
}

function getCategoryLabel(type: HubResourceType): string {
  if (type === 'datasets') return 'Data Files';
  if (type === 'spaces') return 'App & Code';
  return 'Weights';
}

function getDefaultHubUrl(type: HubResourceType, id: string): string {
  const encoded = id
    .split('/')
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join('/');
  if (type === 'datasets') return `https://huggingface.co/datasets/${encoded}`;
  if (type === 'spaces') return `https://huggingface.co/spaces/${encoded}`;
  return `https://huggingface.co/${encoded}`;
}

function triggerTextDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function buildShellDownloadScript(repoId: string, files: RepoFileEntry[]): string {
  const safeFolder = repoId.replace(/[^a-zA-Z0-9._/-]/g, '_').replace(/\//g, '__');
  const lines = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `# Download all files for ${repoId}`,
    `OUT_DIR="\${1:-${safeFolder}}"`,
    'mkdir -p "$OUT_DIR"',
    '',
  ];
  for (const file of files) {
    const safeRel = file.path.replace(/'/g, "'\\''");
    const safeUrl = file.downloadUrl.replace(/'/g, "'\\''");
    lines.push(`mkdir -p "$OUT_DIR/$(dirname '${safeRel}')"`);
    lines.push(`curl -fL -C - '${safeUrl}' -o "$OUT_DIR/${safeRel}"`);
  }
  lines.push('');
  lines.push('echo "Completed download into $OUT_DIR"');
  return lines.join('\n');
}

export const HubResourceModal: React.FC<HubResourceModalProps> = ({
  target,
  onClose,
  onOpenChatWithModel,
  onNavigate,
}) => {
  const supportsHubFiles = Boolean(
    target &&
      (!target.provider ||
        target.provider === 'huggingface' ||
        (target.provider === 'browser-local' && target.id.includes('/')))
  );

  const [activeTab, setActiveTab] = useState<'files' | 'api'>(target?.initialTab ?? 'files');
  const [filesData, setFilesData] = useState<RepoFilesResponse | null>(null);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [fileCategoryFilter, setFileCategoryFilter] = useState<'all' | 'primary' | 'configs'>('all');
  const [fileSearchQuery, setFileSearchQuery] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [gatewayMatches, setGatewayMatches] = useState<ModelCapabilityMetadata[]>([]);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);

  const [apiLang, setApiLang] = useState<'endpoints' | 'curl' | 'python' | 'js'>('endpoints');
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<{
    status: number;
    url: string;
    body: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const fetchFiles = useCallback(async (item: HubResourceTarget) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setFilesData(null);
    setFilesError(null);
    setFilesLoading(true);

    try {
      const response = await fetch(
        `/api/hf/repo-files?type=${encodeURIComponent(item.type)}&id=${encodeURIComponent(item.id)}`,
        { signal: controller.signal }
      );
      const data = (await response.json().catch(() => null)) as RepoFilesResponse | null;
      if (controller.signal.aborted) return;

      if (data) {
        setFilesData(data);
      }
      if (!response.ok || !data?.available) {
        setFilesError(
          data?.error || 'Unable to list downloadable files for this repository from Hugging Face Hub.'
        );
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setFilesError(
        err instanceof Error ? err.message : 'Unable to connect to repository file endpoint.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setFilesLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!target) {
      abortRef.current?.abort();
      return;
    }

    const initial =
      !supportsHubFiles ? 'api' : target.initialTab === 'api' ? 'api' : 'files';
    setActiveTab(initial);
    setFileCategoryFilter('all');
    setFileSearchQuery('');
    setCopiedKey(null);
    setTestResult(null);

    if (supportsHubFiles) {
      void fetchFiles(target);
    } else {
      setFilesData(null);
      setFilesError(null);
      setFilesLoading(false);
    }

    return () => {
      abortRef.current?.abort();
    };
  }, [target, supportsHubFiles, fetchFiles]);

  useEffect(() => {
    let active = true;
    if (!target || target.type !== 'models') {
      setGatewayMatches([]);
      setOllamaModels([]);
      return;
    }

    fetch('/api/ai/models')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: AIModelsResponse | null) => {
        if (!active || !data?.models) return;
        const lower = target.id.toLowerCase();
        setGatewayMatches(
          data.models.filter((m) => m.isLive && m.id.toLowerCase() === lower)
        );
      })
      .catch(() => {});

    void discoverOllamaModels(loadPersistedOllamaSettings().baseUrl)
      .then((res) => {
        if (active && res.connected) {
          setOllamaModels(res.models.map((m) => m.id));
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  const handleCopy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    } catch {
      // Clipboard API denied
    }
  }, []);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-huggingmind-host';

  const apiSnippets = useMemo(() => {
    if (!target) {
      return { endpoints: '', curl: '', python: '', js: '', testUrl: '' };
    }

    const encodedId = encodeURIComponent(target.id);
    const repoFilesUrl = `${origin}/api/hf/repo-files?type=${target.type}&id=${encodedId}`;
    const searchUrl = `${origin}/api/hf/search?type=${target.type}&q=${encodedId}`;
    const gatewayBaseUrl = `${origin}/api/v1`;
    const gatewayChatUrl = `${gatewayBaseUrl}/chat/completions`;
    const activeProvider = target.provider || 'huggingface';
    const gatewayModelId =
      target.provider && target.provider !== 'preview'
        ? `${target.provider}/${target.id}`
        : target.id;
    const isExternalLiveProvider =
      Boolean(target.provider) && target.provider !== 'huggingface';

    if (isExternalLiveProvider) {
      if (target.chatCompatible === false) {
        return {
          testUrl: `/api/ai/models`,
          endpoints: [
            `# Model "${target.id}" on ${activeProvider}`,
            `# Task: ${target.task || 'non-chat'} (Not compatible with /api/v1/chat/completions)`,
            `GET ${gatewayBaseUrl}/models  (Authorization: Bearer hm_live_YOUR_API_KEY)`,
          ].join('\n'),
          curl: `# Chat completions are not supported for "${target.task || 'non-chat'}" models.`,
          python: `# Chat completions are not supported for "${target.task || 'non-chat'}" models.`,
          js: `// Chat completions are not supported for "${target.task || 'non-chat'}" models.`,
        };
      }

      const gatewayPayload = JSON.stringify(
        {
          model: gatewayModelId,
          messages: [{ role: 'user', content: 'Hello from HuggingMind!' }],
          temperature: 0.7,
          stream: false,
        },
        null,
        2
      );

      return {
        testUrl: `/api/ai/models`,
        endpoints: [
          `# HuggingMind Universal Inference Gateway (OpenAI-Compatible)`,
          `# Requires a HuggingMind API key (hm_live_...) with scope: read:inference`,
          `GET  ${gatewayBaseUrl}/models`,
          `POST ${gatewayChatUrl}`,
          ``,
          `# Request Payload (${gatewayModelId})`,
          gatewayPayload,
        ].join('\n'),
        curl: [
          `curl -X POST "${gatewayChatUrl}" \\`,
          `  -H "Content-Type: application/json" \\`,
          `  -H "Authorization: Bearer hm_live_YOUR_API_KEY" \\`,
          `  -d '${JSON.stringify({
            model: gatewayModelId,
            messages: [{ role: 'user', content: 'Hello from HuggingMind!' }],
            stream: false,
          })}'`,
        ].join('\n'),
        python: [
          `from openai import OpenAI`,
          ``,
          `client = OpenAI(`,
          `    base_url="${gatewayBaseUrl}",`,
          `    api_key="hm_live_YOUR_API_KEY",`,
          `)`,
          ``,
          `response = client.chat.completions.create(`,
          `    model="${gatewayModelId}",`,
          `    messages=[{"role": "user", "content": "Hello from HuggingMind!"}],`,
          `    temperature=0.7,`,
          `)`,
          `print(response.choices[0].message.content)`,
        ].join('\n'),
        js: [
          `const response = await fetch("${gatewayChatUrl}", {`,
          `  method: "POST",`,
          `  headers: {`,
          `    "Content-Type": "application/json",`,
          `    Authorization: "Bearer hm_live_YOUR_API_KEY",`,
          `  },`,
          `  body: JSON.stringify({`,
          `    model: "${gatewayModelId}",`,
          `    messages: [{ role: "user", content: "Hello from HuggingMind!" }],`,
          `    stream: false,`,
          `  }),`,
          `});`,
          `const data = await response.json();`,
          `console.log(data.choices?.[0]?.message?.content);`,
        ].join('\n'),
      };
    }

    if (target.type === 'datasets') {
      const rowsApi = `https://datasets-server.huggingface.co/rows?dataset=${encodedId}&config=default&split=train&offset=0&length=10`;
      return {
        testUrl: `/api/hf/repo-files?type=datasets&id=${encodedId}`,
        endpoints: [
          `# HuggingMind Dataset API Endpoints`,
          `GET ${repoFilesUrl}`,
          `GET ${searchUrl}`,
          ``,
          `# Hugging Face Datasets Server (Preview Rows)`,
          `GET ${rowsApi}`,
        ].join('\n'),
        curl: [
          `# 1. Fetch all downloadable file links via HuggingMind API`,
          `curl -s "${repoFilesUrl}" | jq '.files[] | {path, size, downloadUrl}'`,
          ``,
          `# 2. Preview first 10 rows from Datasets Server`,
          `curl -s "${rowsApi}"`,
        ].join('\n'),
        python: [
          `from datasets import load_dataset`,
          `from huggingface_hub import snapshot_download`,
          ``,
          `# Option A: Load directly with Hugging Face datasets`,
          `ds = load_dataset("${target.id}")`,
          ``,
          `# Option B: Download full repository files locally`,
          `local_dir = snapshot_download(repo_id="${target.id}", repo_type="dataset")`,
          `print("Downloaded to:", local_dir)`,
        ].join('\n'),
        js: [
          `const res = await fetch("${repoFilesUrl}");`,
          `const { files, totalSizeBytes } = await res.json();`,
          `console.log("Dataset files:", files.length, "Total bytes:", totalSizeBytes);`,
          ``,
          `// Download first parquet/json file`,
          `if (files[0]) {`,
          `  const fileRes = await fetch(files[0].downloadUrl);`,
          `  console.log("Downloaded:", files[0].fileName, fileRes.status);`,
          `}`,
        ].join('\n'),
      };
    }

    if (target.type === 'spaces') {
      return {
        testUrl: `/api/hf/repo-files?type=spaces&id=${encodedId}`,
        endpoints: [
          `# HuggingMind Space API Endpoints`,
          `GET ${repoFilesUrl}`,
          `GET ${searchUrl}`,
          ``,
          `# Direct Space URL`,
          `${target.url || getDefaultHubUrl('spaces', target.id)}`,
        ].join('\n'),
        curl: [
          `# Fetch Space source files & direct download URLs`,
          `curl -s "${repoFilesUrl}" | jq '.files[] | {path, downloadUrl}'`,
        ].join('\n'),
        python: [
          `from gradio_client import Client`,
          `from huggingface_hub import snapshot_download`,
          ``,
          `# Option A: Call live Space API programmatically`,
          `client = Client("${target.id}")`,
          `print(client.view_api())`,
          ``,
          `# Option B: Download full Space source code locally`,
          `local_dir = snapshot_download(repo_id="${target.id}", repo_type="space")`,
          `print("Space files saved to:", local_dir)`,
        ].join('\n'),
        js: [
          `// Inspect Space files via HuggingMind API`,
          `const res = await fetch("${repoFilesUrl}");`,
          `const { files } = await res.json();`,
          `console.log(files);`,
          ``,
          `// Connect with @gradio/client in Node/Browser`,
          `// import { Client } from "@gradio/client";`,
          `// const client = await Client.connect("${target.id}");`,
        ].join('\n'),
      };
    }

    // Models on Hugging Face Hub (non-chat vs chat-compatible)
    const modelFilesUrl = `${origin}/api/hf/model-files?modelId=${encodedId}`;
    if (target.chatCompatible === false) {
      return {
        testUrl: `/api/hf/repo-files?type=models&id=${encodedId}`,
        endpoints: [
          `# HuggingMind Model Files & Hub Metadata API`,
          `# Note: Task "${target.task || 'non-chat'}" is not a Chat Completions model`,
          `GET  ${repoFilesUrl}`,
          `GET  ${modelFilesUrl}`,
          `GET  ${searchUrl}`,
        ].join('\n'),
        curl: [
          `# List model weights & download URLs (Chat API disabled for non-chat models)`,
          `curl -s "${repoFilesUrl}" | jq '.files[] | {path, size, downloadUrl}'`,
        ].join('\n'),
        python: [
          `from huggingface_hub import snapshot_download`,
          ``,
          `# Download model weights & configs locally`,
          `local_dir = snapshot_download(repo_id="${target.id}")`,
          `print("Model downloaded to:", local_dir)`,
        ].join('\n'),
        js: [
          `// Fetch direct download URLs for model weights`,
          `const filesRes = await fetch("${repoFilesUrl}");`,
          `const { files, totalSizeBytes } = await filesRes.json();`,
          `console.log("Model files:", files.length, "Size:", totalSizeBytes);`,
        ].join('\n'),
      };
    }

    return {
      testUrl: `/api/hf/repo-files?type=models&id=${encodedId}`,
      endpoints: [
        `# HuggingMind Universal Inference Gateway (OpenAI-Compatible)`,
        `# Requires HuggingMind API key (hm_live_...) with scope: read:inference`,
        `GET  ${gatewayBaseUrl}/models`,
        `POST ${gatewayChatUrl}`,
        ``,
        `# Model Files & Hub Metadata API`,
        `GET  ${repoFilesUrl}`,
        `GET  ${modelFilesUrl}`,
      ].join('\n'),
      curl: [
        `# 1. Run Chat Completions via HuggingMind API Key`,
        `curl -X POST "${gatewayChatUrl}" \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -H "Authorization: Bearer hm_live_YOUR_API_KEY" \\`,
        `  -d '${JSON.stringify({
          model: `huggingface/${target.id}`,
          messages: [{ role: 'user', content: 'Hello from HuggingMind!' }],
          stream: false,
        })}'`,
        ``,
        `# 2. List model weights & download URLs`,
        `curl -s "${repoFilesUrl}" | jq '.files[] | {path, size, downloadUrl}'`,
      ].join('\n'),
      python: [
        `from openai import OpenAI`,
        ``,
        `# Call HuggingMind Universal Inference Gateway`,
        `client = OpenAI(`,
        `    base_url="${gatewayBaseUrl}",`,
        `    api_key="hm_live_YOUR_API_KEY",`,
        `)`,
        ``,
        `response = client.chat.completions.create(`,
        `    model="huggingface/${target.id}",`,
        `    messages=[{"role": "user", "content": "Hello from HuggingMind!"}],`,
        `)`,
        `print(response.choices[0].message.content)`,
      ].join('\n'),
      js: [
        `// Call HuggingMind OpenAI-Compatible Chat Completions`,
        `const chatRes = await fetch("${gatewayChatUrl}", {`,
        `  method: "POST",`,
        `  headers: {`,
        `    "Content-Type": "application/json",`,
        `    Authorization: "Bearer hm_live_YOUR_API_KEY",`,
        `  },`,
        `  body: JSON.stringify({`,
        `    model: "huggingface/${target.id}",`,
        `    messages: [{ role: "user", content: "Hello from HuggingMind!" }],`,
        `    stream: false,`,
        `  }),`,
        `});`,
        `console.log(await chatRes.json());`,
      ].join('\n'),
    };
  }, [target, origin]);

  const handleRunApiTest = async () => {
    if (!apiSnippets.testUrl || testLoading) return;
    setTestLoading(true);
    try {
      const res = await fetch(apiSnippets.testUrl);
      const rawText = await res.text();
      let formatted = rawText;
      try {
        formatted = JSON.stringify(JSON.parse(rawText), null, 2);
      } catch {
        // keep text
      }
      setTestResult({
        status: res.status,
        url: apiSnippets.testUrl,
        body: formatted.slice(0, 6000),
      });
    } catch (err) {
      setTestResult({
        status: 0,
        url: apiSnippets.testUrl,
        body: err instanceof Error ? err.message : 'Request failed.',
      });
    } finally {
      setTestLoading(false);
    }
  };

  const modelCompatibility = useMemo(() => {
    if (!target || target.type !== 'models') return null;
    return evaluateModelCompatibility({
      modelId: target.id,
      task: target.task,
      library: target.library,
      tags: target.provider === 'ollama' ? ['ollama'] : undefined,
      files: (filesData?.files || []).map((f) => ({ path: f.path, sizeBytes: f.size })),
      gatewayMatches,
      ollamaAvailableModels: ollamaModels,
    });
  }, [target, filesData?.files, gatewayMatches, ollamaModels]);

  if (!target) return null;

  const fallbackRepoUrl =
    filesData?.fallbackUrl ||
    (target.url ? `${target.url.replace(/\/+$/, '')}/tree/main` : `${getDefaultHubUrl(target.type, target.id)}/tree/main`);

  const TypeIcon =
    target.type === 'datasets' ? Database : target.type === 'spaces' ? LayoutGrid : Box;
  const typeTitle =
    target.type === 'datasets'
      ? 'Dataset Files & API'
      : target.type === 'spaces'
        ? 'Space Source & API'
        : 'Model Files & API';

  const cliDownloadCmd =
    target.type === 'datasets'
      ? `huggingface-cli download ${target.id} --repo-type dataset`
      : target.type === 'spaces'
        ? `huggingface-cli download ${target.id} --repo-type space`
        : `huggingface-cli download ${target.id}`;
  const gitCloneCmd = `git clone ${getDefaultHubUrl(target.type, target.id)}`;

  const allFiles = filesData?.files ?? [];
  const primaryCount = allFiles.filter((f) => isPrimaryFile(target.type, f)).length;
  const configCount = allFiles.length - primaryCount;
  const q = fileSearchQuery.trim().toLowerCase();
  const filteredFiles = allFiles.filter((file) => {
    const primary = isPrimaryFile(target.type, file);
    if (fileCategoryFilter === 'primary' && !primary) return false;
    if (fileCategoryFilter === 'configs' && primary) return false;
    if (q && !file.path.toLowerCase().includes(q)) return false;
    return true;
  });

  const activeSnippet = apiSnippets[apiLang];

  const canRunInBrowser =
    Boolean(onOpenChatWithModel) && modelCompatibility?.browser.status === 'compatible';
  const canRunInOllama =
    Boolean(onOpenChatWithModel) && Boolean(modelCompatibility?.ollama.installedMatch);
  const canUseApiChat =
    Boolean(onOpenChatWithModel) &&
    target.type === 'models' &&
    target.chatCompatible !== false &&
    (target.availabilityStatus === 'live' ||
      modelCompatibility?.apiProviders.status === 'compatible' ||
      (Boolean(target.provider) &&
        target.provider !== 'huggingface' &&
        target.provider !== 'browser-local' &&
        target.provider !== 'ollama'));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-black/45"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="hub-resource-modal-title"
        className="relative z-10 flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-gray-200 px-6 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-gray-500">
              <TypeIcon className="h-3.5 w-3.5 text-gray-600" aria-hidden="true" />
              <span>{typeTitle}</span>
              {target.provider && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-gray-700">{target.provider}</span>
                </>
              )}
              {target.task && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{target.task}</span>
                </>
              )}
              {target.availabilityStatus && (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      target.availabilityStatus === 'live'
                        ? 'font-semibold text-emerald-700'
                        : 'text-gray-600'
                    }
                  >
                    {target.availabilityStatus === 'live'
                      ? 'Live Gateway Ready'
                      : target.availabilityStatus === 'credits-required'
                        ? 'Provider Credits Required'
                        : target.availabilityStatus === 'unavailable'
                          ? 'Unavailable'
                          : 'Hub Catalog'}
                  </span>
                </>
              )}
            </div>
            <h2
              id="hub-resource-modal-title"
              className="mt-0.5 truncate font-mono text-base font-bold text-gray-900 sm:text-lg"
            >
              {target.id}
            </h2>
            <p className="mt-1 text-xs text-gray-500 tabular-nums">
              {target.pricingNote ? (
                <span>{target.pricingNote}</span>
              ) : !supportsHubFiles ? (
                'OpenAI-compatible Universal Inference Gateway & endpoint explorer'
              ) : filesLoading ? (
                'Fetching repository file tree from Hugging Face Hub...'
              ) : filesData?.available ? (
                <>
                  <span>{filesData.totalFiles} files</span>
                  <span aria-hidden="true"> · </span>
                  <span>{formatBytes(filesData.totalSizeBytes)} total</span>
                  <span aria-hidden="true"> · </span>
                  <span>Branch: {filesData.revision}</span>
                </>
              ) : (
                'Direct Hugging Face Hub files & API'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-gray-50 px-6 py-2.5">
          <div className="flex items-center gap-1 rounded-lg bg-gray-200/70 p-1">
            {supportsHubFiles && (
              <button
                type="button"
                onClick={() => setActiveTab('files')}
                className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold whitespace-nowrap transition-colors ${
                  activeTab === 'files'
                    ? 'bg-white text-gray-900 shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download &amp; Files</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveTab('api')}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold whitespace-nowrap transition-colors ${
                activeTab === 'api'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{target.type === 'models' && target.chatCompatible !== false ? 'Use via API' : 'API & Code'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canRunInBrowser && onOpenChatWithModel && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenChatWithModel(`browser-local::${target.id}`);
                }}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-white hover:bg-indigo-700"
              >
                <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Run in Browser</span>
              </button>
            )}

            {canRunInOllama &&
              modelCompatibility?.ollama.installedMatch &&
              onOpenChatWithModel && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenChatWithModel(`ollama::${modelCompatibility.ollama.installedMatch}`);
                  }}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-white hover:bg-emerald-800"
                >
                  <Laptop className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Run with Ollama</span>
                </button>
              )}

            {canUseApiChat && onOpenChatWithModel && (
              <button
                type="button"
                onClick={() => {
                  const chatTarget =
                    target.provider && target.provider !== 'huggingface'
                      ? `${target.provider}::${target.id}`
                      : gatewayMatches[0]?.qualifiedId || target.id;
                  onClose();
                  onOpenChatWithModel(chatTarget);
                }}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-white hover:bg-gray-800"
              >
                <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Try in Chat</span>
              </button>
            )}
          </div>
        </div>

        {/* Model Compatibility Strip */}
        {modelCompatibility && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-white px-6 py-2 text-[11px] text-gray-600 tabular-nums">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                <strong className="text-gray-800">Formats:</strong>{' '}
                {modelCompatibility.formats.filter((f) => f !== 'unknown').join(', ').toUpperCase() ||
                  'Unverified'}
              </span>
              {modelCompatibility.quantization && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{modelCompatibility.quantization}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-gray-800">Browser:</strong>{' '}
                <span
                  className={
                    modelCompatibility.browser.status === 'compatible'
                      ? 'font-semibold text-indigo-700'
                      : ''
                  }
                >
                  {modelCompatibility.browser.status}
                </span>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-gray-800">Ollama:</strong>{' '}
                <span
                  className={
                    modelCompatibility.ollama.status === 'compatible'
                      ? 'font-semibold text-emerald-700'
                      : ''
                  }
                >
                  {modelCompatibility.ollama.status}
                </span>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-gray-800">API:</strong>{' '}
                {modelCompatibility.apiProviders.providers.length > 0
                  ? modelCompatibility.apiProviders.providers.join(', ')
                  : 'not on gateway'}
              </span>
            </div>

            {modelCompatibility.ollama.suggestedCommand && (
              <button
                type="button"
                onClick={() =>
                  handleCopy('modal-ollama-cmd', modelCompatibility.ollama.suggestedCommand || '')
                }
                className="inline-flex items-center gap-1 rounded border border-gray-200 bg-gray-50 px-2 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-100 whitespace-nowrap"
              >
                {copiedKey === 'modal-ollama-cmd' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-600" />
                    <span>Copied Ollama cmd</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>Copy Ollama cmd</span>
                  </>
                )}
              </button>
            )}
          </div>
        )}

        {activeTab === 'files' && supportsHubFiles ? (
          <>
            {/* CLI + Bulk Download Bar */}
            <div className="border-b border-gray-200 bg-gray-50/70 px-6 py-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-700">
                  <Terminal className="h-3.5 w-3.5 text-gray-500" aria-hidden="true" />
                  <span>Full repository download (CLI &amp; Batch Export)</span>
                </span>

                {allFiles.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        downloadManager.enqueueBatch(
                          allFiles.map((f) => ({
                            fileName: f.fileName,
                            url: f.downloadUrl,
                            expectedBytes: f.size,
                            sourceLabel: target.id,
                          }))
                        );
                      }}
                      className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap text-indigo-700 hover:bg-indigo-100"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      <span>Download All ({allFiles.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const slug = target.id.replace(/\//g, '__');
                        triggerTextDownload(
                          `${slug}-urls.txt`,
                          allFiles.map((f) => f.downloadUrl).join('\n') + '\n',
                          'text/plain;charset=utf-8'
                        );
                      }}
                      className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-gray-700 hover:bg-gray-100"
                    >
                      <FileText className="h-3 w-3" aria-hidden="true" />
                      <span>URLs (.txt)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const slug = target.id.replace(/\//g, '__');
                        triggerTextDownload(
                          `download-${slug}.sh`,
                          buildShellDownloadScript(target.id, allFiles),
                          'text/x-shellscript;charset=utf-8'
                        );
                      }}
                      className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-gray-700 hover:bg-gray-100"
                    >
                      <FileCode2 className="h-3 w-3" aria-hidden="true" />
                      <span>Script (.sh)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const slug = target.id.replace(/\//g, '__');
                        triggerTextDownload(
                          `${slug}-manifest.json`,
                          JSON.stringify(filesData, null, 2),
                          'application/json;charset=utf-8'
                        );
                      }}
                      className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-gray-700 hover:bg-gray-100"
                    >
                      <Code2 className="h-3 w-3" aria-hidden="true" />
                      <span>Manifest (.json)</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {[
                  { key: 'hf-cli', command: cliDownloadCmd },
                  { key: 'git-clone', command: gitCloneCmd },
                ].map((item) => {
                  const isCopied = copiedKey === item.key;
                  return (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-white px-3 py-1.5"
                    >
                      <code className="min-w-0 truncate font-mono text-xs text-gray-800">
                        {item.command}
                      </code>
                      <button
                        type="button"
                        onClick={() => handleCopy(item.key, item.command)}
                        aria-label={`Copy ${item.command}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                      >
                        {isCopied ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                            <span className="text-emerald-700">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Category & Search */}
            <div className="flex flex-col gap-3 border-b border-gray-200 px-6 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-1 rounded-lg bg-gray-100 p-1 tabular-nums">
                {(
                  [
                    { id: 'all', label: `All (${allFiles.length})` },
                    { id: 'primary', label: `${getCategoryLabel(target.type)} (${primaryCount})` },
                    { id: 'configs', label: `Configs & Docs (${configCount})` },
                  ] as const
                ).map((tab) => {
                  const active = fileCategoryFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFileCategoryFilter(tab.id)}
                      className={`min-h-[32px] rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                        active
                          ? 'bg-white text-gray-900 shadow-xs'
                          : 'text-gray-600 hover:text-gray-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="relative sm:w-56">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-gray-400"
                />
                <input
                  type="search"
                  value={fileSearchQuery}
                  onChange={(e) => setFileSearchQuery(e.target.value)}
                  placeholder="Filter files..."
                  aria-label="Filter repository files"
                  className="h-9 w-full rounded-lg border border-gray-200 bg-gray-50 pr-3 pl-8 text-xs text-gray-900 placeholder:text-gray-400 focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            {/* File Tree */}
            <div className="min-h-[180px] max-h-[42vh] flex-1 overflow-y-auto px-6 py-2">
              {filesLoading ? (
                <div className="divide-y divide-gray-100">
                  {Array.from({ length: 5 }).map((_, idx) => (
                    <div key={idx} className="flex items-center justify-between py-3">
                      <div className="h-3.5 w-2/3 animate-pulse rounded bg-gray-200" />
                      <div className="h-7 w-24 animate-pulse rounded-md bg-gray-200" />
                    </div>
                  ))}
                </div>
              ) : filesError ? (
                <div className="my-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">Could not load repository file list</p>
                      <p className="mt-1 text-xs text-red-700">{filesError}</p>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => fetchFiles(target)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Retry</span>
                        </button>
                        <a
                          href={fallbackRepoUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800"
                        >
                          <span>Open Files on Hugging Face</span>
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </div>
                  </div>
                </div>
              ) : filteredFiles.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-10 text-center">
                  <FileText className="mb-2 h-6 w-6 text-gray-400" />
                  <p className="text-sm font-medium text-gray-900">No matching files</p>
                  <p className="mt-1 text-xs text-gray-500">
                    Try clearing the file search or switching to All files.
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-gray-100">
                  {filteredFiles.map((file) => {
                    const primary = isPrimaryFile(target.type, file);
                    return (
                      <li
                        key={file.path}
                        className="flex items-center justify-between gap-3 py-2.5"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          {primary ? (
                            <HardDrive
                              className="h-4 w-4 shrink-0 text-indigo-600"
                              aria-hidden="true"
                            />
                          ) : (
                            <FileText
                              className="h-4 w-4 shrink-0 text-gray-400"
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0">
                            <div
                              className="truncate font-mono text-xs font-medium text-gray-900"
                              title={file.path}
                            >
                              {file.path}
                            </div>
                            <div className="mt-0.5 text-xs text-gray-500 tabular-nums">
                              <span>{formatBytes(file.size)}</span>
                              {primary && (
                                <>
                                  <span aria-hidden="true"> · </span>
                                  <span className="font-medium text-indigo-700">
                                    {getCategoryLabel(target.type)}
                                  </span>
                                </>
                              )}
                              {file.isLfs && (
                                <>
                                  <span aria-hidden="true"> · </span>
                                  <span>LFS</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              downloadManager.enqueue({
                                fileName: file.fileName,
                                url: file.downloadUrl,
                                expectedBytes: file.size,
                                sourceLabel: target.id,
                              });
                            }}
                            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium whitespace-nowrap text-gray-800 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Download</span>
                          </button>
                          <a
                            href={file.downloadUrl}
                            download={file.fileName}
                            target="_blank"
                            rel="noreferrer"
                            title="Direct browser download"
                            aria-label={`Direct download ${file.fileName}`}
                            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-gray-50 hover:text-gray-900"
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </a>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        ) : (
          /* API & Code Tab */
          <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1 rounded-lg bg-gray-100 p-1">
                {(
                  [
                    { id: 'endpoints', label: 'HuggingMind API' },
                    { id: 'curl', label: 'cURL' },
                    { id: 'python', label: 'Python' },
                    { id: 'js', label: 'JavaScript' },
                  ] as const
                ).map((lang) => (
                  <button
                    key={lang.id}
                    type="button"
                    onClick={() => setApiLang(lang.id)}
                    className={`min-h-[32px] rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                      apiLang === lang.id
                        ? 'bg-white text-gray-900 shadow-xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    {lang.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy(`api-${apiLang}`, activeSnippet)}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium whitespace-nowrap text-gray-700 hover:bg-gray-50"
                >
                  {copiedKey === `api-${apiLang}` ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      <span className="text-emerald-700">Copied snippet</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy snippet</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleRunApiTest}
                  disabled={testLoading}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-white hover:bg-indigo-700 disabled:opacity-60"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{testLoading ? 'Testing...' : 'Test Live Endpoint'}</span>
                </button>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900 text-gray-100">
              <pre className="max-h-[34vh] overflow-auto p-4 font-mono text-xs leading-relaxed">
                <code>{activeSnippet}</code>
              </pre>
            </div>

            {testResult && (
              <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 font-mono">
                    <span
                      className={`font-semibold tabular-nums ${
                        testResult.status >= 200 && testResult.status < 300
                          ? 'text-emerald-700'
                          : 'text-red-700'
                      }`}
                    >
                      HTTP {testResult.status || 'ERR'}
                    </span>
                    <span className="text-gray-400" aria-hidden="true">·</span>
                    <span className="truncate text-gray-700">GET {testResult.url}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('test-json', testResult.body)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-gray-600 hover:text-gray-900"
                  >
                    {copiedKey === 'test-json' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                        <span>Copied JSON</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy JSON</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="max-h-44 overflow-auto rounded-lg border border-gray-200 bg-white p-3 font-mono text-[11px] text-gray-800">
                  {testResult.body}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 bg-gray-50 px-6 py-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            {supportsHubFiles ? (
              <a
                href={fallbackRepoUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-gray-600 hover:text-gray-900"
              >
                <span>Open source tree on Hugging Face</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            ) : (
              <span className="text-gray-500">
                Powered by HuggingMind Universal Inference Gateway
              </span>
            )}
            <span aria-hidden="true" className="text-gray-300">
              ·
            </span>
            <a
              href="/docs"
              onClick={(e) => {
                if (onNavigate) {
                  e.preventDefault();
                  onClose();
                  onNavigate('/docs');
                }
              }}
              className="inline-flex items-center gap-1 font-medium text-indigo-700 hover:underline"
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              <span>API Docs</span>
            </a>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-100"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
