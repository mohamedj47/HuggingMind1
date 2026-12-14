import type {
  ModelCapabilityMetadata,
  ServerAIProviderId,
} from '../types/ai';

export type ModelWeightFormat =
  | 'onnx'
  | 'gguf'
  | 'safetensors'
  | 'pytorch-bin'
  | 'mlc-webgpu'
  | 'cloud-api'
  | 'unknown';

export type CompatibilityStatus = 'compatible' | 'incompatible' | 'unknown';

export type BrowserExecutionBackend = 'webgpu' | 'wasm';

export interface VerifiedBrowserModelSpec {
  id: string;
  qualifiedId: string;
  displayName: string;
  ownedBy: string;
  architecture: string;
  format: 'onnx';
  recommendedDtypeWebGPU: 'q4f16' | 'q4' | 'fp16';
  recommendedDtypeWasm: 'q4' | 'q8' | 'fp32';
  quantizationLabel: string;
  estimatedDownloadBytes: number;
  contextLength: number;
  minRecommendedMemoryGb: number;
  supportedBackends: BrowserExecutionBackend[];
  requiredFiles: string[];
  parameterCountLabel: string;
  notes: string;
}

/**
 * Curated, open-weight ONNX models verified to work with Transformers.js (@huggingface/transformers v3)
 * inside WebGPU / WASM browser workers without gated Hugging Face auth prompts.
 */
export const VERIFIED_BROWSER_MODELS: readonly VerifiedBrowserModelSpec[] = [
  {
    id: 'HuggingFaceTB/SmolLM2-135M-Instruct',
    qualifiedId: 'browser-local::HuggingFaceTB/SmolLM2-135M-Instruct',
    displayName: 'SmolLM2 135M Instruct (ONNX)',
    ownedBy: 'HuggingFaceTB',
    architecture: 'llama',
    format: 'onnx',
    recommendedDtypeWebGPU: 'q4f16',
    recommendedDtypeWasm: 'q4',
    quantizationLabel: 'q4 / q4f16 ONNX',
    estimatedDownloadBytes: 155 * 1024 * 1024,
    contextLength: 2048,
    minRecommendedMemoryGb: 2,
    supportedBackends: ['webgpu', 'wasm'],
    requiredFiles: ['onnx/model_q4.onnx', 'config.json', 'tokenizer.json', 'tokenizer_config.json'],
    parameterCountLabel: '135M',
    notes: 'Fastest lightweight test model. Works on WebGPU and CPU WASM.',
  },
  {
    id: 'HuggingFaceTB/SmolLM2-360M-Instruct',
    qualifiedId: 'browser-local::HuggingFaceTB/SmolLM2-360M-Instruct',
    displayName: 'SmolLM2 360M Instruct (ONNX)',
    ownedBy: 'HuggingFaceTB',
    architecture: 'llama',
    format: 'onnx',
    recommendedDtypeWebGPU: 'q4f16',
    recommendedDtypeWasm: 'q4',
    quantizationLabel: 'q4 / q4f16 ONNX',
    estimatedDownloadBytes: 385 * 1024 * 1024,
    contextLength: 2048,
    minRecommendedMemoryGb: 4,
    supportedBackends: ['webgpu', 'wasm'],
    requiredFiles: ['onnx/model_q4.onnx', 'config.json', 'tokenizer.json', 'tokenizer_config.json'],
    parameterCountLabel: '360M',
    notes: 'Compact instruction model suited for laptops and capable browsers.',
  },
  {
    id: 'onnx-community/Qwen2.5-0.5B-Instruct',
    qualifiedId: 'browser-local::onnx-community/Qwen2.5-0.5B-Instruct',
    displayName: 'Qwen2.5 0.5B Instruct (ONNX)',
    ownedBy: 'onnx-community',
    architecture: 'qwen2',
    format: 'onnx',
    recommendedDtypeWebGPU: 'q4f16',
    recommendedDtypeWasm: 'q4',
    quantizationLabel: 'q4 / q4f16 ONNX',
    estimatedDownloadBytes: 520 * 1024 * 1024,
    contextLength: 4096,
    minRecommendedMemoryGb: 4,
    supportedBackends: ['webgpu', 'wasm'],
    requiredFiles: ['onnx/model_q4.onnx', 'config.json', 'tokenizer.json', 'tokenizer_config.json'],
    parameterCountLabel: '0.5B',
    notes: 'Balanced multilingual & coding instruction quality for browser WebGPU.',
  },
  {
    id: 'onnx-community/Qwen2.5-1.5B-Instruct',
    qualifiedId: 'browser-local::onnx-community/Qwen2.5-1.5B-Instruct',
    displayName: 'Qwen2.5 1.5B Instruct (ONNX)',
    ownedBy: 'onnx-community',
    architecture: 'qwen2',
    format: 'onnx',
    recommendedDtypeWebGPU: 'q4f16',
    recommendedDtypeWasm: 'q4',
    quantizationLabel: 'q4f16 / q4 ONNX',
    estimatedDownloadBytes: 1_350 * 1024 * 1024,
    contextLength: 4096,
    minRecommendedMemoryGb: 8,
    supportedBackends: ['webgpu'],
    requiredFiles: ['onnx/model_q4f16.onnx', 'config.json', 'tokenizer.json', 'tokenizer_config.json'],
    parameterCountLabel: '1.5B',
    notes: 'Requires WebGPU GPU acceleration and at least 8 GiB system/unified RAM.',
  },
];

