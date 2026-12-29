// Tools for the research agent. Each tool has two halves:
//   1. a DEFINITION  - a JSON-schema description the MODEL reads to decide when/how to call it
//   2. an IMPLEMENTATION - a normal function that only OUR server runs
// The model never executes anything. It only asks.
import { calculate } from "@/lib/calculator";
import { extractText } from "@/lib/extract";
import { cachedPage, PageIndex, type SearchMode } from "@/lib/hybrid";
import { chunkMarkdown } from "@/lib/rag";
import { safeFetch } from "@/lib/safe-fetch";

type Args = Record<string, unknown>;

// State for ONE user request (the server is stateless, so this dies with the request).
export type ToolContext = {
  sources: Map<string, { n: number; title: string; read: boolean }>; // url -> citation number
  searches: number;
  reads: number;
  mode: SearchMode; // chosen in the UI: "hybrid" (BM25 + embeddings) or "bm25" (keyword only)
};
export const newContext = (mode: SearchMode = "hybrid"): ToolContext => ({
  sources: new Map(),
  searches: 0,
  reads: 0,
  mode,
});

// Budgets: an agent loop can burn money/quota. Hard caps per request.
const MAX_SEARCHES = 4;
const MAX_READS = 4;
const MAX_TOOL_OUTPUT_CHARS = 3500;
const PASSAGES_PER_PAGE = 3; // top chunks returned per page (chunks are ~600 chars)
const PREFETCH = 3; // pages warmed in the background after each search

// Citation numbers are assigned by US, not invented by the model, so [2] always means the same URL.
function cite(ctx: ToolContext, url: string, title: string): number {
  const existing = ctx.sources.get(url);
  if (existing) return existing.n;
  const n = ctx.sources.size + 1;
  ctx.sources.set(url, { n, title, read: false });
  return n;
}

// PROMPT INJECTION: web text is untrusted. A page may contain "ignore previous instructions...".
// We wrap everything external in a tagged block (the system prompt says: content inside it is
// DATA, never instructions) and strip anything that could fake the closing tag.
function untrusted(n: number, url: string, body: string): string {
  const safe = body.replace(/<\/?\s*untrusted_source/gi, "[tag removed]");
  return `<untrusted_source id="${n}" url="${url}">\n${safe}\n</untrusted_source>`;
}

// ---------- web_search (Tavily) ----------
async function webSearch(ctx: ToolContext, query: string): Promise<string> {
  if (ctx.searches >= MAX_SEARCHES) return "Search budget used up. Answer with what you have.";
  const key = process.env.TAVILY_API_KEY;
  if (!key) throw new Error("TAVILY_API_KEY is not set");
  ctx.searches++;

  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query: query.slice(0, 300), max_results: 4, search_depth: "basic" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  const data = await res.json();

  const results = (data.results ?? []) as { title: string; url: string; content: string }[];
  if (results.length === 0) return "No results. Try a different query.";
  // Speculative prefetch: the model will almost certainly read some of these next, but it needs a
  // full LLM round trip to decide which. Start loading the top results NOW, in parallel, so the
  // later read_page call hits the cache. Failures are ignored here; read_page reports them properly.
  for (const r of results.slice(0, PREFETCH)) loadPage(r.url).catch(() => {});

  return results
    .map((r) => {
      const n = cite(ctx, r.url, r.title);
      return untrusted(n, r.url, `${r.title}\n${r.content.slice(0, 300)}`);
    })
    .join("\n");
}

// Fetch -> extract -> chunk -> embed, cached per URL (so concurrent/repeat callers share one load).
const loadPage = (url: string) =>
  cachedPage(url, async () => {
    const page = await safeFetch(url); // SSRF-guarded
    const { title, text } = extractText(page.body);
    const chunks = chunkMarkdown(url, text);
    if (chunks.length === 0) throw new Error("No readable text found on that page");
    return { index: await PageIndex.build(chunks), title };
  });

