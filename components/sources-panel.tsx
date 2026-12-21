"use client";

import type { Source } from "@/lib/threads";
import { ChevronsRightIcon, SparkleIcon } from "./icons";
import { DomainAvatar, hostname } from "./source-bits";

export function SourcesPanel({
  sources,
  highlighted,
  onClose,
}: {
  sources: Source[];
  highlighted: number | null;
  onClose: () => void;
}) {
  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-l border-white/[0.06] bg-[#0c0c10]">
      <div className="flex h-14 items-center justify-between border-b border-white/[0.06] px-4">
        <div>
          <p className="text-sm font-medium text-zinc-100">Sources &amp; Citations</p>
          <p className="text-[11px] text-zinc-500">
            {sources.length} {sources.length === 1 ? "Source" : "Sources"}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Hide sources"
          className="rounded-md p-1.5 text-zinc-500 transition hover:bg-white/[0.05] hover:text-zinc-200"
        >
          <ChevronsRightIcon />
        </button>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {sources.length === 0 && (
          <p className="px-1 pt-2 text-xs leading-5 text-zinc-500">
            Sources the agent finds will appear here, numbered to match the citations in the answer.
          </p>
        )}
        {sources.map((s) => (
          <a
            key={s.n}
            href={s.url}
            target="_blank"
            rel="noopener noreferrer"
            className={`block rounded-lg border p-3 transition ${
              highlighted === s.n
                ? "border-indigo-400/50 bg-indigo-500/10"
                : "border-white/[0.07] bg-white/[0.02] hover:border-white/[0.15] hover:bg-white/[0.04]"
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-zinc-500">
                <DomainAvatar url={s.url} size={14} />
                <span className="truncate">{hostname(s.url)}</span>
              </span>
              <span className="rounded bg-white/[0.06] px-1.5 font-mono text-[10px] text-zinc-400">{s.n}</span>
            </div>
            <p className="line-clamp-2 text-[13px] font-medium leading-5 text-zinc-200">{s.title || s.url}</p>
            {!s.read && <p className="mt-1 text-[10px] text-zinc-600">Search snippet only</p>}
          </a>
        ))}
      </div>

      <div className="flex justify-end p-6 text-zinc-700/60">
        <SparkleIcon width={40} height={40} />
      </div>
    </aside>
  );
}
