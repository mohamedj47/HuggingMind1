import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Cloud,
  Cpu,
  Download,
  HardDrive,
  Laptop,
  Loader2,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  type BrowserDeviceCapabilities,
  type BrowserRuntimeSnapshot,
  type PersistedBrowserAISettings,
  validateBrowserModelSource,
} from '../../services/browserAiRuntime.ts';
import {
  type OllamaConnectionResult,
  getOllamaSetupGuidance,
  validateOllamaBaseUrl,
} from '../../services/ollamaRuntime.ts';
import type {
  ModelCapabilityMetadata,
  RuntimeModeId,
} from '../../types/ai.ts';
import type { ConversationProvider } from '../../utils/chatStorage.ts';
import {
  formatContextWindow,
  formatCooldownRemaining,
  formatModalities,
  formatModelPricing,
  formatProviderLabel,
  type ProviderGroupViewModel,
} from '../../utils/chatUiHelpers.ts';
import {
  VERIFIED_BROWSER_MODELS,
  type BrowserExecutionBackend,
} from '../../utils/modelCompatibility.ts';

interface UnifiedRuntimeSelectorProps {
  activeProvider: ConversationProvider;
  activeModel: string;
  activeQualifiedId?: string;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSelectModel: (model: ModelCapabilityMetadata) => void;
  // Browser Runtime
  browserCaps: BrowserDeviceCapabilities | null;
  browserSnapshot: BrowserRuntimeSnapshot;
  browserSettings: PersistedBrowserAISettings;
  onChangeBrowserBackend: (backend: 'auto' | BrowserExecutionBackend) => void;
  onLoadBrowserModel: (modelId: string) => void;
  onUnloadBrowserModel: () => void;
  // Local Ollama Runtime
  ollamaUrl: string;
  onChangeOllamaUrl: (url: string) => void;
  ollamaConnection: OllamaConnectionResult | null;
  ollamaChecking: boolean;
  onRefreshOllama: (overrideUrl?: string) => void;
  // Cloud / Server APIs
  providerGroups: ProviderGroupViewModel[];
  catalogLoading: boolean;
  onReloadServerCatalog: () => void;
}

function getDefaultRuntimeMode(provider: ConversationProvider): RuntimeModeId {
  if (provider === 'browser-local') return 'browser';
  if (provider === 'ollama') return 'ollama';
  if (provider === 'groq' || provider === 'openrouter') return 'external-api';
  return 'huggingmind-api';
}

