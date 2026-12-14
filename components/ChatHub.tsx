import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Download,
  Eraser,
  Info,
  Menu,
  MessageSquare,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { HubResourceModal, type HubResourceTarget } from './HubResourceModal.tsx';
import type {
  AIModelsResponse,
  AIProviderId,
  AIStatusResponse,
  ExplicitFallbackTarget,
  FallbackNotice,
  ModelCapabilityMetadata,
  NormalizedAIError,
  ProviderHealthSnapshot,
  ServerAIProviderId,
  UnifiedStreamEvent,
} from '../types/ai.ts';
import {
  backupRawPayloadBeforeOverwrite,
  createConversation,
  loadAndMigrateConversations,
  saveConversations,
  type ChatMessageItem,
  type Conversation,
  type ConversationProvider,
} from '../utils/chatStorage.ts';
import {
  buildProviderGroups,
  formatContextWindow,
  formatCooldownRemaining,
  formatModalities,
  formatModelPricing,
  formatNormalizedErrorMessage,
  formatProviderLabel,
  getCompatibleFailoverCandidates,
  resolveInitialModelSelection,
  serializeFallbackTargetKey,
} from '../utils/chatUiHelpers.ts';
import {
  browserAiRuntime,
  detectBrowserDeviceCapabilities,
  loadPersistedBrowserAISettings,
  savePersistedBrowserAISettings,
  validateBrowserModelSource,
  type BrowserDeviceCapabilities,
  type BrowserRuntimeSnapshot,
  type PersistedBrowserAISettings,
} from '../services/browserAiRuntime.ts';
import {
  discoverOllamaModels,
  loadPersistedOllamaSettings,
  savePersistedOllamaSettings,
  streamOllamaChat,
  type OllamaConnectionResult,
} from '../services/ollamaRuntime.ts';
import type { BrowserExecutionBackend } from '../utils/modelCompatibility.ts';
import { UnifiedRuntimeSelector } from './chat/UnifiedRuntimeSelector.tsx';

interface ChatHubProps {
  initialModelId?: string;
  preferredModelId?: string;
}

const PREVIEW_MODEL_ID = 'preview/local-simulator';

const STARTER_PROMPTS = [
  'Compare LoRA vs QLoRA fine-tuning tradeoffs for a 7B language model.',
  'Write a clean Python snippet for text classification with open-source transformers.',
  'Explain how SafeTensors improves model loading speed and security over pickle.',
  'Recommend dataset formatting best practices in Parquet for instruction tuning.',
];

function renderInlineFormatting(text: string): React.ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((token, idx) => {
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      return (
        <strong key={idx} className="font-semibold">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[12px] text-gray-900"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{token}</React.Fragment>;
  });
}

