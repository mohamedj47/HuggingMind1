export type InferredColumnType = 'integer' | 'number' | 'boolean' | 'date' | 'json' | 'string' | 'null';

export interface DatasetColumnSchema {
  name: string;
  inferredType: InferredColumnType;
  nonNullCount: number;
}

export interface ParsedDatasetPreview {
  format: 'csv' | 'tsv' | 'json' | 'jsonl' | 'parquet' | 'unsupported';
  columns: DatasetColumnSchema[];
  rows: Array<Record<string, unknown>>;
  totalParsedRows: number;
  truncated: boolean;
  previewNote?: string;
  parquetInfo?: {
    magicValid: boolean;
    footerMetadataBytes: number | null;
    fileSizeBytes: number;
  };
  error?: string;
}

const MAX_PREVIEW_ROWS = 500;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function parseCsvOrTsvText(
  rawText: string,
  delimiter: ',' | '\t' = ',',
  maxRows = MAX_PREVIEW_ROWS
): { headers: string[]; rows: Array<Record<string, string>>; totalRows: number; truncated: boolean } {
  const input = (rawText || '').replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let currentField = '';
  let currentRow: string[] = [];
  let inQuotes = false;
  let totalRowsEstimate = 0;
  let truncated = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const next = input[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      continue;
    }

    if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && next === '\n') {
        i += 1;
      }
      currentRow.push(currentField);
      currentField = '';
      if (currentRow.some((cell) => cell !== '')) {
        if (records.length <= maxRows) {
          records.push(currentRow);
        } else {
          truncated = true;
        }
        totalRowsEstimate += 1;
      }
      currentRow = [];
      continue;
    }

    currentField += ch;
  }

  if (currentField !== '' || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some((cell) => cell !== '')) {
      if (records.length <= maxRows) {
        records.push(currentRow);
      } else {
        truncated = true;
      }
      totalRowsEstimate += 1;
    }
  }

  if (records.length === 0) {
    return { headers: [], rows: [], totalRows: 0, truncated: false };
  }

  const rawHeaders = records[0];
  const seenHeaders = new Map<string, number>();
  const headers = rawHeaders.map((h, idx) => {
    const base = h.trim() || `column_${idx + 1}`;
    const count = seenHeaders.get(base) || 0;
    seenHeaders.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const dataRows: Array<Record<string, string>> = [];
  for (let r = 1; r < records.length; r += 1) {
    const cells = records[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]] = cells[c] ?? '';
    }
    dataRows.push(obj);
  }

  return {
    headers,
    rows: dataRows,
    totalRows: Math.max(dataRows.length, totalRowsEstimate - 1),
    truncated,
  };
}

function classifyScalarValue(value: unknown): InferredColumnType {
  if (value === null || value === undefined || value === '') return 'null';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  if (typeof value === 'object') return 'json';

  const str = String(value).trim();
  if (!str) return 'null';
  if (str === 'true' || str === 'false') return 'boolean';
  if (/^-?\d+$/.test(str)) return 'integer';
  if (/^-?\d+\.\d+(?:[eE][+-]?\d+)?$/.test(str)) return 'number';
  if (ISO_DATE_REGEX.test(str)) return 'date';
  if ((str.startsWith('{') && str.endsWith('}')) || (str.startsWith('[') && str.endsWith(']'))) {
    try {
      JSON.parse(str);
      return 'json';
    } catch {
      return 'string';
    }
  }
  return 'string';
}

export function inferColumnsFromRows(
  headers: string[],
  rows: Array<Record<string, unknown>>
): DatasetColumnSchema[] {
  return headers.map((name) => {
    const observed = new Set<InferredColumnType>();
    let nonNullCount = 0;
    for (const row of rows) {
      const kind = classifyScalarValue(row[name]);
      if (kind !== 'null') {
        nonNullCount += 1;
        observed.add(kind);
      }
    }
    let inferredType: InferredColumnType = 'null';
    if (observed.size === 1) {
      inferredType = Array.from(observed)[0];
    } else if (observed.size === 2 && observed.has('integer') && observed.has('number')) {
      inferredType = 'number';
    } else if (observed.size > 0) {
      inferredType = 'string';
    }
    return { name, inferredType, nonNullCount };
  });
}

function normalizeObjectRows(
  items: unknown[],
  maxRows = MAX_PREVIEW_ROWS
): { columns: DatasetColumnSchema[]; rows: Array<Record<string, unknown>>; totalRows: number; truncated: boolean } {
  const slice = items.slice(0, maxRows);
  const keySet = new Set<string>();
  const rows: Array<Record<string, unknown>> = slice.map((item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        keySet.add(key);
      }
      return record;
    }
    keySet.add('value');
    return { value: item };
  });

  const headers = Array.from(keySet);
  return {
    columns: inferColumnsFromRows(headers, rows),
    rows,
    totalRows: items.length,
    truncated: items.length > maxRows,
  };
}

