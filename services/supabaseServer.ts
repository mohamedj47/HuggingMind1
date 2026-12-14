import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { Request, Response, NextFunction } from 'express';
import type { Database } from '../types/database.ts';

function getServerUrl(): string {
  return (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
}

function getServerPublicKey(): string {
  return (
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
}

function getServerSecretKey(): string {
  return (process.env.SUPABASE_SECRET_KEY || '').trim();
}

export function getSupabaseServerStatus() {
  const url = getServerUrl();
  const publicKey = getServerPublicKey();
  const secretKey = getServerSecretKey();
  return {
    configured: Boolean(url && publicKey),
    adminConfigured: Boolean(url && secretKey),
    urlConfigured: Boolean(url),
    keyConfigured: Boolean(publicKey),
  };
}

export function createServerAnonClient(): SupabaseClient<Database> | null {
  const url = getServerUrl();
  const key = getServerPublicKey();
  if (!url || !key) return null;
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createServerAdminClient(): SupabaseClient<Database> | null {
  const url = getServerUrl();
  const secret = getServerSecretKey();
  if (!url || !secret) return null;
  return createClient<Database>(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createServerUserClient(accessToken: string): SupabaseClient<Database> | null {
  const url = getServerUrl();
  const key = getServerPublicKey();
  if (!url || !key || !accessToken) return null;
  return createClient<Database>(url, key, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function testSupabaseConnection(): Promise<{
  configured: boolean;
  connected: boolean;
  adminConfigured: boolean;
  message: string;
}> {
  const status = getSupabaseServerStatus();
  if (!status.configured) {
    return {
      configured: false,
      connected: false,
      adminConfigured: status.adminConfigured,
      message:
        'Supabase environment variables are not configured (VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY).',
    };
  }

  const client = createServerAnonClient();
  if (!client) {
    return {
      configured: false,
      connected: false,
      adminConfigured: status.adminConfigured,
      message: 'Unable to initialize Supabase server client.',
    };
  }

  try {
    const { error } = await client.from('profiles').select('id').limit(1);
    if (error) {
      return {
        configured: true,
        connected: false,
        adminConfigured: status.adminConfigured,
        message: error.message,
      };
    }
    return {
      configured: true,
      connected: true,
      adminConfigured: status.adminConfigured,
      message: 'Connected to Supabase PostgreSQL.',
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      adminConfigured: status.adminConfigured,
      message: err instanceof Error ? err.message : 'Supabase connection test failed.',
    };
  }
}

export interface AuthenticatedRequest extends Request {
  authUser?: User;
  accessToken?: string;
}

export async function requireSupabaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  const status = getSupabaseServerStatus();
  if (!status.configured) {
    return res.status(503).json({
      error: 'Supabase authentication is not configured on the server.',
    });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: missing Bearer token.' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized: empty Bearer token.' });
  }

  const client = createServerAnonClient();
  if (!client) {
    return res.status(503).json({ error: 'Supabase client unavailable.' });
  }

  try {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data.user) {
      return res.status(401).json({ error: 'Unauthorized: invalid or expired session token.' });
    }
    req.authUser = data.user;
    req.accessToken = token;
    return next();
  } catch {
    return res.status(401).json({ error: 'Unauthorized: failed to verify session token.' });
  }
}

export async function deleteAccountServerSide(userId: string): Promise<{
  ok: boolean;
  status: number;
  message: string;
}> {
  const admin = createServerAdminClient();
  if (!admin) {
    return {
      ok: false,
      status: 501,
      message:
        'Account deletion requires SUPABASE_SECRET_KEY configured on the server so privileged operations remain server-side.',
    };
  }

  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) {
    return {
      ok: false,
      status: 500,
      message: error.message,
    };
  }

  return {
    ok: true,
    status: 200,
    message: 'Account deleted permanently.',
  };
}
