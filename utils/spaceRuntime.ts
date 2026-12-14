import type { RepositoryFileRow } from '../types/database';

export type SpaceRuntimeCategory = 'browser-runtime' | 'external-runtime' | 'static-preview';

export type SpaceBrowserEngine = 'static-html' | 'gradio-lite' | 'pyodide' | 'webgpu' | 'none';

export interface SpaceConfigSpec {
  runtime?: string;
  sdk?: string;
  entryFile?: string;
  externalUrl?: string;
  title?: string;
  pythonPackages?: string[];
  description?: string;
}

export interface SpaceRuntimeAnalysis {
  category: SpaceRuntimeCategory;
  categoryLabel: 'Browser Runtime' | 'External Runtime' | 'Static Preview';
  engine: SpaceBrowserEngine;
  engineLabel: string;
  canRunInBrowser: boolean;
  entryFilePath: string | null;
  externalUrl: string | null;
  requiresWebGpu: boolean;
  webGpuSupportedInCurrentBrowser: boolean;
  sandboxPolicy: string;
  summary: string;
  configError?: string;
}

const SAFE_EXTERNAL_URL_REGEX = /^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?(?:\/.*)?$/;

export function sanitizeSafeExternalSpaceUrl(raw?: string | null): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed || !SAFE_EXTERNAL_URL_REGEX.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '0.0.0.0' ||
      parsed.hostname.endsWith('.local')
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isWebGpuBrowserSupported(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

export function analyzeSpaceRuntime(params: {
  sdk?: string | null;
  files: RepositoryFileRow[];
  spaceConfigText?: string | null;
  indexHtmlText?: string | null;
  appPyText?: string | null;
}): SpaceRuntimeAnalysis {
  const sdkLower = (params.sdk || '').trim().toLowerCase();
  const fileMap = new Map<string, RepositoryFileRow>();
  for (const f of params.files) {
    fileMap.set(f.file_path.toLowerCase(), f);
  }

  let config: SpaceConfigSpec | null = null;
  let configError: string | undefined;
  if (params.spaceConfigText) {
    try {
      const parsed = JSON.parse(params.spaceConfigText);
      if (parsed && typeof parsed === 'object') {
        config = parsed as SpaceConfigSpec;
      }
    } catch {
      configError = 'space.config.json contains invalid JSON and could not be parsed.';
    }
  }

  const externalUrl = sanitizeSafeExternalSpaceUrl(config?.externalUrl);
  const hasIndexHtml = fileMap.has('index.html');
  const hasAppPy = fileMap.has('app.py');
  const hasDockerfile = fileMap.has('dockerfile');
  const htmlLower = (params.indexHtmlText || '').toLowerCase();
  const pyLower = (params.appPyText || '').toLowerCase();
  const webGpuSupported = isWebGpuBrowserSupported();

  const runtimeOverride = (config?.runtime || config?.sdk || sdkLower || '').trim().toLowerCase();

  const looksLikeWebGpu =
    runtimeOverride === 'webgpu' ||
    htmlLower.includes('navigator.gpu') ||
    htmlLower.includes('@mlc-ai/web-llm') ||
    htmlLower.includes('@huggingface/transformers');

  const looksLikeGradioLite =
    runtimeOverride === 'gradio-lite' ||
    htmlLower.includes('@gradio/lite') ||
    htmlLower.includes('<gradio-lite') ||
    (hasAppPy && sdkLower === 'gradio-lite');

  const looksLikePyodide =
    runtimeOverride === 'pyodide' ||
    htmlLower.includes('pyodide') ||
    (hasAppPy && sdkLower === 'pyodide');

  if (externalUrl && !hasIndexHtml && !looksLikeGradioLite && !looksLikePyodide) {
    return {
      category: 'external-runtime',
      categoryLabel: 'External Runtime',
      engine: 'none',
      engineLabel: 'External Hosted Runtime',
      canRunInBrowser: false,
      entryFilePath: null,
      externalUrl,
      requiresWebGpu: false,
      webGpuSupportedInCurrentBrowser: webGpuSupported,
      sandboxPolicy: 'external-link-only',
      summary:
        'Configured with an external HTTPS Space URL. HuggingMind does not execute server-side code for this Space.',
      configError,
    };
  }

  if (looksLikeGradioLite && (hasIndexHtml || hasAppPy)) {
    return {
      category: 'browser-runtime',
      categoryLabel: 'Browser Runtime',
      engine: 'gradio-lite',
      engineLabel: 'Gradio-Lite (Browser Wasm)',
      canRunInBrowser: true,
      entryFilePath: hasIndexHtml ? 'index.html' : 'app.py',
      externalUrl,
      requiresWebGpu: false,
      webGpuSupportedInCurrentBrowser: webGpuSupported,
      sandboxPolicy: 'sandbox="allow-scripts allow-forms" (no allow-same-origin)',
      summary:
        'Runs client-side inside an isolated browser sandbox via @gradio/lite WebAssembly without server execution.',
      configError,
    };
  }

  if (looksLikePyodide && (hasIndexHtml || hasAppPy)) {
    return {
      category: 'browser-runtime',
      categoryLabel: 'Browser Runtime',
      engine: 'pyodide',
      engineLabel: 'Pyodide (Browser Python Wasm)',
      canRunInBrowser: true,
      entryFilePath: hasIndexHtml ? 'index.html' : 'app.py',
      externalUrl,
      requiresWebGpu: false,
      webGpuSupportedInCurrentBrowser: webGpuSupported,
      sandboxPolicy: 'sandbox="allow-scripts allow-forms" (no allow-same-origin)',
      summary:
        'Executes pure Python inside a sandboxed WebAssembly Pyodide runtime in your browser.',
      configError,
    };
  }

  if (hasIndexHtml && looksLikeWebGpu) {
    return {
      category: 'browser-runtime',
      categoryLabel: 'Browser Runtime',
      engine: 'webgpu',
      engineLabel: 'WebGPU Browser App',
      canRunInBrowser: true,
      entryFilePath: 'index.html',
      externalUrl,
      requiresWebGpu: true,
      webGpuSupportedInCurrentBrowser: webGpuSupported,
      sandboxPolicy: 'sandbox="allow-scripts allow-forms" (no allow-same-origin)',
      summary: webGpuSupported
        ? 'Runs client-side in an isolated browser sandbox with WebGPU hardware acceleration available.'
        : 'Designed for Browser WebGPU, which is unavailable or disabled in your current browser.',
      configError,
    };
  }

  if (hasIndexHtml || sdkLower === 'static') {
    const hasCustomJs = fileMap.has('app.js') || fileMap.has('script.js') || htmlLower.includes('<script');
    return {
      category: hasCustomJs ? 'browser-runtime' : 'static-preview',
      categoryLabel: hasCustomJs ? 'Browser Runtime' : 'Static Preview',
      engine: hasIndexHtml ? 'static-html' : 'none',
      engineLabel: hasCustomJs ? 'Sandboxed HTML/CSS/JS' : 'Static HTML/CSS Preview',
      canRunInBrowser: hasIndexHtml,
      entryFilePath: hasIndexHtml ? 'index.html' : null,
      externalUrl,
      requiresWebGpu: false,
      webGpuSupportedInCurrentBrowser: webGpuSupported,
      sandboxPolicy: 'sandbox="allow-scripts allow-forms" (no allow-same-origin)',
      summary: hasIndexHtml
        ? 'Renders HTML, CSS, and client-side JavaScript inside a strict sandboxed iframe with an opaque origin.'
        : 'Static Space selected. Upload an index.html file to enable live sandboxed preview.',
      configError,
    };
  }

  // Honest detection for server-only SDKs (Gradio server / Streamlit / Docker)
  const needsServer =
    sdkLower === 'docker' ||
    sdkLower === 'streamlit' ||
    sdkLower === 'gradio' ||
    hasDockerfile ||
    (hasAppPy && (pyLower.includes('import gradio') || pyLower.includes('import streamlit')));

  return {
    category: 'external-runtime',
    categoryLabel: 'External Runtime',
    engine: 'none',
    engineLabel:
      sdkLower === 'docker'
        ? 'Docker Container (External Only)'
        : sdkLower === 'streamlit'
          ? 'Streamlit Server (External Only)'
          : needsServer
            ? 'Python Server Runtime (External Only)'
            : 'No Browser Entry File',
    canRunInBrowser: false,
    entryFilePath: hasAppPy ? 'app.py' : hasDockerfile ? 'Dockerfile' : null,
    externalUrl,
    requiresWebGpu: false,
    webGpuSupportedInCurrentBrowser: webGpuSupported,
    sandboxPolicy: 'server-execution-disabled',
    summary: needsServer
      ? 'This Space requires a server-side Python/Docker runtime. HuggingMind never executes untrusted user server code on its API servers — download files to run locally, switch to Gradio-Lite/Pyodide/Static HTML, or link an external HTTPS runtime.'
      : 'Upload index.html (or app.py configured for Pyodide / Gradio-Lite) to run a live browser preview.',
    configError,
  };
}

/**
 * Builds a sandboxed srcDoc for safe browser execution (NO allow-same-origin).
 */
export function buildSandboxedSpaceSrcDoc(params: {
  engine: SpaceBrowserEngine;
  indexHtml?: string | null;
  cssText?: string | null;
  jsText?: string | null;
  appPyText?: string | null;
  title: string;
}): string {
  const safeTitle = params.title.replace(/[<>&"']/g, '');

  if (params.engine === 'gradio-lite' && !params.indexHtml && params.appPyText) {
    const escapedPy = params.appPyText.replace(/<\/gradio-lite>/gi, '<\\/gradio-lite>');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <script type="module" crossorigin src="https://cdn.jsdelivr.net/npm/@gradio/lite/dist/lite.js"></script>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@gradio/lite/dist/lite.css" />
  <style>body{margin:0;padding:16px;font-family:system-ui,-apple-system,sans-serif;background:#fff;color:#111;}</style>
</head>
<body>
  <gradio-lite>
${escapedPy}
  </gradio-lite>
</body>
</html>`;
  }

  if (params.engine === 'pyodide' && !params.indexHtml && params.appPyText) {
    const encodedPy = JSON.stringify(params.appPyText);
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <script src="https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js"></script>
  <style>
    body{margin:0;padding:16px;font-family:system-ui,-apple-system,sans-serif;background:#f9fafb;color:#111827;}
    pre{background:#111827;color:#f3f4f6;padding:14px;border-radius:10px;overflow:auto;font-size:13px;line-height:1.5;}
    .status{font-size:12px;color:#4b5563;margin-bottom:10px;}
  </style>
</head>
<body>
  <div id="status" class="status">Initializing Pyodide WebAssembly runtime in sandbox...</div>
  <pre id="output"></pre>
  <script>
    (async () => {
      const statusEl = document.getElementById('status');
      const outputEl = document.getElementById('output');
      try {
        const pyodide = await loadPyodide();
        pyodide.setStdout({ batched: (msg) => { outputEl.textContent += msg + '\\n'; } });
        pyodide.setStderr({ batched: (msg) => { outputEl.textContent += '[stderr] ' + msg + '\\n'; } });
        statusEl.textContent = 'Running app.py in browser WebAssembly...';
        await pyodide.runPythonAsync(${encodedPy});
        statusEl.textContent = 'Completed execution in sandboxed Pyodide.';
      } catch (err) {
        statusEl.textContent = 'Execution error';
        outputEl.textContent += '\\n' + String(err);
      }
    })();
  </script>
</body>
</html>`;
  }

  let html = params.indexHtml || '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p>Empty index.html</p></body></html>';

  // Inline uploaded stylesheet & script cleanly when referenced via styles.css / app.js
  if (params.cssText) {
    const styleTag = `<style>\n${params.cssText.replace(/<\/style>/gi, '<\\/style>')}\n</style>`;
    if (html.includes('</head>')) {
      html = html.replace('</head>', `${styleTag}\n</head>`);
    } else {
      html = `${styleTag}\n${html}`;
    }
  }

  if (params.jsText) {
    const scriptTag = `<script>\n${params.jsText.replace(/<\/script>/gi, '<\\/script>')}\n</script>`;
    if (html.includes('</body>')) {
      html = html.replace('</body>', `${scriptTag}\n</body>`);
    } else {
      html = `${html}\n${scriptTag}`;
    }
  }

  return html;
}

export const STARTER_SPACE_TEMPLATES: Record<
  'static' | 'gradio-lite' | 'pyodide' | 'webgpu',
  Array<{ filePath: string; content: string; mimeType: string }>
> = {
  static: [
    {
      filePath: 'index.html',
      mimeType: 'text/html; charset=utf-8',
      content: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>HuggingMind Interactive Space</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 24px; background: #f8fafc; color: #0f172a; }
    .card { max-width: 560px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 20px; }
    textarea { width: 100%; box-sizing: border-box; padding: 10px; border: 1px solid #cbd5e1; border-radius: 8px; font: inherit; }
    button { margin-top: 10px; padding: 9px 16px; border-radius: 8px; border: 0; background: #111827; color: #fff; font-weight: 600; cursor: pointer; }
    .out { margin-top: 14px; padding: 12px; border-radius: 8px; background: #f1f5f9; font-family: monospace; font-size: 13px; }
  </style>
</head>
<body>
  <div class="card">
    <h1 style="margin:0 0 6px;font-size:20px;">Text Tokenizer &amp; Metrics Inspector</h1>
    <p style="margin:0 0 14px;font-size:14px;color:#475569;">Runs 100% locally in a sandboxed iframe.</p>
    <textarea id="input" rows="4" placeholder="Paste any prompt or text...">HuggingMind Spaces run safely in the browser.</textarea>
    <button id="analyze" type="button">Analyze Text</button>
    <div id="result" class="out">Ready.</div>
  </div>
  <script>
    const btn = document.getElementById('analyze');
    const inp = document.getElementById('input');
    const out = document.getElementById('result');
    function run() {
      const text = inp.value || '';
      const words = text.trim() ? text.trim().split(/\\s+/).length : 0;
      const chars = text.length;
      const estTokens = Math.ceil(chars / 4);
      out.textContent = 'Words: ' + words + ' | Characters: ' + chars + ' | Est. Tokens: ~' + estTokens;
    }
    btn.addEventListener('click', run);
    run();
  </script>
</body>
</html>
`,
    },
  ],
  'gradio-lite': [
    {
      filePath: 'app.py',
      mimeType: 'text/x-python; charset=utf-8',
      content: `import gradio as gr

def summarize_stats(text: str) -> str:
    words = len(text.split())
    return f"Characters: {len(text)}\\nWords: {words}"

demo = gr.Interface(
    fn=summarize_stats,
    inputs=gr.Textbox(label="Input Text", value="Hello from HuggingMind Gradio-Lite!"),
    outputs=gr.Textbox(label="Analysis"),
    title="Browser Gradio-Lite Space",
)
demo.launch()
`,
    },
  ],
  pyodide: [
    {
      filePath: 'app.py',
      mimeType: 'text/x-python; charset=utf-8',
      content: `import math, statistics

samples = [12.4, 15.1, 14.8, 19.2, 16.5]
print("Pyodide Browser Python Space")
print("Mean:", round(statistics.mean(samples), 3))
print("StdDev:", round(statistics.pstdev(samples), 3))
print("Sqrt(2):", round(math.sqrt(2), 6))
`,
    },
  ],
  webgpu: [
    {
      filePath: 'index.html',
      mimeType: 'text/html; charset=utf-8',
      content: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>WebGPU Capability Check Space</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 24px; background: #0f172a; color: #f8fafc; }
    .box { max-width: 560px; margin: 0 auto; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; }
    code { color: #38bdf8; }
  </style>
</head>
<body>
  <div class="box">
    <h1 style="margin:0 0 8px;font-size:19px;">WebGPU Browser Adapter</h1>
    <p id="status" style="font-size:14px;color:#cbd5e1;">Inspecting navigator.gpu...</p>
  </div>
  <script>
    (async () => {
      const el = document.getElementById('status');
      if (!('gpu' in navigator)) {
        el.textContent = 'WebGPU is not enabled in this browser environment.';
        return;
      }
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) {
          el.textContent = 'navigator.gpu is present, but no hardware WebGPU adapter was returned.';
          return;
        }
        el.textContent = 'WebGPU adapter acquired cleanly in sandboxed browser runtime.';
      } catch (err) {
        el.textContent = 'WebGPU adapter error: ' + String(err);
      }
    })();
  </script>
</body>
</html>
`,
    },
  ],
};
