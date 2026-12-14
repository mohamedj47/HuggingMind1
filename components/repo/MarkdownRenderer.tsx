import React, { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  extractYamlFrontmatter,
  parseSafeMarkdown,
  type MarkdownBlockNode,
  type MarkdownInlineNode,
} from '../../utils/safeMarkdown';

interface MarkdownRendererProps {
  content: string;
  showFrontmatter?: boolean;
}

const InlineNodes: React.FC<{ nodes: MarkdownInlineNode[] }> = ({ nodes }) => {
  return (
    <>
      {nodes.map((node, idx) => {
        if (node.type === 'text') {
          return <React.Fragment key={idx}>{node.text}</React.Fragment>;
        }
        if (node.type === 'code') {
          return (
            <code
              key={idx}
              className="rounded border border-gray-200 bg-gray-100 px-1.5 py-0.5 font-mono text-[0.85em] text-gray-900"
            >
              {node.text}
            </code>
          );
        }
        if (node.type === 'strong') {
          return (
            <strong key={idx} className="font-semibold text-gray-900">
              <InlineNodes nodes={node.children} />
            </strong>
          );
        }
        if (node.type === 'em') {
          return (
            <em key={idx} className="italic">
              <InlineNodes nodes={node.children} />
            </em>
          );
        }
        if (node.type === 'del') {
          return (
            <del key={idx} className="text-gray-500 line-through">
              <InlineNodes nodes={node.children} />
            </del>
          );
        }
        if (node.type === 'link') {
          const isExternal = node.href.startsWith('http://') || node.href.startsWith('https://');
          return (
            <a
              key={idx}
              href={node.href}
              target={isExternal ? '_blank' : undefined}
              rel={isExternal ? 'noopener noreferrer' : undefined}
              className="font-medium text-indigo-700 underline decoration-indigo-300 underline-offset-2 hover:text-indigo-900"
            >
              {node.label}
            </a>
          );
        }
        if (node.type === 'image') {
          return (
            <img
              key={idx}
              src={node.src}
              alt={node.alt}
              loading="lazy"
              referrerPolicy="no-referrer"
              className="my-2 max-h-80 max-w-full rounded-lg border border-gray-200 object-contain"
            />
          );
        }
        return null;
      })}
    </>
  );
};

const CodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900 text-gray-100">
      <div className="flex items-center justify-between border-b border-gray-800 bg-gray-950/70 px-3.5 py-1.5 text-[11px] text-gray-400">
        <span className="font-mono uppercase">{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-gray-300 hover:bg-white/10 hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
};

const BlockList: React.FC<{ blocks: MarkdownBlockNode[] }> = ({ blocks }) => {
  return (
    <div className="space-y-4">
      {blocks.map((block, idx) => {
        if (block.type === 'hr') {
          return <hr key={idx} className="border-gray-200" />;
        }
        if (block.type === 'code') {
          return <CodeBlock key={idx} lang={block.lang} code={block.code} />;
        }
        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={idx}
              className="border-l-4 border-gray-300 bg-gray-50 px-4 py-2.5 text-sm text-gray-700"
            >
              <BlockList blocks={block.blocks} />
            </blockquote>
          );
        }
        if (block.type === 'heading') {
          const Tag = (`h${block.depth}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6');
          const sizeClass =
            block.depth === 1
              ? 'text-xl font-bold text-gray-900 border-b border-gray-100 pb-2'
              : block.depth === 2
                ? 'text-lg font-bold text-gray-900 border-b border-gray-100 pb-1.5'
                : block.depth === 3
                  ? 'text-base font-semibold text-gray-900'
                  : 'text-sm font-semibold text-gray-900';
          return (
            <Tag key={idx} className={sizeClass}>
              <InlineNodes nodes={block.children} />
            </Tag>
          );
        }
        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul';
          return (
            <ListTag
              key={idx}
              className={`space-y-1.5 pl-6 text-sm leading-relaxed text-gray-700 ${
                block.ordered ? 'list-decimal' : 'list-disc'
              }`}
            >
              {block.items.map((itemNodes, itemIdx) => (
                <li key={itemIdx}>
                  <InlineNodes nodes={itemNodes} />
                </li>
              ))}
            </ListTag>
          );
        }
        if (block.type === 'table') {
          return (
            <div key={idx} className="overflow-x-auto rounded-xl border border-gray-200">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50 text-gray-700">
                    {block.headers.map((headerNodes, hIdx) => (
                      <th key={hIdx} className="px-3 py-2 font-semibold">
                        <InlineNodes nodes={headerNodes} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {block.rows.map((rowCells, rIdx) => (
                    <tr key={rIdx} className="hover:bg-gray-50/70">
                      {rowCells.map((cellNodes, cIdx) => (
                        <td key={cIdx} className="px-3 py-2 text-gray-700">
                          <InlineNodes nodes={cellNodes} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={idx} className="text-sm leading-relaxed text-gray-700">
            <InlineNodes nodes={block.children} />
          </p>
        );
      })}
    </div>
  );
};

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  showFrontmatter = true,
}) => {
  const { metadata, blocks } = useMemo(() => {
    const parsedFm = extractYamlFrontmatter(content);
    return {
      metadata: parsedFm.metadata,
      blocks: parseSafeMarkdown(parsedFm.body),
    };
  }, [content]);

  const frontmatterEntries = Object.entries(metadata);

  return (
    <div className="space-y-5">
      {showFrontmatter && frontmatterEntries.length > 0 && (
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3.5">
          <div className="mb-2 text-[11px] font-semibold tracking-wider text-gray-500 uppercase">
            Card Metadata (YAML)
          </div>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
            {frontmatterEntries.map(([key, value]) => (
              <div key={key} className="flex items-baseline justify-between gap-3 border-b border-gray-200/70 pb-1">
                <dt className="font-mono font-medium text-gray-500">{key}</dt>
                <dd className="truncate font-mono text-gray-900">
                  {Array.isArray(value) ? value.join(', ') : value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {blocks.length === 0 ? (
        <p className="text-sm text-gray-500 italic">This README document has no body content yet.</p>
      ) : (
        <BlockList blocks={blocks} />
      )}
    </div>
  );
};
