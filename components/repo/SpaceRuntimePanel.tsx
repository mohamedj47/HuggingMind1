import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  LayoutGrid,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  RefreshCw,
  Shield,
  Sparkles,
} from 'lucide-react';
import {
  fetchRepositoryFileText,
  uploadRepositoryTextFile,
} from '../../services/repositoryService';
import type {
  RepositoryFileRow,
  RepositoryRow,
  RepositoryVersionRow,
} from '../../types/database';
import {
  STARTER_SPACE_TEMPLATES,
  analyzeSpaceRuntime,
  buildSandboxedSpaceSrcDoc,
} from '../../utils/spaceRuntime';

interface SpaceRuntimePanelProps {
  repository: RepositoryRow;
  ownerUsername: string;
  activeVersion: RepositoryVersionRow | null;
  files: RepositoryFileRow[];
  isOwner: boolean;
  onFilesUpdated: () => Promise<void> | void;
}

export const SpaceRuntimePanel: React.FC<SpaceRuntimePanelProps> = ({
  repository,
  ownerUsername,
  activeVersion,
  files,
  isOwner,
  onFilesUpdated,
}) => {
  const [spaceConfigText, setSpaceConfigText] = useState<string | null>(null);
  const [indexHtmlText, setIndexHtmlText] = useState<string | null>(null);
  const [cssText, setCssText] = useState<string | null>(null);
  const [jsText, setJsText] = useState<string | null>(null);
  const [appPyText, setAppPyText] = useState<string | null>(null);
  const [loadingRuntime, setLoadingRuntime] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [creatingTemplate, setCreatingTemplate] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);

  const fileLookup = useMemo(() => {
    const map = new Map<string, RepositoryFileRow>();
    for (const f of files) {
      map.set(f.file_path.toLowerCase(), f);
    }
    return map;
  }, [files]);

  const loadRuntimeFiles = useCallback(async () => {
    const configRow = fileLookup.get('space.config.json');
    const htmlRow = fileLookup.get('index.html');
    const cssRow = fileLookup.get('styles.css') ?? fileLookup.get('style.css');
    const jsRow = fileLookup.get('app.js') ?? fileLookup.get('script.js');
    const pyRow = fileLookup.get('app.py');

    if (!configRow && !htmlRow && !pyRow) {
      setSpaceConfigText(null);
      setIndexHtmlText(null);
      setCssText(null);
      setJsText(null);
      setAppPyText(null);
      setLoadingRuntime(false);
      return;
    }

    setLoadingRuntime(true);
    try {
      const fetchOptional = async (row?: RepositoryFileRow) => {
        if (!row) return null;
        const res = await fetchRepositoryFileText({
          repositoryId: repository.id,
          fileId: row.id,
          maxBytes: 1024 * 1024,
        });
        return res.text;
      };

      const [cfg, html, css, js, py] = await Promise.all([
        fetchOptional(configRow),
        fetchOptional(htmlRow),
        fetchOptional(cssRow),
        fetchOptional(jsRow),
        fetchOptional(pyRow),
      ]);

      setSpaceConfigText(cfg);
      setIndexHtmlText(html);
      setCssText(css);
      setJsText(js);
      setAppPyText(py);
    } finally {
      setLoadingRuntime(false);
    }
  }, [repository.id, fileLookup]);

  useEffect(() => {
    void loadRuntimeFiles();
  }, [loadRuntimeFiles]);

  const analysis = useMemo(
    () =>
      analyzeSpaceRuntime({
        sdk: repository.sdk,
        files,
        spaceConfigText,
        indexHtmlText,
        appPyText,
      }),
    [repository.sdk, files, spaceConfigText, indexHtmlText, appPyText]
  );

  const srcDoc = useMemo(() => {
    if (!analysis.canRunInBrowser) return '';
    return buildSandboxedSpaceSrcDoc({
      engine: analysis.engine,
      indexHtml: indexHtmlText,
      cssText,
      jsText,
      appPyText,
      title: repository.name,
    });
  }, [analysis.canRunInBrowser, analysis.engine, indexHtmlText, cssText, jsText, appPyText, repository.name]);

  const shareUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/spaces/${encodeURIComponent(ownerUsername)}/${encodeURIComponent(repository.slug)}`
      : `/spaces/${ownerUsername}/${repository.slug}`;

  const handleCopyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1500);
    } catch {
      // Clipboard blocked
    }
  };

  const handleApplyStarterTemplate = async (
    templateKey: 'static' | 'gradio-lite' | 'pyodide' | 'webgpu'
  ) => {
    if (!isOwner || !activeVersion || creatingTemplate) return;
    setCreatingTemplate(templateKey);
    setTemplateError(null);
    try {
      const entries = STARTER_SPACE_TEMPLATES[templateKey];
      for (const entry of entries) {
        await uploadRepositoryTextFile({
          repositoryId: repository.id,
          versionId: activeVersion.id,
          filePath: entry.filePath,
          content: entry.content,
          mimeType: entry.mimeType,
        });
      }
      await onFilesUpdated();
      setReloadNonce((n) => n + 1);
    } catch (err) {
      setTemplateError(
        err instanceof Error ? err.message : 'Unable to initialize starter Space files.'
      );
    } finally {
      setCreatingTemplate(null);
    }
  };

  return (
    <section
      className={
        fullscreen
          ? 'fixed inset-4 z-50 flex flex-col rounded-2xl border border-gray-300 bg-white p-5 shadow-2xl'
          : 'rounded-2xl border border-gray-200 bg-white p-6 space-y-4'
      }
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <LayoutGrid className="h-4 w-4 text-blue-600" aria-hidden="true" />
            <h2 className="text-base font-semibold text-gray-900">Space Application Runtime</h2>
            <span className="font-mono text-xs font-medium text-blue-700">
              · {analysis.categoryLabel} · {analysis.engineLabel}
            </span>
          </div>
          <p className="mt-1 text-xs text-gray-600">{analysis.summary}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyShareLink}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
          >
            {copiedLink ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" />
                <span className="text-emerald-700">Link copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Share Space</span>
              </>
            )}
          </button>

          {analysis.canRunInBrowser && (
            <>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Restart</span>
              </button>

              <button
                type="button"
                onClick={() => setFullscreen((prev) => !prev)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
              >
                {fullscreen ? (
                  <>
                    <Minimize2 className="h-3.5 w-3.5" />
                    <span>Exit Fullscreen</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-3.5 w-3.5" />
                    <span>Fullscreen</span>
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {analysis.configError && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          {analysis.configError}
        </div>
      )}

      {analysis.requiresWebGpu && !analysis.webGpuSupportedInCurrentBrowser && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            WebGPU (<code className="font-mono">navigator.gpu</code>) is not supported or enabled in
            this browser session. The sandboxed page will still render its capability diagnostics.
          </span>
        </div>
      )}

      {loadingRuntime ? (
        <div className="flex h-64 items-center justify-center rounded-xl border border-gray-200 bg-gray-50 text-xs text-gray-600">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          <span>Loading Space runtime bundle...</span>
        </div>
      ) : analysis.canRunInBrowser ? (
        <div className={fullscreen ? 'mt-4 flex flex-1 flex-col gap-2' : 'space-y-2'}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-500">
            <span className="inline-flex items-center gap-1">
              <Shield className="h-3.5 w-3.5 text-emerald-600" />
              <span>{analysis.sandboxPolicy}</span>
            </span>
            {analysis.entryFilePath && (
              <span className="font-mono">Entry: {analysis.entryFilePath}</span>
            )}
          </div>

          <iframe
            key={`${repository.id}-${activeVersion?.id || 'latest'}-${reloadNonce}`}
            title={`${repository.name} Space Sandbox`}
            sandbox="allow-scripts allow-forms"
            srcDoc={srcDoc}
            className={`w-full rounded-xl border border-gray-200 bg-white ${
              fullscreen ? 'flex-1' : 'h-[480px]'
            }`}
          />
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-gray-200 bg-gray-50 p-6 space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-gray-900">
              <Play className="h-4 w-4 text-blue-600" />
              <span>{analysis.engineLabel}</span>
            </div>
            <p className="text-xs leading-relaxed text-gray-600">{analysis.summary}</p>
          </div>

          {analysis.externalUrl && (
            <div>
              <a
                href={analysis.externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>Open External Hosted Space</span>
              </a>
            </div>
          )}

          {isOwner && activeVersion && (
            <div className="border-t border-gray-200 pt-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-800">
                <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
                <span>Initialize a Browser-Runnable Space Starter ({activeVersion.version_tag})</span>
              </div>
              {templateError && (
                <p className="text-xs font-medium text-red-700">{templateError}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: 'static', label: 'Static HTML/CSS/JS' },
                    { id: 'gradio-lite', label: 'Gradio-Lite (Wasm)' },
                    { id: 'pyodide', label: 'Pyodide Python (Wasm)' },
                    { id: 'webgpu', label: 'WebGPU Diagnostics' },
                  ] as const
                ).map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    disabled={Boolean(creatingTemplate)}
                    onClick={() => handleApplyStarterTemplate(tpl.id)}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-100 disabled:opacity-50 whitespace-nowrap"
                  >
                    {creatingTemplate === tpl.id && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    <span>Create {tpl.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