export const VERIFIED_BROWSER_MODELS_MAP = new Map<string, VerifiedBrowserModelSpec>(
  VERIFIED_BROWSER_MODELS.map((m) => [m.id.toLowerCase(), m])
);

export function getVerifiedBrowserModelSpec(modelId: string): VerifiedBrowserModelSpec | null {
  const cleaned = (modelId || '').trim().replace(/^browser-local::/i, '').toLowerCase();
  return VERIFIED_BROWSER_MODELS_MAP.get(cleaned) ?? null;
}

export function getVerifiedBrowserChatCapabilities(): ModelCapabilityMetadata[] {
  return VERIFIED_BROWSER_MODELS.map((spec) => ({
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
    taskLabel: `Local Browser · ${spec.quantizationLabel}`,
    tier: 'local',
    pricing: {
      tier: 'local',
      note: `Runs locally in your browser (~${Math.round(spec.estimatedDownloadBytes / (1024 * 1024))} MiB download).`,
    },
    isLive: true,
    tags: [spec.format, spec.architecture, ...spec.supportedBackends],
  }));
}

export interface ModelCompatibilityInput {
  modelId: string;
  task?: string | null;
  library?: string | null;
  tags?: string[];
  files?: Array<{ path: string; sizeBytes?: number | null }>;
  configSummary?: {
    modelType?: string | null;
    architectures?: string[];
    maxPositionEmbeddings?: number | null;
    torchDtype?: string | null;
  } | null;
  gatewayMatches?: ModelCapabilityMetadata[];
  ollamaAvailableModels?: string[];
}

export interface ModelCompatibilityReport {
  modelId: string;
  architecture: string | null;
  formats: ModelWeightFormat[];
  quantization: string | null;
  contextLength: number | null;
  totalDownloadBytes: number | null;
  requiredFiles: string[];
  browser: {
    status: CompatibilityStatus;
    webgpuCompatible: CompatibilityStatus;
    wasmCompatible: CompatibilityStatus;
    reason: string;
    curatedSpec?: VerifiedBrowserModelSpec;
  };
  ollama: {
    status: CompatibilityStatus;
    reason: string;
    installedMatch?: string;
    suggestedCommand?: string;
  };
  apiProviders: {
    status: CompatibilityStatus;
    providers: ServerAIProviderId[];
    reason: string;
  };
}

const TRANSFORMERS_JS_ARCHITECTURES = new Set([
  'llama',
  'qwen2',
  'qwen2_moe',
  'mistral',
  'gemma',
  'gemma2',
  'phi',
  'phi3',
  'starcoder2',
  'gpt2',
  'gpt_neo',
  'gpt_neox',
  'falcon',
  'mpt',
  'bloom',
  'olmo',
  'granite',
]);

