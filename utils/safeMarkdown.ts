export interface ParsedFrontmatter {
  metadata: Record<string, string | string[]>;
  body: string;
}

export type MarkdownInlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: MarkdownInlineNode[] }
  | { type: 'em'; children: MarkdownInlineNode[] }
  | { type: 'del'; children: MarkdownInlineNode[] }
  | { type: 'link'; href: string; label: string }
  | { type: 'image'; src: string; alt: string };

export type MarkdownBlockNode =
  | { type: 'heading'; depth: 1 | 2 | 3 | 4 | 5 | 6; children: MarkdownInlineNode[] }
  | { type: 'paragraph'; children: MarkdownInlineNode[] }
  | { type: 'blockquote'; blocks: MarkdownBlockNode[] }
  | { type: 'code'; lang: string; code: string }
  | { type: 'list'; ordered: boolean; items: MarkdownInlineNode[][] }
  | { type: 'table'; headers: MarkdownInlineNode[][]; rows: MarkdownInlineNode[][][] }
  | { type: 'hr' };

const SAFE_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function sanitizeMarkdownUrl(rawUrl: string): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;

  // Relative anchor or path (never protocol-relative //evil.com)
  if (trimmed.startsWith('#')) return trimmed;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  if (
    !trimmed.includes(':') &&
    !trimmed.startsWith('//') &&
    /^[a-zA-Z0-9._~/?#=&%-]+$/.test(trimmed)
  ) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (!SAFE_URL_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractYamlFrontmatter(rawMarkdown: string): ParsedFrontmatter {
  const normalized = (rawMarkdown || '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { metadata: {}, body: normalized };
  }

  const endIdx = normalized.indexOf('\n---\n', 4);
  const altEnd = normalized.endsWith('\n---') ? normalized.length - 4 : -1;
  const closingIdx = endIdx !== -1 ? endIdx : altEnd;
  if (closingIdx === -1) {
    return { metadata: {}, body: normalized };
  }

  const rawYaml = normalized.slice(4, closingIdx);
  const body = normalized.slice(closingIdx + (endIdx !== -1 ? 5 : 4)).replace(/^\n+/, '');
  const metadata: Record<string, string | string[]> = {};

  const lines = rawYaml.split('\n');
  let activeKey: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;

    const listMatch = line.match(/^\s*-\s+(.+)$/);
    if (listMatch && activeKey) {
      const value = listMatch[1].trim().replace(/^["']|["']$/g, '');
      const existing = metadata[activeKey];
      if (Array.isArray(existing)) {
        existing.push(value);
      } else {
        metadata[activeKey] = value ? [value] : [];
      }
      continue;
    }

    const kvMatch = line.match(/^([a-zA-Z0-9_-]{1,64}):\s*(.*)$/);
    if (!kvMatch) {
      activeKey = null;
      continue;
    }

    const key = kvMatch[1].trim().toLowerCase();
    const rawVal = kvMatch[2].trim();
    activeKey = key;

    if (!rawVal) {
      metadata[key] = [];
      continue;
    }

    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      const inner = rawVal.slice(1, -1).trim();
      metadata[key] = inner
        ? inner
            .split(',')
            .map((item) => item.trim().replace(/^["']|["']$/g, ''))
            .filter(Boolean)
        : [];
      continue;
    }

    metadata[key] = rawVal.replace(/^["']|["']$/g, '');
  }

  return { metadata, body };
}

export function parseMarkdownInline(text: string): MarkdownInlineNode[] {
  const nodes: MarkdownInlineNode[] = [];
  let i = 0;
  let buffer = '';

  const flushBuffer = () => {
    if (buffer) {
      nodes.push({ type: 'text', text: buffer });
      buffer = '';
    }
  };

  while (i < text.length) {
    // Inline code `...`
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end !== -1) {
        flushBuffer();
        nodes.push({ type: 'code', text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Image ![alt](url)
    if (text[i] === '!' && text[i + 1] === '[') {
      const closeBracket = text.indexOf(']', i + 2);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const alt = text.slice(i + 2, closeBracket);
          const rawSrc = text.slice(closeBracket + 2, closeParen).split(/\s+/)[0] || '';
          const safeSrc = sanitizeMarkdownUrl(rawSrc);
          flushBuffer();
          if (safeSrc) {
            nodes.push({ type: 'image', src: safeSrc, alt });
          } else {
            nodes.push({ type: 'text', text: alt || '[blocked image]' });
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Link [label](url)
    if (text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const label = text.slice(i + 1, closeBracket);
          const rawHref = text.slice(closeBracket + 2, closeParen).split(/\s+/)[0] || '';
          const safeHref = sanitizeMarkdownUrl(rawHref);
          flushBuffer();
          if (safeHref) {
            nodes.push({ type: 'link', href: safeHref, label });
          } else {
            nodes.push({ type: 'text', text: label });
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Strong **...** or __...__
    if (
      (text[i] === '*' && text[i + 1] === '*') ||
      (text[i] === '_' && text[i + 1] === '_')
    ) {
      const marker = text.slice(i, i + 2);
      const end = text.indexOf(marker, i + 2);
      if (end !== -1 && end > i + 2) {
        flushBuffer();
        nodes.push({
          type: 'strong',
          children: parseMarkdownInline(text.slice(i + 2, end)),
        });
        i = end + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (text[i] === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2);
      if (end !== -1 && end > i + 2) {
        flushBuffer();
        nodes.push({
          type: 'del',
          children: parseMarkdownInline(text.slice(i + 2, end)),
        });
        i = end + 2;
        continue;
      }
    }

    // Italic *...* or _..._
    if (text[i] === '*' || text[i] === '_') {
      const marker = text[i];
      const end = text.indexOf(marker, i + 1);
      if (end !== -1 && end > i + 1) {
        flushBuffer();
        nodes.push({
          type: 'em',
          children: parseMarkdownInline(text.slice(i + 1, end)),
        });
        i = end + 1;
        continue;
      }
    }

    buffer += text[i];
    i += 1;
  }

  flushBuffer();
  return nodes;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

export function parseSafeMarkdown(rawBody: string): MarkdownBlockNode[] {
  const lines = (rawBody || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlockNode[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (!trimmed) {
      idx += 1;
      continue;
    }

    // Fenced code block ```
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      const fence = trimmed.slice(0, 3);
      const lang = trimmed.slice(3).trim().replace(/[^a-zA-Z0-9._+-]/g, '');
      const codeLines: string[] = [];
      idx += 1;
      while (idx < lines.length && !lines[idx].trim().startsWith(fence)) {
        codeLines.push(lines[idx]);
        idx += 1;
      }
      if (idx < lines.length) idx += 1;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^([-*_])(?:\s*\1){2,}\s*$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      idx += 1;
      continue;
    }

    // Heading #..######
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const depth = Math.min(6, Math.max(1, headingMatch[1].length)) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({
        type: 'heading',
        depth,
        children: parseMarkdownInline(headingMatch[2].replace(/\s+#+$/, '').trim()),
      });
      idx += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (idx < lines.length && lines[idx].trim().startsWith('>')) {
        quoteLines.push(lines[idx].trim().replace(/^>\s?/, ''));
        idx += 1;
      }
      blocks.push({
        type: 'blockquote',
        blocks: parseSafeMarkdown(quoteLines.join('\n')),
      });
      continue;
    }

    // Table
    if (
      line.includes('|') &&
      idx + 1 < lines.length &&
      isTableSeparatorLine(lines[idx + 1])
    ) {
      const headers = splitTableRow(line).map((c) => parseMarkdownInline(c));
      idx += 2;
      const rows: MarkdownInlineNode[][][] = [];
      while (idx < lines.length && lines[idx].includes('|') && lines[idx].trim()) {
        rows.push(splitTableRow(lines[idx]).map((c) => parseMarkdownInline(c)));
        idx += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Unordered or Ordered List
    const ulMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    const olMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: MarkdownInlineNode[][] = [];
      while (idx < lines.length) {
        const cur = lines[idx];
        const m = ordered
          ? cur.match(/^\s*\d+[.)]\s+(.+)$/)
          : cur.match(/^\s*[-*+]\s+(.+)$/);
        if (!m) break;
        items.push(parseMarkdownInline(m[1].trim()));
        idx += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    const paraLines: string[] = [trimmed];
    idx += 1;
    while (idx < lines.length) {
      const next = lines[idx].trim();
      if (
        !next ||
        next.startsWith('#') ||
        next.startsWith('```') ||
        next.startsWith('~~~') ||
        next.startsWith('>') ||
        /^([-*_])(?:\s*\1){2,}\s*$/.test(next) ||
        /^\s*[-*+]\s+/.test(lines[idx]) ||
        /^\s*\d+[.)]\s+/.test(lines[idx])
      ) {
        break;
      }
      paraLines.push(next);
      idx += 1;
    }
    blocks.push({
      type: 'paragraph',
      children: parseMarkdownInline(paraLines.join(' ')),
    });
  }

  return blocks;
}
