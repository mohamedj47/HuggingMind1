export const MODEL_ID_PATTERN = /^[a-zA-Z0-9._:/-]{1,140}$/;

export const CHAT_COMPATIBLE_PIPELINE_TAGS = new Set([
  'text-generation',
  'image-text-to-text',
  'conversational',
  'any-to-any',
]);

export const NON_CHAT_PIPELINE_TAGS = new Set([
  'audio-classification',
  'text-to-speech',
  'text-to-audio',
  'automatic-speech-recognition',
  'audio-to-audio',
  'voice-activity-detection',
  'text-to-image',
  'image-to-image',
  'image-classification',
  'object-detection',
  'image-segmentation',
  'image-to-text',
  'depth-estimation',
  'zero-shot-image-classification',
  'unconditional-image-generation',
  'mask-generation',
  'keypoint-detection',
  'text-to-video',
  'image-to-video',
  'video-classification',
  'text-to-3d',
  'image-to-3d',
  'feature-extraction',
  'sentence-similarity',
  'fill-mask',
  'token-classification',
  'text-classification',
  'zero-shot-classification',
  'question-answering',
  'table-question-answering',
  'summarization',
  'translation',
  'reinforcement-learning',
  'robotics',
  'tabular-classification',
  'tabular-regression',
  'time-series-forecasting',
  'graph-ml',
]);

export function isValidModelIdentifier(rawModel: string): boolean {
  const trimmed = rawModel.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.startsWith('/') || trimmed.endsWith('/')) {
    return false;
  }
  return MODEL_ID_PATTERN.test(trimmed);
}

const KNOWN_SERVER_PREFIXES = new Set(['groq', 'openrouter', 'huggingface', 'preview']);

export function parseQualifiedModelId(rawModel: string): {
  provider?: 'groq' | 'openrouter' | 'huggingface' | 'preview';
  model: string;
} {
  const trimmed = rawModel.trim();
  const sepIndex = trimmed.indexOf('::');
  if (sepIndex > 0) {
    const prefix = trimmed.slice(0, sepIndex).toLowerCase();
    const remainder = trimmed.slice(sepIndex + 2).trim();
    if (KNOWN_SERVER_PREFIXES.has(prefix) && remainder) {
      return {
        provider: prefix as 'groq' | 'openrouter' | 'huggingface' | 'preview',
        model: remainder,
      };
    }
  }

  const slashIndex = trimmed.indexOf('/');
  if (slashIndex > 0) {
    const prefix = trimmed.slice(0, slashIndex).toLowerCase();
    const remainder = trimmed.slice(slashIndex + 1).trim();
    if (KNOWN_SERVER_PREFIXES.has(prefix) && remainder) {
      return {
        provider: prefix as 'groq' | 'openrouter' | 'huggingface' | 'preview',
        model: remainder,
      };
    }
  }

  return { model: trimmed };
}

export function isChatCompatibleHubMetadata(pipelineTag?: string, tags: string[] = []): boolean {
  const normalizedTask = typeof pipelineTag === 'string' ? pipelineTag.trim().toLowerCase() : '';
  const normalizedTags = tags.map((t) => t.trim().toLowerCase());

  if (normalizedTask) {
    if (NON_CHAT_PIPELINE_TAGS.has(normalizedTask)) {
      return false;
    }
    return CHAT_COMPATIBLE_PIPELINE_TAGS.has(normalizedTask);
  }

  if (normalizedTags.some((t) => NON_CHAT_PIPELINE_TAGS.has(t))) {
    return false;
  }

  return normalizedTags.some((t) => CHAT_COMPATIBLE_PIPELINE_TAGS.has(t));
}
