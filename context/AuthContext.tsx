import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import {
  getSupabaseClient,
  initializeSupabaseRuntime,
  supabase,
  supabaseEnv,
} from '../lib/supabase';
import type { ProfileRow, SocialLinks, UserSettingsRow } from '../types/database';

export interface SignUpInput {
  email: string;
  password: string;
  username: string;
  fullName?: string;
}

export interface ProfileUpdateInput {
  username?: string;
  full_name?: string | null;
  bio?: string | null;
  location?: string | null;
  website?: string | null;
  avatar_url?: string | null;
  cover_url?: string | null;
  social_links?: SocialLinks;
}

export type UserSettingsUpdateInput = Partial<
  Pick<
    UserSettingsRow,
    | 'theme'
    | 'email_notifications'
    | 'product_updates'
    | 'show_email_publicly'
    | 'default_repo_visibility'
    | 'preferred_chat_model'
  >
>;

interface AuthContextValue {
  isConfigured: boolean;
  configIssues: string[];
  loading: boolean;
  session: Session | null;
  user: User | null;
  profile: ProfileRow | null;
  settings: UserSettingsRow | null;
  isAuthenticated: boolean;
  googleAuthEnabled: boolean;
  authCallbackError: string | null;
  clearAuthCallbackError: () => void;
  isPasswordRecovery: boolean;
  clearPasswordRecovery: () => void;
  signUpWithEmail: (
    input: SignUpInput
  ) => Promise<{ needsEmailVerification: boolean; email: string }>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signInWithGoogle: (redirectToPath?: string) => Promise<void>;
  signOut: () => Promise<void>;
  sendPasswordResetEmail: (email: string) => Promise<void>;
  updatePassword: (newPassword: string) => Promise<void>;
  updateEmail: (newEmail: string) => Promise<{ email: string }>;
  resendVerificationEmail: (email: string) => Promise<void>;
  checkUsernameAvailable: (username: string, ignoreUserId?: string) => Promise<boolean>;
  refreshProfile: () => Promise<void>;
  updateProfile: (updates: ProfileUpdateInput) => Promise<ProfileRow>;
  uploadAvatar: (file: File) => Promise<string>;
  removeAvatar: () => Promise<void>;
  uploadCover: (file: File) => Promise<string>;
  removeCover: () => Promise<void>;
  updateUserSettings: (updates: UserSettingsUpdateInput) => Promise<UserSettingsRow>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const USERNAME_REGEX = /^[a-z0-9][a-z0-9_-]{2,38}$/;

export function normalizeUsernameCandidate(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '');
  if (cleaned.length >= 3) return cleaned.slice(0, 38);
  return `user_${cleaned || 'member'}`.slice(0, 38);
}

function extractOwnedStoragePath(
  assetUrl: string | null | undefined,
  bucketName: 'avatars' | 'covers',
  userId: string
): string | null {
  if (!assetUrl) return null;
  const marker = `/storage/v1/object/public/${bucketName}/`;
  const idx = assetUrl.indexOf(marker);
  if (idx === -1) return null;
  const rawPath = decodeURIComponent(assetUrl.slice(idx + marker.length).split('?')[0]);
  return rawPath.startsWith(`${userId}/`) ? rawPath : null;
}

export function normalizeProfileWebsite(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Website must be a valid URL starting with https:// or http://');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Website must start with https:// or http://');
  }
  return parsed.toString();
}

export interface MediaReplaceAdapter {
  userId: string;
  previousPath: string | null;
  newPath: string;
  uploadNew: () => Promise<{ publicUrl: string }>;
  commitProfileUrl: (publicUrl: string) => Promise<void>;
  removeStoragePaths: (paths: string[]) => Promise<{ error: { message: string } | null }>;
}

