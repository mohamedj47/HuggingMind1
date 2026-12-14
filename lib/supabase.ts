import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

export interface SupabaseEnvValidation {
  configured: boolean;
  status: 'configured' | 'unconfigured' | 'invalid';
  url: string | null;
  issues: string[];
}

function isSecretOrServiceRoleKey(key: string): boolean {
  const trimmed = key.trim();
  if (trimmed.startsWith('sb_secret_')) return true;

  // Detect legacy JWT service_role key without decoding secrets unnecessarily
  const parts = trimmed.split('.');
  if (parts.length === 3) {
    try {
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
      const decoded = atob(padded);
      const payload = JSON.parse(decoded) as { role?: string };
      if (payload?.role === 'service_role') {
        return true;
      }
    } catch {
      // Non-JWT publishable keys (e.g. sb_publishable_*) are expected and safe
    }
  }
  return false;
}

export function validateSupabaseEnv(
  rawUrl: string | undefined,
  rawPublishableKey: string | undefined
): SupabaseEnvValidation {
  const url = (rawUrl || '').trim();
  const key = (rawPublishableKey || '').trim();
  const issues: string[] = [];

  if (!url && !key) {
    return {
      configured: false,
      status: 'unconfigured',
      url: null,
      issues: [
        'VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY are not configured yet.',
      ],
    };
  }

  if (!url) {
    issues.push('VITE_SUPABASE_URL is missing.');
  } else {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        issues.push('VITE_SUPABASE_URL must use http:// or https://.');
      }
    } catch {
      issues.push('VITE_SUPABASE_URL is not a valid URL.');
    }
  }

  if (!key) {
    issues.push('VITE_SUPABASE_PUBLISHABLE_KEY is missing.');
  } else if (isSecretOrServiceRoleKey(key)) {
    issues.push(
      'Refusing to initialize client with a secret or service_role key. Use VITE_SUPABASE_PUBLISHABLE_KEY only.'
    );
  }

  if (issues.length > 0) {
    return {
      configured: false,
      status: 'invalid',
      url: url || null,
      issues,
    };
  }

  return {
    configured: true,
    status: 'configured',
    url,
    issues: [],
  };
}

const rawEnvUrl =
  typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env.VITE_SUPABASE_URL as string | undefined)
    : undefined;
const rawEnvKey =
  typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)
    : undefined;

export let supabaseEnv: SupabaseEnvValidation = validateSupabaseEnv(
  rawEnvUrl,
  rawEnvKey
);

function createBrowserSupabaseClient(url: string, key: string): SupabaseClient<Database> {
  return createClient<Database>(url.trim(), key.trim(), {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: 'huggingmind-supabase-auth',
    },
  });
}

export let supabase: SupabaseClient<Database> | null =
  supabaseEnv.configured && rawEnvUrl && rawEnvKey
    ? createBrowserSupabaseClient(rawEnvUrl, rawEnvKey)
    : null;

let runtimeInitPromise: Promise<SupabaseEnvValidation> | null = null;

export async function initializeSupabaseRuntime(): Promise<SupabaseEnvValidation> {
  if (supabase && supabaseEnv.configured) {
    return supabaseEnv;
  }
  if (typeof window === 'undefined') {
    return supabaseEnv;
  }
  if (runtimeInitPromise) {
    return runtimeInitPromise;
  }

  runtimeInitPromise = (async () => {
    try {
      const res = await fetch('/api/supabase/config', { cache: 'no-store' });
      if (!res.ok) {
        runtimeInitPromise = null;
        return supabaseEnv;
      }
      const payload = (await res.json()) as {
        configured?: boolean;
        url?: string;
        publishableKey?: string;
      };
      if (!payload.configured || !payload.url || !payload.publishableKey) {
        runtimeInitPromise = null;
        return supabaseEnv;
      }
      const nextEnv = validateSupabaseEnv(payload.url, payload.publishableKey);
      supabaseEnv = nextEnv;
      if (nextEnv.configured) {
        supabase = createBrowserSupabaseClient(payload.url, payload.publishableKey);
      } else {
        runtimeInitPromise = null;
      }
      return supabaseEnv;
    } catch {
      runtimeInitPromise = null;
      return supabaseEnv;
    }
  })();

  return runtimeInitPromise;
}

export function getSupabaseClient(): SupabaseClient<Database> {
  if (!supabase) {
    throw new Error(
      supabaseEnv.issues[0] ||
        'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.'
    );
  }
  return supabase;
}

export async function getSupabaseClientAsync(): Promise<SupabaseClient<Database>> {
  if (supabase) return supabase;
  await initializeSupabaseRuntime();
  return getSupabaseClient();
}
