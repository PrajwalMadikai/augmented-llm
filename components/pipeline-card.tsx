"use client";

import { useState } from "react";
import type { Message } from "@/lib/threads";
import { CalcIcon, CheckIcon, FileIcon, SearchIcon } from "./icons";
import { DomainAvatar, hostname } from "./source-bits";

function parseArgs(raw: string): Record<string, string> {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function summarize(m: Message) {
  const tools = m.tools ?? [];
  const searches = tools.filter((t) => t.name === "web_search").map((t) => parseArgs(t.args).query ?? t.args);
  const reads = tools.filter((t) => t.name === "read_page" && !t.result.startsWith("Error"));
  const readUrls = [...new Set(reads.map((t) => parseArgs(t.args).url).filter(Boolean))];
  const passages = reads.reduce((n, t) => n + (t.result.match(/\[section: /g)?.length ?? 0), 0);
  const fellBack = reads.some((t) => t.result.includes("semantic search unavailable"));
  const calcs = tools.filter((t) => t.name === "calculate").length;
  return { searches, readUrls, passages, fellBack, calcs };
}

export function PipelineCard({ message, working }: { message: Message; working: boolean }) {
  const [open, setOpen] = useState(false);
  const { searches, readUrls, passages, fellBack, calcs } = summarize(message);
  const mode =
    message.retrieval === "bm25" ? "Keyword: BM25" : fellBack ? "BM25 (vector unavailable)" : "Hybrid: BM25 + Vector";
  const tools = message.tools ?? [];

  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-medium text-zinc-200">
          Research &amp; Retrieval Pipeline
          {working && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-400" aria-label="working" />}
        </div>
        <span className="rounded-full border border-white/[0.08] px-2 py-0.5 text-[11px] text-zinc-400">{mode}</span>
      </div>

      <div className="flex flex-wrap gap-2">
        {searches.length === 0 && working && <Chip>Planning searches…</Chip>}
        {searches.map((q, i) => (
          <Chip key={i}>
            <SearchIcon className="text-zinc-400" width={13} height={13} />
            <span className="truncate">Searched: {q}</span>
          </Chip>
        ))}
      </div>

      {(readUrls.length > 0 || calcs > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {readUrls.length > 0 && (
            <Chip>
              <FileIcon className="text-zinc-400" width={13} height={13} />
              {readUrls.length} {readUrls.length === 1 ? "Source" : "Sources"} Read
            </Chip>
          )}
          {readUrls.map((u) => (
            <Chip key={u}>
              <DomainAvatar url={u} size={14} />
              {hostname(u)}
            </Chip>
          ))}
          {calcs > 0 && (
            <Chip>
              <CalcIcon className="text-zinc-400" width={13} height={13} />
              {calcs} {calcs === 1 ? "calculation" : "calculations"}
            </Chip>
          )}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        {passages > 0 ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/25 bg-teal-400/10 px-2.5 py-1 text-xs text-teal-300">
            <CheckIcon width={13} height={13} />
            {passages} passages retrieved
          </span>
        ) : (
          <span />
        )}
        {tools.length > 0 && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className="text-xs text-zinc-500 transition hover:text-zinc-300"
          >
            {open ? "Hide" : "Show"} tool trace ({tools.length})
          </button>
        )}
      </div>

      {open && (
        <div className="mt-3 space-y-2 border-t border-white/[0.06] pt-3">
          {tools.map((t, i) => (
            <details key={i} className="group rounded-lg bg-black/30 px-3 py-2 text-xs">
              <summary className="cursor-pointer break-all text-zinc-400 group-open:text-zinc-200">
                <span className="font-mono text-indigo-300">{t.name}</span> {t.args}
              </summary>
              <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap font-mono text-[11px] leading-5 text-zinc-500">
                {t.result}
              </pre>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-xs text-zinc-300">
      {children}
    </span>
  );
}