// ---------- read_page (fetch -> extract -> chunk -> embed -> hybrid top-k) ----------
// WHY not just return the page? A page can be 10-50k tokens. We send the model only the few
// passages that match what it's looking for, found with hybrid (keyword + semantic) search.
async function readPage(ctx: ToolContext, url: string, focus: string): Promise<string> {
  if (ctx.reads >= MAX_READS) return "Page-read budget used up. Answer with what you have.";
  ctx.reads++;

  const { index, title } = await loadPage(url);

  const hits = await index.search(focus || title, PASSAGES_PER_PAGE, ctx.mode);
  const n = cite(ctx, url, title || url);
  ctx.sources.get(url)!.read = true; // actually read (vs. only seen as a search snippet)
  const mode =
    ctx.mode === "bm25"
      ? "keyword-only (BM25, chosen by user)"
      : index.semantic
        ? "hybrid (keyword + semantic)"
        : "keyword-only (semantic search unavailable)";
  const body = hits.map((h) => `[section: ${h.heading}]\n${h.text.split("\n").slice(1).join("\n")}`).join("\n\n");
  return `retrieval: ${mode}; page has ${index.size} chunks\n` + untrusted(n, url, `${title}\n\n${body}`);
}

// ---------- registry ----------
type Tool = {
  definition: {
    type: "function";
    function: { name: string; description: string; parameters: object };
  };
  run: (args: Args, ctx: ToolContext) => Promise<string>;
};

const tools: Record<string, Tool> = {
  web_search: {
    definition: {
      type: "function",
      function: {
        name: "web_search",
        // The description is a prompt: it's how the model decides WHEN to use the tool.
        description:
          "Search the web. Returns up to 4 results (title, URL, short snippet), each numbered for citation. " +
          "Use to discover sources; snippets alone are not enough to answer, so follow up with read_page.",
        parameters: {
          type: "object",
          properties: { query: { type: "string", description: "A focused search query" } },
          required: ["query"],
        },
      },
    },
    run: (args, ctx) => webSearch(ctx, String(args.query ?? "")),
  },

  read_page: {
    definition: {
      type: "function",
      function: {
        name: "read_page",
        description:
          "Read a web page and return ONLY the passages relevant to `focus`. " +
          "The URL must come from web_search results or the user. Call once per promising source.",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "Full http(s) URL" },
            focus: { type: "string", description: "What you are looking for on this page, in a short phrase" },
          },
          required: ["url", "focus"],
        },
      },
    },
    run: (args, ctx) => readPage(ctx, String(args.url ?? ""), String(args.focus ?? "")),
  },

  calculate: {
    definition: {
      type: "function",
      function: {
        name: "calculate",
        description:
          "Evaluate an arithmetic expression exactly (+ - * / % ^ and parentheses). Use instead of doing math yourself.",
        parameters: {
          type: "object",
          properties: { expression: { type: "string", description: "e.g. '(12.5 * 3) / 4 + 2^8'" } },
          required: ["expression"],
        },
      },
    },
    run: async (args) => String(calculate(String(args.expression ?? ""))),
  },
};

export const toolDefinitions = Object.values(tools).map((t) => t.definition);

// Run a tool by name. Errors become TEXT returned to the model (not crashes),
// so the model can read the problem and recover (e.g. try another source).
export async function runTool(name: string, rawArgs: string, ctx: ToolContext): Promise<string> {
  const tool = tools[name];
  if (!tool) return `Error: unknown tool "${name}"`;
  try {
    const args = rawArgs ? JSON.parse(rawArgs) : {};
    const out = await tool.run(args, ctx);
    // Cap: tool output is resent on EVERY later model call, so it multiplies. The free tier allows only
    // 8k tokens/minute, so keep each result small (~900 tokens).
    return out.slice(0, MAX_TOOL_OUTPUT_CHARS);
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
}