export async function executeSafeMediaReplacement(adapter: MediaReplaceAdapter): Promise<string> {
  const { publicUrl } = await adapter.uploadNew();

  try {
    await adapter.commitProfileUrl(publicUrl);
  } catch (commitErr) {
    if (adapter.newPath.startsWith(`${adapter.userId}/`)) {
      try {
        const { error: rollbackErr } = await adapter.removeStoragePaths([adapter.newPath]);
        if (rollbackErr) {
          console.warn(
            `Failed to remove orphaned storage upload (${adapter.newPath}): ${rollbackErr.message}`
          );
        }
      } catch (rollbackException) {
        console.warn(
          `Failed to remove orphaned storage upload (${adapter.newPath}):`,
          rollbackException instanceof Error ? rollbackException.message : String(rollbackException)
        );
      }
    }
    throw commitErr;
  }

  if (
    adapter.previousPath &&
    adapter.previousPath !== adapter.newPath &&
    adapter.previousPath.startsWith(`${adapter.userId}/`)
  ) {
    try {
      const { error: cleanupErr } = await adapter.removeStoragePaths([adapter.previousPath]);
      if (cleanupErr) {
        console.warn(
          `Profile updated, but failed to delete previous storage object (${adapter.previousPath}): ${cleanupErr.message}`
        );
      }
    } catch (cleanupException) {
      console.warn(
        `Profile updated, but failed to delete previous storage object (${adapter.previousPath}):`,
        cleanupException instanceof Error ? cleanupException.message : String(cleanupException)
      );
    }
  }

  return publicUrl;
}

export const EMAIL_RESEND_COOLDOWN_SECONDS = 60;
export const EMAIL_RATE_LIMIT_COOLDOWN_SECONDS = 120;

export type EmailRateLimitAction = 'signup' | 'resend' | 'reset';

const inMemoryCooldownStore = new Map<string, number>();

function getCooldownStorageKey(action: EmailRateLimitAction, email?: string): string {
  const normalized = (email || '').trim().toLowerCase() || 'global';
  return `huggingmind:email-cooldown:${action}:${normalized}`;
}

function readCooldownUntil(key: string): number {
  const mem = inMemoryCooldownStore.get(key) || 0;
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) ? Math.max(mem, parsed) : mem;
  } catch {
    return mem;
  }
}

export function setEmailActionCooldown(
  action: EmailRateLimitAction,
  seconds: number,
  email?: string
): number {
  const safeSeconds = Math.max(1, Math.ceil(seconds));
  const until = Date.now() + safeSeconds * 1000;
  const key = getCooldownStorageKey(action, email);
  inMemoryCooldownStore.set(key, until);
  try {
    window.localStorage.setItem(key, String(until));
  } catch {
    // Ignore storage restriction errors
  }
  return safeSeconds;
}

export function getEmailActionCooldownSeconds(
  action: EmailRateLimitAction,
  email?: string
): number {
  const now = Date.now();
  const specificUntil = readCooldownUntil(getCooldownStorageKey(action, email));
  const globalUntil = email ? readCooldownUntil(getCooldownStorageKey(action)) : 0;
  const maxUntil = Math.max(specificUntil, globalUntil);
  if (maxUntil <= now) return 0;
  return Math.ceil((maxUntil - now) / 1000);
}

export class AuthRateLimitError extends Error {
  readonly code = 'over_email_send_rate_limit';
  readonly retryAfterSeconds: number;
  readonly arabicMessage: string;
  readonly englishMessage: string;

  constructor(retryAfterSeconds: number, arabicMessage?: string, englishMessage?: string) {
    const en =
      englishMessage ||
      `Email rate limit exceeded (over_email_send_rate_limit). Please wait ${retryAfterSeconds}s before trying again.`;
    const ar =
      arabicMessage ||
      `تم تجاوز حد إرسال رسائل البريد الإلكتروني (over_email_send_rate_limit). يُرجى الانتظار ${retryAfterSeconds} ثانية قبل المحاولة مجددًا دون تكرار الطلب.`;
    super(`${ar}\n${en}`);
    this.name = 'AuthRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
    this.arabicMessage = ar;
    this.englishMessage = en;
  }
}

