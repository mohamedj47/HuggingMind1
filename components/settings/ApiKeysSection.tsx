import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Edit3,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import type { AIModelsResponse, ModelCapabilityMetadata } from '../../types/ai';
import {
  API_KEY_SCOPE_DEFINITIONS,
  type ApiKeyScope,
  type PublicApiKeyRecord,
} from '../../types/apiKeys';

type ExpirationOption = 'never' | '30' | '90' | '365';

interface ApiKeysSectionProps {
  onNavigate?: (path: string) => void;
}

function formatShortDate(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function getKeyStatus(key: PublicApiKeyRecord): {
  label: 'Active' | 'Revoked' | 'Expired';
  textClass: string;
} {
  if (key.revokedAt) {
    return { label: 'Revoked', textClass: 'text-red-700 font-semibold' };
  }
  if (key.expiresAt && new Date(key.expiresAt).getTime() <= Date.now()) {
    return { label: 'Expired', textClass: 'text-amber-700 font-semibold' };
  }
  return { label: 'Active', textClass: 'text-emerald-700 font-semibold' };
}

export const ApiKeysSection: React.FC<ApiKeysSectionProps> = ({ onNavigate }) => {
  const { session } = useAuth();
  const accessToken = session?.access_token || '';

  const [keys, setKeys] = useState<PublicApiKeyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [schemaSetup, setSchemaSetup] = useState<{
    migrationPath: string;
    supabaseSqlEditorUrl: string | null;
    migrationSql: string | null;
  } | null>(null);
  const [copiedMigrationSql, setCopiedMigrationSql] = useState(false);
  const [capabilities, setCapabilities] = useState<{
    hashSecretConfigured: boolean;
    adminClientConfigured: boolean;
    issuanceEnabled: boolean;
    verificationEnabled: boolean;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create form state
  const [createName, setCreateName] = useState('');
  const [createScopes, setCreateScopes] = useState<ApiKeyScope[]>(['read:models', 'read:inference']);
  const [expiration, setExpiration] = useState<ExpirationOption>('90');
  const [creating, setCreating] = useState(false);

  // One-time plaintext reveal after creation
  const [revealedKey, setRevealedKey] = useState<{
    name: string;
    plaintextKey: string;
    keyPrefix: string;
  } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Inline edit name state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);

  // Inline edit scopes state
  const [editingScopesId, setEditingScopesId] = useState<string | null>(null);
  const [editScopesValue, setEditScopesValue] = useState<ApiKeyScope[]>([]);

  // Inline revoke confirmation state (no window.confirm)
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  // Optional live key verification check
  const [verifyInput, setVerifyInput] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<{
    valid: boolean;
    message: string;
  } | null>(null);

  // Gateway integration snippet state
  const [sdkLang, setSdkLang] = useState<'python' | 'js' | 'curl'>('python');
  const [copiedSdk, setCopiedSdk] = useState(false);
  const [liveModels, setLiveModels] = useState<ModelCapabilityMetadata[]>([]);

  const captureSchemaSetupIfNeeded = (data: Record<string, unknown> | null): boolean => {
    if (
      data &&
      (data.code === 'SCHEMA_MISSING' ||
        (typeof data.error === 'string' &&
          data.error.includes('public.api_keys') &&
          data.error.includes('schema cache')))
    ) {
      setSchemaSetup({
        migrationPath:
          typeof data.migrationPath === 'string'
            ? data.migrationPath
            : 'supabase/migrations/202611250001_api_keys.sql',
        supabaseSqlEditorUrl:
          typeof data.supabaseSqlEditorUrl === 'string' ? data.supabaseSqlEditorUrl : null,
        migrationSql: typeof data.migrationSql === 'string' ? data.migrationSql : null,
      });
      return true;
    }
    return false;
  };

  const loadKeys = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/keys', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        captureSchemaSetupIfNeeded(data);
        throw new Error(data?.error || `Failed to load API keys (${res.status}).`);
      }
      setSchemaSetup(null);
      setKeys(Array.isArray(data?.keys) ? data.keys : []);
      if (data?.capabilities && typeof data.capabilities === 'object') {
        setCapabilities({
          hashSecretConfigured: Boolean(data.capabilities.hashSecretConfigured),
          adminClientConfigured: Boolean(data.capabilities.adminClientConfigured),
          issuanceEnabled: Boolean(data.capabilities.issuanceEnabled),
          verificationEnabled: Boolean(data.capabilities.verificationEnabled),
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load HuggingMind API keys.');
    } finally {
      setLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    loadKeys();
  }, [loadKeys]);

  useEffect(() => {
    let active = true;
    fetch('/api/ai/models')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: AIModelsResponse | null) => {
        if (!active || !data?.liveAvailable || !Array.isArray(data.models)) return;
        setLiveModels(data.models.filter((m) => m.isLive && m.chatCapable));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-huggingmind-host';
  const exampleModelId =
    liveModels[0] ? `${liveModels[0].provider}/${liveModels[0].id}` : '<provider>/<model_id>';

  const sdkSnippets = useMemo(() => {
    const tokenPlaceholder = revealedKey?.plaintextKey || 'hm_live_YOUR_API_KEY';
    const baseUrl = `${origin}/api/v1`;
    return {
      python: [
        'from openai import OpenAI',
        '',
        'client = OpenAI(',
        `    base_url="${baseUrl}",`,
        `    api_key="${tokenPlaceholder}",`,
        ')',
        '',
        '# 1. Discover runnable models on your configured providers',
        'models = client.models.list()',
        'print([m.id for m in models.data[:5]])',
        '',
        '# 2. Run Chat Completions',
        'response = client.chat.completions.create(',
        `    model="${exampleModelId}",`,
        '    messages=[{"role": "user", "content": "Hello from HuggingMind!"}],',
        '    temperature=0.7,',
        ')',
        'print(response.choices[0].message.content)',
      ].join('\n'),
      js: [
        '// Works with OpenAI JS SDK or standard fetch (requires read:inference scope)',
        `const response = await fetch("${baseUrl}/chat/completions", {`,
        '  method: "POST",',
        '  headers: {',
        '    "Content-Type": "application/json",',
        `    Authorization: "Bearer ${tokenPlaceholder}",`,
        '  },',
        '  body: JSON.stringify({',
        `    model: "${exampleModelId}",`,
        '    messages: [{ role: "user", content: "Hello from HuggingMind!" }],',
        '    temperature: 0.7,',
        '    stream: false,',
        '  }),',
        '});',
        'const data = await response.json();',
        'console.log(data.choices?.[0]?.message?.content);',
      ].join('\n'),
      curl: [
        '# 1. List available live models',
        `curl -s "${baseUrl}/models" \\`,
        `  -H "Authorization: Bearer ${tokenPlaceholder}"`,
        '',
        '# 2. Create a Chat Completion (supports stream: true for SSE)',
        `curl -X POST "${baseUrl}/chat/completions" \\`,
        '  -H "Content-Type: application/json" \\',
        `  -H "Authorization: Bearer ${tokenPlaceholder}" \\`,
        '  -d \'{',
        `    "model": "${exampleModelId}",`,
        '    "messages": [{"role": "user", "content": "Hello from HuggingMind!"}],',
        '    "stream": false',
        '  }\'',
      ].join('\n'),
    };
  }, [origin, exampleModelId, revealedKey?.plaintextKey]);

  const handleCopySdkSnippet = async () => {
    try {
      await navigator.clipboard.writeText(sdkSnippets[sdkLang]);
      setCopiedSdk(true);
      window.setTimeout(() => setCopiedSdk(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const toggleCreateScope = (scope: ApiKeyScope) => {
    setCreateScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  };

  const toggleEditScope = (scope: ApiKeyScope) => {
    setEditScopesValue((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || creating) return;
    setError(null);
    setNotice(null);

    const trimmedName = createName.trim();
    if (!trimmedName) {
      setError('Please enter a descriptive name for the API key.');
      return;
    }
    if (createScopes.length === 0) {
      setError('Select at least one permission scope.');
      return;
    }

    setCreating(true);
    try {
      const expiresInDays = expiration === 'never' ? null : Number(expiration);
      const res = await fetch('/api/keys', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          name: trimmedName,
          scopes: createScopes,
          expiresInDays,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        captureSchemaSetupIfNeeded(data);
        throw new Error(data?.error || `Unable to create API key (${res.status}).`);
      }

      if (data?.apiKey && data?.plaintextKey) {
        setSchemaSetup(null);
        setKeys((prev) => [data.apiKey, ...prev]);
        setRevealedKey({
          name: data.apiKey.name,
          plaintextKey: data.plaintextKey,
          keyPrefix: data.apiKey.keyPrefix,
        });
        setCopiedSecret(false);
        setCreateName('');
        setNotice(`API key "${data.apiKey.name}" created. Copy it now — it will not be shown again.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create API key.');
    } finally {
      setCreating(false);
    }
  };

  const handleCopyPlaintext = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSaveRename = async (keyId: string) => {
    if (!accessToken || savingId) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setError('Key name cannot be empty.');
      return;
    }
    setSavingId(keyId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/keys/${encodeURIComponent(keyId)}/name`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || `Unable to rename API key (${res.status}).`);
      }
      if (data?.apiKey) {
        setKeys((prev) => prev.map((k) => (k.id === keyId ? data.apiKey : k)));
        setNotice(`Renamed key to "${data.apiKey.name}".`);
      }
      setRenamingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to rename API key.');
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveScopes = async (keyId: string) => {
    if (!accessToken || savingId) return;
    if (editScopesValue.length === 0) {
      setError('Select at least one permission scope.');
      return;
    }
    setSavingId(keyId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/keys/${encodeURIComponent(keyId)}/scopes`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ scopes: editScopesValue }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || `Unable to update scopes (${res.status}).`);
      }
      if (data?.apiKey) {
        setKeys((prev) => prev.map((k) => (k.id === keyId ? data.apiKey : k)));
        setNotice(`Updated scopes for "${data.apiKey.name}".`);
      }
      setEditingScopesId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update API key scopes.');
    } finally {
      setSavingId(null);
    }
  };

  const handleRevoke = async (keyId: string) => {
    if (!accessToken || savingId) return;
    setSavingId(keyId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/keys/${encodeURIComponent(keyId)}/revoke`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || `Unable to revoke API key (${res.status}).`);
      }
      if (data?.apiKey) {
        setKeys((prev) => prev.map((k) => (k.id === keyId ? data.apiKey : k)));
        setNotice(`Revoked API key "${data.apiKey.name}".`);
      }
      setConfirmRevokeId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke API key.');
    } finally {
      setSavingId(null);
    }
  };

  const handleVerifyKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyInput.trim() || verifying) return;
    setVerifying(true);
    setVerifyResult(null);
    try {
      const res = await fetch('/api/keys/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ apiKey: verifyInput.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.valid) {
        setVerifyResult({
          valid: true,
          message: `Valid key "${data.key.name}" (${data.key.keyPrefix}...) with scopes: ${(data.key.scopes || []).join(', ')}.`,
        });
      } else {
        setVerifyResult({
          valid: false,
          message: data?.error || `Verification failed (${res.status}).`,
        });
      }
    } catch {
      setVerifyResult({
        valid: false,
        message: 'Unable to reach /api/keys/verify.',
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleCopyMigrationSql = async () => {
    if (!schemaSetup?.migrationSql) return;
    try {
      await navigator.clipboard.writeText(schemaSetup.migrationSql);
      setCopiedMigrationSql(true);
      window.setTimeout(() => setCopiedMigrationSql(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="space-y-6">
      {schemaSetup ? (
        <section className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
            <div className="space-y-1">
              <h2 className="font-semibold text-gray-900">
                Database migration required for API Keys (<code className="font-mono">public.api_keys</code>)
              </h2>
              <p className="text-xs leading-relaxed text-amber-900">
                Your Supabase database is connected, but the new migration{' '}
                <code className="rounded bg-amber-100 px-1 py-0.5 font-mono">{schemaSetup.migrationPath}</code>{' '}
                has not been executed on the remote project yet. Apply it in Supabase SQL Editor (or run{' '}
                <code className="rounded bg-amber-100 px-1 py-0.5 font-mono">npm run supabase:migrate</code>), then click Retry.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {schemaSetup.migrationSql && (
              <button
                type="button"
                onClick={handleCopyMigrationSql}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
              >
                {copiedMigrationSql ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedMigrationSql ? 'SQL Copied' : 'Copy SQL Migration'}</span>
              </button>
            )}
            {schemaSetup.supabaseSqlEditorUrl && (
              <a
                href={schemaSetup.supabaseSqlEditorUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-900 hover:bg-amber-100/60 whitespace-nowrap"
              >
                <span>Open Supabase SQL Editor</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            <button
              type="button"
              onClick={loadKeys}
              disabled={loading}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3.5 py-1.5 text-xs font-medium text-gray-800 hover:bg-amber-100/60 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Retry Connection</span>
            </button>
          </div>

          {schemaSetup.migrationSql && (
            <details className="rounded-lg border border-amber-200 bg-white/90 p-3">
              <summary className="cursor-pointer text-xs font-medium text-gray-800">
                View SQL migration (<code className="font-mono">{schemaSetup.migrationPath}</code>)
              </summary>
              <pre className="mt-2 max-h-60 overflow-auto rounded bg-gray-950 p-3 font-mono text-[11px] text-gray-100">
                {schemaSetup.migrationSql}
              </pre>
            </details>
          )}
        </section>
      ) : (
        error && (
          <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )
      )}

      {!schemaSetup && capabilities && !capabilities.issuanceEnabled && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <div className="space-y-1">
            <p className="font-semibold text-gray-900">
              API Key issuance and verification are currently paused (fail-closed)
            </p>
            <p className="text-amber-900">
              Configure server-only environment variables{' '}
              {!capabilities.hashSecretConfigured && (
                <code className="rounded bg-amber-100 px-1 py-0.5 font-mono">API_KEY_HASH_SECRET</code>
              )}
              {!capabilities.hashSecretConfigured && !capabilities.adminClientConfigured && ' and '}
              {!capabilities.adminClientConfigured && (
                <code className="rounded bg-amber-100 px-1 py-0.5 font-mono">SUPABASE_SECRET_KEY</code>
              )}{' '}
              on the backend server to enable creating, updating, revoking, and verifying{' '}
              <code className="font-mono">hm_live_...</code> keys.
            </p>
          </div>
        </div>
      )}

      {notice && !revealedKey && (
        <div className="flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
          <span>{notice}</span>
        </div>
      )}

      {revealedKey && (
        <section
          aria-live="polite"
          className="rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h3 className="font-semibold text-gray-900">
                Save your new HuggingMind API key: {revealedKey.name}
              </h3>
              <p className="text-xs text-amber-900">
                For security, HuggingMind stores only a cryptographic hash and cannot display this secret key again after you leave or dismiss this banner.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRevealedKey(null)}
              aria-label="Dismiss key reveal"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-amber-900 hover:bg-amber-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg border border-amber-200 bg-white px-3 py-2 font-mono text-xs text-gray-900 select-all">
              {revealedKey.plaintextKey}
            </code>
            <button
              type="button"
              onClick={() => handleCopyPlaintext(revealedKey.plaintextKey)}
              className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
            >
              {copiedSecret ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedSecret ? 'Copied' : 'Copy Key'}</span>
            </button>
          </div>
        </section>
      )}

      {/* Create Key Form */}
      <form
        onSubmit={handleCreateSubmit}
        className="space-y-4 rounded-xl border border-gray-200 bg-white p-6"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-gray-700" />
            <div>
              <h2 className="text-base font-semibold text-gray-900">Create New API Key</h2>
              <p className="text-xs text-gray-500">
                Issue an independent HuggingMind API key scoped to your account permissions.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor="api-key-name" className="mb-1.5 block text-xs font-semibold text-gray-700">
              Key Name
            </label>
            <input
              id="api-key-name"
              type="text"
              maxLength={80}
              required
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              placeholder="e.g. Production Inference Client"
              className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="api-key-expiration"
              className="mb-1.5 block text-xs font-semibold text-gray-700"
            >
              Expiration
            </label>
            <select
              id="api-key-expiration"
              value={expiration}
              onChange={(e) => setExpiration(e.target.value as ExpirationOption)}
              className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
            >
              <option value="30">30 days</option>
              <option value="90">90 days</option>
              <option value="365">1 year</option>
              <option value="never">No expiration</option>
            </select>
          </div>
        </div>

        <div>
          <p className="mb-2 text-xs font-semibold text-gray-700">Permission Scopes</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {API_KEY_SCOPE_DEFINITIONS.map((scopeDef) => {
              const checked = createScopes.includes(scopeDef.id);
              return (
                <label
                  key={scopeDef.id}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-xs transition-colors ${
                    checked
                      ? 'border-gray-900 bg-gray-50 text-gray-900'
                      : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleCreateScope(scopeDef.id)}
                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-900"
                  />
                  <span className="min-w-0">
                    <span className="block font-semibold">{scopeDef.label}</span>
                    <span className="mt-0.5 block font-mono text-[11px] text-gray-500">
                      {scopeDef.id}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="flex justify-end border-t border-gray-200 pt-4">
          <button
            type="submit"
            disabled={creating || !accessToken}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-5 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-50 whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>{creating ? 'Generating...' : 'Generate API Key'}</span>
          </button>
        </div>
      </form>

      {/* Issued Keys List */}
      <section className="rounded-xl border border-gray-200 bg-white p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Your API Keys</h2>
            <p className="text-xs text-gray-500">
              Only the non-sensitive prefix and permissions are stored for display.
            </p>
          </div>
          <span className="text-xs font-medium text-gray-500 tabular-nums">
            {keys.length} {keys.length === 1 ? 'key' : 'keys'}
          </span>
        </div>

        {loading ? (
          <div className="space-y-3 py-4">
            <div className="h-14 animate-pulse rounded-lg bg-gray-100" />
            <div className="h-14 animate-pulse rounded-lg bg-gray-100" />
          </div>
        ) : keys.length === 0 ? (
          <div className="rounded-lg border border-dashed border-gray-200 bg-gray-50 p-6 text-center text-sm text-gray-600">
            No HuggingMind API keys issued yet. Create your first key above to authenticate external API requests.
          </div>
        ) : (
          <div className="divide-y divide-gray-200">
            {keys.map((key) => {
              const status = getKeyStatus(key);
              const isRevoked = Boolean(key.revokedAt);
              const isRenaming = renamingId === key.id;
              const isEditingScopes = editingScopesId === key.id;
              const isConfirmingRevoke = confirmRevokeId === key.id;

              return (
                <div key={key.id} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      {isRenaming ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            maxLength={80}
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            aria-label="New API key name"
                            className="h-9 w-full max-w-xs rounded-lg border border-gray-300 px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={savingId === key.id}
                            onClick={() => handleSaveRename(key.id)}
                            className="min-h-[36px] rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-50"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            className="min-h-[36px] rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-gray-900">{key.name}</span>
                          <span aria-hidden="true" className="text-gray-300">
                            ·
                          </span>
                          <span className={`text-xs ${status.textClass}`}>{status.label}</span>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-gray-600 tabular-nums">
                        <code className="font-mono text-gray-900">{key.keyPrefix}••••</code>
                        <span aria-hidden="true">·</span>
                        <span>Scopes: {key.scopes.join(', ')}</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-gray-500 tabular-nums">
                        <span>Created {formatShortDate(key.createdAt)}</span>
                        <span aria-hidden="true">·</span>
                        <span>Expires: {formatShortDate(key.expiresAt)}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Last used: {key.lastUsedAt ? formatShortDate(key.lastUsedAt) : 'Never'}
                        </span>
                      </div>
                    </div>

                    {!isRevoked && (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(key.id);
                            setRenameValue(key.name);
                            setEditingScopesId(null);
                            setConfirmRevokeId(null);
                          }}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          <span>Rename</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setEditingScopesId(isEditingScopes ? null : key.id);
                            setEditScopesValue([...key.scopes]);
                            setRenamingId(null);
                            setConfirmRevokeId(null);
                          }}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>Scopes</span>
                        </button>

                        {isConfirmingRevoke ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={savingId === key.id}
                              onClick={() => handleRevoke(key.id)}
                              className="min-h-[36px] rounded-lg bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap"
                            >
                              Confirm Revoke
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeId(null)}
                              className="min-h-[36px] rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmRevokeId(key.id);
                              setRenamingId(null);
                              setEditingScopesId(null);
                            }}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Revoke</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {isEditingScopes && !isRevoked && (
                    <div className="mt-3 space-y-3 border-t border-gray-100 pt-3">
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {API_KEY_SCOPE_DEFINITIONS.map((scopeDef) => {
                          const checked = editScopesValue.includes(scopeDef.id);
                          return (
                            <label
                              key={scopeDef.id}
                              className="flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 px-2.5 py-2 text-xs text-gray-800 hover:bg-gray-50"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleEditScope(scopeDef.id)}
                                className="h-3.5 w-3.5 rounded border-gray-300"
                              />
                              <span className="font-mono text-[11px]">{scopeDef.id}</span>
                            </label>
                          );
                        })}
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingScopesId(null)}
                          className="min-h-[36px] rounded-lg border border-gray-200 px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={savingId === key.id}
                          onClick={() => handleSaveScopes(key.id)}
                          className="min-h-[36px] rounded-lg bg-gray-900 px-3.5 py-1 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-50"
                        >
                          Save Scopes
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Verify Key Tool */}
      <form
        onSubmit={handleVerifyKey}
        className="space-y-3 rounded-xl border border-gray-200 bg-white p-6"
      >
        <div>
          <h2 className="text-base font-semibold text-gray-900">Verify a HuggingMind API Key</h2>
          <p className="text-xs text-gray-500">
            Test whether an <code className="font-mono">hm_live_...</code> key is active, unexpired, and authorized via <code className="font-mono">POST /api/keys/verify</code>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="password"
            value={verifyInput}
            onChange={(e) => setVerifyInput(e.target.value)}
            placeholder="Paste hm_live_... key to test verification"
            aria-label="API key to verify"
            className="h-10 min-w-[240px] flex-1 rounded-lg border border-gray-300 bg-white px-3 font-mono text-xs text-gray-900 focus:border-gray-900 focus:outline-none"
          />
          <button
            type="submit"
            disabled={verifying || !verifyInput.trim()}
            className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-xs font-semibold text-gray-900 hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap"
          >
            {verifying ? 'Verifying...' : 'Verify Key'}
          </button>
        </div>

        {verifyResult && (
          <div
            className={`rounded-lg border p-3 text-xs ${
              verifyResult.valid
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-red-200 bg-red-50 text-red-800'
            }`}
          >
            {verifyResult.message}
          </div>
        )}
      </form>

      {/* OpenAI-Compatible Inference Gateway Integration */}
      <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Code2 className="h-5 w-5 text-gray-700" />
              <h2 className="text-base font-semibold text-gray-900">
                Use Your Token via Inference Gateway
              </h2>
            </div>
            <p className="mt-1 text-xs text-gray-600">
              Authenticate OpenAI-compatible SDKs against <code className="font-mono">{origin}/api/v1</code> using a key with the <code className="font-mono font-semibold text-gray-900">read:inference</code> scope.
            </p>
          </div>

          <a
            href="/docs"
            onClick={(e) => {
              if (onNavigate) {
                e.preventDefault();
                onNavigate('/docs');
              }
            }}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 whitespace-nowrap"
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>API Documentation</span>
          </a>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-gray-100 p-1">
            {(
              [
                { id: 'python', label: 'Python (OpenAI SDK)' },
                { id: 'js', label: 'JavaScript' },
                { id: 'curl', label: 'cURL' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setSdkLang(tab.id);
                  setCopiedSdk(false);
                }}
                className={`min-h-[32px] rounded-md px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                  sdkLang === tab.id
                    ? 'bg-white text-gray-900 shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleCopySdkSnippet}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
          >
            {copiedSdk ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" />
                <span className="text-emerald-700">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy code</span>
              </>
            )}
          </button>
        </div>

        <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900 text-gray-100">
          <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed">
            <code>{sdkSnippets[sdkLang]}</code>
          </pre>
        </div>

        <p className="text-xs text-gray-500">
          {liveModels.length > 0
            ? `Showing live discovered model "${exampleModelId}" (${liveModels.length} live chat models available via GET /api/v1/models). External provider billing and rate limits depend on the model's configured backend (free/rate-limited tiers vs provider credits).`
            : 'Call GET /api/v1/models with your token to discover live executable models across configured server providers (Groq, OpenRouter, Hugging Face Inference).'}
        </p>
      </section>
    </div>
  );
};
