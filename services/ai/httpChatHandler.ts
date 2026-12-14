import type { Request, Response } from 'express';
import type { UnifiedChatRequest } from '../../types/ai.ts';
import { serverProviderRegistry, type ServerProviderRegistry } from './registry.ts';
import { validateChatPayload } from './validation.ts';

/**
 * Shared HTTP handler for both `POST /api/ai/chat` and legacy `POST /api/hf/chat`.
 * Handles preflight target/model verification, SSE streaming, and AbortController cleanup on `res.close`.
 */
export async function handleChatHttpRequest(
  req: Request,
  res: Response,
  options?: { forcedProvider?: 'huggingface' | 'auto'; registry?: ServerProviderRegistry }
): Promise<void> {
  const activeRegistry = options?.registry ?? serverProviderRegistry;
  const validation = validateChatPayload(req.body);
  if (!validation.valid) {
    res.status(400).json({
      error: validation.error,
      ...(validation.errorCode ? { errorCode: validation.errorCode } : {}),
    });
    return;
  }

  res.setHeader('Cache-Control', 'no-store');

  const wantsStream =
    req.body?.stream === true || Boolean(req.headers.accept?.includes('text/event-stream'));
  const forcePreview = req.body?.preview === true;

  const requestedProvider =
    validation.provider ?? (options?.forcedProvider ? options.forcedProvider : 'auto');

  const unifiedRequest: UnifiedChatRequest = {
    provider: requestedProvider,
    model: validation.model,
    messages: validation.messages,
    stream: wantsStream,
    forcePreview,
    allowFailover: validation.allowFailover,
    fallbackTargets: validation.fallbackTargets,
  };

  // Pre-stream verification so invalid/unconfigured/incompatible requests fail cleanly with HTTP 400/503 JSON
  if (!forcePreview && requestedProvider !== 'preview') {
    const status = activeRegistry.getStatus();
    if (requestedProvider !== 'auto') {
      const target = activeRegistry.getProvider(requestedProvider);
      if (!target || !target.isConfigured()) {
        res.status(503).json({
          error: `Provider "${requestedProvider}" is not configured on the server.`,
          errorCode: 'provider_not_configured',
          provider: requestedProvider,
        });
        return;
      }
      if (validation.model) {
        const compat = await activeRegistry.verifyCompatibility(
          validation.model,
          requestedProvider
        );
        if (compat.status === 'incompatible') {
          res.status(400).json({
            error:
              compat.reason ||
              `Model "${validation.model}" is not compatible with AI Chat on "${requestedProvider}".`,
            errorCode: 'model_not_supported',
            task: compat.task,
            model: validation.model,
            provider: requestedProvider,
          });
          return;
        }
      }
    } else if (status.configuredLiveProviders.length > 0 && validation.model) {
      const targetProviderId = status.availableLiveProviders[0] || status.configuredLiveProviders[0];
      const compat = await activeRegistry.verifyCompatibility(
        validation.model,
        targetProviderId
      );
      if (compat.status === 'incompatible') {
        res.status(400).json({
          error:
            compat.reason || `Model "${validation.model}" is not compatible with AI Chat.`,
          errorCode: 'model_not_supported',
          task: compat.task,
          model: validation.model,
          provider: compat.provider,
        });
        return;
      }
    }
  }

  const abortController = new AbortController();
  let responseCompleted = false;

  const cancelUpstreamOnDisconnect = () => {
    if (!responseCompleted && !res.writableEnded) {
      abortController.abort(new Error('Client disconnected during AI response.'));
    }
  };

  res.on('close', cancelUpstreamOnDisconnect);
  req.on('aborted', cancelUpstreamOnDisconnect);

  try {
    unifiedRequest.signal = abortController.signal;

    if (!wantsStream) {
      const { httpStatus, body } = await activeRegistry.executeCompletion(unifiedRequest);
      if (!res.writableEnded && !abortController.signal.aborted) {
        responseCompleted = true;
        res.status(httpStatus).json(body);
      }
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (payload: Record<string, unknown>) => {
      if (!res.writableEnded && !abortController.signal.aborted) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    for await (const evt of activeRegistry.executeStream(unifiedRequest)) {
      if (abortController.signal.aborted || res.writableEnded) {
        break;
      }
      writeEvent(evt as unknown as Record<string, unknown>);
    }

    responseCompleted = true;
    if (!res.writableEnded) {
      res.end();
    }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected error while processing chat request.';
    if (!res.headersSent) {
      res.status(500).json({ error: message });
    } else if (!res.writableEnded && !abortController.signal.aborted) {
      res.write(
        `data: ${JSON.stringify({
          type: 'error',
          mode: 'error',
          isLive: false,
          configured: false,
          errorCode: 'internal_error',
          error: message,
        })}\n\n`
      );
      res.end();
    }
  } finally {
    responseCompleted = true;
    res.off('close', cancelUpstreamOnDisconnect);
    req.off('aborted', cancelUpstreamOnDisconnect);
  }
}