export function isEmailRateLimitError(error: unknown): boolean {
  if (error instanceof AuthRateLimitError) return true;
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; status?: unknown; message?: unknown };
  const code = typeof candidate.code === 'string' ? candidate.code.toLowerCase() : '';
  const msg = typeof candidate.message === 'string' ? candidate.message.toLowerCase() : '';
  return (
    code === 'over_email_send_rate_limit' ||
    candidate.status === 429 ||
    msg.includes('over_email_send_rate_limit') ||
    msg.includes('email rate limit exceeded') ||
    msg.includes('rate limit exceeded') ||
    msg.includes('too many requests') ||
    (msg.includes('security purposes') && msg.includes('seconds'))
  );
}

function extractRetryAfterSeconds(error: unknown, fallback = EMAIL_RATE_LIMIT_COOLDOWN_SECONDS): number {
  if (error instanceof AuthRateLimitError) return error.retryAfterSeconds;
  const msg =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message?: unknown }).message || '')
      : '';
  const match = msg.match(/(\d+)\s*seconds?/i);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(parsed, 15);
    }
  }
  return fallback;
}

function toFriendlyEmailAuthError(
  error: { code?: string; status?: number; message?: string },
  action: EmailRateLimitAction,
  email?: string
): Error {
  if (isEmailRateLimitError(error)) {
    const waitSeconds = extractRetryAfterSeconds(error, EMAIL_RATE_LIMIT_COOLDOWN_SECONDS);
    setEmailActionCooldown(action, waitSeconds, email);
    setEmailActionCooldown(action, waitSeconds);
    return new AuthRateLimitError(
      waitSeconds,
      'تم تجاوز حد إرسال رسائل البريد الإلكتروني (over_email_send_rate_limit). تم إرسال عدد كبير من رسائل التحقق مؤخرًا؛ يُرجى الانتظار حتى انتهاء العداد قبل المحاولة مجددًا.',
      'Email rate limit exceeded (over_email_send_rate_limit). Too many verification emails were requested recently. Please wait until the countdown ends before trying again.'
    );
  }
  return new Error(error.message || 'Authentication email request failed.');
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [envState, setEnvState] = useState(() => ({
    configured: supabaseEnv.configured,
    issues: supabaseEnv.issues,
  }));
  const [loading, setLoading] = useState<boolean>(true);
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [settings, setSettings] = useState<UserSettingsRow | null>(null);
  const [googleAuthEnabled, setGoogleAuthEnabled] = useState<boolean>(false);
  const [authCallbackError, setAuthCallbackError] = useState<string | null>(null);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);

  const signupInFlightRef = useRef(false);
  const resendInFlightRef = useRef(false);
  const resetInFlightRef = useRef(false);

  const loadUserRecords = useCallback(async (authUser: User | null) => {
    if (!authUser || !supabase) {
      setProfile(null);
      setSettings(null);
      return;
    }

    const { data: existingProfile, error: profileErr } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', authUser.id)
      .maybeSingle();

    if (!profileErr && existingProfile) {
      setProfile(existingProfile);
    } else if (!profileErr && !existingProfile) {
      // Fallback creation if auth.users trigger has not completed or was disabled
      const meta = authUser.user_metadata || {};
      const base = normalizeUsernameCandidate(
        (meta.username as string) ||
          (meta.preferred_username as string) ||
          (authUser.email ? authUser.email.split('@')[0] : '') ||
          'member'
      );
      const uniqueCandidate = `${base.slice(0, 30)}_${authUser.id.replace(/-/g, '').slice(0, 6)}`;
      const { data: created } = await supabase
        .from('profiles')
        .upsert(
          {
            id: authUser.id,
            username: uniqueCandidate,
            full_name: (meta.full_name as string) || (meta.name as string) || null,
            avatar_url: (meta.avatar_url as string) || (meta.picture as string) || null,
          },
          { onConflict: 'id' }
        )
        .select('*')
        .maybeSingle();

      setProfile(created || null);
    }

    const { data: existingSettings } = await supabase
      .from('user_settings')
      .select('*')
      .eq('user_id', authUser.id)
      .maybeSingle();

    if (existingSettings) {
      setSettings(existingSettings);
    } else {
      const { data: createdSettings } = await supabase
        .from('user_settings')
        .upsert({ user_id: authUser.id }, { onConflict: 'user_id' })
        .select('*')
        .maybeSingle();
      setSettings(createdSettings || null);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    let unsubscribe: (() => void) | null = null;

    const init = async () => {
      try {
        if (!supabase) {
          const runtimeEnv = await initializeSupabaseRuntime();
          if (!mounted) return;
          setEnvState({ configured: runtimeEnv.configured, issues: runtimeEnv.issues });
        }

        if (!supabase) {
          if (mounted) setLoading(false);
          return;
        }

        // Check public GoTrue provider settings so disabled OAuth providers (e.g. Google) are never triggered
        const activeUrl = supabaseEnv.url;
        const activePubKey =
          (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim() || '';
        const fetchProviderSettings = async (url: string, key: string) => {
          try {
            const res = await fetch(`${url}/auth/v1/settings`, {
              headers: key ? { apikey: key } : undefined,
              cache: 'no-store',
            });
            if (!res.ok) return;
            const authSettings = (await res.json()) as {
              external?: { google?: boolean };
            };
            if (mounted) {
              setGoogleAuthEnabled(Boolean(authSettings?.external?.google));
            }
          } catch {
            // Keep disabled by default
          }
        };

        if (activeUrl && activePubKey) {
          void fetchProviderSettings(activeUrl, activePubKey);
        } else {
          void fetch('/api/supabase/config', { cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null))
            .then((cfg: { url?: string; publishableKey?: string } | null) => {
              if (cfg?.url && cfg?.publishableKey) {
                return fetchProviderSettings(cfg.url, cfg.publishableKey);
              }
            })
            .catch(() => {});
        }

        // Extract any callback parameters from both query string and URL hash before cleaning the URL
        const params = new URLSearchParams(window.location.search);
        const hashRaw = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
        const hashParams = new URLSearchParams(hashRaw);

        let callbackErrorMsg =
          params.get('error_description') ||
          hashParams.get('error_description') ||
          params.get('error') ||
          hashParams.get('error');

        const tokenHash = params.get('token_hash');
        const rawOtpType = params.get('type');
        const allowedOtpTypes = new Set([
          'signup',
          'email',
          'email_change',
          'recovery',
          'invite',
          'magiclink',
        ]);

        // detectSessionInUrl handles PKCE ?code= & implicit #access_token= hashes on client init
        let { data, error: sessionInitError } = await supabase.auth.getSession();
        if (!mounted) return;

        if (!data.session && tokenHash && rawOtpType && allowedOtpTypes.has(rawOtpType)) {
          const otpRes = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: rawOtpType as 'signup' | 'email' | 'email_change' | 'recovery' | 'invite' | 'magiclink',
          });
          if (!mounted) return;
          if (otpRes.error) {
            callbackErrorMsg = callbackErrorMsg || otpRes.error.message;
          } else {
            if (rawOtpType === 'recovery') {
              setIsPasswordRecovery(true);
            }
            const refreshed = await supabase.auth.getSession();
            if (!mounted) return;
            data = refreshed.data;
            sessionInitError = refreshed.error;
          }
        } else if (!data.session && params.get('code')) {
          const codeRes = await supabase.auth.exchangeCodeForSession(params.get('code') || '');
          if (!mounted) return;
          if (codeRes.error) {
            callbackErrorMsg = callbackErrorMsg || codeRes.error.message;
          } else {
            const refreshed = await supabase.auth.getSession();
            if (!mounted) return;
            data = refreshed.data;
            sessionInitError = refreshed.error;
          }
        }

        if ((callbackErrorMsg || sessionInitError) && !data.session) {
          setAuthCallbackError(callbackErrorMsg || sessionInitError?.message || 'Verification failed.');
        }

        const hasSensitiveHashParams =
          hashParams.has('access_token') ||
          hashParams.has('refresh_token') ||
          hashParams.has('error') ||
          hashParams.has('error_description');

        if (
          params.has('code') ||
          params.has('token_hash') ||
          params.has('type') ||
          params.has('error') ||
          params.has('error_description') ||
          hasSensitiveHashParams
        ) {
          params.delete('code');
          params.delete('token_hash');
          params.delete('type');
          params.delete('error');
          params.delete('error_code');
          params.delete('error_description');
          const cleanQuery = params.toString();
          const cleanUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}`;
          window.history.replaceState({}, '', cleanUrl);
        }

        const activeSession = data.session ?? null;
        setSession(activeSession);
        setUser(activeSession?.user ?? null);
        await loadUserRecords(activeSession?.user ?? null);

        const { data: subscription } = supabase.auth.onAuthStateChange(async (event, nextSession) => {
          if (!mounted) return;
          if (event === 'PASSWORD_RECOVERY') {
            setIsPasswordRecovery(true);
          }
          setSession(nextSession);
          setUser(nextSession?.user ?? null);
          await loadUserRecords(nextSession?.user ?? null);
          setLoading(false);
        });
        unsubscribe = () => subscription.subscription.unsubscribe();
      } finally {
        if (mounted) setLoading(false);
      }
    };

    init();

    return () => {
      mounted = false;
      if (unsubscribe) unsubscribe();
    };
  }, [loadUserRecords]);

  const checkUsernameAvailable = useCallback(
    async (username: string, ignoreUserId?: string): Promise<boolean> => {
      const client = getSupabaseClient();
      const normalized = username.trim().toLowerCase();
      if (!USERNAME_REGEX.test(normalized)) return false;

      let query = client.from('profiles').select('id').eq('username', normalized);
      if (ignoreUserId) {
        query = query.neq('id', ignoreUserId);
      }
      const { data, error } = await query.limit(1);
      if (error) {
        throw new Error(error.message);
      }
      return !data || data.length === 0;
    },
    []
  );

  const signUpWithEmail = useCallback(
    async ({ email, password, username, fullName }: SignUpInput) => {
      if (signupInFlightRef.current) {
        throw new Error('Signup request is already in progress. Please wait.');
      }

      const cleanEmail = email.trim();
      const remainingCooldown = getEmailActionCooldownSeconds('signup', cleanEmail);
      if (remainingCooldown > 0) {
        throw new AuthRateLimitError(
          remainingCooldown,
          `يُرجى الانتظار ${remainingCooldown} ثانية قبل إرسال طلب تسجيل جديد لتجنب تجاوز حد البريد الإلكتروني (over_email_send_rate_limit).`,
          `Please wait ${remainingCooldown}s before submitting another signup request to avoid hitting the email rate limit (over_email_send_rate_limit).`
        );
      }

      const client = getSupabaseClient();
      const normalizedUsername = username.trim().toLowerCase();

      if (!USERNAME_REGEX.test(normalizedUsername)) {
        throw new Error(
          'Username must be 3–39 characters, start with a letter/number, and use only lowercase letters, numbers, hyphens, or underscores.'
        );
      }

      signupInFlightRef.current = true;
      try {
        const available = await checkUsernameAvailable(normalizedUsername);
        if (!available) {
          throw new Error('This username is already taken. Please choose another.');
        }

        const emailRedirectTo = `${window.location.origin}/auth/callback`;
        const { data, error } = await client.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            emailRedirectTo,
            data: {
              username: normalizedUsername,
              full_name: fullName?.trim() || null,
            },
          },
        });

        if (error) {
          throw toFriendlyEmailAuthError(error, 'signup', cleanEmail);
        }

        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          throw new Error(
            'An account with this email address already exists. Please sign in or reset your password.'
          );
        }

        if (data.session?.user) {
          await loadUserRecords(data.session.user);
        } else {
          // Enforce a client-side resend cooldown immediately after initial confirmation email
          setEmailActionCooldown('resend', EMAIL_RESEND_COOLDOWN_SECONDS, cleanEmail);
        }

        return {
          needsEmailVerification: !data.session,
          email: cleanEmail,
        };
      } finally {
        signupInFlightRef.current = false;
      }
    },
    [checkUsernameAvailable, loadUserRecords]
  );

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    const client = getSupabaseClient();
    const { error } = await client.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) {
      throw new Error(error.message);
    }
  }, []);

  const signInWithGoogle = useCallback(
    async (redirectToPath = '/') => {
      if (!googleAuthEnabled) {
        throw new Error('Google sign-in is not enabled. Please sign in with email and password.');
      }
      const client = getSupabaseClient();
      const safePath = redirectToPath.startsWith('/') ? redirectToPath : '/';
      const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(safePath)}`;
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          queryParams: {
            access_type: 'offline',
            prompt: 'consent',
          },
        },
      });
      if (error) {
        throw new Error(error.message);
      }
    },
    [googleAuthEnabled]
  );

  const signOut = useCallback(async () => {
    const client = getSupabaseClient();
    const { error } = await client.auth.signOut();
    if (error) {
      throw new Error(error.message);
    }
    setProfile(null);
    setSettings(null);
    setSession(null);
    setUser(null);
    setIsPasswordRecovery(false);
  }, []);

  const sendPasswordResetEmail = useCallback(async (email: string) => {
    if (resetInFlightRef.current) {
      throw new Error('Password reset request is already in progress. Please wait.');
    }
    const cleanEmail = email.trim();
    const remaining = getEmailActionCooldownSeconds('reset', cleanEmail);
    if (remaining > 0) {
      throw new AuthRateLimitError(
        remaining,
        `يُرجى الانتظار ${remaining} ثانية قبل طلب رابط استعادة كلمة مرور جديد (over_email_send_rate_limit).`,
        `Please wait ${remaining}s before requesting another password reset email (over_email_send_rate_limit).`
      );
    }

    const client = getSupabaseClient();
    resetInFlightRef.current = true;
    try {
      const { error } = await client.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) {
        throw toFriendlyEmailAuthError(error, 'reset', cleanEmail);
      }
      setEmailActionCooldown('reset', EMAIL_RESEND_COOLDOWN_SECONDS, cleanEmail);
    } finally {
      resetInFlightRef.current = false;
    }
  }, []);

  const updatePassword = useCallback(async (newPassword: string) => {
    const client = getSupabaseClient();
    const { error } = await client.auth.updateUser({ password: newPassword });
    if (error) {
      throw new Error(error.message);
    }
    setIsPasswordRecovery(false);
  }, []);

  const updateEmail = useCallback(async (newEmail: string): Promise<{ email: string }> => {
    const cleanEmail = (newEmail || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid email address.');
    }
    const client = getSupabaseClient();
    const { error } = await client.auth.updateUser(
      { email: cleanEmail },
      { emailRedirectTo: `${window.location.origin}/auth/callback?next=/settings/account` }
    );
    if (error) {
      throw new Error(error.message || 'Unable to request email update.');
    }
    return { email: cleanEmail };
  }, []);

  const resendVerificationEmail = useCallback(async (email: string) => {
    if (resendInFlightRef.current) {
      throw new Error('Resend request is already in progress. Please wait.');
    }
    const cleanEmail = email.trim();
    const remaining = getEmailActionCooldownSeconds('resend', cleanEmail);
    if (remaining > 0) {
      throw new AuthRateLimitError(
        remaining,
        `يُرجى الانتظار ${remaining} ثانية قبل إعادة إرسال رسالة التأكيد.`,
        `Please wait ${remaining}s before resending the verification email.`
      );
    }

    const client = getSupabaseClient();
    resendInFlightRef.current = true;
    try {
      const { error } = await client.auth.resend({
        type: 'signup',
        email: cleanEmail,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback`,
        },
      });
      if (error) {
        throw toFriendlyEmailAuthError(error, 'resend', cleanEmail);
      }
      setEmailActionCooldown('resend', EMAIL_RESEND_COOLDOWN_SECONDS, cleanEmail);
    } finally {
      resendInFlightRef.current = false;
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    await loadUserRecords(user);
  }, [loadUserRecords, user]);

  const updateProfile = useCallback(
    async (updates: ProfileUpdateInput): Promise<ProfileRow> => {
      const client = getSupabaseClient();
      if (!user) {
        throw new Error('You must be signed in to update your profile.');
      }

      const payload: ProfileUpdateInput = { ...updates };
      if (typeof updates.username === 'string') {
        const normalized = updates.username.trim().toLowerCase();
        if (!USERNAME_REGEX.test(normalized)) {
          throw new Error(
            'Username must be 3–39 characters using lowercase letters, numbers, hyphens, or underscores.'
          );
        }
        const available = await checkUsernameAvailable(normalized, user.id);
        if (!available) {
          throw new Error('This username is already taken.');
        }
        payload.username = normalized;
      }

      if (typeof payload.bio === 'string') {
        const trimmedBio = payload.bio.trim();
        if (trimmedBio.length > 500) {
          throw new Error('Bio must be 500 characters or fewer.');
        }
        payload.bio = trimmedBio || null;
      }

      if (typeof payload.location === 'string') {
        const trimmedLocation = payload.location.trim();
        if (trimmedLocation.length > 120) {
          throw new Error('Location must be 120 characters or fewer.');
        }
        payload.location = trimmedLocation || null;
      }

      if ('website' in payload) {
        payload.website = normalizeProfileWebsite(payload.website);
      }

      const { data, error } = await client
        .from('profiles')
        .update(payload)
        .eq('id', user.id)
        .select('*')
        .single();

      if (error || !data) {
        if (error?.code === '23505') {
          throw new Error('This username is already taken. Please choose another.');
        }
        throw new Error(error?.message || 'Unable to update profile.');
      }
      setProfile(data);
      return data;
    },
    [user, checkUsernameAvailable]
  );

  const uploadAvatar = useCallback(
    async (file: File): Promise<string> => {
      const client = getSupabaseClient();
      if (!user) {
        throw new Error('You must be signed in to upload an avatar.');
      }

      const allowedTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
      if (!allowedTypes.has(file.type)) {
        throw new Error('Avatar must be a PNG, JPEG, WebP, or GIF image.');
      }
      if (file.size > 2 * 1024 * 1024) {
        throw new Error('Avatar image must be 2 MB or smaller.');
      }

      const previousAvatarPath = extractOwnedStoragePath(profile?.avatar_url, 'avatars', user.id);

      const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
      const storagePath = `${user.id}/avatar-${Date.now()}.${ext}`;

      return executeSafeMediaReplacement({
        userId: user.id,
        previousPath: previousAvatarPath,
        newPath: storagePath,
        uploadNew: async () => {
          const { error: uploadError } = await client.storage
            .from('avatars')
            .upload(storagePath, file, {
              cacheControl: '3600',
              upsert: true,
              contentType: file.type,
            });
          if (uploadError) {
            throw new Error(uploadError.message);
          }
          const { data: urlData } = client.storage.from('avatars').getPublicUrl(storagePath);
          return { publicUrl: urlData.publicUrl };
        },
        commitProfileUrl: async (publicUrl) => {
          await updateProfile({ avatar_url: publicUrl });
        },
        removeStoragePaths: async (paths) => {
          const { error: removeErr } = await client.storage.from('avatars').remove(paths);
          return { error: removeErr ? { message: removeErr.message } : null };
        },
      });
    },
    [user, profile?.avatar_url, updateProfile]
  );

  const removeAvatar = useCallback(async () => {
    const client = getSupabaseClient();
    if (!user) {
      throw new Error('You must be signed in to remove your avatar.');
    }
    const existingPath = extractOwnedStoragePath(profile?.avatar_url, 'avatars', user.id);
    if (existingPath) {
      const { error: removeErr } = await client.storage.from('avatars').remove([existingPath]);
      if (removeErr) {
        throw new Error(removeErr.message);
      }
    }
    await updateProfile({ avatar_url: null });
  }, [user, profile?.avatar_url, updateProfile]);

  const uploadCover = useCallback(
    async (file: File): Promise<string> => {
      const client = getSupabaseClient();
      if (!user) {
        throw new Error('You must be signed in to upload a cover image.');
      }

      const allowedTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
      if (!allowedTypes.has(file.type)) {
        throw new Error('Cover image must be a PNG, JPEG, or WebP image.');
      }
      if (file.size > 4 * 1024 * 1024) {
        throw new Error('Cover image must be 4 MB or smaller.');
      }

      const previousCoverPath = extractOwnedStoragePath(profile?.cover_url, 'covers', user.id);

      const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
      const storagePath = `${user.id}/cover-${Date.now()}.${ext}`;

      return executeSafeMediaReplacement({
        userId: user.id,
        previousPath: previousCoverPath,
        newPath: storagePath,
        uploadNew: async () => {
          const { error: uploadError } = await client.storage
            .from('covers')
            .upload(storagePath, file, {
              cacheControl: '3600',
              upsert: true,
              contentType: file.type,
            });
          if (uploadError) {
            throw new Error(uploadError.message);
          }
          const { data: urlData } = client.storage.from('covers').getPublicUrl(storagePath);
          return { publicUrl: urlData.publicUrl };
        },
        commitProfileUrl: async (publicUrl) => {
          await updateProfile({ cover_url: publicUrl });
        },
        removeStoragePaths: async (paths) => {
          const { error: removeErr } = await client.storage.from('covers').remove(paths);
          return { error: removeErr ? { message: removeErr.message } : null };
        },
      });
    },
    [user, profile?.cover_url, updateProfile]
  );

  const removeCover = useCallback(async () => {
    const client = getSupabaseClient();
    if (!user) {
      throw new Error('You must be signed in to remove your cover image.');
    }
    const existingPath = extractOwnedStoragePath(profile?.cover_url, 'covers', user.id);
    if (existingPath) {
      const { error: removeErr } = await client.storage.from('covers').remove([existingPath]);
      if (removeErr) {
        throw new Error(removeErr.message);
      }
    }
    await updateProfile({ cover_url: null });
  }, [user, profile?.cover_url, updateProfile]);

  const updateUserSettings = useCallback(
    async (updates: UserSettingsUpdateInput): Promise<UserSettingsRow> => {
      const client = getSupabaseClient();
      if (!user) {
        throw new Error('You must be signed in to update account settings.');
      }

      const { data, error } = await client
        .from('user_settings')
        .upsert({ user_id: user.id, ...updates }, { onConflict: 'user_id' })
        .select('*')
        .single();

      if (error || !data) {
        throw new Error(error?.message || 'Unable to update account settings.');
      }

      setSettings(data);
      return data;
    },
    [user]
  );

  return (
    <AuthContext.Provider
      value={{
        isConfigured: envState.configured,
        configIssues: envState.issues,
        loading,
        session,
        user,
        profile,
        settings,
        isAuthenticated: Boolean(user && session),
        googleAuthEnabled,
        authCallbackError,
        clearAuthCallbackError: () => setAuthCallbackError(null),
        isPasswordRecovery,
        clearPasswordRecovery: () => setIsPasswordRecovery(false),
        signUpWithEmail,
        signInWithEmail,
        signInWithGoogle,
        signOut,
        sendPasswordResetEmail,
        updatePassword,
        updateEmail,
        resendVerificationEmail,
        checkUsernameAvailable,
        refreshProfile,
        updateProfile,
        uploadAvatar,
        removeAvatar,
        uploadCover,
        removeCover,
        updateUserSettings,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider.');
  }
  return ctx;
}