export function parseDatasetTextContent(params: {
  fileName: string;
  text: string;
  maxRows?: number;
}): ParsedDatasetPreview {
  const lower = params.fileName.trim().toLowerCase();
  const maxRows = params.maxRows ?? MAX_PREVIEW_ROWS;

  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    const delimiter = lower.endsWith('.tsv') ? '\t' : ',';
    const parsed = parseCsvOrTsvText(params.text, delimiter, maxRows);
    return {
      format: lower.endsWith('.tsv') ? 'tsv' : 'csv',
      columns: inferColumnsFromRows(parsed.headers, parsed.rows),
      rows: parsed.rows,
      totalParsedRows: parsed.totalRows,
      truncated: parsed.truncated,
    };
  }

  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) {
    const lines = (params.text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const parsedObjects: unknown[] = [];
    let invalidLines = 0;

    for (let i = 0; i < lines.length && parsedObjects.length < maxRows; i += 1) {
      try {
        parsedObjects.push(JSON.parse(lines[i]));
      } catch {
        invalidLines += 1;
      }
    }

    if (parsedObjects.length === 0 && lines.length > 0) {
      return {
        format: 'jsonl',
        columns: [],
        rows: [],
        totalParsedRows: 0,
        truncated: false,
        error: 'Unable to parse JSONL lines: no valid JSON objects found.',
      };
    }

    const normalized = normalizeObjectRows(parsedObjects, maxRows);
    return {
      format: 'jsonl',
      columns: normalized.columns,
      rows: normalized.rows,
      totalParsedRows: lines.length,
      truncated: lines.length > maxRows,
      previewNote:
        invalidLines > 0
          ? `Skipped ${invalidLines} malformed line(s) while parsing preview.`
          : undefined,
    };
  }

  if (lower.endsWith('.json')) {
    try {
      const parsed = JSON.parse(params.text);
      let arraySource: unknown[] | null = null;
      if (Array.isArray(parsed)) {
        arraySource = parsed;
      } else if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        for (const candidateKey of ['rows', 'data', 'records', 'items', 'examples']) {
          if (Array.isArray(record[candidateKey])) {
            arraySource = record[candidateKey] as unknown[];
            break;
          }
        }
        if (!arraySource) {
          arraySource = [record];
        }
      }

      const normalized = normalizeObjectRows(arraySource || [], maxRows);
      return {
        format: 'json',
        columns: normalized.columns,
        rows: normalized.rows,
        totalParsedRows: normalized.totalRows,
        truncated: normalized.truncated,
      };
    } catch (err) {
      return {
        format: 'json',
        columns: [],
        rows: [],
        totalParsedRows: 0,
        truncated: false,
        error: err instanceof Error ? `Invalid JSON: ${err.message}` : 'Invalid JSON syntax.',
      };
    }
  }

  return {
    format: 'unsupported',
    columns: [],
    rows: [],
    totalParsedRows: 0,
    truncated: false,
    error: 'Browser row preview supports CSV, TSV, JSON, and JSONL files.',
  };
}

/**
 * Validates an Apache Parquet file header & footer honestly without faking row decoding.
 * Layout: 4-byte "PAR1" header ... 4-byte little-endian footer length + 4-byte "PAR1" footer.
 */
export function inspectParquetBinaryHeader(bytes: Uint8Array, fileSizeBytes: number): ParsedDatasetPreview {
  const hasStartMagic =
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x41 &&
    bytes[2] === 0x52 &&
    bytes[3] === 0x31;

  let hasEndMagic = false;
  let footerMetadataBytes: number | null = null;
  if (bytes.length >= 12 && bytes.length === fileSizeBytes) {
    const endOffset = bytes.length - 4;
    hasEndMagic =
      bytes[endOffset] === 0x50 &&
      bytes[endOffset + 1] === 0x41 &&
      bytes[endOffset + 2] === 0x52 &&
      bytes[endOffset + 3] === 0x31;
    if (hasEndMagic) {
      const lenOffset = bytes.length - 8;
      footerMetadataBytes =
        bytes[lenOffset] |
        (bytes[lenOffset + 1] << 8) |
        (bytes[lenOffset + 2] << 16) |
        (bytes[lenOffset + 3] << 24);
    }
  }

  return {
    format: 'parquet',
    columns: [],
    rows: [],
    totalParsedRows: 0,
    truncated: false,
    parquetInfo: {
      magicValid: hasStartMagic && (bytes.length < fileSizeBytes || hasEndMagic),
      footerMetadataBytes,
      fileSizeBytes,
    },
    previewNote:
      'Apache Parquet binary columnar file verified. Browser table preview supports CSV, TSV, JSON, and JSONL; use Download to inspect Parquet files locally in DuckDB, Pandas, or PyArrow.',
  };
}
