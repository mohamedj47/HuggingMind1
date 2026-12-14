import type {
  AIServerProvider,
  ModelCapabilityMetadata,
  ModelCompatibilityVerification,
  UnifiedChatMessage,
  UnifiedChatRequest,
  UnifiedChatResponse,
  UnifiedStreamEvent,
} from '../../../types/ai.ts';
import { isValidModelIdentifier } from './hfCompatibility.ts';

export const PREVIEW_MODEL_ID = 'preview/local-simulator';

export const PREVIEW_MODEL_METADATA: ModelCapabilityMetadata = {
  id: PREVIEW_MODEL_ID,
  qualifiedId: `preview::${PREVIEW_MODEL_ID}`,
  provider: 'preview',
  source: 'preview',
  displayName: 'Local Preview Simulator (Non-Live)',
  ownedBy: 'huggingmind-preview',
  chatCapable: true,
  streamingSupported: true,
  inputModalities: ['text'],
  outputModalities: ['text'],
  taskLabel: 'Preview Mode (Simulated)',
  tier: 'preview',
  pricing: {
    tier: 'preview',
    note: 'Simulated local preview (no external AI provider charges)',
  },
  isLive: false,
  providersCount: 0,
};

export function buildSimulatedPreviewReply(
  messages: UnifiedChatMessage[],
  requestedModel?: string
): string {
  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user')?.content?.trim() || '';
  const previewSnippet = lastUserMsg.length > 160 ? `${lastUserMsg.slice(0, 160)}...` : lastUserMsg;
  const targetLabel =
    requestedModel && requestedModel !== PREVIEW_MODEL_ID
      ? `${PREVIEW_MODEL_ID} (previewing prompt for ${requestedModel})`
      : PREVIEW_MODEL_ID;

  return [
    `**Local Preview Mode (Simulated — Not Live AI Inference)**`,
    ``,
    `Your message was handled locally by **${targetLabel}** without calling an external AI inference provider:`,
    previewSnippet ? `> ${previewSnippet.replace(/\n/g, '\n> ')}` : '',
    ``,
    `To enable live streaming AI inference on the server:`,
    `1. Configure a supported provider API key in your server environment (such as \`HF_API_TOKEN\`, \`GROQ_API_KEY\`, or \`OPENROUTER_API_KEY\`).`,
    `2. Restart or redeploy the server — AI Chat will automatically detect configured providers.`,
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');
}

export class PreviewProvider implements AIServerProvider {
  public readonly id = 'preview' as const;
  public readonly label = 'Local Preview Mode (Simulated)';
  public readonly runtime = 'server' as const;
  public readonly isLive = false;
  public readonly implemented = true;
  public readonly priority = 999;

  public isConfigured(): boolean {
    return true;
  }

  public supportsStreaming(): boolean {
    return true;
  }

  public getCachedModelsCount(): number {
    return 1;
  }

  public async listChatModels(): Promise<ModelCapabilityMetadata[]> {
    return [PREVIEW_MODEL_METADATA];
  }

  public async verifyModelCompatibility(modelId: string): Promise<ModelCompatibilityVerification> {
    const trimmed = modelId.trim();
    if (trimmed && !isValidModelIdentifier(trimmed)) {
      return {
        status: 'incompatible',
        provider: this.id,
        reason: 'Invalid model identifier format.',
      };
    }

    return {
      status: 'compatible',
      provider: this.id,
      source: 'preview',
      task: 'preview-simulation',
      capability: PREVIEW_MODEL_METADATA,
    };
  }

  public async complete(request: UnifiedChatRequest): Promise<UnifiedChatResponse> {
    const requestedModel = request.model?.trim() || undefined;
    const content = buildSimulatedPreviewReply(request.messages, requestedModel);

    return {
      mode: 'local-preview',
      isLive: false,
      simulated: true,
      configured: false,
      provider: this.id,
      model: PREVIEW_MODEL_ID,
      requestedProvider: request.provider,
      requestedModel,
      finishReason: 'stop',
      message: {
        role: 'assistant',
        content,
      },
    };
  }

  public async *stream(request: UnifiedChatRequest): AsyncIterable<UnifiedStreamEvent> {
    const requestedModel = request.model?.trim() || undefined;
    const content = buildSimulatedPreviewReply(request.messages, requestedModel);

    yield {
      type: 'meta',
      mode: 'local-preview',
      isLive: false,
      simulated: true,
      configured: false,
      provider: this.id,
      model: PREVIEW_MODEL_ID,
      requestedModel,
    };

    const chunks = content.match(/.{1,18}(\s|$)|\S+/g) || [content];
    for (const chunk of chunks) {
      if (request.signal?.aborted) {
        return;
      }
      yield { type: 'delta', content: chunk };
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 10);
        if (request.signal) {
          const onAbort = () => {
            clearTimeout(timer);
            resolve();
          };
          request.signal.addEventListener('abort', onAbort, { once: true });
        }
      });
    }

    if (request.signal?.aborted) {
      return;
    }

    yield {
      type: 'done',
      mode: 'local-preview',
      isLive: false,
      simulated: true,
      configured: false,
      provider: this.id,
      model: PREVIEW_MODEL_ID,
      finishReason: 'stop',
    };
  }
}