function detectFormatsFromFilesAndTags(
  files: Array<{ path: string; sizeBytes?: number | null }>,
  library?: string | null,
  tags: string[] = []
): ModelWeightFormat[] {
  const found = new Set<ModelWeightFormat>();
  for (const file of files) {
    const p = file.path.toLowerCase();
    if (p.endsWith('.onnx') || p.endsWith('.onnx_data')) found.add('onnx');
    else if (p.endsWith('.gguf')) found.add('gguf');
    else if (p.endsWith('.safetensors')) found.add('safetensors');
    else if (/\.(bin|pt|pth)$/i.test(p) && !p.includes('training_args')) found.add('pytorch-bin');
    else if (p.includes('mlc-chat-config.json') || p.includes('-webgpu')) found.add('mlc-webgpu');
  }

  const lowerLib = (library || '').toLowerCase();
  const lowerTags = tags.map((t) => t.toLowerCase());
  if (lowerLib === 'onnx' || lowerLib === 'transformers.js' || lowerTags.includes('transformers.js') || lowerTags.includes('onnx')) {
    found.add('onnx');
  }
  if (lowerLib === 'gguf' || lowerTags.includes('gguf')) {
    found.add('gguf');
  }
  if (lowerLib === 'safetensors' || lowerTags.includes('safetensors')) {
    found.add('safetensors');
  }

  return Array.from(found);
}

function detectQuantizationHint(
  files: Array<{ path: string }>,
  tags: string[] = [],
  torchDtype?: string | null
): string | null {
  const paths = files.map((f) => f.path.toLowerCase());
  const hints = new Set<string>();

  for (const p of paths) {
    if (p.includes('q4f16')) hints.add('q4f16');
    else if (p.includes('_q4.onnx') || p.includes('int4')) hints.add('q4');
    else if (p.includes('quantized') || p.includes('int8') || p.includes('_q8')) hints.add('int8/q8');
    else if (p.includes('_fp16')) hints.add('fp16');

    const ggufMatch = p.match(/(?:^|[_./-])(q[2-8]_[0-9k]_[a-z0-9]+|q[4-8]_0|f16|fp16|bf16|iq[1-4]_[a-z]+)(?:[_./-]|$)/i);
    if (ggufMatch) hints.add(ggufMatch[1].toUpperCase());
  }

  for (const t of tags) {
    const lower = t.toLowerCase();
    if (lower === 'awq' || lower === 'gptq' || lower === 'fp8' || lower === '4-bit' || lower === '8-bit') {
      hints.add(t);
    }
  }

  if (hints.size === 0 && torchDtype) {
    hints.add(torchDtype);
  }

  return hints.size > 0 ? Array.from(hints).join(', ') : null;
}

/**
 * Evaluates model compatibility strictly from verified metadata, actual file extensions,
 * config.json architecture, live gateway presence, and curated browser specs.
 * Never guesses compatibility from model name strings alone!
 */