const FormattedMessageContent: React.FC<{ content: string; isUser: boolean }> = ({
  content,
  isUser,
}) => {
  if (isUser) {
    return <div className="whitespace-pre-wrap break-words">{content}</div>;
  }

  const segments = content.split(/(```[\s\S]*?```)/g);

  return (
    <div className="space-y-2.5 break-words">
      {segments.map((segment, segIdx) => {
        if (segment.startsWith('```') && segment.endsWith('```')) {
          const inner = segment.slice(3, -3);
          const firstNewline = inner.indexOf('\n');
          const language = firstNewline > -1 ? inner.slice(0, firstNewline).trim() : '';
          const codeBody = firstNewline > -1 ? inner.slice(firstNewline + 1) : inner;

          return (
            <div
              key={segIdx}
              className="overflow-hidden rounded-lg border border-gray-200 bg-gray-900 text-gray-100"
            >
              {language && (
                <div className="border-b border-gray-800 px-3 py-1 font-mono text-[11px] text-gray-400">
                  {language}
                </div>
              )}
              <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">
                <code>{codeBody}</code>
              </pre>
            </div>
          );
        }

        const lines = segment.split('\n');
        return (
          <div key={segIdx} className="space-y-1.5">
            {lines.map((line, lineIdx) => {
              const trimmed = line.trim();
              if (!trimmed) {
                return <div key={lineIdx} className="h-1" />;
              }
              if (trimmed.startsWith('> ')) {
                return (
                  <blockquote
                    key={lineIdx}
                    className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700"
                  >
                    {renderInlineFormatting(trimmed.slice(2))}
                  </blockquote>
                );
              }
              if (/^\d+\.\s+/.test(trimmed)) {
                return (
                  <p key={lineIdx} className="pl-2 text-sm leading-relaxed">
                    {renderInlineFormatting(trimmed)}
                  </p>
                );
              }
              if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
                return (
                  <p key={lineIdx} className="pl-3 text-sm leading-relaxed">
                    • {renderInlineFormatting(trimmed.slice(2))}
                  </p>
                );
              }
              return (
                <p key={lineIdx} className="text-sm leading-relaxed">
                  {renderInlineFormatting(line)}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};

export const ChatHub: React.FC<ChatHubProps> = ({ initialModelId, preferredModelId }) => {
  const [aiStatus, setAiStatus] = useState<AIStatusResponse | null>(null);
  const [modelsResponse, setModelsResponse] = useState<AIModelsResponse | null>(null);
  const [previewModels, setPreviewModels] = useState<ModelCapabilityMetadata[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [initialStorageState] = useState(() =>
    loadAndMigrateConversations(window.localStorage, {
      provider: 'legacy-unknown',
      model: '',
    })
  );
  const [conversations, setConversations] = useState<Conversation[]>(
    () => initialStorageState.conversations
  );
  const [activeId, setActiveId] = useState<string>(
    () => initialStorageState.conversations[0]?.id || ''
  );

  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastErrorCode, setLastErrorCode] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [forcePreviewMode, setForcePreviewMode] = useState(false);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [failoverOpen, setFailoverOpen] = useState(false);
  const [allowFailover, setAllowFailover] = useState(false);
  const [selectedFallbackTargets, setSelectedFallbackTargets] = useState<
    ExplicitFallbackTarget[]
  >([]);
  const [resourceModalTarget, setResourceModalTarget] = useState<HubResourceTarget | null>(null);

  // Phase 7: Client-side Browser AI (WebGPU/WASM) & Local Ollama Runtimes
  const [browserCaps, setBrowserCaps] = useState<BrowserDeviceCapabilities | null>(null);
  const [browserSnapshot, setBrowserSnapshot] = useState<BrowserRuntimeSnapshot>(() =>
    browserAiRuntime.getSnapshot()
  );
  const [browserSettings, setBrowserSettings] = useState<PersistedBrowserAISettings>(() =>
    loadPersistedBrowserAISettings()
  );
  const [ollamaUrl, setOllamaUrl] = useState<string>(
    () => loadPersistedOllamaSettings().baseUrl
  );
  const [ollamaConnection, setOllamaConnection] = useState<OllamaConnectionResult | null>(null);
  const [ollamaChecking, setOllamaChecking] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pickerContainerRef = useRef<HTMLDivElement>(null);
  const pickerSearchRef = useRef<HTMLInputElement>(null);
  const appliedInitialModelRef = useRef<string | undefined>(undefined);
  const allowStorageWriteRef = useRef(!initialStorageState.corruptRecovery);

  const unlockAndBackupStorageWrite = useCallback(() => {
    if (!allowStorageWriteRef.current) {
      backupRawPayloadBeforeOverwrite(window.localStorage);
      allowStorageWriteRef.current = true;
    }
  }, []);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) || conversations[0],
    [conversations, activeId]
  );

  const allModels = useMemo(() => {
    const liveOrReturned = modelsResponse?.models || [];
    const localBrowserModels = browserAiRuntime.listVerifiedModels();
    const localOllamaModels = ollamaConnection?.models || [];
    const seen = new Set<string>();
    const combined: ModelCapabilityMetadata[] = [];
    for (const model of [
      ...liveOrReturned,
      ...localBrowserModels,
      ...localOllamaModels,
      ...previewModels,
    ]) {
      if (!seen.has(model.qualifiedId)) {
        seen.add(model.qualifiedId);
        combined.push(model);
      }
    }
    return combined;
  }, [modelsResponse?.models, previewModels, ollamaConnection?.models]);

  const modelByQualifiedId = useMemo(() => {
    const map = new Map<string, ModelCapabilityMetadata>();
    for (const m of allModels) {
      map.set(m.qualifiedId, m);
    }
    return map;
  }, [allModels]);

  const providerSnapshots = useMemo(() => {
    const statusList = aiStatus?.providers || [];
    const modelsList = modelsResponse?.providers || [];
    if (statusList.length === 0) return modelsList;
    if (modelsList.length === 0) return statusList;

    const modelsMap = new Map<ServerAIProviderId, ProviderHealthSnapshot>(
      modelsList.map((p) => [p.id, p])
    );
    return statusList.map((statusSnap) => {
      const modelSnap = modelsMap.get(statusSnap.id);
      if (!modelSnap) return statusSnap;
      return {
        ...modelSnap,
        ...statusSnap,
        modelsCount: Math.max(statusSnap.modelsCount || 0, modelSnap.modelsCount || 0),
        lastErrorCode: statusSnap.lastErrorCode || modelSnap.lastErrorCode,
      };
    });
  }, [aiStatus?.providers, modelsResponse?.providers]);

  const providerGroups = useMemo(
    () =>
      buildProviderGroups(
        providerSnapshots,
        aiStatus?.preview || null,
        allModels,
        pickerSearch
      ),
    [providerSnapshots, aiStatus?.preview, allModels, pickerSearch]
  );

  const selectedModelMeta = useMemo(() => {
    if (!activeConversation) return null;
    if (activeConversation.qualifiedId && modelByQualifiedId.has(activeConversation.qualifiedId)) {
      return modelByQualifiedId.get(activeConversation.qualifiedId) || null;
    }
    if (
      activeConversation.provider !== 'legacy-unknown' &&
      activeConversation.model
    ) {
      return (
        allModels.find(
          (m) =>
            m.provider === activeConversation.provider && m.id === activeConversation.model
        ) || null
      );
    }
    return null;
  }, [activeConversation, allModels, modelByQualifiedId]);

  const activeProviderSnapshot = useMemo(() => {
    if (!activeConversation || activeConversation.provider === 'legacy-unknown') return null;
    return providerSnapshots.find((p) => p.id === activeConversation.provider) || null;
  }, [activeConversation, providerSnapshots]);

  const effectivePreviewMode =
    forcePreviewMode || activeConversation?.provider === 'preview';

  const configuredLiveCount = aiStatus?.configuredLiveProviders.length ?? 0;

  const compatibleFailoverCandidates = useMemo(() => {
    if (!activeConversation) return [];
    return getCompatibleFailoverCandidates(
      activeConversation.provider,
      allModels,
      providerSnapshots
    );
  }, [activeConversation, allModels, providerSnapshots]);

  // Keep selectedFallbackTargets aligned to currently valid, configured candidates from other providers
  useEffect(() => {
    const validKeys = new Set(
      compatibleFailoverCandidates.map((m) => `${m.provider}::${m.id}`)
    );
    setSelectedFallbackTargets((prev) =>
      prev.filter((t) => validKeys.has(serializeFallbackTargetKey(t)))
    );
  }, [compatibleFailoverCandidates]);

  const conversationSelectionIssue = useMemo(() => {
    if (!activeConversation) return null;
    if (effectivePreviewMode) return null;

    if (activeConversation.provider === 'legacy-unknown') {
      if (!activeConversation.model.trim()) {
        return {
          kind: 'unselected' as const,
          title: 'No model selected',
          description:
            'Select a model from Browser Runtime, Local Ollama, API providers, or Preview Mode before sending.',
        };
      }
      return {
        kind: 'legacy-unknown' as const,
        title: 'Legacy conversation requires explicit provider selection',
        description: `Saved model "${activeConversation.model}" has no verified provider metadata. Its original name has been preserved. Choose a provider & model from the menu, or use Simulated Preview Mode.`,
      };
    }

    if (activeConversation.provider === 'browser-local') {
      const check = validateBrowserModelSource(activeConversation.model);
      if (!check.valid) {
        return {
          kind: 'model-unavailable' as const,
          title: 'Invalid Browser AI model source',
          description: check.reason || 'Select a verified ONNX model for Browser Runtime.',
        };
      }
      if (browserCaps && !browserCaps.recommendedBackend) {
        return {
          kind: 'provider-unconfigured' as const,
          title: 'Browser runtime unavailable',
          description:
            'This browser supports neither WebGPU nor WebAssembly. Choose Local Ollama or an API provider.',
        };
      }
      return null;
    }

    if (activeConversation.provider === 'ollama') {
      if (ollamaConnection && !ollamaConnection.connected) {
        return {
          kind: 'provider-unconfigured' as const,
          title: 'Local Ollama not connected',
          description:
            ollamaConnection.error ||
            `Could not reach ${ollamaUrl}. Start Ollama with OLLAMA_ORIGINS allowed or test connection in the runtime menu.`,
        };
      }
      return null;
    }

    if (
      activeProviderSnapshot &&
      !activeProviderSnapshot.configured &&
      activeConversation.provider !== 'preview'
    ) {
      return {
        kind: 'provider-unconfigured' as const,
        title: `${formatProviderLabel(activeConversation.provider)} is not configured`,
        description: `Model "${activeConversation.model}" was preserved, but ${formatProviderLabel(
          activeConversation.provider
        )} has no active server API key. Switch to Browser Runtime, Local Ollama, or Simulated Preview Mode.`,
      };
    }

    if (catalogLoaded && !catalogError && activeConversation.model.trim()) {
      const providerHasCatalog = allModels.some(
        (m) => m.provider === activeConversation.provider
      );
      if (providerHasCatalog && !selectedModelMeta) {
        return {
          kind: 'model-unavailable' as const,
          title: 'Saved model is not in the compatible chat catalog',
          description: `"${activeConversation.model}" on ${formatProviderLabel(
            activeConversation.provider
          )} is unavailable or not verified for text chat. Select a compatible chat model or use Simulated Preview Mode.`,
        };
      }
    }

    return null;
  }, [
    activeConversation,
    effectivePreviewMode,
    activeProviderSnapshot,
    catalogLoaded,
    catalogError,
    allModels,
    selectedModelMeta,
    browserCaps,
    ollamaConnection,
    ollamaUrl,
  ]);

  const canSendWithCurrentModel = useMemo(() => {
    if (!activeConversation) return false;
    if (effectivePreviewMode) {
      return aiStatus?.preview?.available ?? true;
    }
    if (activeConversation.provider === 'browser-local') {
      return (
        conversationSelectionIssue === null &&
        Boolean(activeConversation.model.trim()) &&
        browserSnapshot.status !== 'loading'
      );
    }
    if (activeConversation.provider === 'ollama') {
      return Boolean(activeConversation.model.trim()) && conversationSelectionIssue === null;
    }
    if (!catalogLoaded) return false;
    if (conversationSelectionIssue !== null) return false;
    if (!activeConversation.model.trim()) return false;
    if (activeConversation.provider === 'legacy-unknown') return false;
    if (activeProviderSnapshot && !activeProviderSnapshot.configured) return false;
    return true;
  }, [
    activeConversation,
    effectivePreviewMode,
    aiStatus?.preview?.available,
    catalogLoaded,
    conversationSelectionIssue,
    activeProviderSnapshot,
    browserSnapshot.status,
  ]);

  const refreshStatus = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/api/ai/status', { signal });
      if (!res.ok) return;
      const data: AIStatusResponse | null = await res.json().catch(() => null);
      if (data && !signal?.aborted) {
        setAiStatus(data);
      }
    } catch {
      // Keep previous status snapshot
    }
  }, []);

  const loadUnifiedCatalog = useCallback(
    async (forceRefresh = false, signal?: AbortSignal) => {
      setCatalogLoading(true);
      setCatalogError(null);
      try {
        const modelsUrl = forceRefresh ? '/api/ai/models?refresh=1' : '/api/ai/models';
        const [modelsRes, previewRes] = await Promise.all([
          fetch(modelsUrl, { signal }),
          fetch('/api/ai/models?provider=preview', { signal }),
        ]);

        const modelsData: AIModelsResponse | null = await modelsRes.json().catch(() => null);
        const previewData: AIModelsResponse | null = await previewRes.json().catch(() => null);

        if (signal?.aborted) return;

        if (previewData && Array.isArray(previewData.models)) {
          setPreviewModels(previewData.models);
        }

        if (modelsData) {
          setModelsResponse(modelsData);
          if (Array.isArray(modelsData.providers) && modelsData.providers.length > 0) {
            setAiStatus((prev) =>
              prev
                ? {
                    ...prev,
                    providers: modelsData.providers,
                  }
                : prev
            );
          }
          if (modelsData.models.length === 0 && modelsData.error) {
            setCatalogError(modelsData.error);
          }

          // Initialize ONLY truly blank starter conversations (model === '' and no messages)
          if (modelsData.defaultProvider && modelsData.defaultModel) {
            const defaultProvider = modelsData.defaultProvider;
            const defaultModel = modelsData.defaultModel;
            const defaultQualifiedId = `${defaultProvider}::${defaultModel}`;
            setConversations((prev) =>
              prev.map((c) =>
                c.model.trim() === '' && c.messages.length === 0
                  ? {
                      ...c,
                      provider: defaultProvider,
                      model: defaultModel,
                      qualifiedId: defaultQualifiedId,
                    }
                  : c
              )
            );
          }
        } else {
          setCatalogError('Unable to parse AI models catalog from the server.');
        }

        setCatalogLoaded(true);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setCatalogError('Unable to load AI providers and compatible chat models.');
        setCatalogLoaded(true);
      } finally {
        if (!signal?.aborted) {
          setCatalogLoading(false);
        }
      }
    },
    []
  );

  const refreshOllama = useCallback(
    async (overrideUrl?: string, signal?: AbortSignal) => {
      const targetUrl = overrideUrl ?? ollamaUrl;
      setOllamaChecking(true);
      try {
        const result = await discoverOllamaModels(targetUrl, { signal, timeoutMs: 3500 });
        if (!signal?.aborted) {
          setOllamaConnection(result);
        }
      } finally {
        if (!signal?.aborted) {
          setOllamaChecking(false);
        }
      }
    },
    [ollamaUrl]
  );

  useEffect(() => {
    const controller = new AbortController();
    refreshStatus(controller.signal);
    loadUnifiedCatalog(false, controller.signal);
    void detectBrowserDeviceCapabilities().then((caps) => {
      if (!controller.signal.aborted) setBrowserCaps(caps);
    });
    const unsubscribeBrowser = browserAiRuntime.subscribe((snap) => {
      setBrowserSnapshot(snap);
    });
    void refreshOllama(undefined, controller.signal);

    return () => {
      controller.abort();
      abortRef.current?.abort();
      unsubscribeBrowser();
    };
  }, [refreshStatus, loadUnifiedCatalog, refreshOllama]);

  // Apply preferredModelId ONLY on completely blank initial conversations when no initialModelId is provided
  useEffect(() => {
    if (!catalogLoaded || !preferredModelId || initialModelId) return;
    const configuredIds = aiStatus?.configuredLiveProviders || [];
    const resolved = resolveInitialModelSelection(preferredModelId, allModels, configuredIds);
    if (!resolved.matchedModel) return;

    setConversations((prev) =>
      prev.map((c) =>
        c.messages.length === 0 && c.model.trim() === ''
          ? {
              ...c,
              provider: resolved.provider,
              model: resolved.model,
              qualifiedId: resolved.qualifiedId,
            }
          : c
      )
    );
  }, [catalogLoaded, preferredModelId, initialModelId, allModels, aiStatus?.configuredLiveProviders]);

  // Deterministic handling of initialModelId ("Open in AI Chat" from ModelsHub)
  useEffect(() => {
    if (!initialModelId || !catalogLoaded) return;
    if (appliedInitialModelRef.current === initialModelId) return;
    appliedInitialModelRef.current = initialModelId;

    const configuredIds = aiStatus?.configuredLiveProviders || [];
    const resolved = resolveInitialModelSelection(initialModelId, allModels, configuredIds);
    if (resolved.provider !== 'preview') {
      setForcePreviewMode(false);
    }

    setConversations((prev) => {
      const current = prev.find((c) => c.id === activeId) || prev[0];
      if (!current) {
        const created = createConversation(
          resolved.provider,
          resolved.model,
          resolved.qualifiedId
        );
        setActiveId(created.id);
        return [created];
      }
      if (current.messages.length === 0) {
        return prev.map((c) =>
          c.id === current.id
            ? {
                ...c,
                provider: resolved.provider,
                model: resolved.model,
                qualifiedId: resolved.qualifiedId,
              }
            : c
        );
      }
      const nextConv = createConversation(
        resolved.provider,
        resolved.model,
        resolved.qualifiedId
      );
      setActiveId(nextConv.id);
      return [nextConv, ...prev];
    });
  }, [initialModelId, catalogLoaded, allModels, aiStatus?.configuredLiveProviders, activeId]);

  // Persist conversations (avoid overwriting corrupt payloads on initial mount until user acts)
  useEffect(() => {
    if (!allowStorageWriteRef.current) return;
    saveConversations(window.localStorage, conversations);
  }, [conversations]);

  // Scroll to bottom on new messages/deltas
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeConversation?.messages.length, isStreaming]);

  // Auto-resize composer
  useEffect(() => {
    if (!textareaRef.current) return;
    textareaRef.current.style.height = 'auto';
    textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 160)}px`;
  }, [input]);

  // Global keyboard Escape + outside-click for picker popover
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSidebarOpen(false);
        setPickerOpen(false);
        setFailoverOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (
        pickerOpen &&
        pickerContainerRef.current &&
        !pickerContainerRef.current.contains(e.target as Node)
      ) {
        setPickerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [pickerOpen]);

  useEffect(() => {
    if (pickerOpen) {
      window.setTimeout(() => pickerSearchRef.current?.focus(), 20);
    } else {
      setPickerSearch('');
    }
  }, [pickerOpen]);

  const handleSelectModel = (model: ModelCapabilityMetadata) => {
    if (!activeConversation) return;
    unlockAndBackupStorageWrite();
    setConversations((prev) =>
      prev.map((c) =>
        c.id === activeConversation.id
          ? {
              ...c,
              provider: model.provider,
              model: model.id,
              qualifiedId: model.qualifiedId,
              updatedAt: Date.now(),
            }
          : c
      )
    );
    if (model.provider !== 'preview') {
      setForcePreviewMode(false);
    }
    setPickerOpen(false);
    setError(null);
    setLastErrorCode(null);
  };

  const getFallbackDefaultForNewChat = useCallback((): {
    provider: ConversationProvider;
    model: string;
    qualifiedId?: string;
  } => {
    if (
      activeConversation &&
      activeConversation.provider !== 'legacy-unknown' &&
      activeConversation.model
    ) {
      const snap = providerSnapshots.find((p) => p.id === activeConversation.provider);
      if (
        activeConversation.provider === 'preview' ||
        activeConversation.provider === 'browser-local' ||
        activeConversation.provider === 'ollama' ||
        snap?.configured
      ) {
        return {
          provider: activeConversation.provider,
          model: activeConversation.model,
          qualifiedId:
            activeConversation.qualifiedId ||
            `${activeConversation.provider}::${activeConversation.model}`,
        };
      }
    }

    if (modelsResponse?.defaultProvider && modelsResponse?.defaultModel) {
      return {
        provider: modelsResponse.defaultProvider,
        model: modelsResponse.defaultModel,
        qualifiedId: `${modelsResponse.defaultProvider}::${modelsResponse.defaultModel}`,
      };
    }

    if (previewModels[0]) {
      return {
        provider: 'preview',
        model: previewModels[0].id,
        qualifiedId: previewModels[0].qualifiedId,
      };
    }

    return { provider: 'legacy-unknown', model: '' };
  }, [activeConversation, providerSnapshots, modelsResponse, previewModels]);

  const handleNewChat = () => {
    if (isStreaming) abortRef.current?.abort();
    unlockAndBackupStorageWrite();
    const target = getFallbackDefaultForNewChat();
    if (target.provider !== 'preview') {
      setForcePreviewMode(false);
    }
    const conv = createConversation(target.provider, target.model, target.qualifiedId);
    setConversations((prev) => [conv, ...prev]);
    setActiveId(conv.id);
    setError(null);
    setLastErrorCode(null);
    setSidebarOpen(false);
  };

  const handleStartFreshLiveChat = () => {
    if (isStreaming) abortRef.current?.abort();
    unlockAndBackupStorageWrite();
    const defaultProv = modelsResponse?.defaultProvider;
    const defaultMod = modelsResponse?.defaultModel;
    const conv =
      defaultProv && defaultMod
        ? createConversation(defaultProv, defaultMod, `${defaultProv}::${defaultMod}`)
        : createConversation('preview', PREVIEW_MODEL_ID, `preview::${PREVIEW_MODEL_ID}`);
    setForcePreviewMode(conv.provider === 'preview');
    setConversations((prev) => [conv, ...prev]);
    setActiveId(conv.id);
    setError(null);
    setLastErrorCode(null);
    setSidebarOpen(false);
  };

  const handleSwitchConversationToDefaultLiveModel = () => {
    if (!activeConversation || !modelsResponse?.defaultProvider || !modelsResponse?.defaultModel) {
      return;
    }
    const targetModel = allModels.find(
      (m) =>
        m.provider === modelsResponse.defaultProvider &&
        m.id === modelsResponse.defaultModel
    );
    if (targetModel) {
      handleSelectModel(targetModel);
      return;
    }
    unlockAndBackupStorageWrite();
    const prov = modelsResponse.defaultProvider;
    const mod = modelsResponse.defaultModel;
    setConversations((prev) =>
      prev.map((c) =>
        c.id === activeConversation.id
          ? {
              ...c,
              provider: prov,
              model: mod,
              qualifiedId: `${prov}::${mod}`,
              updatedAt: Date.now(),
            }
          : c
      )
    );
    if (prov !== 'preview') {
      setForcePreviewMode(false);
    }
    setError(null);
    setLastErrorCode(null);
  };

  const handleClearMessages = () => {
    if (!activeConversation || isStreaming) return;
    unlockAndBackupStorageWrite();
    setConversations((prev) =>
      prev.map((c) =>
        c.id === activeConversation.id
          ? { ...c, title: 'New Conversation', messages: [], updatedAt: Date.now() }
          : c
      )
    );
    setError(null);
    setLastErrorCode(null);
  };

  const handleDeleteConversation = (id: string) => {
    if (id === activeConversation?.id && isStreaming) {
      abortRef.current?.abort();
    }
    unlockAndBackupStorageWrite();
    setConversations((prev) => {
      const remaining = prev.filter((c) => c.id !== id);
      if (remaining.length === 0) {
        const target = getFallbackDefaultForNewChat();
        const fresh = createConversation(target.provider, target.model, target.qualifiedId);
        setActiveId(fresh.id);
        return [fresh];
      }
      if (id === activeId) {
        setActiveId(remaining[0].id);
      }
      return remaining;
    });
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleChangeBrowserBackend = (backend: 'auto' | BrowserExecutionBackend) => {
    const next = { ...browserSettings, preferredBackend: backend };
    setBrowserSettings(next);
    savePersistedBrowserAISettings(next);
  };

  const handleLoadBrowserModel = (modelId: string) => {
    setError(null);
    void browserAiRuntime
      .loadModel({
        modelId,
        preferredBackend: browserSettings.preferredBackend,
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load browser model.');
      });
  };

  const handleUnloadBrowserModel = () => {
    void browserAiRuntime.unloadModel();
  };

  const handleChangeOllamaUrl = (nextUrl: string) => {
    setOllamaUrl(nextUrl);
    savePersistedOllamaSettings({
      baseUrl: nextUrl,
      lastSelectedModel: activeConversation?.provider === 'ollama' ? activeConversation.model : null,
    });
  };

  const toggleFallbackTarget = (candidate: ModelCapabilityMetadata) => {
    if (candidate.provider === 'browser-local' || candidate.provider === 'ollama') return;
    const target: ExplicitFallbackTarget = {
      provider: candidate.provider as ServerAIProviderId,
      model: candidate.id,
    };
    const key = serializeFallbackTargetKey(target);
    setSelectedFallbackTargets((prev) => {
      const exists = prev.some((item) => serializeFallbackTargetKey(item) === key);
      if (exists) {
        return prev.filter((item) => serializeFallbackTargetKey(item) !== key);
      }
      if (prev.length >= 4) return prev;
      return [...prev, target];
    });
  };

  const sendMessage = async (
    promptText?: string,
    overrideSelection?: {
      provider?: AIProviderId;
      model?: string;
      preview?: boolean;
      baseMessages?: ChatMessageItem[];
    }
  ) => {
    const content = (promptText ?? input).trim();
    if (!content || isStreaming || !activeConversation) return;

    const usePreview =
      overrideSelection?.preview ??
      (forcePreviewMode ||
        overrideSelection?.provider === 'preview' ||
        activeConversation.provider === 'preview');

    const requestedProvider: AIProviderId = usePreview
      ? 'preview'
      : overrideSelection?.provider ||
        (activeConversation.provider !== 'legacy-unknown'
          ? activeConversation.provider
          : 'preview');

    const requestedModel =
      overrideSelection?.model ||
      activeConversation.model ||
      (usePreview ? PREVIEW_MODEL_ID : '');

    if (!usePreview && (activeConversation.provider === 'legacy-unknown' || !requestedModel)) {
      setError('Please select a verified provider and chat model before sending.');
      return;
    }

    unlockAndBackupStorageWrite();

    const targetConvId = activeConversation.id;
    const sourceMessages = overrideSelection?.baseMessages ?? activeConversation.messages;
    const userMsg: ChatMessageItem = {
      id: `msg-u-${Date.now()}`,
      role: 'user',
      content,
      createdAt: Date.now(),
    };
    const assistantMsgId = `msg-a-${Date.now() + 1}`;
    const placeholderAssistant: ChatMessageItem = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      createdAt: Date.now() + 1,
      provider: requestedProvider,
      modelUsed: requestedModel,
      mode: usePreview
        ? 'local-preview'
        : requestedProvider === 'browser-local'
          ? 'local-browser'
          : requestedProvider === 'ollama'
            ? 'local-ollama'
            : 'live',
    };

    // Exclude previous error bubbles or empty messages so server history validation stays clean
    const cleanHistory = sourceMessages
      .filter((m) => m.mode !== 'error' && m.content.trim().length > 0)
      .map((m) => ({ role: m.role, content: m.content.trim() }));

    const nextHistoryPayload = [...cleanHistory, { role: 'user' as const, content }];

    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== targetConvId) return c;
        const baseList = overrideSelection?.baseMessages ?? c.messages;
        return {
          ...c,
          title:
            baseList.length === 0
              ? content.length > 46
                ? `${content.slice(0, 46)}...`
                : content
              : c.title,
          updatedAt: Date.now(),
          messages: [...baseList, userMsg, placeholderAssistant],
        };
      })
    );

    if (!promptText) setInput('');
    setError(null);
    setLastErrorCode(null);
    setIsStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      // Phase 7: Client-side Local Browser Runtime (WebGPU / WASM via Worker)
      if (!usePreview && requestedProvider === 'browser-local') {
        for await (const evt of browserAiRuntime.streamChat({
          modelId: requestedModel,
          messages: nextHistoryPayload,
          preferredBackend: browserSettings.preferredBackend,
          maxNewTokens: browserSettings.maxNewTokens,
          signal: controller.signal,
        })) {
          if (evt.type === 'delta' && evt.content) {
            setConversations((prev) =>
              prev.map((c) =>
                c.id === targetConvId
                  ? {
                      ...c,
                      messages: c.messages.map((m) =>
                        m.id === assistantMsgId
                          ? {
                              ...m,
                              content: m.content + evt.content,
                              mode: 'local-browser',
                              provider: 'browser-local',
                              modelUsed: requestedModel,
                            }
                          : m
                      ),
                    }
                  : c
              )
            );
          } else if (evt.type === 'error') {
            throw new Error(evt.error);
          }
        }
        return;
      }

      // Phase 7: Client-side Local Ollama Runtime (Direct browser <-> localhost:11434)
      if (!usePreview && requestedProvider === 'ollama') {
        for await (const evt of streamOllamaChat({
          baseUrl: ollamaUrl,
          model: requestedModel,
          messages: nextHistoryPayload,
          signal: controller.signal,
        })) {
          if (evt.type === 'delta' && evt.content) {
            setConversations((prev) =>
              prev.map((c) =>
                c.id === targetConvId
                  ? {
                      ...c,
                      messages: c.messages.map((m) =>
                        m.id === assistantMsgId
                          ? {
                              ...m,
                              content: m.content + evt.content,
                              mode: 'local-ollama',
                              provider: 'ollama',
                              modelUsed: requestedModel,
                            }
                          : m
                      ),
                    }
                  : c
              )
            );
          } else if (evt.type === 'error') {
            throw new Error(evt.error);
          }
        }
        return;
      }

      const requestBody: Record<string, unknown> = {
        provider: requestedProvider,
        model: usePreview
          ? requestedModel || PREVIEW_MODEL_ID
          : `${requestedProvider}::${requestedModel}`,
        messages: nextHistoryPayload,
        stream: true,
        preview: usePreview,
      };

      if (!usePreview && allowFailover && selectedFallbackTargets.length > 0) {
        requestBody.allowFailover = true;
        requestBody.fallbackTargets = selectedFallbackTargets;
      }

      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.json().catch(() => null);
        const normalizedErr: Partial<NormalizedAIError> | null =
          errBody?.normalizedError ||
          (errBody?.errorCode
            ? {
                code: errBody.errorCode,
                message: errBody.error,
                provider: errBody.provider || requestedProvider,
                upstreamStatus: response.status,
              }
            : null);
        const formattedErr = formatNormalizedErrorMessage(
          normalizedErr,
          errBody?.error || `Chat request failed with status ${response.status}.`
        );
        if (errBody?.errorCode) setLastErrorCode(String(errBody.errorCode));
        if (
          errBody?.errorCode === 'credits_exhausted' ||
          errBody?.errorCode === 'rate_limited' ||
          errBody?.errorCode === 'provider_unavailable' ||
          errBody?.errorCode === 'auth_invalid' ||
          response.status === 402 ||
          response.status === 429 ||
          response.status === 401
        ) {
          refreshStatus();
        }
        throw new Error(formattedErr);
      }

      const contentType = response.headers.get('content-type') || '';

      if (contentType.includes('text/event-stream') && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let streamMeta: {
          mode: 'live' | 'local-preview';
          provider: ConversationProvider;
          modelUsed: string;
          fallbackFrom?: FallbackNotice;
        } = {
          mode: usePreview ? 'local-preview' : 'live',
          provider: requestedProvider,
          modelUsed: requestedModel,
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const jsonText = line.slice(5).trim();
            if (!jsonText) continue;

            try {
              const evt = JSON.parse(jsonText) as UnifiedStreamEvent;
              if (evt.type === 'meta') {
                streamMeta = {
                  mode: evt.mode,
                  provider: evt.provider,
                  modelUsed: evt.model,
                  fallbackFrom: evt.fallbackFrom,
                };
                setConversations((prev) =>
                  prev.map((c) =>
                    c.id === targetConvId
                      ? {
                          ...c,
                          messages: c.messages.map((m) =>
                            m.id === assistantMsgId
                              ? {
                                  ...m,
                                  mode: streamMeta.mode,
                                  provider: streamMeta.provider,
                                  modelUsed: streamMeta.modelUsed,
                                  fallbackFrom: streamMeta.fallbackFrom,
                                }
                              : m
                          ),
                        }
                      : c
                  )
                );
              } else if (evt.type === 'delta' && typeof evt.content === 'string') {
                setConversations((prev) =>
                  prev.map((c) =>
                    c.id === targetConvId
                      ? {
                          ...c,
                          messages: c.messages.map((m) =>
                            m.id === assistantMsgId
                              ? {
                                  ...m,
                                  content: m.content + evt.content,
                                  mode: streamMeta.mode,
                                  provider: streamMeta.provider,
                                  modelUsed: streamMeta.modelUsed,
                                  fallbackFrom: streamMeta.fallbackFrom,
                                }
                              : m
                          ),
                        }
                      : c
                  )
                );
              } else if (evt.type === 'error') {
                const formatted = formatNormalizedErrorMessage(
                  evt.normalizedError,
                  evt.error
                );
                const code = evt.normalizedError?.code || evt.errorCode || 'provider_unavailable';
                setError(formatted);
                setLastErrorCode(String(code));

                if (
                  code === 'credits_exhausted' ||
                  code === 'rate_limited' ||
                  code === 'provider_unavailable' ||
                  code === 'auth_invalid' ||
                  evt.upstreamStatus === 402 ||
                  evt.upstreamStatus === 429 ||
                  evt.upstreamStatus === 401
                ) {
                  refreshStatus();
                }

                setConversations((prev) =>
                  prev.map((c) =>
                    c.id === targetConvId
                      ? {
                          ...c,
                          messages: c.messages.map((m) =>
                            m.id === assistantMsgId
                              ? {
                                  ...m,
                                  content: m.content || formatted,
                                  mode: 'error',
                                  provider: evt.normalizedError?.provider || evt.provider || streamMeta.provider,
                                  modelUsed: evt.normalizedError?.model || evt.model || streamMeta.modelUsed,
                                  errorCode: String(code),
                                }
                              : m
                          ),
                        }
                      : c
                  )
                );
              } else if (evt.type === 'done') {
                setConversations((prev) =>
                  prev.map((c) =>
                    c.id === targetConvId
                      ? {
                          ...c,
                          messages: c.messages.map((m) =>
                            m.id === assistantMsgId
                              ? {
                                  ...m,
                                  mode: evt.mode,
                                  provider: evt.provider,
                                  modelUsed: evt.model,
                                }
                              : m
                          ),
                        }
                      : c
                  )
                );
              }
            } catch {
              // Ignore partial chunk JSON parse failures
            }
          }
        }
      } else {
        const data = await response.json();
        const isErr = data?.mode === 'error' || Boolean(data?.error);
        const formatted = isErr
          ? formatNormalizedErrorMessage(data?.normalizedError, data?.error)
          : data?.message?.content || 'No response generated.';
        const replyMode: ChatMessageItem['mode'] = isErr
          ? 'error'
          : data?.mode === 'local-preview'
            ? 'local-preview'
            : 'live';

        if (isErr) {
          setError(formatted);
          if (data?.errorCode) setLastErrorCode(String(data.errorCode));
          refreshStatus();
        }

        setConversations((prev) =>
          prev.map((c) =>
            c.id === targetConvId
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === assistantMsgId
                      ? {
                          ...m,
                          content: formatted,
                          mode: replyMode,
                          provider: data?.provider || requestedProvider,
                          modelUsed: data?.model || requestedModel,
                          fallbackFrom: data?.fallbackFrom,
                          errorCode: data?.errorCode,
                        }
                      : m
                  ),
                }
              : c
          )
        );
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        // Clean up empty assistant placeholder if aborted before first delta
        setConversations((prev) =>
          prev.map((c) =>
            c.id === targetConvId
              ? {
                  ...c,
                  messages: c.messages.filter(
                    (m) => !(m.id === assistantMsgId && m.content.trim() === '')
                  ),
                }
              : c
          )
        );
        return;
      }

      const message = err instanceof Error ? err.message : 'Unable to reach /api/ai/chat.';
      setError(message);
      setConversations((prev) =>
        prev.map((c) =>
          c.id === targetConvId
            ? {
                ...c,
                messages: c.messages.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        content: m.content || message,
                        mode: 'error',
                        provider: requestedProvider,
                        modelUsed: requestedModel,
                      }
                    : m
                ),
              }
            : c
        )
      );
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const handleRetryLast = (options?: { usePreview?: boolean }) => {
    if (!activeConversation || isStreaming) return;
    const lastUser = [...activeConversation.messages].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;

    if (options?.usePreview !== undefined) {
      setForcePreviewMode(options.usePreview);
    }

    const trimmed = [...activeConversation.messages];
    if (trimmed[trimmed.length - 1]?.role === 'assistant') {
      trimmed.pop();
    }
    if (trimmed[trimmed.length - 1]?.role === 'user') {
      trimmed.pop();
    }

    void sendMessage(lastUser.content, {
      ...(options?.usePreview !== undefined ? { preview: options.usePreview } : {}),
      baseMessages: trimmed,
    });
  };

  const latestFailoverNotice = useMemo(() => {
    if (!activeConversation) return null;
    const lastAssistant = [...activeConversation.messages]
      .reverse()
      .find((m) => m.role === 'assistant' && m.mode !== 'error');
    return lastAssistant?.fallbackFrom || null;
  }, [activeConversation]);

  const SidebarContent = () => (
    <div className="flex h-full flex-col">
      <div className="border-b border-gray-200 p-3">
        <button
          type="button"
          onClick={handleNewChat}
          className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-gray-900 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800"
        >
          <Plus className="h-4 w-4" />
          <span>New Chat</span>
        </button>
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto p-2">
        <div className="px-2 py-1.5 text-xs font-semibold text-gray-500">Conversations</div>
        {conversations.map((conv) => {
          const isCurrent = conv.id === activeConversation?.id;
          const shortModel = conv.model ? conv.model.split('/').pop() : 'No model';
          return (
            <div
              key={conv.id}
              className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-2 text-sm transition-colors ${
                isCurrent
                  ? 'bg-amber-50 font-semibold text-gray-900'
                  : 'text-gray-700 hover:bg-gray-100'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setActiveId(conv.id);
                  if (conv.provider !== 'preview' && conv.provider !== 'legacy-unknown') {
                    setForcePreviewMode(false);
                  }
                  setSidebarOpen(false);
                  setError(null);
                  setLastErrorCode(null);
                }}
                className="flex min-w-0 flex-1 items-start gap-2 text-left"
              >
                <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
                <div className="min-w-0 flex-1">
                  <div className="truncate">{conv.title}</div>
                  <div className="truncate text-[11px] font-normal text-gray-500">
                    {formatProviderLabel(conv.provider)} · {shortModel}
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => handleDeleteConversation(conv.id)}
                title="Delete conversation"
                aria-label={`Delete ${conv.title}`}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-gray-400 opacity-75 hover:bg-gray-200 hover:text-red-600 lg:opacity-0 lg:group-hover:opacity-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );

  const isCreditsExhausted = !effectivePreviewMode && aiStatus?.mode === 'credits-exhausted';
  const noLiveProvidersAvailable = Boolean(aiStatus && !aiStatus.liveAvailable);
  const selectedPricingLabel = selectedModelMeta ? formatModelPricing(selectedModelMeta) : null;
  const selectedContextLabel = selectedModelMeta
    ? formatContextWindow(selectedModelMeta.contextWindow)
    : null;
  const selectedModalitiesLabel = selectedModelMeta
    ? formatModalities(selectedModelMeta.inputModalities, selectedModelMeta.outputModalities)
    : null;

  return (
    <div className="flex h-[calc(100vh-4rem)] bg-white">
      <aside className="hidden w-72 shrink-0 border-r border-gray-200 bg-gray-50/70 lg:block">
        <SidebarContent />
      </aside>

      {sidebarOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-50 flex h-full w-72 max-w-[85vw] flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
              <span className="text-sm font-semibold text-gray-900">Chat History</span>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                aria-label="Close conversation sidebar"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <SidebarContent />
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Primary Toolbar */}
        <div className="border-b border-gray-200 bg-white px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                aria-label="Open conversations"
                className="flex h-10 w-10 items-center justify-center rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 lg:hidden"
              >
                <Menu className="h-4 w-4" />
              </button>

              {/* Grouped Provider & Model Selector */}
              <div className="relative" ref={pickerContainerRef}>
                <button
                  type="button"
                  onClick={() => setPickerOpen((prev) => !prev)}
                  disabled={isStreaming}
                  aria-expanded={pickerOpen}
                  aria-haspopup="listbox"
                  aria-label="Select AI provider and model"
                  className="flex h-10 max-w-[300px] items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 text-left text-xs text-gray-900 transition-colors hover:border-gray-300 hover:bg-white disabled:opacity-50 sm:max-w-md"
                >
                  <div className="flex min-w-0 items-center gap-1.5 truncate">
                    <span className="shrink-0 font-semibold text-gray-700">
                      {activeConversation
                        ? formatProviderLabel(activeConversation.provider)
                        : 'Provider'}
                    </span>
                    <span className="text-gray-400" aria-hidden="true">
                      /
                    </span>
                    <span className="truncate font-mono font-medium text-gray-900">
                      {catalogLoading && !catalogLoaded
                        ? 'Loading models...'
                        : activeConversation?.model || 'Select chat model'}
                    </span>
                  </div>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-gray-500" />
                </button>

                {pickerOpen && (
                  <div
                    role="dialog"
                    aria-label="Unified Runtime and Model Selector"
                    className="absolute left-0 top-11 z-40"
                  >
                    <UnifiedRuntimeSelector
                      activeProvider={activeConversation?.provider || 'legacy-unknown'}
                      activeModel={activeConversation?.model || ''}
                      activeQualifiedId={activeConversation?.qualifiedId}
                      searchQuery={pickerSearch}
                      onSearchChange={setPickerSearch}
                      onSelectModel={handleSelectModel}
                      browserCaps={browserCaps}
                      browserSnapshot={browserSnapshot}
                      browserSettings={browserSettings}
                      onChangeBrowserBackend={handleChangeBrowserBackend}
                      onLoadBrowserModel={handleLoadBrowserModel}
                      onUnloadBrowserModel={handleUnloadBrowserModel}
                      ollamaUrl={ollamaUrl}
                      onChangeOllamaUrl={handleChangeOllamaUrl}
                      ollamaConnection={ollamaConnection}
                      ollamaChecking={ollamaChecking}
                      onRefreshOllama={(u) => {
                        void refreshOllama(u);
                      }}
                      providerGroups={providerGroups}
                      catalogLoading={catalogLoading}
                      onReloadServerCatalog={() => {
                        refreshStatus();
                        loadUnifiedCatalog(true);
                      }}
                    />
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  refreshStatus();
                  loadUnifiedCatalog(true);
                }}
                disabled={catalogLoading || isStreaming}
                title="Refresh providers and compatible chat models"
                aria-label="Reload providers and models"
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RotateCcw className={`h-3.5 w-3.5 ${catalogLoading ? 'animate-spin' : ''}`} />
                <span className="hidden md:inline">Reload</span>
              </button>

              <button
                type="button"
                onClick={() => setFailoverOpen((prev) => !prev)}
                aria-expanded={failoverOpen}
                className={`inline-flex h-10 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  allowFailover && selectedFallbackTargets.length > 0
                    ? 'border-amber-300 bg-amber-50 text-amber-900'
                    : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                }`}
              >
                <ArrowRightLeft className="h-3.5 w-3.5" />
                <span>
                  Failover:{' '}
                  {allowFailover ? `On (${selectedFallbackTargets.length})` : 'Off'}
                </span>
              </button>

              {activeConversation?.model && (
                <button
                  type="button"
                  onClick={() =>
                    setResourceModalTarget({
                      type: 'models',
                      id: activeConversation.model,
                      provider: activeConversation.provider,
                      chatCompatible: true,
                      initialTab:
                        activeConversation.provider === 'huggingface' ? 'files' : 'api',
                    })
                  }
                  title="Inspect API endpoints or download model files"
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap shrink-0"
                >
                  <Code2 className="h-3.5 w-3.5 text-indigo-600" />
                  <span>API / Files</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-3 text-xs font-medium tabular-nums">
              {activeConversation && activeConversation.messages.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const blob = new Blob(
                        [JSON.stringify(activeConversation, null, 2)],
                        { type: 'application/json;charset=utf-8' }
                      );
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `chat-${activeConversation.id}.json`;
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }}
                    title="Export active conversation as JSON"
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-gray-700 hover:bg-gray-50 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Export</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleClearMessages}
                    disabled={isStreaming}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-gray-700 hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    <span>Clear</span>
                  </button>
                </>
              )}

              {effectivePreviewMode ? (
                <div className="flex items-center gap-2 text-amber-700">
                  <span>Simulated Preview · Not Live</span>
                  {forcePreviewMode && (
                    <button
                      type="button"
                      onClick={() => {
                        setForcePreviewMode(false);
                        refreshStatus();
                      }}
                      className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
                    >
                      Exit Preview
                    </button>
                  )}
                </div>
              ) : activeConversation?.provider === 'browser-local' ? (
                <span className="text-indigo-700">
                  Processed in Browser (
                  {browserSnapshot.activeBackend
                    ? browserSnapshot.activeBackend.toUpperCase()
                    : browserCaps?.recommendedBackend
                      ? browserCaps.recommendedBackend.toUpperCase()
                      : 'Local'}
                  {browserSnapshot.status === 'loading' && browserSnapshot.progress?.progressPercent !== null
                    ? ` · Loading ${browserSnapshot.progress?.progressPercent}%`
                    : browserSnapshot.loadedModelId === activeConversation.model
                      ? ' · Ready'
                      : ' · Loads on first prompt'}
                  )
                </span>
              ) : activeConversation?.provider === 'ollama' ? (
                <span className={ollamaConnection?.connected ? 'text-emerald-700' : 'text-amber-700'}>
                  {ollamaConnection?.connected
                    ? 'Processed Locally (Ollama)'
                    : 'Local Ollama (Not Connected)'}
                </span>
              ) : isCreditsExhausted ? (
                <span className="text-amber-700">Credits Exhausted (402)</span>
              ) : aiStatus?.liveAvailable ? (
                <span className="text-emerald-700">
                  Processed via API ({aiStatus.availableLiveProviders.map(formatProviderLabel).join(', ')})
                </span>
              ) : (
                <span className="text-amber-700">No Live Provider Active · Try Browser Runtime or Ollama</span>
              )}
            </div>
          </div>

          {/* Active Model Metadata & Provider Health Summary Line (Unboxed Typography) */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-2 text-[11px] text-gray-600 tabular-nums">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {selectedModelMeta ? (
                <>
                  <span className="font-medium text-gray-800">{selectedModelMeta.taskLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>{selectedPricingLabel}</span>
                  {selectedContextLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{selectedContextLabel}</span>
                    </>
                  )}
                  {selectedModalitiesLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{selectedModalitiesLabel}</span>
                    </>
                  )}
                </>
              ) : (
                <span>
                  {activeConversation?.model
                    ? `Saved model: ${activeConversation.model}`
                    : 'Select a chat model to view task, pricing, and context window.'}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
              {providerGroups.map((group) => {
                const cooldown = formatCooldownRemaining(group.cooldownUntil);
                const stateLabel = !group.isLive
                  ? 'Simulated'
                  : !group.configured
                    ? 'Not configured'
                    : group.coolingDown
                      ? `Cooldown ${cooldown || ''}`.trim()
                      : catalogLoading && group.modelsCount === 0
                        ? 'Discovering...'
                        : group.available
                          ? `${group.modelsCount} models`
                          : 'Unavailable';

                return (
                  <span
                    key={group.id}
                    className={
                      !group.configured
                        ? 'text-gray-400'
                        : group.coolingDown
                          ? 'text-amber-700'
                          : group.isLive && group.available
                            ? 'text-emerald-700'
                            : 'text-gray-600'
                    }
                  >
                    {formatProviderLabel(group.id)}: {stateLabel}
                    {group.lastErrorCode ? ` (${group.lastErrorCode})` : ''}
                  </span>
                );
              })}
            </div>
          </div>
        </div>

        {/* Explicit Opt-in Failover Drawer */}
        {failoverOpen && (
          <div className="border-b border-gray-200 bg-gray-50 px-4 py-3 text-xs sm:px-6">
            <div className="mx-auto flex max-w-4xl flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-gray-900">
                  <input
                    type="checkbox"
                    checked={allowFailover}
                    onChange={(e) => setAllowFailover(e.target.checked)}
                    disabled={configuredLiveCount < 2}
                    className="h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-500"
                  />
                  <span>Allow explicit failover to backup models (opt-in)</span>
                </label>
                <span className="text-[11px] text-gray-500">
                  Failover never guesses model names across providers and always reports the provider &amp; model used.
                </span>
              </div>

              {activeConversation?.provider === 'browser-local' ||
              activeConversation?.provider === 'ollama' ? (
                <p className="text-gray-600">
                  Server failover applies to hosted API providers only. Your current{' '}
                  <strong>{formatProviderLabel(activeConversation.provider)}</strong> session keeps
                  prompts on your device and never forwards them to external APIs.
                </p>
              ) : configuredLiveCount < 2 ? (
                <p className="text-gray-600">
                  Configure at least two live providers on the server (e.g., <code className="font-mono">HF_API_TOKEN</code>,{' '}
                  <code className="font-mono">GROQ_API_KEY</code>, or <code className="font-mono">OPENROUTER_API_KEY</code>) to select compatible backup targets.
                </p>
              ) : allowFailover ? (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-gray-700">
                    Select up to 4 compatible backup targets from other configured providers:
                  </div>
                  {compatibleFailoverCandidates.length === 0 ? (
                    <p className="text-gray-500">
                      No compatible streaming chat models are currently available on other configured providers.
                    </p>
                  ) : (
                    <div className="grid max-h-40 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                      {compatibleFailoverCandidates.slice(0, 40).map((cand) => {
                        const checked = selectedFallbackTargets.some(
                          (t) => t.provider === cand.provider && t.model === cand.id
                        );
                        return (
                          <label
                            key={cand.qualifiedId}
                            className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 ${
                              checked
                                ? 'border-amber-300 bg-amber-50 text-gray-900'
                                : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-100'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleFallbackTarget(cand)}
                                className="h-3.5 w-3.5 rounded border-gray-300"
                              />
                              <span className="truncate font-mono text-[11px]">
                                {formatProviderLabel(cand.provider)} / {cand.id}
                              </span>
                            </div>
                            <span className="shrink-0 text-[10px] text-gray-500">
                              {formatModelPricing(cand)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        )}

        {/* Banners: Credits Exhausted / No Live Provider / Simulated Preview / Unverified Legacy Model */}
        {(noLiveProvidersAvailable || effectivePreviewMode || isCreditsExhausted) && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2.5 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 sm:px-6"
          >
            <div className="flex items-start gap-2 sm:items-center">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 sm:mt-0" />
              <p>
                {effectivePreviewMode ? (
                  <>
                    <strong>Simulated Preview Mode (Not Live AI Inference):</strong>{' '}
                    Responses are simulated locally by <code className="font-mono">preview/local-simulator</code> without calling an external AI provider.
                  </>
                ) : isCreditsExhausted ? (
                  <>
                    <strong>Live Provider Credits Exhausted (402):</strong>{' '}
                    Configured provider quota is depleted. Configure another provider key (<code className="font-mono">GROQ_API_KEY</code> or <code className="font-mono">OPENROUTER_API_KEY</code>) or switch explicitly to Simulated Preview Mode.
                  </>
                ) : (
                  <>
                    <strong>No Live Inference Providers Available:</strong>{' '}
                    No configured live provider is currently ready. Preview Mode is a local simulation and not live AI inference.
                  </>
                )}
              </p>
            </div>
            {!effectivePreviewMode && (
              <button
                type="button"
                onClick={() => {
                  setForcePreviewMode(true);
                  setError(null);
                }}
                className="rounded-md bg-gray-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-gray-800 whitespace-nowrap shrink-0"
              >
                Use Simulated Preview
              </button>
            )}
          </div>
        )}

        {conversationSelectionIssue && activeConversation && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2.5 border-b border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-900 sm:px-6"
          >
            <div className="flex items-start gap-2 sm:items-center">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-700 sm:mt-0" />
              <p>
                <strong>{conversationSelectionIssue.title}:</strong>{' '}
                {conversationSelectionIssue.description}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {modelsResponse?.defaultProvider &&
                modelsResponse?.defaultModel &&
                modelsResponse.defaultProvider !== 'preview' && (
                  <button
                    type="button"
                    onClick={handleSwitchConversationToDefaultLiveModel}
                    className="rounded-md bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap shrink-0"
                  >
                    Use {formatProviderLabel(modelsResponse.defaultProvider)} (
                    {modelsResponse.defaultModel.split('/').pop()})
                  </button>
                )}
              <button
                type="button"
                onClick={handleStartFreshLiveChat}
                className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-gray-900 hover:bg-gray-50 whitespace-nowrap shrink-0"
              >
                New Live Chat
              </button>
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="rounded-md bg-gray-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-gray-800 whitespace-nowrap shrink-0"
              >
                Choose Model
              </button>
              <button
                type="button"
                onClick={() => {
                  setForcePreviewMode(true);
                  setError(null);
                }}
                className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-900 hover:bg-red-100 whitespace-nowrap shrink-0"
              >
                Use Preview Mode
              </button>
            </div>
          </div>
        )}

        {latestFailoverNotice && (
          <div
            role="status"
            className="flex items-center gap-2 border-b border-amber-200 bg-amber-50/60 px-4 py-2 text-xs text-amber-900 sm:px-6"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-amber-700" />
            <span>
              <strong>Failover applied:</strong>{' '}
              {formatProviderLabel(latestFailoverNotice.provider)} ({latestFailoverNotice.model}) returned{' '}
              <code className="font-mono">{latestFailoverNotice.errorCode}</code> — answered by{' '}
              <strong>
                {(() => {
                const lastAssistant = activeConversation
                  ? [...activeConversation.messages].reverse().find((m) => m.role === 'assistant')
                  : undefined;
                return lastAssistant?.provider
                  ? formatProviderLabel(lastAssistant.provider)
                  : 'backup provider';
              })()}
              </strong>.
            </span>
          </div>
        )}

        {/* Messages Canvas */}
        <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
          <div className="mx-auto max-w-3xl space-y-5">
            {activeConversation && activeConversation.messages.length === 0 ? (
              <div className="py-10 text-center">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-gray-200 bg-gray-50">
                  <MessageSquare className="h-6 w-6 text-amber-600" />
                </div>
                <h1 className="text-xl font-bold text-gray-900">HuggingMind AI Chat</h1>
                <p className="mx-auto mt-1.5 max-w-md text-sm text-gray-600">
                  Unified multi-provider chat supporting Hugging Face, Groq, OpenRouter, and Simulated Preview with streaming responses and saved history.
                </p>

                <div className="mt-8 grid grid-cols-1 gap-2.5 text-left sm:grid-cols-2">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={!canSendWithCurrentModel}
                      onClick={() => sendMessage(prompt)}
                      className="rounded-xl border border-gray-200 bg-white p-3.5 text-sm text-gray-700 transition-colors hover:border-amber-300 hover:bg-amber-50/40 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              activeConversation?.messages.map((msg) => {
                const isUser = msg.role === 'user';
                const displayProvider = msg.provider || activeConversation.provider;
                const displayModel = msg.modelUsed || activeConversation.model;
                const isSimulatedPreviewMsg =
                  !isUser &&
                  (msg.mode === 'local-preview' || displayProvider === 'preview');

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-relaxed sm:max-w-[80%] ${
                        isUser
                          ? 'bg-gray-900 text-white'
                          : msg.mode === 'error'
                            ? 'border border-red-200 bg-red-50 text-red-900'
                            : 'border border-gray-200 bg-gray-50 text-gray-900'
                      }`}
                    >
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-3 text-[11px] opacity-80">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold">
                            {isUser
                              ? 'You'
                              : `${formatProviderLabel(displayProvider)} · ${
                                  displayModel ? displayModel.split('/').pop() : 'Assistant'
                                }`}
                          </span>
                          {isSimulatedPreviewMsg && (
                            <span className="font-semibold text-amber-800">
                              · Simulated Preview · Not Live
                            </span>
                          )}
                          {!isUser && msg.mode === 'local-browser' && (
                            <span className="text-indigo-700">
                              · Processed in Browser
                            </span>
                          )}
                          {!isUser && msg.mode === 'local-ollama' && (
                            <span className="text-emerald-700">
                              · Processed Locally (Ollama)
                            </span>
                          )}
                          {!isUser && msg.fallbackFrom && (
                            <span className="text-amber-800">
                              · Failover from {formatProviderLabel(msg.fallbackFrom.provider)}/
                              {msg.fallbackFrom.model.split('/').pop()} ({msg.fallbackFrom.errorCode})
                            </span>
                          )}
                        </div>
                        {!isUser && msg.content && (
                          <button
                            type="button"
                            onClick={() => handleCopy(msg.id, msg.content)}
                            aria-label="Copy assistant response"
                            className="inline-flex items-center gap-1 hover:opacity-100"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check className="h-3 w-3" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>

                      {msg.content ? (
                        <FormattedMessageContent content={msg.content} isUser={isUser} />
                      ) : (
                        <span className="text-xs text-gray-500">
                          {isStreaming ? 'Generating response...' : ''}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {error && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(lastErrorCode === 'credits_exhausted' ||
                    lastErrorCode === 'rate_limited' ||
                    lastErrorCode === 'provider_unavailable' ||
                    /402|credits_exhausted|rate limit/i.test(error)) &&
                    !effectivePreviewMode && (
                      <button
                        type="button"
                        onClick={() => handleRetryLast({ usePreview: true })}
                        className="inline-flex items-center gap-1 rounded-md bg-gray-900 px-2.5 py-1 font-semibold text-white hover:bg-gray-800"
                      >
                        <span>Switch to Preview Mode &amp; Retry</span>
                      </button>
                    )}
                  {lastErrorCode === 'model_not_supported' && (
                    <button
                      type="button"
                      onClick={() => setPickerOpen(true)}
                      className="inline-flex items-center gap-1 rounded-md bg-gray-900 px-2.5 py-1 font-semibold text-white hover:bg-gray-800"
                    >
                      <span>Choose Another Model</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleRetryLast()}
                    disabled={!canSendWithCurrentModel}
                    className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 py-1 font-semibold text-red-800 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Retry</span>
                  </button>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Composer */}
        <div className="border-t border-gray-200 bg-white px-4 py-3 sm:px-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="mx-auto flex max-w-3xl items-end gap-2.5"
          >
            <label htmlFor="chat-composer" className="sr-only">
              Message AI Chat
            </label>
            <textarea
              id="chat-composer"
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={!canSendWithCurrentModel && !isStreaming}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendMessage();
                }
              }}
              placeholder={
                conversationSelectionIssue
                  ? 'Select a configured provider and model above (or use Preview Mode) to continue...'
                  : effectivePreviewMode
                    ? 'Send a test prompt in Simulated Preview Mode... (Enter to send)'
                    : 'Ask anything about models, code, or datasets... (Enter to send)'
              }
              className="min-h-[44px] max-h-40 flex-1 resize-none rounded-xl border border-gray-300 bg-gray-50 px-3.5 py-2.5 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-500 focus:bg-white focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            />

            {isStreaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-gray-300 bg-white px-4 text-sm font-medium text-gray-900 hover:bg-gray-100"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim() || !canSendWithCurrentModel}
                aria-label="Send message"
                className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-gray-900 px-4 text-sm font-medium text-white transition-colors hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send className="h-4 w-4" />
                <span className="hidden sm:inline">Send</span>
              </button>
            )}
          </form>
        </div>
      </div>

      <HubResourceModal
        target={resourceModalTarget}
        onClose={() => setResourceModalTarget(null)}
        onOpenChatWithModel={(modelId) => {
          const configuredIds = aiStatus?.configuredLiveProviders || [];
          const resolved = resolveInitialModelSelection(modelId, allModels, configuredIds);
          if (resolved.provider !== 'preview') {
            setForcePreviewMode(false);
          }
          unlockAndBackupStorageWrite();
          setConversations((prev) => {
            if (!activeConversation) return prev;
            return prev.map((c) =>
              c.id === activeConversation.id
                ? {
                    ...c,
                    provider: resolved.provider,
                    model: resolved.model,
                    qualifiedId: resolved.qualifiedId,
                    updatedAt: Date.now(),
                  }
                : c
            );
          });
          setResourceModalTarget(null);
        }}
      />
    </div>
  );
};
