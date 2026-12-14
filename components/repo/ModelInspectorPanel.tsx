import React, { useEffect, useMemo, useState } from 'react';
import {
  Box,
  Check,
  Copy,
  Cpu,
  Download,
  HardDrive,
  Laptop,
  MessageSquare,
  Monitor,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import {
  detectBrowserDeviceCapabilities,
  type BrowserDeviceCapabilities,
} from '../../services/browserAiRuntime';
import { downloadManager } from '../../services/downloadManager';
import {
  discoverOllamaModels,
  loadPersistedOllamaSettings,
} from '../../services/ollamaRuntime';
import {
  createRepositoryFileDownloadUrl,
  fetchRepositoryFileText,
} from '../../services/repositoryService';
import {
  fetchStorageCapabilities,
  getFreeFirstStorageCapabilities,
  type StorageProviderCapabilities,
} from '../../services/storageAdapter';
import type { AIModelsResponse, ModelCapabilityMetadata } from '../../types/ai';
import type {
  RepositoryFileRow,
  RepositoryRow,
  RepositoryVersionRow,
} from '../../types/database';
import {
  evaluateModelCompatibility,
  type CompatibilityStatus,
} from '../../utils/modelCompatibility';
import { formatRepoFileSize } from './RepositoryFileBrowser';

interface ModelInspectorPanelProps {
  repository: RepositoryRow;
  ownerUsername: string;
  activeVersion: RepositoryVersionRow | null;
  files: RepositoryFileRow[];
  onNavigate: (path: string) => void;
}

interface ParsedConfigSummary {
  modelType?: string;
  architectures?: string[];
  vocabSize?: number;
  hiddenSize?: number;
  numLayers?: number;
  numHeads?: number;
  maxPositionEmbeddings?: number;
  torchDtype?: string;
}

const WEIGHT_EXT_REGEX = /\.(safetensors|gguf|bin|pt|pth|ckpt|onnx|onnx_data|h5|tflite|msgpack)$/i;

function formatStatusText(status: CompatibilityStatus): {
  label: string;
  className: string;
} {
  if (status === 'compatible') {
    return { label: 'Compatible', className: 'font-semibold text-emerald-700' };
  }
  if (status === 'incompatible') {
    return { label: 'Incompatible', className: 'font-semibold text-gray-500' };
  }
  return { label: 'Unknown / Unverified', className: 'font-semibold text-amber-700' };
}

export const ModelInspectorPanel: React.FC<ModelInspectorPanelProps> = ({
  repository,
  ownerUsername,
  activeVersion,
  files,
  onNavigate,
}) => {
  const [configSummary, setConfigSummary] = useState<ParsedConfigSummary | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [gatewayMatches, setGatewayMatches] = useState<ModelCapabilityMetadata[]>([]);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [browserCaps, setBrowserCaps] = useState<BrowserDeviceCapabilities | null>(null);
  const [storageCaps, setStorageCaps] = useState<StorageProviderCapabilities>(() =>
    getFreeFirstStorageCapabilities()
  );
  const [downloadingWeights, setDownloadingWeights] = useState(false);
  const [showLocalSnippet, setShowLocalSnippet] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const configFile = useMemo(
    () => files.find((f) => f.file_path.toLowerCase() === 'config.json') ?? null,
    [files]
  );

  const tokenizerFile = useMemo(
    () =>
      files.find(
        (f) =>
          f.file_path.toLowerCase() === 'tokenizer.json' ||
          f.file_path.toLowerCase() === 'tokenizer_config.json'
      ) ?? null,
    [files]
  );

  const weightFiles = useMemo(
    () => files.filter((f) => WEIGHT_EXT_REGEX.test(f.file_path)),
    [files]
  );

  const weightTotalBytes = useMemo(
    () => weightFiles.reduce((acc, f) => acc + Number(f.size_bytes || 0), 0),
    [weightFiles]
  );

  useEffect(() => {
    let active = true;
    void fetchStorageCapabilities().then((caps) => {
      if (active) setStorageCaps(caps);
    });
    void detectBrowserDeviceCapabilities().then((caps) => {
      if (active) setBrowserCaps(caps);
    });
    const ollamaUrl = loadPersistedOllamaSettings().baseUrl;
    void discoverOllamaModels(ollamaUrl)
      .then((res) => {
        if (active && res.connected) {
          setOllamaModels(res.models.map((m) => m.id));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!configFile) {
      setConfigSummary(null);
      setConfigError(null);
      return;
    }
    void fetchRepositoryFileText({
      repositoryId: repository.id,
      fileId: configFile.id,
      maxBytes: 256 * 1024,
    })
      .then((res) => {
        if (!active) return;
        const parsed = JSON.parse(res.text) as Record<string, unknown>;
        setConfigSummary({
          modelType: typeof parsed.model_type === 'string' ? parsed.model_type : undefined,
          architectures: Array.isArray(parsed.architectures)
            ? parsed.architectures.filter((x): x is string => typeof x === 'string')
            : undefined,
          vocabSize: typeof parsed.vocab_size === 'number' ? parsed.vocab_size : undefined,
          hiddenSize: typeof parsed.hidden_size === 'number' ? parsed.hidden_size : undefined,
          numLayers:
            typeof parsed.num_hidden_layers === 'number' ? parsed.num_hidden_layers : undefined,
          numHeads:
            typeof parsed.num_attention_heads === 'number' ? parsed.num_attention_heads : undefined,
          maxPositionEmbeddings:
            typeof parsed.max_position_embeddings === 'number'
              ? parsed.max_position_embeddings
              : undefined,
          torchDtype: typeof parsed.torch_dtype === 'string' ? parsed.torch_dtype : undefined,
        });
        setConfigError(null);
      })
      .catch(() => {
        if (!active) return;
        setConfigSummary(null);
        setConfigError('config.json is present but could not be parsed as JSON.');
      });
    return () => {
      active = false;
    };
  }, [repository.id, configFile]);

  useEffect(() => {
    let active = true;
    const repoKey = `${ownerUsername}/${repository.slug}`.toLowerCase();
    fetch('/api/ai/models')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: AIModelsResponse | null) => {
        if (!active || !data?.models) return;
        const matches = data.models.filter(
          (m) =>
            m.isLive &&
            (m.id.toLowerCase() === repoKey || m.id.toLowerCase() === repository.slug.toLowerCase())
        );
        setGatewayMatches(matches);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [ownerUsername, repository.slug]);

  const repoFullId = `${ownerUsername}/${repository.slug}`;

  const compatibility = useMemo(
    () =>
      evaluateModelCompatibility({
        modelId: repoFullId,
        task: repository.task,
        library: repository.library,
        tags: repository.tags || [],
        files: files.map((f) => ({ path: f.file_path, sizeBytes: f.size_bytes })),
        configSummary,
        gatewayMatches,
        ollamaAvailableModels: ollamaModels,
      }),
    [repoFullId, repository.task, repository.library, repository.tags, files, configSummary, gatewayMatches, ollamaModels]
  );

  const primaryGateway = gatewayMatches[0] || null;

  const handleQueueWeightsDownload = async () => {
    const targets = weightFiles.length > 0 ? weightFiles : files;
    if (targets.length === 0 || downloadingWeights) return;
    setDownloadingWeights(true);
    try {
      for (const row of targets) {
        const dl = await createRepositoryFileDownloadUrl({
          repositoryId: repository.id,
          fileId: row.id,
          expiresInSeconds: 300,
        });
        downloadManager.enqueue({
          fileName: dl.fileName,
          url: dl.signedUrl,
          expectedBytes: row.size_bytes,
          sha256Expected: row.sha256,
          sourceLabel: repoFullId,
        });
      }
    } finally {
      setDownloadingWeights(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1600);
    } catch {
      // Clipboard API unavailable
    }
  };

  const estimatedRamHint =
    weightTotalBytes > 0
      ? `${formatRepoFileSize(Math.ceil(weightTotalBytes * 1.25))} est. RAM/VRAM (${formatRepoFileSize(weightTotalBytes)} weights)`
      : 'Upload model weights to inspect artifact footprint';

  const formatsDisplay =
    compatibility.formats.filter((f) => f !== 'unknown').join(', ').toUpperCase() ||
    (weightFiles.length > 0 ? 'Binary Weights' : 'Unverified');

  const browserStatusDisplay = formatStatusText(compatibility.browser.status);
  const ollamaStatusDisplay = formatStatusText(compatibility.ollama.status);
  const apiStatusDisplay = formatStatusText(compatibility.apiProviders.status);

  const localRunnerSnippet = compatibility.ollama.suggestedCommand
    ? compatibility.ollama.suggestedCommand
    : `from transformers import AutoTokenizer, AutoModelForCausalLM\n\n# Load downloaded local directory (${repoFullId})\ntokenizer = AutoTokenizer.from_pretrained("./${repository.slug}")\nmodel = AutoModelForCausalLM.from_pretrained("./${repository.slug}")`;

  return (
    <section className="space-y-5 rounded-2xl border border-gray-200 bg-white p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
        <div className="flex items-center gap-2">
          <Box className="h-4 w-4 text-indigo-600" aria-hidden="true" />
          <h2 className="text-base font-semibold text-gray-900">
            Model Runtime, Compatibility &amp; Weights
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {compatibility.browser.status === 'compatible' && (
            <button
              type="button"
              onClick={() =>
                onNavigate(`/chat?model=${encodeURIComponent(`browser-local::${repoFullId}`)}`)
              }
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 whitespace-nowrap"
            >
              <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Run in Browser</span>
            </button>
          )}

          {compatibility.ollama.installedMatch && (
            <button
              type="button"
              onClick={() =>
                onNavigate(
                  `/chat?model=${encodeURIComponent(`ollama::${compatibility.ollama.installedMatch}`)}`
                )
              }
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap"
            >
              <Laptop className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Run with Ollama</span>
            </button>
          )}

          {primaryGateway && (
            <button
              type="button"
              onClick={() =>
                onNavigate(`/chat?model=${encodeURIComponent(primaryGateway.qualifiedId)}`)
              }
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
            >
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Use via API</span>
            </button>
          )}

          {files.length > 0 && (
            <button
              type="button"
              disabled={downloadingWeights}
              onClick={handleQueueWeightsDownload}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {downloadingWeights
                  ? 'Queueing...'
                  : weightFiles.length > 0
                    ? `Download Weights (${weightFiles.length})`
                    : `Download All (${files.length})`}
              </span>
            </button>
          )}

          {files.length > 0 && (
            <button
              type="button"
              onClick={() => setShowLocalSnippet((prev) => !prev)}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
            >
              <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{showLocalSnippet ? 'Hide Local Run' : 'Local Run Steps'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Quick Fact Grid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-500 uppercase">
            <HardDrive className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
            <span>Formats &amp; Footprint</span>
          </div>
          <div className="mt-1 text-sm font-semibold text-gray-900 tabular-nums">
            {weightFiles.length > 0
              ? `${formatsDisplay} · ${formatRepoFileSize(weightTotalBytes)}`
              : formatsDisplay}
          </div>
          <p className="mt-0.5 text-[11px] text-gray-500">
            {compatibility.quantization
              ? `Quantization: ${compatibility.quantization}`
              : tokenizerFile
                ? `Tokenizer: ${tokenizerFile.file_path}`
                : 'No tokenizer.json uploaded'}
          </p>
        </div>

        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-500 uppercase">
            <Cpu className="h-3.5 w-3.5 text-gray-600" aria-hidden="true" />
            <span>Architecture &amp; Memory</span>
          </div>
          <div className="mt-1 text-sm font-semibold text-gray-900">
            {compatibility.architecture || repository.library || 'Unverified Architecture'}
            {compatibility.contextLength
              ? ` · ${compatibility.contextLength.toLocaleString()} ctx`
              : ''}
          </div>
          <p className="mt-0.5 text-[11px] text-gray-500 tabular-nums">{estimatedRamHint}</p>
        </div>

        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-500 uppercase">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
            <span>Execution Readiness</span>
          </div>
          <div className="mt-1 text-sm font-semibold text-gray-900">
            {primaryGateway
              ? `API Ready (${primaryGateway.provider})`
              : compatibility.browser.status === 'compatible'
                ? 'Ready for Browser Runtime'
                : compatibility.ollama.status === 'compatible'
                  ? 'Ready for Local Ollama'
                  : 'Artifacts Storage Only'}
          </div>
          <p className="mt-0.5 text-[11px] text-gray-500">
            {primaryGateway
              ? 'Available in Chat & /api/v1/chat/completions.'
              : 'Runs on your device or external runtime — no server-side GPU execution.'}
          </p>
        </div>
      </div>

      {/* Honest Runtime Compatibility Matrix */}
      <div className="rounded-xl border border-gray-200 divide-y divide-gray-100">
        <div className="flex items-center justify-between bg-gray-50/70 px-4 py-2.5 text-[11px] font-semibold tracking-wider text-gray-600 uppercase">
          <span>Runtime Compatibility Matrix</span>
          {browserCaps && (
            <span className="font-normal normal-case text-gray-500">
              This browser: {browserCaps.webgpuSupported ? 'WebGPU' : 'No WebGPU'} ·{' '}
              {browserCaps.wasmSupported ? 'WASM ready' : 'No WASM'}
            </span>
          )}
        </div>

        <div className="flex flex-col justify-between gap-2 px-4 py-3 text-xs sm:flex-row sm:items-center">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-gray-900">Browser AI Runtime (Transformers.js)</span>
              <span aria-hidden="true" className="text-gray-300">·</span>
              <span className={browserStatusDisplay.className}>{browserStatusDisplay.label}</span>
              {compatibility.browser.status === 'compatible' && (
                <span className="text-[11px] text-gray-500">
                  (WebGPU: {compatibility.browser.webgpuCompatible} · WASM: {compatibility.browser.wasmCompatible})
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-gray-600">{compatibility.browser.reason}</p>
          </div>
          {compatibility.browser.status === 'compatible' && (
            <button
              type="button"
              onClick={() =>
                onNavigate(`/chat?model=${encodeURIComponent(`browser-local::${repoFullId}`)}`)
              }
              className="shrink-0 rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 whitespace-nowrap"
            >
              Launch in Browser
            </button>
          )}
        </div>

        <div className="flex flex-col justify-between gap-2 px-4 py-3 text-xs sm:flex-row sm:items-center">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-gray-900">Local Ollama</span>
              <span aria-hidden="true" className="text-gray-300">·</span>
              <span className={ollamaStatusDisplay.className}>{ollamaStatusDisplay.label}</span>
            </div>
            <p className="mt-0.5 text-[11px] text-gray-600">{compatibility.ollama.reason}</p>
          </div>
          {compatibility.ollama.installedMatch ? (
            <button
              type="button"
              onClick={() =>
                onNavigate(
                  `/chat?model=${encodeURIComponent(`ollama::${compatibility.ollama.installedMatch}`)}`
                )
              }
              className="shrink-0 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 whitespace-nowrap"
            >
              Open in Chat
            </button>
          ) : compatibility.ollama.suggestedCommand ? (
            <button
              type="button"
              onClick={() =>
                handleCopy('ollama-cmd', compatibility.ollama.suggestedCommand || '')
              }
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
            >
              {copiedKey === 'ollama-cmd' ? (
                <>
                  <Check className="h-3 w-3 text-emerald-600" />
                  <span>Copied Command</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>Copy Ollama Command</span>
                </>
              )}
            </button>
          ) : null}
        </div>

        <div className="flex flex-col justify-between gap-2 px-4 py-3 text-xs sm:flex-row sm:items-center">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-gray-900">External / Gateway Inference API</span>
              <span aria-hidden="true" className="text-gray-300">·</span>
              <span className={apiStatusDisplay.className}>{apiStatusDisplay.label}</span>
            </div>
            <p className="mt-0.5 text-[11px] text-gray-600">{compatibility.apiProviders.reason}</p>
          </div>
          {primaryGateway && (
            <button
              type="button"
              onClick={() => onNavigate('/api-explorer')}
              className="shrink-0 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
            >
              Open API Explorer
            </button>
          )}
        </div>
      </div>

      {/* Expandable Local Run Snippet */}
      {showLocalSnippet && (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-4 text-gray-100 space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold text-gray-300">Local Execution Snippet</span>
            <button
              type="button"
              onClick={() => handleCopy('local-snippet', localRunnerSnippet)}
              className="inline-flex items-center gap-1 text-gray-300 hover:text-white"
            >
              {copiedKey === 'local-snippet' ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
          <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed text-gray-200">
            <code>{localRunnerSnippet}</code>
          </pre>
        </div>
      )}

      {/* Config.json parsed architecture */}
      {configSummary && (
        <div className="rounded-xl border border-gray-200 p-4">
          <h3 className="mb-2.5 text-xs font-semibold tracking-wider text-gray-600 uppercase">
            Detected Architecture (from config.json · {activeVersion?.version_tag || 'latest'})
          </h3>
          <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-gray-500">Model Type</dt>
              <dd className="mt-0.5 font-mono font-semibold text-gray-900">
                {configSummary.modelType || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-gray-500">Architecture</dt>
              <dd className="mt-0.5 truncate font-mono font-semibold text-gray-900">
                {configSummary.architectures?.[0] || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-gray-500">Hidden Size / Layers</dt>
              <dd className="mt-0.5 font-mono font-semibold text-gray-900 tabular-nums">
                {configSummary.hiddenSize ?? '—'} / {configSummary.numLayers ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-gray-500">Vocab / Context</dt>
              <dd className="mt-0.5 font-mono font-semibold text-gray-900 tabular-nums">
                {configSummary.vocabSize?.toLocaleString() ?? '—'} /{' '}
                {configSummary.maxPositionEmbeddings?.toLocaleString() ?? '—'}
              </dd>
            </div>
          </dl>
        </div>
      )}

      {configError && <p className="text-xs text-amber-700">{configError}</p>}

      <p className="text-[11px] text-gray-500">{storageCaps.summary}</p>
    </section>
  );
};
