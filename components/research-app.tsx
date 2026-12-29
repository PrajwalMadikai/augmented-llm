"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { threadStore, type Message, type RetrievalMode, type Thread } from "@/lib/threads";
import {
  ArrowRightIcon,
  CopyIcon,
  PanelIcon,
  PlusIcon,
  SparkleIcon,
  TrashIcon,
  ChevronsLeftIcon,
} from "./icons";
import { Markdown } from "./markdown";
import { PipelineCard } from "./pipeline-card";
import { SourcesPanel } from "./sources-panel";

const EXAMPLES = [
  "What is reciprocal rank fusion and why is it used in hybrid search?",
  "Compare BM25 and embedding-based retrieval: strengths and weaknesses.",
  "What is prompt injection and how do developers defend against it?",
];

type Turn = { question: string; answer?: Message; index: number };

function toTurns(messages: Message[]): Turn[] {
  const turns: Turn[] = [];
  messages.forEach((m, i) => {
    if (m.role === "user") turns.push({ question: m.content, index: i });
    else if (turns.length) turns[turns.length - 1].answer = m;
  });
  return turns;
}

const citedCount = (m?: Message) =>
  m ? new Set([...m.content.matchAll(/\[(\d+)\]/g)].map((x) => x[1])).size : 0;

export default function ResearchApp({ model }: { model: string }) {
  const threads = useSyncExternalStore(threadStore.subscribe, threadStore.getSnapshot, threadStore.getServerSnapshot);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retrieval, setRetrieval] = useState<RetrievalMode>("hybrid");
  const [showSources, setShowSources] = useState(true);
  const [activeTurn, setActiveTurn] = useState<number | null>(null); // null = latest
  const [highlight, setHighlight] = useState<number | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const thread: Thread | undefined = threads.find((t) => t.id === selectedId);
  const turns = useMemo(() => toTurns(thread?.messages ?? []), [thread]);
  const loading = loadingId !== null;
  const loadingHere = loadingId !== null && loadingId === thread?.id;

  const shownTurn = turns[activeTurn ?? turns.length - 1];
  const panelSources = shownTurn?.answer?.sources ?? [];
  const lastAnswer = turns[turns.length - 1]?.answer;

  // Follow the stream while the current thread is being answered.
  const streamKey = thread ? `${thread.messages.length}:${lastAnswer?.tools?.length ?? 0}:${lastAnswer?.content.length ?? 0}` : "";
  useEffect(() => {
    if (loadingHere) bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [streamKey, loadingHere]);

  function selectThread(id: string | null) {
    setSelectedId(id);
    setActiveTurn(null);
    setHighlight(null);
    setError(null);
  }

  async function ask(text: string) {
    text = text.trim();
    if (!text || loading) return;

    const id = thread?.id ?? threadStore.create(text).id;
    if (!thread) selectThread(id);
    const prior = thread?.messages ?? [];
    const history: Message[] = [...prior, { role: "user", content: text }];
    threadStore.update(id, (t) => ({
      ...t,
      messages: [...history, { role: "assistant", content: "", tools: [], retrieval }],
    }));
    setActiveTurn(null);
    setError(null);
    setLoadingId(id);

    const updateLast = (fn: (m: Message) => Message) =>
      threadStore.update(id, (t) => ({ ...t, messages: [...t.messages.slice(0, -1), fn(t.messages[t.messages.length - 1])] }));

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Only role + content go to the server; traces and sources are UI-only.
        body: JSON.stringify({
          messages: history.map(({ role, content }) => ({ role, content })),
          retrieval,
        }),
      });
      if (!res.ok || !res.body) {
        const detail = await res.json().catch(() => null);
        throw new Error(detail?.error ?? `Request failed (${res.status})`);
      }

      // One JSON event per line; a network chunk may end mid-line, so buffer.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line);
          if (event.type === "tool") {
            updateLast((m) => ({
              ...m,
              tools: [...(m.tools ?? []), { name: event.name, args: event.args, result: event.result }],
            }));
          } else if (event.type === "delta") {
            updateLast((m) => ({ ...m, content: m.content + event.text }));
          } else if (event.type === "text") {
            updateLast((m) => ({ ...m, content: event.text }));
          } else if (event.type === "sources") {
            updateLast((m) => ({ ...m, sources: event.sources }));
          } else if (event.type === "error") {
            throw new Error(event.message);
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      // Drop an empty placeholder answer so the thread doesn't show a blank turn.
      threadStore.update(id, (t) => {
        const last = t.messages[t.messages.length - 1];
        return last?.role === "assistant" && !last.content && !last.tools?.length
          ? { ...t, messages: t.messages.slice(0, -1) }
          : t;
      });
    } finally {
      setLoadingId(null);
    }
  }

  const status = loadingHere
    ? { text: "Researching…", live: true }
    : lastAnswer?.content
      ? { text: `Synthesis Complete • ${citedCount(lastAnswer)} Citations`, live: false }
      : null;

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#09090b] text-zinc-200">
      {/* ---------- Sidebar ---------- */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-white/[0.06] bg-[#0c0c10] md:flex">
        <div className="flex h-14 items-center gap-2.5 px-4">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-400/20">
            <PanelIcon width={15} height={15} />
          </span>
          <span className="text-[15px] font-semibold text-zinc-100">Research Assistant</span>
        </div>
        <div className="px-3 pt-2">
          <button
            type="button"
            onClick={() => selectThread(null)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] py-2 text-sm text-zinc-200 transition hover:bg-white/[0.08]"
          >
            <PlusIcon width={14} height={14} /> New Research
          </button>
        </div>
        <p className="px-4 pb-2 pt-6 text-xs text-zinc-500">Threads</p>
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-2">
          {threads.length === 0 && <p className="px-2 text-xs text-zinc-600">No threads yet.</p>}
          {threads.map((t) => (
            <div
              key={t.id}
              className={`group flex items-center rounded-md transition ${
                t.id === selectedId ? "bg-white/[0.07] text-zinc-100" : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
              }`}
            >
              <button
                type="button"
                onClick={() => selectThread(t.id)}
                className="min-w-0 flex-1 truncate px-2.5 py-2 text-left text-[13px]"
                title={t.title}
              >
                {t.id === loadingId && <span className="mr-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-400 align-middle" />}
                {t.title}
              </button>
              <button
                type="button"
                aria-label={`Delete thread: ${t.title}`}
                disabled={t.id === loadingId}
                onClick={() => {
                  threadStore.remove(t.id);
                  if (t.id === selectedId) selectThread(null);
                }}
                className="mr-1 rounded p-1 text-zinc-600 opacity-0 transition hover:text-red-400 focus:opacity-100 group-hover:opacity-100 disabled:hidden"
              >
                <TrashIcon width={13} height={13} />
              </button>
            </div>
          ))}
        </nav>
        <div className="border-t border-white/[0.06] px-4 py-3 text-[11px] leading-4 text-zinc-600">
          Threads are saved in this browser.
        </div>
      </aside>

      {/* ---------- Main ---------- */}
      <main className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-white/[0.06] px-5">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <button type="button" onClick={() => selectThread(null)} className="text-zinc-500 transition hover:text-zinc-300">
              Threads
            </button>
            {thread && (
              <>
                <span className="text-zinc-700">/</span>
                <span className="truncate font-medium text-zinc-100">{thread.title}</span>
              </>
            )}
            {thread && status && (
              <span className="ml-1 hidden shrink-0 items-center gap-1.5 rounded-full border border-white/[0.08] px-2 py-0.5 text-[11px] text-zinc-400 sm:inline-flex">
                {status.live && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-400" />}
                {status.text}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 text-zinc-500">
            {lastAnswer?.content && !loadingHere && (
              <CopyButton text={lastAnswer.content} />
            )}
            {!showSources && (
              <button
                type="button"
                onClick={() => setShowSources(true)}
                aria-label="Show sources"
                className="hidden rounded-md p-1.5 transition hover:bg-white/[0.05] hover:text-zinc-200 lg:block"
              >
                <ChevronsLeftIcon />
              </button>
            )}
          </div>
        </header>

        <div className="flex-1 overflow-y-auto">
          {!thread ? (
            <div className="mx-auto flex h-full max-w-2xl flex-col justify-center px-6 pb-40">
              <SparkleIcon className="mb-5 text-indigo-400/80" width={28} height={28} />
              <h1 className="text-2xl font-semibold text-zinc-100">What do you want to research?</h1>
              <p className="mt-2 text-sm leading-6 text-zinc-500">
                The agent searches the web, reads the best pages, retrieves the relevant passages with hybrid
                search (BM25 + embeddings), and answers with citations.
              </p>
              <div className="mt-6 space-y-2">
                {EXAMPLES.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => ask(q)}
                    disabled={loading}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-white/[0.02] px-4 py-3 text-left text-sm text-zinc-300 transition hover:border-white/[0.15] hover:bg-white/[0.04] disabled:opacity-50"
                  >
                    {q}
                    <ArrowRightIcon className="shrink-0 text-zinc-600" width={14} height={14} />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-2xl space-y-14 px-6 pb-48 pt-10">
              {turns.map((turn, ti) => {
                const isLast = ti === turns.length - 1;
                const working = loadingHere && isLast;
                const a = turn.answer;
                return (
                  <section
                    key={turn.index}
                    onMouseDown={() => setActiveTurn(isLast ? null : ti)}
                    className="space-y-6"
                  >
                    <h2 className="text-2xl font-semibold leading-snug text-zinc-50">{turn.question}</h2>
                    {a && (a.tools?.length || working) ? <PipelineCard message={a} working={working} /> : null}
                    {working && !a?.content && (
                      <p className="flex items-center gap-2 text-sm text-zinc-500">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-400" />
                        {a?.tools?.length ? "Reading sources and synthesizing…" : "Thinking…"}
                      </p>
                    )}
                    {a?.content && (
                      <Markdown
                        text={a.content}
                        sources={a.sources ?? []}
                        onHover={(n) => {
                          setActiveTurn(isLast ? null : ti);
                          setHighlight(n);
                        }}
                      />
                    )}
                  </section>
                );
              })}
              {error && (
                <p className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}</p>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        <Composer
          onAsk={ask}
          disabled={loading}
          retrieval={retrieval}
          setRetrieval={setRetrieval}
          model={model}
          placeholder={thread ? "Ask a follow-up…" : "Ask a research question…"}
        />
      </main>

      {/* ---------- Sources ---------- */}
      {showSources && (
        <div className="hidden lg:block">
          <SourcesPanel sources={panelSources} highlighted={highlight} onClose={() => setShowSources(false)} />
        </div>
      )}
    </div>
  );
}

function Composer({
  onAsk,
  disabled,
  retrieval,
  setRetrieval,
  model,
  placeholder,
}: {
  onAsk: (text: string) => void;
  disabled: boolean;
  retrieval: RetrievalMode;
  setRetrieval: (m: RetrievalMode) => void;
  model: string;
  placeholder: string;
}) {
  const [text, setText] = useState("");
  const hybrid = retrieval === "hybrid";
  const submit = () => {
    if (disabled || !text.trim()) return;
    onAsk(text);
    setText("");
  };

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#09090b] via-[#09090b]/95 to-transparent px-6 pb-5 pt-10">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="pointer-events-auto mx-auto max-w-2xl rounded-xl border border-white/[0.09] bg-[#141418] p-3 shadow-2xl shadow-black/50 focus-within:border-white/[0.16]"
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          rows={1}
          maxLength={1000}
          placeholder={placeholder}
          aria-label="Research question"
          className="field-sizing-content max-h-40 min-h-7 w-full resize-none bg-transparent px-1 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
        />
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={hybrid}
            onClick={() => setRetrieval(hybrid ? "bm25" : "hybrid")}
            title={hybrid ? "Keyword (BM25) + semantic (embeddings), fused with RRF" : "Keyword (BM25) only"}
            className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition ${
              hybrid
                ? "border-teal-400/25 bg-teal-400/10 text-teal-200"
                : "border-white/[0.08] bg-white/[0.03] text-zinc-400"
            }`}
          >
            <span className={`relative h-3.5 w-6 rounded-full transition ${hybrid ? "bg-teal-400/80" : "bg-zinc-700"}`}>
              <span
                className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-white transition-all ${hybrid ? "left-3" : "left-0.5"}`}
              />
            </span>
            Hybrid Search
          </button>
          <span
            className="hidden max-w-48 truncate rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-xs text-zinc-400 sm:inline"
            title={`Model: ${model} (set LLM_MODEL in .env)`}
          >
            Model: {model.split("/").pop()}
          </span>
          <button
            type="submit"
            disabled={disabled || !text.trim()}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {disabled ? "Researching…" : "Ask"}
            {!disabled && <ArrowRightIcon width={13} height={13} />}
          </button>
        </div>
      </form>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      aria-label="Copy answer"
      className="flex items-center gap-1 rounded-md p-1.5 text-xs transition hover:bg-white/[0.05] hover:text-zinc-200"
    >
      <CopyIcon />
      {copied && <span>Copied</span>}
    </button>
  );
}