export function evaluateModelCompatibility(
  input: ModelCompatibilityInput
): ModelCompatibilityReport {
  const files = input.files || [];
  const tags = input.tags || [];
  const curated = getVerifiedBrowserModelSpec(input.modelId);
  const formats = detectFormatsFromFilesAndTags(files, input.library, tags);
  const quantization =
    detectQuantizationHint(files, tags, input.configSummary?.torchDtype) ||
    curated?.quantizationLabel ||
    null;

  const detectedArch =
    input.configSummary?.modelType ||
    input.configSummary?.architectures?.[0] ||
    curated?.architecture ||
    null;

  const normalizedArch = detectedArch ? detectedArch.trim().toLowerCase() : null;

  const filePathsLower = new Set(files.map((f) => f.path.toLowerCase()));
  const hasConfigJson = files.some((f) => f.path.toLowerCase().endsWith('config.json'));
  const hasTokenizer = files.some((f) => {
    const p = f.path.toLowerCase();
    return p.endsWith('tokenizer.json') || p.endsWith('tokenizer_config.json');
  });
  const hasOnnxFiles =
    Boolean(curated) ||
    formats.includes('onnx') ||
    files.some((f) => f.path.toLowerCase().endsWith('.onnx'));
  const hasGgufFiles =
    formats.includes('gguf') || files.some((f) => f.path.toLowerCase().endsWith('.gguf'));
  const hasOnlyPythonWeights =
    !hasOnnxFiles &&
    !hasGgufFiles &&
    (formats.includes('safetensors') || formats.includes('pytorch-bin'));

  const summedBytes =
    files.length > 0
      ? files.reduce((acc, f) => acc + (typeof f.sizeBytes === 'number' ? f.sizeBytes : 0), 0)
      : null;

  const requiredFiles: string[] = curated
    ? [...curated.requiredFiles]
    : hasOnnxFiles
      ? ['onnx/*.onnx', 'config.json', 'tokenizer.json']
      : hasGgufFiles
        ? ['*.gguf']
        : [];

  // 1. Browser Compatibility (Transformers.js WebGPU / WASM)
  let browserStatus: CompatibilityStatus = 'unknown';
  let webgpuCompatible: CompatibilityStatus = 'unknown';
  let wasmCompatible: CompatibilityStatus = 'unknown';
  let browserReason =
    'Insufficient metadata or file tree to verify Transformers.js/WebLLM compatibility.';

  if (curated) {
    browserStatus = 'compatible';
    webgpuCompatible = curated.supportedBackends.includes('webgpu')
      ? 'compatible'
      : 'incompatible';
    wasmCompatible = curated.supportedBackends.includes('wasm') ? 'compatible' : 'incompatible';
    browserReason = `Verified Transformers.js ONNX model (${curated.quantizationLabel}, ~${Math.round(
      curated.estimatedDownloadBytes / (1024 * 1024)
    )} MiB download).`;
  } else if (hasOnnxFiles) {
    const normalizedTask = (input.task || '').toLowerCase();
    if (normalizedTask && !['text-generation', 'text2text-generation', 'conversational', 'image-text-to-text'].includes(normalizedTask)) {
      browserStatus = 'incompatible';
      webgpuCompatible = 'incompatible';
      wasmCompatible = 'incompatible';
      browserReason = `ONNX files detected, but task "${input.task}" is not a browser text-generation chat model.`;
    } else if (files.length > 0 && (!hasConfigJson || !hasTokenizer)) {
      browserStatus = 'incompatible';
      webgpuCompatible = 'incompatible';
      wasmCompatible = 'incompatible';
      browserReason =
        'ONNX weights found, but config.json and/or tokenizer.json required by Transformers.js are missing.';
    } else if (normalizedArch && !TRANSFORMERS_JS_ARCHITECTURES.has(normalizedArch) && !normalizedArch.includes('forcausallm')) {
      browserStatus = 'unknown';
      webgpuCompatible = 'unknown';
      wasmCompatible = 'unknown';
      browserReason = `ONNX artifacts found, but architecture "${detectedArch}" has not been verified in the browser chat registry.`;
    } else if (files.length > 0 && hasConfigJson && hasTokenizer) {
      browserStatus = 'compatible';
      webgpuCompatible = 'compatible';
      wasmCompatible = summedBytes !== null && summedBytes > 1_200 * 1024 * 1024 ? 'incompatible' : 'compatible';
      browserReason =
        'ONNX model artifacts, config.json, and tokenizer detected for in-browser Transformers.js execution.';
    } else {
      browserStatus = 'unknown';
      browserReason =
        'ONNX tag detected, but complete repository file list is required to confirm config.json & tokenizer files.';
    }
  } else if (hasGgufFiles) {
    browserStatus = 'incompatible';
    webgpuCompatible = 'incompatible';
    wasmCompatible = 'incompatible';
    browserReason =
      'GGUF weights are intended for native llama.cpp / Ollama runtimes, not direct in-browser Transformers.js execution.';
  } else if (hasOnlyPythonWeights) {
    browserStatus = 'incompatible';
    webgpuCompatible = 'incompatible';
    wasmCompatible = 'incompatible';
    browserReason =
      'Repository contains SafeTensors/PyTorch weights without ONNX or MLC-WebGPU exports; convert to ONNX/GGUF or run locally with Python/API.';
  } else if (files.length > 0) {
    browserStatus = 'unknown';
    browserReason = 'No verified ONNX/MLC-WebGPU runtime files found in the uploaded file tree.';
  }

  // Avoid unused var lint while keeping filePathsLower helpful
  void filePathsLower;

  // 2. Local Ollama Compatibility
  const installedOllama = (input.ollamaAvailableModels || []).find(
    (tag) => tag.toLowerCase() === input.modelId.toLowerCase()
  );

  let ollamaStatus: CompatibilityStatus = 'unknown';
  let ollamaReason =
    'No GGUF artifacts or matching local Ollama tag detected yet. Verify local Ollama tags or import a GGUF Modelfile.';
  let suggestedCommand: string | undefined;

  if (installedOllama) {
    ollamaStatus = 'compatible';
    ollamaReason = `Detected locally installed in Ollama as "${installedOllama}".`;
    suggestedCommand = `ollama run ${installedOllama}`;
  } else if (hasGgufFiles) {
    ollamaStatus = 'compatible';
    ollamaReason =
      'GGUF weights detected. Can be run natively on your machine with Ollama via Modelfile (`FROM ./model.gguf`).';
    suggestedCommand = `# Create a Modelfile containing: FROM ./your-model.gguf\nollama create ${input.modelId
      .split('/')
      .pop()
      ?.toLowerCase() || 'custom-model'} -f Modelfile`;
  } else if (
    (input.library || '').toLowerCase() === 'ollama' ||
    tags.some((t) => t.toLowerCase() === 'ollama')
  ) {
    ollamaStatus = 'compatible';
    const shortTag = input.modelId.split('/').pop() || input.modelId;
    ollamaReason = 'Tagged for local Ollama runtime.';
    suggestedCommand = `ollama run ${shortTag}`;
  } else if (hasOnnxFiles && !hasGgufFiles) {
    ollamaStatus = 'incompatible';
    ollamaReason =
      'This repository stores ONNX browser/edge weights rather than GGUF weights required by Ollama.';
  }

  // 3. API Providers Availability (verified against live /api/ai/models matches)
  const gatewayProviders = Array.from(
    new Set(
      (input.gatewayMatches || [])
        .filter((m) => m.isLive && m.chatCapable && m.provider !== 'preview')
        .map((m) => m.provider as ServerAIProviderId)
    )
  );

  const apiProviders = {
    status: (gatewayProviders.length > 0 ? 'compatible' : 'unknown') as CompatibilityStatus,
    providers: gatewayProviders,
    reason:
      gatewayProviders.length > 0
        ? `Available live via Inference Gateway on: ${gatewayProviders.join(', ')}.`
        : 'Not currently exposed in the configured live server provider catalogs.',
  };

  return {
    modelId: input.modelId,
    architecture: detectedArch,
    formats: formats.length > 0 ? formats : curated ? ['onnx'] : ['unknown'],
    quantization,
    contextLength: input.configSummary?.maxPositionEmbeddings ?? curated?.contextLength ?? null,
    totalDownloadBytes:
      summedBytes && summedBytes > 0 ? summedBytes : curated?.estimatedDownloadBytes ?? null,
    requiredFiles,
    browser: {
      status: browserStatus,
      webgpuCompatible,
      wasmCompatible,
      reason: browserReason,
      ...(curated ? { curatedSpec: curated } : {}),
    },
    ollama: {
      status: ollamaStatus,
      reason: ollamaReason,
      ...(installedOllama ? { installedMatch: installedOllama } : {}),
      ...(suggestedCommand ? { suggestedCommand } : {}),
    },
    apiProviders,
  };
}
