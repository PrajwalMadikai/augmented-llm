// A deliberately small markdown renderer for model answers: headings, bullet/numbered
// lists, paragraphs, **bold**, *italic*, `code`, and [n] citation chips.
// It builds React elements (never innerHTML), so model output can't inject markup.
import { Fragment, type ReactNode } from "react";
import type { Source } from "@/lib/threads";

type CiteProps = {
  sources: Source[];
  onHover?: (n: number | null) => void;
};

function inline(text: string, { sources, onHover }: CiteProps, keyBase: string): ReactNode[] {
  // Split on the tokens we understand; everything else is plain text.
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[\d+\]|\*[^*\s][^*]*\*)/g);
  return parts.map((part, i) => {
    const key = `${keyBase}-${i}`;
    if (!part) return null;
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={key} className="font-semibold text-zinc-100">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code key={key} className="rounded bg-white/[0.06] px-1 py-0.5 font-mono text-[0.85em] text-zinc-200">
          {part.slice(1, -1)}
        </code>
      );
    }
    const cite = /^\[(\d+)\]$/.exec(part);
    if (cite) {
      const src = sources.find((s) => s.n === Number(cite[1]));
      if (!src) return <Fragment key={key}>{part}</Fragment>;
      return (
        <a
          key={key}
          href={src.url}
          target="_blank"
          rel="noopener noreferrer"
          title={src.title || src.url}
          onMouseEnter={() => onHover?.(src.n)}
          onMouseLeave={() => onHover?.(null)}
          className="mx-[1px] inline-flex h-[18px] min-w-[22px] items-center justify-center rounded bg-indigo-500/15 px-1 align-[1px] font-mono text-[11px] font-medium text-indigo-300 ring-1 ring-indigo-400/25 transition hover:bg-indigo-500/30 hover:text-indigo-100"
        >
          [{src.n}]
        </a>
      );
    }
    if (part.length > 2 && part.startsWith("*") && part.endsWith("*")) {
      return <em key={key}>{part.slice(1, -1)}</em>;
    }
    return <Fragment key={key}>{part}</Fragment>;
  });
}

type Block =
  | { kind: "h"; level: number; text: string }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "p"; text: string };

function parse(md: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: para.join(" ") });
    para = [];
  };
  for (const raw of md.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flush();
    } else if (h) {
      flush();
      blocks.push({ kind: "h", level: h[1].length, text: h[2] });
    } else if (ul || ol) {
      flush();
      const kind = ul ? "ul" : "ol";
      const text = (ul ?? ol)![1];
      const last = blocks[blocks.length - 1];
      if (last && last.kind === kind) last.items.push(text);
      else blocks.push({ kind, items: [text] });
    } else {
      // A non-indented line after a list starts a paragraph; an indented one continues the item.
      const last = blocks[blocks.length - 1];
      if (!para.length && last && (last.kind === "ul" || last.kind === "ol") && /^\s+/.test(raw)) {
        last.items[last.items.length - 1] += " " + line.trim();
      } else {
        para.push(line.trim());
      }
    }
  }
  flush();
  return blocks;
}

export function Markdown({ text, ...cite }: { text: string } & CiteProps) {
  return (
    <div className="space-y-4 text-[15px] leading-7 text-zinc-300">
      {parse(text).map((b, i) => {
        const k = String(i);
        if (b.kind === "h") {
          return (
            <h3 key={k} className={`pt-2 font-semibold text-zinc-100 ${b.level <= 2 ? "text-lg" : "text-base"}`}>
              {inline(b.text.replace(/\*\*/g, ""), cite, k)}
            </h3>
          );
        }
        if (b.kind !== "p") {
          const List = b.kind;
          return (
            <List key={k} className={`space-y-2 pl-5 marker:text-zinc-500 ${b.kind === "ul" ? "list-disc" : "list-decimal"}`}>
              {b.items.map((it, j) => (
                <li key={j} className="pl-1">{inline(it, cite, `${k}-${j}`)}</li>
              ))}
            </List>
          );
        }
        return <p key={k}>{inline(b.text, cite, k)}</p>;
      })}
    </div>
  );
}
