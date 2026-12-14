export interface CombinedAbortSignal {
  signal: AbortSignal;
  cleanup: () => void;
}

/**
 * Combines one or more AbortSignals into a single AbortSignal without leaking event listeners.
 */
export function combineAbortSignals(signals: Array<AbortSignal | undefined>): CombinedAbortSignal {
  const active = signals.filter((s): s is AbortSignal => Boolean(s));
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];

  for (const sig of active) {
    if (sig.aborted) {
      controller.abort(sig.reason);
      return {
        signal: controller.signal,
        cleanup: () => {},
      };
    }

    const onAbort = () => {
      controller.abort(sig.reason);
    };
    sig.addEventListener('abort', onAbort, { once: true });
    cleanups.push(() => sig.removeEventListener('abort', onAbort));
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      for (const fn of cleanups) {
        fn();
      }
    },
  };
}

export function createTimeoutSignal(timeoutMs: number): {
  signal: AbortSignal;
  clear: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const err = new Error(`Upstream request timed out after ${timeoutMs}ms.`);
    err.name = 'TimeoutError';
    controller.abort(err);
  }, timeoutMs);

  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
}

export function isAbortOrTimeoutError(err: unknown): {
  isAbort: boolean;
  isTimeout: boolean;
  message: string;
} {
  if (err && typeof err === 'object') {
    const name = 'name' in err ? String((err as { name?: unknown }).name || '') : '';
    const message = 'message' in err ? String((err as { message?: unknown }).message || '') : '';
    if (name === 'TimeoutError' || /timed out/i.test(message)) {
      return {
        isAbort: true,
        isTimeout: true,
        message: message || 'Upstream AI provider request timed out.',
      };
    }
    if (name === 'AbortError' || /aborted|disconnected/i.test(message)) {
      return {
        isAbort: true,
        isTimeout: false,
        message: message || 'Request was cancelled.',
      };
    }
  }

  return {
    isAbort: false,
    isTimeout: false,
    message: err instanceof Error ? err.message : 'Unexpected network error.',
  };
}
