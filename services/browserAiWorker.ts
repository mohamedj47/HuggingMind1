/// <reference lib="webworker" />

import {
  InterruptableStoppingCriteria,
  TextStreamer,
  env,
  pipeline,
  type TextGenerationPipeline,
} from '@huggingface/transformers';

// Always fetch models directly in browser; disable local filesystem probing
env.allowLocalModels = false;
env.useBrowserCache = true;

interface LoadMessage {
  type: 'load';
  requestId: string;
  modelId: string;
  device: 'webgpu' | 'wasm';
  dtype: 'q4f16' | 'q4' | 'q8' | 'fp16' | 'fp32';
}

interface GenerateMessage {
  type: 'generate';
  requestId: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  maxNewTokens?: number;
  temperature?: number;
  doSample?: boolean;
}

interface AbortMessage {
  type: 'abort';
}

interface DisposeMessage {
  type: 'dispose';
  requestId: string;
}

type WorkerIncomingMessage = LoadMessage | GenerateMessage | AbortMessage | DisposeMessage;

let activeGenerator: TextGenerationPipeline | null = null;
let loadedModelId: string | null = null;
let loadedDevice: 'webgpu' | 'wasm' | null = null;
let loadedDtype: string | null = null;
const stoppingCriteria = new InterruptableStoppingCriteria();

async function disposeActiveGenerator(): Promise<void> {
  if (activeGenerator) {
    try {
      await activeGenerator.dispose();
    } catch {
      // Ignore WebGPU / ONNX cleanup errors during rapid switches
    }
    activeGenerator = null;
  }
  loadedModelId = null;
  loadedDevice = null;
  loadedDtype = null;
}

self.addEventListener('message', async (event: MessageEvent<WorkerIncomingMessage>) => {
  const payload = event.data;
  if (!payload || typeof payload !== 'object') return;

  if (payload.type === 'abort') {
    stoppingCriteria.interrupt();
    return;
  }

  if (payload.type === 'dispose') {
    stoppingCriteria.interrupt();
    await disposeActiveGenerator();
    self.postMessage({ type: 'disposed', requestId: payload.requestId });
    return;
  }

  if (payload.type === 'load') {
    try {
      if (
        activeGenerator &&
        loadedModelId === payload.modelId &&
        loadedDevice === payload.device &&
        loadedDtype === payload.dtype
      ) {
        self.postMessage({
          type: 'loaded',
          requestId: payload.requestId,
          modelId: payload.modelId,
          device: payload.device,
          dtype: payload.dtype,
        });
        return;
      }

      await disposeActiveGenerator();

      const generator = (await (pipeline as unknown as (
        task: string,
        model: string,
        opts: Record<string, unknown>
      ) => Promise<TextGenerationPipeline>)('text-generation', payload.modelId, {
        device: payload.device,
        dtype: payload.dtype,
        progress_callback: (progressInfo: Record<string, unknown>) => {
          self.postMessage({
            type: 'progress',
            requestId: payload.requestId,
            info: progressInfo,
          });
        },
      }));

      activeGenerator = generator;
      loadedModelId = payload.modelId;
      loadedDevice = payload.device;
      loadedDtype = payload.dtype;

      self.postMessage({
        type: 'loaded',
        requestId: payload.requestId,
        modelId: payload.modelId,
        device: payload.device,
        dtype: payload.dtype,
      });
    } catch (err) {
      await disposeActiveGenerator();
      self.postMessage({
        type: 'error',
        requestId: payload.requestId,
        error: err instanceof Error ? err.message : 'Failed to load model into browser runtime.',
      });
    }
    return;
  }

  if (payload.type === 'generate') {
    if (!activeGenerator) {
      self.postMessage({
        type: 'error',
        requestId: payload.requestId,
        error: 'No model is currently loaded in the browser runtime.',
      });
      return;
    }

    stoppingCriteria.reset();

    try {
      const streamer = new TextStreamer(activeGenerator.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (tokenText: string) => {
          if (tokenText) {
            self.postMessage({
              type: 'delta',
              requestId: payload.requestId,
              content: tokenText,
            });
          }
        },
      });

      const temperature =
        typeof payload.temperature === 'number' && Number.isFinite(payload.temperature)
          ? Math.max(0.01, Math.min(2, payload.temperature))
          : 0.6;
      const doSample = payload.doSample ?? temperature > 0.1;
      const maxNewTokens =
        typeof payload.maxNewTokens === 'number' && Number.isFinite(payload.maxNewTokens)
          ? Math.max(16, Math.min(2048, Math.floor(payload.maxNewTokens)))
          : 512;

      await activeGenerator(payload.messages as never, {
        max_new_tokens: maxNewTokens,
        do_sample: doSample,
        temperature: doSample ? temperature : undefined,
        streamer,
        stopping_criteria: stoppingCriteria as never,
      });

      self.postMessage({
        type: 'done',
        requestId: payload.requestId,
        interrupted: stoppingCriteria.interrupted,
      });
    } catch (err) {
      if (stoppingCriteria.interrupted) {
        self.postMessage({
          type: 'done',
          requestId: payload.requestId,
          interrupted: true,
        });
        return;
      }
      self.postMessage({
        type: 'error',
        requestId: payload.requestId,
        error:
          err instanceof Error ? err.message : 'Browser AI generation failed unexpectedly.',
      });
    }
  }
});
