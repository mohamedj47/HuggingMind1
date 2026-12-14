import { resolveRepoFileSizeLimitBytes } from '../lib/repoStorageConfig';

export interface FileValidationResult {
  valid: boolean;
  detectedKind:
    | 'markdown'
    | 'json'
    | 'jsonl'
    | 'csv'
    | 'tsv'
    | 'parquet'
    | 'html'
    | 'css'
    | 'javascript'
    | 'python'
    | 'yaml'
    | 'safetensors'
    | 'gguf'
    | 'onnx'
    | 'pytorch'
    | 'archive'
    | 'image'
    | 'text'
    | 'binary';
  normalizedMimeType: string;
  warning?: string;
  error?: string;
}

const BLOCKED_EXECUTABLE_EXTENSIONS = new Set([
  'exe',
  'dll',
  'bat',
  'cmd',
  'msi',
  'scr',
  'com',
  'pif',
  'vbs',
  'vbe',
  'jse',
  'wsf',
  'wsh',
  'ps1',
  'app',
  'dmg',
  'pkg',
]);

const TEXT_EXTENSIONS = new Set([
  'md',
  'markdown',
  'txt',
  'json',
  'jsonl',
  'ndjson',
  'csv',
  'tsv',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'html',
  'htm',
  'css',
  'js',
  'mjs',
  'ts',
  'tsx',
  'py',
  'sh',
  'sql',
  'gitattributes',
  'gitignore',
]);

function getExtension(fileName: string): string {
  const clean = fileName.trim().toLowerCase();
  if (clean === 'dockerfile' || clean === 'license' || clean === 'readme') return clean;
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === clean.length - 1) return '';
  return clean.slice(dotIdx + 1);
}

function hasPrefix(bytes: Uint8Array, ascii: string): boolean {
  if (bytes.length < ascii.length) return false;
  for (let i = 0; i < ascii.length; i += 1) {
    if (bytes[i] !== ascii.charCodeAt(i)) return false;
  }
  return true;
}

function hasMagicBytes(bytes: Uint8Array, magic: number[]): boolean {
  if (bytes.length < magic.length) return false;
  for (let i = 0; i < magic.length; i += 1) {
    if (bytes[i] !== magic[i]) return false;
  }
  return true;
}

function containsNullBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function looksLikeHtmlSniff(textHead: string): boolean {
  const trimmed = textHead.trim().toLowerCase();
  return (
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<script') ||
    trimmed.startsWith('<svg')
  );
}

