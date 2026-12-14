import crypto from 'node:crypto';
import { SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES } from '../lib/repoStorageConfig.ts';
import type { StorageProviderCapabilities } from '../services/storageAdapter.ts';

export const DEFAULT_R2_MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB

export interface R2StorageConfig {
  configured: boolean;
  endpoint: string;
  region: string;
  bucketName: string;
  accessKeyId: string;
  secretAccessKey: string;
  maxFileSizeBytes: number;
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: string): string {
  return crypto.createHash('sha256').update(data, 'utf8').digest('hex');
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeS3ObjectKey(objectKey: string): string {
  return objectKey
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeRfc3986(seg))
    .join('/');
}

function formatAmzDates(now = new Date()): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const dateStamp = iso.slice(0, 10).replace(/-/g, '');
  const timeStamp = iso.slice(11, 19).replace(/:/g, '');
  return {
    amzDate: `${dateStamp}T${timeStamp}Z`,
    dateStamp,
  };
}

export function readR2Config(
  env: Record<string, string | undefined> = process.env
): R2StorageConfig {
  const accountId = (env.R2_ACCOUNT_ID || '').trim();
  const explicitEndpoint = (env.S3_ENDPOINT || env.R2_ENDPOINT || '').trim();
  const accessKeyId = (env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucketName = (env.R2_BUCKET_NAME || '').trim();
  const region = (env.R2_REGION || env.S3_REGION || 'auto').trim() || 'auto';

  const endpointRaw =
    explicitEndpoint ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');

  let maxFileSizeBytes = DEFAULT_R2_MAX_FILE_SIZE_BYTES;
  if (env.R2_MAX_FILE_SIZE_BYTES) {
    const parsedMax = Number(env.R2_MAX_FILE_SIZE_BYTES);
    if (Number.isFinite(parsedMax) && parsedMax > SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES) {
      maxFileSizeBytes = Math.floor(parsedMax);
    }
  }

  let validEndpoint = '';
  if (endpointRaw) {
    try {
      const parsed = new URL(endpointRaw);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        validEndpoint = `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      validEndpoint = '';
    }
  }

  const configured = Boolean(
    validEndpoint && accessKeyId && secretAccessKey && bucketName
  );

  return {
    configured,
    endpoint: validEndpoint,
    region,
    bucketName,
    accessKeyId,
    secretAccessKey,
    maxFileSizeBytes,
  };
}

export function getServerStorageCapabilities(
  env: Record<string, string | undefined> = process.env
): StorageProviderCapabilities {
  const r2 = readR2Config(env);
  if (!r2.configured) {
    return {
      activeProvider: 'supabase-free',
      maxFileSizeBytes: SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES,
      externalStorageConfigured: false,
      supportsDirectSignedDownloads: true,
      supportsDirectSignedUploads: true,
      summary:
        'Supabase Private Storage (Free-First, 50 MiB/file max). Optional Cloudflare R2 / S3 adapter is code-ready when R2_* env vars are configured.',
    };
  }

  const maxGiB = (r2.maxFileSizeBytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '');
  return {
    activeProvider: 'cloudflare-r2',
    maxFileSizeBytes: r2.maxFileSizeBytes,
    externalStorageConfigured: true,
    supportsDirectSignedDownloads: true,
    supportsDirectSignedUploads: true,
    summary: `Direct Cloudflare R2 / S3 presigned transfers active (up to ${maxGiB} GiB/file; model weights stream directly between browser and bucket, bypassing Express/Vercel).`,
  };
}

export interface PresignS3UrlParams {
  method: 'GET' | 'PUT' | 'DELETE' | 'HEAD';
  objectKey: string;
  expiresInSeconds?: number;
  contentType?: string;
  responseContentDisposition?: string;
  now?: Date;
}

/**
 * Generates an AWS Signature Version 4 (SigV4) presigned path-style URL for Cloudflare R2 / S3.
 * Pure Node crypto implementation — no extra SDK dependency required and zero binary proxying.
 */
export function createPresignedR2Url(
  config: R2StorageConfig,
  params: PresignS3UrlParams
): { signedUrl: string; expiresInSeconds: number } {
  if (!config.configured) {
    throw new Error('Cloudflare R2 / S3 external storage is not configured on the server.');
  }

  const cleanKey = params.objectKey.replace(/^r2:\/\//, '').replace(/^\/+/, '');
  if (!cleanKey || cleanKey.includes('..')) {
    throw new Error('Invalid object key for R2 presigned URL.');
  }

  const rawTtl =
    typeof params.expiresInSeconds === 'number' && Number.isFinite(params.expiresInSeconds)
      ? Math.floor(params.expiresInSeconds)
      : 300;
  const expiresInSeconds = Math.max(30, Math.min(3600, rawTtl));

  const endpointUrl = new URL(config.endpoint);
  const host = endpointUrl.host;
  const { amzDate, dateStamp } = formatAmzDates(params.now);
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const canonicalUri = `/${encodeRfc3986(config.bucketName)}/${encodeS3ObjectKey(cleanKey)}`;

  const queryParams = new Map<string, string>([
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${config.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresInSeconds)],
    ['X-Amz-SignedHeaders', params.method === 'PUT' && params.contentType ? 'content-type;host' : 'host'],
  ]);

  if (params.method === 'GET' && params.responseContentDisposition) {
    queryParams.set('response-content-disposition', params.responseContentDisposition);
  }

  const canonicalQueryString = Array.from(queryParams.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  const signedHeaders =
    params.method === 'PUT' && params.contentType ? 'content-type;host' : 'host';
  const canonicalHeaders =
    params.method === 'PUT' && params.contentType
      ? `content-type:${params.contentType}\nhost:${host}\n`
      : `host:${host}\n`;

  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, config.region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto
    .createHmac('sha256', kSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  const signedUrl = `${config.endpoint}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
  return { signedUrl, expiresInSeconds };
}
