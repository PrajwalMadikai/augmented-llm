"use client";

import { useRef, useState } from "react";

type ToolRun = { name: string; args: string; result: string };
type Message = { role: "user" | "assistant"; content: string; tools?: ToolRun[] };

export default function Home() {
  // All chat history lives in browser memory only. Refresh the page = it's gone.
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Update the last (assistant) message in place.
  function updateLast(fn: (m: Message) => Message) {
    setMessages((prev) => {
      const copy = [...prev];
      copy[copy.length - 1] = fn(copy[copy.length - 1]);
      return copy;
    });
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || loading) return;

    const history: Message[] = [...messages, { role: "user", content: text }];
    setMessages([...history, { role: "assistant", content: "", tools: [] }]);
    setInput("");
    setError(null);
    setLoading(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Only role + content go to the server; tool traces are UI-only.
        body: JSON.stringify({
          messages: history.map(({ role, content }) => ({ role, content })),
        }),
      });
      if (!res.ok || !res.body) throw new Error(`Request failed (${res.status})`);

      // The server sends one JSON event per line. A network chunk may end
      // mid-line, so buffer and only parse complete lines.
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
          } else if (event.type === "text") {
            updateLast((m) => ({ ...m, content: event.text }));
          } else if (event.type === "error") {
            throw new Error(event.message);
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        return last?.content === "" && !last.tools?.length ? prev.slice(0, -1) : prev;
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto flex h-screen w-full max-w-2xl flex-col p-4">
      <h1 className="mb-4 text-xl font-semibold">Augmented LLM — Stage 2: Tools</h1>

      <div className="flex-1 space-y-3 overflow-y-auto rounded border border-zinc-300 p-3 dark:border-zinc-700">
        {messages.length === 0 && (
          <p className="text-zinc-500">
            Try: &quot;What&apos;s 17.5% of 2480?&quot; or &quot;Weather in Mumbai and the time in Tokyo?&quot;
          </p>
        )}
        {messages.map((m, i) => (
          <div key={i} className={m.role === "user" ? "flex justify-end" : "flex flex-col items-start gap-1"}>
            {m.tools?.map((t, j) => (
              <details
                key={j}
                className="max-w-[85%] rounded border border-amber-400/50 bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100"
              >
                <summary className="cursor-pointer">🔧 {t.name}({t.args})</summary>
                <pre className="mt-1 whitespace-pre-wrap">{t.result}</pre>
              </details>
            ))}
            {(m.role === "user" || m.content || (loading && i === messages.length - 1)) && (
              <div
                className={
                  m.role === "user"
                    ? "w-fit max-w-[85%] rounded-lg bg-blue-600 px-3 py-2 text-white"
                    : "w-fit max-w-[85%] whitespace-pre-wrap rounded-lg bg-zinc-200 px-3 py-2 text-black dark:bg-zinc-800 dark:text-white"
                }
              >
                {m.content || "…"}
              </div>
            )}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}

      <form onSubmit={send} className="mt-3 flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Type a message…"
          maxLength={4000}
          className="flex-1 rounded border border-zinc-300 bg-transparent px-3 py-2 dark:border-zinc-700"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50"
        >
          Send
        </button>
      </form>
    </div>
  );
}