export async function readBlobHeaderBytes(blob: Blob, maxBytes = 8192): Promise<Uint8Array> {
  const slice = blob.slice(0, Math.min(blob.size, maxBytes));
  const buf = await slice.arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Validates file name, size, extension, and actual byte signatures (never trusting browser MIME alone).
 */
export function validateRepoFileHeader(params: {
  fileName: string;
  sizeBytes: number;
  headerBytes: Uint8Array;
  browserMimeType?: string | null;
  maxBytes?: number;
}): FileValidationResult {
  const fileName = params.fileName.trim();
  const ext = getExtension(fileName);
  const effectiveMax = resolveRepoFileSizeLimitBytes(params.maxBytes);

  if (!fileName || fileName.length > 255) {
    return {
      valid: false,
      detectedKind: 'binary',
      normalizedMimeType: 'application/octet-stream',
      error: 'File name must be between 1 and 255 characters.',
    };
  }

  if (params.sizeBytes < 0 || !Number.isFinite(params.sizeBytes)) {
    return {
      valid: false,
      detectedKind: 'binary',
      normalizedMimeType: 'application/octet-stream',
      error: 'Invalid file size.',
    };
  }

  if (params.sizeBytes > effectiveMax) {
    const maxMiB = Math.round(effectiveMax / (1024 * 1024));
    return {
      valid: false,
      detectedKind: 'binary',
      normalizedMimeType: 'application/octet-stream',
      error: `File exceeds the ${maxMiB} MiB storage limit.`,
    };
  }

  if (BLOCKED_EXECUTABLE_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      detectedKind: 'binary',
      normalizedMimeType: 'application/octet-stream',
      error: `Executable file type (.${ext}) is blocked for security reasons.`,
    };
  }

  const header = params.headerBytes;

  // Block native PE/ELF/Mach-O executables disguised with another extension (unless weights/model binary like .bin/.pt)
  const isModelWeightExt = new Set([
    'bin',
    'pt',
    'pth',
    'ckpt',
    'safetensors',
    'gguf',
    'onnx',
    'h5',
    'tflite',
    'msgpack',
    'pkl',
  ]).has(ext);

  if (!isModelWeightExt) {
    // MZ (Windows PE), \x7fELF (Linux ELF), Mach-O
    if (
      hasMagicBytes(header, [0x4d, 0x5a]) ||
      hasMagicBytes(header, [0x7f, 0x45, 0x4c, 0x46]) ||
      hasMagicBytes(header, [0xcf, 0xfa, 0xed, 0xfe]) ||
      hasMagicBytes(header, [0xfe, 0xed, 0xfa, 0xcf])
    ) {
      return {
        valid: false,
        detectedKind: 'binary',
        normalizedMimeType: 'application/octet-stream',
        error: `File "${fileName}" contains native executable binary headers and cannot be uploaded as .${ext || 'file'}.`,
      };
    }
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const textHead = decoder.decode(header);

  // Parquet magic header validation ('PAR1')
  if (ext === 'parquet') {
    if (header.length < 4 || !hasPrefix(header, 'PAR1')) {
      return {
        valid: false,
        detectedKind: 'parquet',
        normalizedMimeType: 'application/vnd.apache.parquet',
        error: 'Invalid Parquet file: missing PAR1 header magic bytes.',
      };
    }
    return {
      valid: true,
      detectedKind: 'parquet',
      normalizedMimeType: 'application/vnd.apache.parquet',
    };
  }

  // GGUF magic header validation ('GGUF')
  if (ext === 'gguf') {
    if (header.length >= 4 && !hasPrefix(header, 'GGUF')) {
      return {
        valid: false,
        detectedKind: 'gguf',
        normalizedMimeType: 'application/octet-stream',
        error: 'Invalid GGUF file: missing GGUF header magic bytes.',
      };
    }
    return {
      valid: true,
      detectedKind: 'gguf',
      normalizedMimeType: 'application/octet-stream',
    };
  }

  // Safetensors header validation: 8-byte little-endian uint64 JSON header length followed by '{'
  if (ext === 'safetensors') {
    if (header.length >= 9 && header[8] !== 0x7b) {
      return {
        valid: false,
        detectedKind: 'safetensors',
        normalizedMimeType: 'application/octet-stream',
        error: 'Invalid Safetensors file: expected JSON metadata header block.',
      };
    }
    return {
      valid: true,
      detectedKind: 'safetensors',
      normalizedMimeType: 'application/octet-stream',
    };
  }

  // Text-based files must not contain NUL bytes
  if (TEXT_EXTENSIONS.has(ext) && header.length > 0 && containsNullBytes(header)) {
    return {
      valid: false,
      detectedKind: 'binary',
      normalizedMimeType: 'application/octet-stream',
      error: `File "${fileName}" contains binary null bytes and is not a valid .${ext} text file.`,
    };
  }

  // Prevent HTML/SVG spoofing inside data/markdown files
  if (
    (ext === 'csv' || ext === 'tsv' || ext === 'json' || ext === 'jsonl' || ext === 'ndjson') &&
    looksLikeHtmlSniff(textHead)
  ) {
    return {
      valid: false,
      detectedKind: 'text',
      normalizedMimeType: 'text/plain; charset=utf-8',
      error: `File "${fileName}" appears to contain HTML/SVG markup rather than structured ${ext.toUpperCase()} data.`,
    };
  }

  if (ext === 'json') {
    const trimmed = textHead.trimStart();
    if (trimmed.length > 0 && !trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      return {
        valid: false,
        detectedKind: 'json',
        normalizedMimeType: 'application/json; charset=utf-8',
        error: `File "${fileName}" does not begin with a valid JSON object or array.`,
      };
    }
    return {
      valid: true,
      detectedKind: 'json',
      normalizedMimeType: 'application/json; charset=utf-8',
    };
  }

  if (ext === 'jsonl' || ext === 'ndjson') {
    const firstNonEmptyLine = textHead
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (firstNonEmptyLine && !firstNonEmptyLine.startsWith('{') && !firstNonEmptyLine.startsWith('[')) {
      return {
        valid: false,
        detectedKind: 'jsonl',
        normalizedMimeType: 'application/x-ndjson; charset=utf-8',
        error: `File "${fileName}" does not appear to contain line-delimited JSON objects.`,
      };
    }
    return {
      valid: true,
      detectedKind: 'jsonl',
      normalizedMimeType: 'application/x-ndjson; charset=utf-8',
    };
  }

  if (ext === 'csv') {
    return {
      valid: true,
      detectedKind: 'csv',
      normalizedMimeType: 'text/csv; charset=utf-8',
    };
  }

  if (ext === 'tsv') {
    return {
      valid: true,
      detectedKind: 'tsv',
      normalizedMimeType: 'text/tab-separated-values; charset=utf-8',
    };
  }

  if (ext === 'md' || ext === 'markdown' || ext === 'readme') {
    return {
      valid: true,
      detectedKind: 'markdown',
      normalizedMimeType: 'text/markdown; charset=utf-8',
    };
  }

  if (ext === 'html' || ext === 'htm') {
    return {
      valid: true,
      detectedKind: 'html',
      normalizedMimeType: 'text/html; charset=utf-8',
    };
  }

  if (ext === 'css') {
    return {
      valid: true,
      detectedKind: 'css',
      normalizedMimeType: 'text/css; charset=utf-8',
    };
  }

  if (ext === 'js' || ext === 'mjs') {
    return {
      valid: true,
      detectedKind: 'javascript',
      normalizedMimeType: 'text/javascript; charset=utf-8',
    };
  }

  if (ext === 'py') {
    return {
      valid: true,
      detectedKind: 'python',
      normalizedMimeType: 'text/x-python; charset=utf-8',
    };
  }

  if (ext === 'yaml' || ext === 'yml') {
    return {
      valid: true,
      detectedKind: 'yaml',
      normalizedMimeType: 'application/yaml; charset=utf-8',
    };
  }

  if (ext === 'onnx') {
    return {
      valid: true,
      detectedKind: 'onnx',
      normalizedMimeType: 'application/octet-stream',
    };
  }

  if (ext === 'pt' || ext === 'pth' || ext === 'ckpt' || ext === 'bin' || ext === 'h5') {
    return {
      valid: true,
      detectedKind: 'pytorch',
      normalizedMimeType: 'application/octet-stream',
    };
  }

  if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || ext === 'gif') {
    const isPng = hasMagicBytes(header, [0x89, 0x50, 0x4e, 0x47]);
    const isJpg = hasMagicBytes(header, [0xff, 0xd8, 0xff]);
    const isGif = hasPrefix(header, 'GIF8');
    const isWebp = hasPrefix(header, 'RIFF');
    if (header.length >= 4 && !isPng && !isJpg && !isGif && !isWebp) {
      return {
        valid: false,
        detectedKind: 'image',
        normalizedMimeType: 'application/octet-stream',
        error: `Image "${fileName}" failed header signature check.`,
      };
    }
    const mime =
      ext === 'png'
        ? 'image/png'
        : ext === 'gif'
          ? 'image/gif'
          : ext === 'webp'
            ? 'image/webp'
            : 'image/jpeg';
    return { valid: true, detectedKind: 'image', normalizedMimeType: mime };
  }

  if (ext === 'zip' || ext === 'gz' || ext === 'tar' || ext === 'zst') {
    return {
      valid: true,
      detectedKind: 'archive',
      normalizedMimeType: 'application/octet-stream',
    };
  }

  if (TEXT_EXTENSIONS.has(ext) || ext === 'dockerfile' || ext === 'license') {
    return {
      valid: true,
      detectedKind: 'text',
      normalizedMimeType: 'text/plain; charset=utf-8',
    };
  }

  return {
    valid: true,
    detectedKind: 'binary',
    normalizedMimeType: 'application/octet-stream',
  };
}

export async function validateRepoUploadBlob(
  fileName: string,
  blob: Blob,
  maxBytes?: number
): Promise<FileValidationResult> {
  const headerBytes = await readBlobHeaderBytes(blob);
  return validateRepoFileHeader({
    fileName,
    sizeBytes: blob.size,
    headerBytes,
    browserMimeType: blob.type,
    maxBytes,
  });
}
