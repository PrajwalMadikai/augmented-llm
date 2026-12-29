# Augmented LLM: what has been done

A web research agent built with Next.js. It searches the web, reads the most relevant pages, and writes a cited answer.

## Plan and status

| Stage | Topic | Status |
|---|---|---|
| 1 | Plain chat with streaming UI | Done |
| 2 | Tools (web search, page reader, calculator) | Done |
| 3 | Retrieval (RAG): chunking, BM25, embeddings, hybrid search | Done |
| 4 | Memory (session summary, durable facts) | Not started |
| 5 | Make it solid: evals, hardening, deploy | In progress (evals harness built, baseline incomplete) |

## What exists

### Agent loop (`app/api/chat/route.ts`)
- Tool-calling loop capped at 9 steps. The model asks for a tool, the server runs it, and the result goes back to the model.
- Events stream to the browser as NDJSON: `tool`, `delta`, `text`, `sources`, `error`.
- Retries for malformed tool-call JSON and for short rate limits. A daily quota limit fails immediately with a clear message.
- Model calls time out after 90 seconds.

### Tools (`lib/tools.ts`)
- `web_search` (Tavily): citation numbers are assigned by the server, so `[2]` always means the same URL.
- `read_page`: fetch, extract text, chunk, embed, then return only the top passages for a `focus` phrase.
- `calculate`: exact arithmetic through a safe parser (`lib/calculator.ts`).
- Per-request budgets: at most 4 searches and 4 page reads.

### Security
- SSRF protection (`lib/safe-fetch.ts`): blocks requests to private and internal addresses.
- Prompt-injection defense: all web text is wrapped in `<untrusted_source>` tags, closing-tag spoofing is stripped, and the system prompt says to treat that text as data.

### Retrieval (`lib/rag.ts`, `lib/embeddings.ts`, `lib/hybrid.ts`)
- Heading-aware markdown chunker. It skips back-matter sections and chunks with little prose.
- BM25 keyword index.
- Embedding-based semantic search.
- Hybrid search that combines both with Reciprocal Rank Fusion. If the embedding API fails, it falls back to keyword-only.
- Per-URL page cache (15 minutes), so asking again about the same page costs no fetch or embedding.
- The UI has a toggle between hybrid and BM25-only retrieval.

### UI (`components/`)
- Research workspace with saved threads, a pipeline card showing each tool call, a sources panel, and markdown rendering with citation chips.

### Speed
- **Streaming answer:** text appears as it is generated instead of after the full answer is ready.
- **Parallel tool calls:** all tool calls in one model turn run at the same time.
- **Speculative prefetch:** after a search, the top 3 result pages start loading in the background while the model decides what to read. The later `read_page` call then usually hits the cache.
- Before these changes, one question took about 15 to 58 seconds, averaging about 32 to 40 seconds. The after-change timing has not been measured cleanly yet.

### Evals (`evals/`, run with `npm run eval`)
- 10 fixed questions, including a calculator question and an unanswerable one.
- Both retrieval modes (hybrid and BM25) run on every question.
- Scoring is deterministic, so it costs no extra LLM calls:
  - citation coverage: share of factual sentences that end in a `[n]` marker
  - valid citations: share of markers that point to a page that was actually read
  - recall: expected keywords present in the answer
  - refusal rate on the unanswerable question
  - pages read and time per question
- Results save after every question to `evals/results/`.
- Options: `EVAL_MODES`, `EVAL_ONLY`, `EVAL_LABEL`, `EVAL_PAUSE_MS`.

## Results so far (6 of 10 questions, one run each)

| Mode | Citation coverage | Valid citations | Recall | Avg time |
|---|---|---|---|---|
| hybrid | 52% | 100% | 100% | 31.9s |
| bm25 | 72% | 100% | 100% | 39.8s |

What this shows:
- Answers contained the expected facts in both modes, and every citation pointed to a page that was read.
- Citation coverage is the weak spot. Only about half to three quarters of factual sentences are cited, although the prompt requires all of them.
- Hybrid did not beat BM25 here. The sample is small and the runs are noisy, so this is not a firm conclusion. These questions are also too easy to separate the two modes.

## Known gaps and next steps

1. **Finish the baseline.** The questions `ssrf`, `tokenization`, `arithmetic` and `not-in-sources` have not completed. The Groq free tier allows 100 requests per day, and the quota ran out. A full run needs most of a day's quota, so run it with nothing else using the API.
2. **Fix citation coverage**, then re-run the evals to get a measured before-and-after number.
3. **Add harder retrieval questions**, such as synonyms and paraphrases, so hybrid and BM25 can be told apart.
4. **Stage 4: session memory.**
5. **Hardening:** IP rate limiting, a daily budget cap, tests for the risky parts (SSRF guard, calculator), and deployment.
6. **README** with an architecture diagram and the final eval numbers.