export const UnifiedRuntimeSelector: React.FC<UnifiedRuntimeSelectorProps> = ({
  activeProvider,
  activeModel,
  activeQualifiedId,
  searchQuery,
  onSearchChange,
  onSelectModel,
  browserCaps,
  browserSnapshot,
  browserSettings,
  onChangeBrowserBackend,
  onLoadBrowserModel,
  onUnloadBrowserModel,
  ollamaUrl,
  onChangeOllamaUrl,
  ollamaConnection,
  ollamaChecking,
  onRefreshOllama,
  providerGroups,
  catalogLoading,
  onReloadServerCatalog,
}) => {
  const [selectedMode, setSelectedMode] = useState<RuntimeModeId>(() =>
    getDefaultRuntimeMode(activeProvider)
  );
  const [customBrowserRepoId, setCustomBrowserRepoId] = useState('');
  const [customBrowserError, setCustomBrowserError] = useState<string | null>(null);

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const browserModels = useMemo(() => {
    const all: ModelCapabilityMetadata[] = VERIFIED_BROWSER_MODELS.map((spec) => ({
      id: spec.id,
      qualifiedId: spec.qualifiedId,
      provider: 'browser-local',
      source: 'transformers.js',
      displayName: spec.displayName,
      ownedBy: spec.ownedBy,
      chatCapable: true,
      streamingSupported: true,
      inputModalities: ['text'],
      outputModalities: ['text'],
      contextWindow: spec.contextLength,
      taskLabel: `${spec.parameterCountLabel} · ${spec.quantizationLabel} · ~${Math.round(
        spec.estimatedDownloadBytes / (1024 * 1024)
      )} MiB`,
      tier: 'local',
      pricing: { tier: 'local' },
      isLive: true,
      tags: [spec.format, spec.architecture, ...spec.supportedBackends],
    }));
    if (!normalizedSearch) return all;
    return all.filter(
      (m) =>
        m.id.toLowerCase().includes(normalizedSearch) ||
        m.displayName.toLowerCase().includes(normalizedSearch) ||
        m.taskLabel.toLowerCase().includes(normalizedSearch)
    );
  }, [normalizedSearch]);

  const filteredOllamaModels = useMemo(() => {
    const all = ollamaConnection?.models || [];
    if (!normalizedSearch) return all;
    return all.filter(
      (m) =>
        m.id.toLowerCase().includes(normalizedSearch) ||
        m.taskLabel.toLowerCase().includes(normalizedSearch)
    );
  }, [ollamaConnection?.models, normalizedSearch]);

  const hfAndPreviewGroups = useMemo(
    () => providerGroups.filter((g) => g.id === 'huggingface' || g.id === 'preview'),
    [providerGroups]
  );

  const externalApiGroups = useMemo(
    () => providerGroups.filter((g) => g.id === 'groq' || g.id === 'openrouter'),
    [providerGroups]
  );

  const hfLiveAvailable = Boolean(
    hfLiveStatus(hfAndPreviewGroups)
  );
  const externalLiveAvailable = externalApiGroups.some((g) => g.configured && g.available);

  const ollamaUrlValidation = validateOllamaBaseUrl(ollamaUrl);
  const ollamaGuidance = useMemo(() => getOllamaSetupGuidance(), []);

  const handleLoadCustomBrowserRepo = (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateBrowserModelSource(customBrowserRepoId);
    if (!check.valid) {
      setCustomBrowserError(check.reason || 'Invalid Hugging Face ONNX repository ID.');
      return;
    }
    setCustomBrowserError(null);
    const meta: ModelCapabilityMetadata = {
      id: check.cleanedModelId,
      qualifiedId: `browser-local::${check.cleanedModelId}`,
      provider: 'browser-local',
      source: 'transformers.js',
      displayName: check.cleanedModelId.split('/').pop() || check.cleanedModelId,
      ownedBy: check.cleanedModelId.split('/')[0] || 'huggingface',
      chatCapable: true,
      streamingSupported: true,
      inputModalities: ['text'],
      outputModalities: ['text'],
      taskLabel: 'Custom ONNX Repo',
      tier: 'local',
      pricing: { tier: 'local' },
      isLive: true,
    };
    onSelectModel(meta);
    onLoadBrowserModel(check.cleanedModelId);
  };

  return (
    <div className="flex max-h-[75vh] w-[min(94vw,660px)] flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl">
      {/* 4-Mode Runtime Switcher Strip */}
      <div className="grid grid-cols-2 border-b border-gray-200 bg-gray-50 sm:grid-cols-4">
        <button
          type="button"
          onClick={() => setSelectedMode('browser')}
          className={`flex flex-col items-start gap-0.5 border-b-2 px-3 py-2.5 text-left transition-colors ${
            selectedMode === 'browser'
              ? 'border-indigo-600 bg-white text-gray-900'
              : 'border-transparent text-gray-600 hover:bg-gray-100 hover:text-gray-900'
          }`}
        >
          <span className="flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
            <Cpu className="h-3.5 w-3.5 text-indigo-600" />
            <span>Browser Runtime</span>
          </span>
          <span className="text-[10px] text-gray-500">
            {browserCaps?.webgpuSupported
              ? 'WebGPU Ready'
              : browserCaps?.wasmSupported
                ? 'WASM Fallback'
                : 'Checking...'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedMode('ollama')}
          className={`flex flex-col items-start gap-0.5 border-b-2 px-3 py-2.5 text-left transition-colors ${
            selectedMode === 'ollama'
              ? 'border-indigo-600 bg-white text-gray-900'
              : 'border-transparent text-gray-600 hover:bg-gray-100 hover:text-gray-900'
          }`}
        >
          <span className="flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
            <Laptop className="h-3.5 w-3.5 text-emerald-700" />
            <span>Local Ollama</span>
          </span>
          <span
            className={`text-[10px] ${
              ollamaConnection?.connected ? 'font-medium text-emerald-700' : 'text-gray-500'
            }`}
          >
            {ollamaChecking
              ? 'Probing...'
              : ollamaConnection?.connected
                ? `${ollamaConnection.models.length} local models`
                : 'Not connected'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedMode('huggingmind-api')}
          className={`flex flex-col items-start gap-0.5 border-b-2 px-3 py-2.5 text-left transition-colors ${
            selectedMode === 'huggingmind-api'
              ? 'border-indigo-600 bg-white text-gray-900'
              : 'border-transparent text-gray-600 hover:bg-gray-100 hover:text-gray-900'
          }`}
        >
          <span className="flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
            <Server className="h-3.5 w-3.5 text-amber-600" />
            <span>HuggingMind API</span>
          </span>
          <span className="text-[10px] text-gray-500">
            {hfLiveAvailable ? 'HF Ready + Preview' : 'Preview Only'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSelectedMode('external-api')}
          className={`flex flex-col items-start gap-0.5 border-b-2 px-3 py-2.5 text-left transition-colors ${
            selectedMode === 'external-api'
              ? 'border-indigo-600 bg-white text-gray-900'
              : 'border-transparent text-gray-600 hover:bg-gray-100 hover:text-gray-900'
          }`}
        >
          <span className="flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
            <Cloud className="h-3.5 w-3.5 text-sky-700" />
            <span>External APIs</span>
          </span>
          <span className="text-[10px] text-gray-500">
            {externalLiveAvailable ? 'Groq / OpenRouter' : 'No key configured'}
          </span>
        </button>
      </div>

      {/* Search Bar */}
      <div className="border-b border-gray-200 bg-white px-3 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter models inside selected runtime..."
            className="h-8 w-full rounded-lg border border-gray-200 bg-gray-50 pl-8 pr-3 text-xs text-gray-900 placeholder:text-gray-400 focus:border-gray-400 focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        {selectedMode === 'browser' && (
          <div className="divide-y divide-gray-200">
            {/* Execution Requirements & Hardware Diagnostics */}
            <div className="bg-gray-50/70 px-3.5 py-3 text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-gray-900">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
                  <span>100% In-Browser Execution · Zero API Key · Zero Cost</span>
                </div>
                <select
                  aria-label="Browser execution backend"
                  value={browserSettings.preferredBackend}
                  onChange={(e) =>
                    onChangeBrowserBackend(e.target.value as 'auto' | BrowserExecutionBackend)
                  }
                  className="h-7 rounded border border-gray-300 bg-white px-2 text-[11px] font-medium text-gray-800"
                >
                  <option value="auto">Backend: Auto</option>
                  <option value="webgpu" disabled={!browserCaps?.webgpuSupported}>
                    WebGPU GPU {!browserCaps?.webgpuSupported ? '(Unavailable)' : ''}
                  </option>
                  <option value="wasm" disabled={!browserCaps?.wasmSupported}>
                    CPU WASM Fallback
                  </option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-gray-600 tabular-nums">
                <span>
                  WebGPU:{' '}
                  <strong className={browserCaps?.webgpuSupported ? 'text-emerald-700' : 'text-amber-700'}>
                    {browserCaps?.webgpuSupported
                      ? `Supported${browserCaps.shaderF16Supported ? ' (fp16)' : ''}`
                      : 'Unavailable'}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  WASM: <strong>{browserCaps?.wasmSupported ? 'Supported' : 'No'}</strong>
                </span>
                {browserCaps?.deviceMemoryHintGb !== null && browserCaps?.deviceMemoryHintGb !== undefined && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Memory hint: ~{browserCaps.deviceMemoryHintGb} GiB</span>
                  </>
                )}
                {browserCaps?.maxStorageBufferBindingSizeMb && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>GPU buffer limit: {browserCaps.maxStorageBufferBindingSizeMb} MiB</span>
                  </>
                )}
                {browserCaps?.adapterDescription && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="truncate max-w-[200px]">{browserCaps.adapterDescription}</span>
                  </>
                )}
              </div>

              {browserCaps?.weakDeviceWarning && (
                <div className="flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                  <span>{browserCaps.weakDeviceWarning}</span>
                </div>
              )}

              {/* Active Worker Load / Progress Status */}
              {browserSnapshot.status !== 'idle' && (
                <div className="rounded-lg border border-gray-200 bg-white p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-gray-900 truncate">
                      {browserSnapshot.status === 'loading' && (
                        <>Loading {browserSnapshot.selectedModelId} ({browserSnapshot.activeBackend})...</>
                      )}
                      {browserSnapshot.status === 'ready' && (
                        <span className="text-emerald-700">
                          Ready in memory: {browserSnapshot.loadedModelId} ({browserSnapshot.activeBackend},{' '}
                          {browserSnapshot.dtype})
                        </span>
                      )}
                      {browserSnapshot.status === 'generating' && (
                        <span className="text-indigo-700">
                          Generating tokens locally on {browserSnapshot.activeBackend}...
                        </span>
                      )}
                      {browserSnapshot.status === 'error' && (
                        <span className="text-red-700">
                          Error: {browserSnapshot.error || 'Runtime error'}
                        </span>
                      )}
                    </span>

                    {browserSnapshot.loadedModelId && (
                      <button
                        type="button"
                        onClick={onUnloadBrowserModel}
                        className="inline-flex items-center gap-1 rounded border border-gray-300 px-2 py-0.5 text-[10px] font-medium text-gray-700 hover:bg-gray-100 whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Unload</span>
                      </button>
                    )}
                  </div>

                  {browserSnapshot.status === 'loading' && browserSnapshot.progress && (
                    <div>
                      <div className="flex items-center justify-between text-[10px] text-gray-500 tabular-nums">
                        <span className="truncate">
                          {browserSnapshot.progress.file || browserSnapshot.progress.statusText}
                        </span>
                        <span>
                          {browserSnapshot.progress.progressPercent !== null
                            ? `${browserSnapshot.progress.progressPercent}%`
                            : '...'}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-gray-200">
                        <div
                          className="h-full bg-indigo-600 transition-all duration-150"
                          style={{
                            width: `${Math.max(4, browserSnapshot.progress.progressPercent ?? 10)}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Verified Browser Models List */}
            <div className="divide-y divide-gray-100">
              {browserModels.map((modelOption) => {
                const spec = VERIFIED_BROWSER_MODELS.find((s) => s.id === modelOption.id)!;
                const isSelected =
                  activeQualifiedId === modelOption.qualifiedId ||
                  (activeProvider === 'browser-local' && activeModel === modelOption.id);
                const isLoaded = browserSnapshot.loadedModelId === modelOption.id;
                const isLoadingThis =
                  browserSnapshot.status === 'loading' &&
                  browserSnapshot.selectedModelId === modelOption.id;
                const requiresWebGpuOnly =
                  spec.supportedBackends.length === 1 && spec.supportedBackends[0] === 'webgpu';
                const disabledForHardware = requiresWebGpuOnly && !browserCaps?.webgpuSupported;

                return (
                  <div
                    key={modelOption.qualifiedId}
                    className={`flex items-center justify-between gap-3 px-3.5 py-2.5 ${
                      isSelected ? 'bg-indigo-50/60' : 'hover:bg-gray-50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectModel(modelOption)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-gray-900">
                          {modelOption.displayName}
                        </span>
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-600" />}
                        {isLoaded && (
                          <span className="text-[10px] font-semibold text-emerald-700">
                            · Loaded
                          </span>
                        )}
                      </div>
                      <div className="truncate font-mono text-[11px] text-gray-500">
                        {modelOption.id}
                      </div>
                      <div className="mt-0.5 text-[11px] text-gray-600 tabular-nums">
                        {spec.quantizationLabel} · ~{Math.round(spec.estimatedDownloadBytes / (1024 * 1024))} MiB download ·{' '}
                        {spec.minRecommendedMemoryGb} GiB RAM hint · {spec.supportedBackends.join(' / ').toUpperCase()}
                      </div>
                      <div className="mt-0.5 text-[10px] text-gray-500">{spec.notes}</div>
                    </button>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isLoadingThis || disabledForHardware || browserSnapshot.status === 'generating'}
                        onClick={() => {
                          onSelectModel(modelOption);
                          onLoadBrowserModel(modelOption.id);
                        }}
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-gray-300 bg-white px-2.5 text-[11px] font-semibold text-gray-800 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                      >
                        {isLoadingThis ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                        <span>{isLoaded ? 'Reload' : isLoadingThis ? 'Loading' : 'Download & Load'}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Load Custom Verified ONNX Repo */}
            <form onSubmit={handleLoadCustomBrowserRepo} className="bg-gray-50/50 px-3.5 py-2.5 space-y-1.5">
              <label htmlFor="custom-onnx-id" className="block text-[11px] font-medium text-gray-700">
                Load another Hugging Face ONNX repository (<code className="font-mono">owner/model</code>)
              </label>
              <div className="flex gap-2">
                <input
                  id="custom-onnx-id"
                  type="text"
                  value={customBrowserRepoId}
                  onChange={(e) => {
                    setCustomBrowserRepoId(e.target.value);
                    setCustomBrowserError(null);
                  }}
                  placeholder="e.g. onnx-community/Qwen2.5-0.5B-Instruct"
                  className="h-8 flex-1 rounded-md border border-gray-300 bg-white px-2.5 font-mono text-xs text-gray-900 placeholder:text-gray-400 focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="h-8 rounded-md bg-gray-900 px-3 text-xs font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
                >
                  Load ONNX
                </button>
              </div>
              {customBrowserError && (
                <p className="text-[11px] text-red-700">{customBrowserError}</p>
              )}
            </form>
          </div>
        )}

        {selectedMode === 'ollama' && (
          <div className="divide-y divide-gray-200">
            <div className="bg-gray-50/70 px-3.5 py-3 text-xs space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-semibold text-gray-900">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
                  <span>Direct Localhost Inference · Zero Cloud Upload · No API Key</span>
                </span>
                <span
                  className={`text-[11px] font-semibold ${
                    ollamaConnection?.connected ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {ollamaChecking
                    ? 'Testing...'
                    : ollamaConnection?.connected
                      ? 'Connected'
                      : 'Disconnected'}
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                <input
                  type="url"
                  aria-label="Local Ollama base URL"
                  value={ollamaUrl}
                  onChange={(e) => onChangeOllamaUrl(e.target.value)}
                  placeholder="http://localhost:11434"
                  className="h-8 flex-1 rounded-md border border-gray-300 bg-white px-2.5 font-mono text-xs text-gray-900 focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={ollamaChecking || !ollamaUrlValidation.valid}
                  onClick={() => onRefreshOllama()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-gray-900 px-3 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${ollamaChecking ? 'animate-spin' : ''}`} />
                  <span>Test &amp; Refresh Models</span>
                </button>
              </div>

              {!ollamaUrlValidation.valid && (
                <p className="text-[11px] text-red-700">{ollamaUrlValidation.reason}</p>
              )}

              {ollamaConnection && !ollamaConnection.connected && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-950 space-y-1.5">
                  <p className="font-semibold flex items-center gap-1.5">
                    <AlertCircle className="h-3.5 w-3.5 text-amber-700 shrink-0" />
                    <span>{ollamaConnection.error || 'Could not reach local Ollama daemon.'}</span>
                  </p>
                  <p className="text-amber-900">
                    To allow this browser origin ({ollamaGuidance.corsOrigin}) to talk directly to your local Ollama instance, restart Ollama with <code className="font-mono">OLLAMA_ORIGINS</code>:
                  </p>
                  <div className="space-y-1 rounded border border-amber-200 bg-white p-2 font-mono text-[10px] text-gray-800">
                    <div>macOS: {ollamaGuidance.macCommand}</div>
                    <div>Linux: {ollamaGuidance.linuxCommand}</div>
                    <div>PowerShell: {ollamaGuidance.windowsPowershellCommand}</div>
                  </div>
                </div>
              )}
            </div>

            {ollamaConnection?.connected && filteredOllamaModels.length === 0 ? (
              <div className="p-4 text-center text-xs text-gray-600 space-y-2">
                <Terminal className="mx-auto h-5 w-5 text-gray-400" />
                <p className="font-medium text-gray-900">
                  Connected to Ollama, but no local models matched.
                </p>
                <p>
                  Pull a starter model locally in your terminal:{' '}
                  <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-gray-900">
                    ollama pull llama3.2:1b
                  </code>
                </p>
              </div>
            ) : (
              <div className="divide-y divide-gray-100">
                {filteredOllamaModels.map((modelOption) => {
                  const isSelected =
                    activeQualifiedId === modelOption.qualifiedId ||
                    (activeProvider === 'ollama' && activeModel === modelOption.id);
                  return (
                    <button
                      key={modelOption.qualifiedId}
                      type="button"
                      onClick={() => onSelectModel(modelOption)}
                      className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors ${
                        isSelected ? 'bg-emerald-50/70' : 'hover:bg-gray-50'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <HardDrive className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                          <span className="truncate font-mono text-xs font-semibold text-gray-900">
                            {modelOption.id}
                          </span>
                          {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-700" />}
                        </div>
                        <div className="mt-0.5 text-[11px] text-gray-600 tabular-nums">
                          {modelOption.taskLabel} · Free (Runs on Your Machine)
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {(selectedMode === 'huggingmind-api' || selectedMode === 'external-api') && (
          <div className="divide-y divide-gray-200">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-gray-50/70 px-3.5 py-2 text-[11px] text-gray-600">
              <span>
                {selectedMode === 'huggingmind-api'
                  ? 'Processed via HuggingMind Server Gateway (HF_API_TOKEN) or Simulated Preview.'
                  : 'Processed via external inference APIs (GROQ_API_KEY / OPENROUTER_API_KEY).'}
              </span>
              <button
                type="button"
                disabled={catalogLoading}
                onClick={onReloadServerCatalog}
                className="inline-flex items-center gap-1 font-medium text-indigo-700 hover:underline disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${catalogLoading ? 'animate-spin' : ''}`} />
                <span>Refresh API Models</span>
              </button>
            </div>

            {(selectedMode === 'huggingmind-api' ? hfAndPreviewGroups : externalApiGroups).map(
              (group) => {
                const cooldownLabel = formatCooldownRemaining(group.cooldownUntil);
                const groupStatusText = !group.isLive
                  ? 'Simulated (Not Live AI)'
                  : !group.configured
                    ? 'Server API key not set'
                    : group.coolingDown
                      ? `Cooldown${cooldownLabel ? ` (${cooldownLabel})` : ''}`
                      : group.available
                        ? 'API Connected'
                        : 'Unavailable';

                return (
                  <div key={group.id} className="bg-white">
                    <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 bg-gray-50 px-3.5 py-2 text-[11px]">
                      <div className="flex items-center gap-2 font-semibold text-gray-900">
                        <span>{group.label}</span>
                        <span className="font-normal text-gray-400" aria-hidden="true">
                          ·
                        </span>
                        <span
                          className={
                            !group.isLive
                              ? 'font-medium text-amber-700'
                              : !group.configured
                                ? 'font-normal text-gray-500'
                                : group.coolingDown
                                  ? 'font-medium text-amber-700'
                                  : group.available
                                    ? 'font-medium text-emerald-700'
                                    : 'font-medium text-red-700'
                          }
                        >
                          {groupStatusText}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-gray-500 tabular-nums">
                        <span>{group.modelsCount} models</span>
                        {group.lastErrorCode && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-red-700">
                              err: {group.lastErrorCode}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    {!group.configured ? (
                      <div className="px-3.5 py-2.5 text-xs text-gray-500">
                        Server environment key is not configured for {group.label}. Switch to Browser Runtime or Local Ollama to run models without server API keys.
                      </div>
                    ) : group.models.length === 0 ? (
                      <div className="px-3.5 py-2.5 text-xs text-gray-500">
                        {searchQuery.trim()
                          ? 'No matching models in this provider.'
                          : 'No compatible chat models discovered for this provider.'}
                      </div>
                    ) : (
                      <div className="divide-y divide-gray-100">
                        {group.models.map((modelOption) => {
                          const isSelected =
                            activeQualifiedId === modelOption.qualifiedId ||
                            (activeProvider === modelOption.provider &&
                              activeModel === modelOption.id);
                          const ctx = formatContextWindow(modelOption.contextWindow);
                          const mods = formatModalities(
                            modelOption.inputModalities,
                            modelOption.outputModalities
                          );
                          const price = formatModelPricing(modelOption);

                          return (
                            <button
                              key={modelOption.qualifiedId}
                              type="button"
                              onClick={() => onSelectModel(modelOption)}
                              className={`flex w-full items-start justify-between gap-3 px-3.5 py-2 text-left transition-colors ${
                                isSelected ? 'bg-amber-50/70' : 'hover:bg-gray-50'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-xs font-semibold text-gray-900">
                                    {modelOption.displayName}
                                  </span>
                                  {isSelected && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                                  )}
                                </div>
                                <div className="truncate font-mono text-[11px] text-gray-500">
                                  {modelOption.id}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-gray-600 tabular-nums">
                                  <span>{formatProviderLabel(modelOption.provider)}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>{modelOption.taskLabel}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>{price}</span>
                                  {ctx && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>{ctx}</span>
                                    </>
                                  )}
                                  {mods && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>{mods}</span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              }
            )}
          </div>
        )}
      </div>
    </div>
  );
};

function hfLiveStatus(groups: ProviderGroupViewModel[]): boolean {
  return groups.some((g) => g.id === 'huggingface' && g.configured && g.available);
}
