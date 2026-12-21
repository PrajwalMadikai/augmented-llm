// Hybrid search over ONE page's chunks: keyword (BM25) + meaning (embeddings), fused by rank.
//
// Why both?
//  - BM25 is great at exact terms: names, numbers, acronyms ("RRF", "k=60"). Blind to synonyms.
//  - Embeddings are great at meaning ("money back" ~ "refund"). Fuzzy on exact tokens, and they
//    ALWAYS return a nearest neighbour even when nothing is relevant.
// Their scores live on different scales and can't be added, but their RANKS can be combined.
//
// Resilience: if the embedding API is down or rate-limited we DEGRADE to keyword-only
// instead of failing the user's question.
import { dot, embedDocuments, embedQuery } from "@/lib/embeddings";
import { Bm25Index, type Chunk, type Hit } from "@/lib/rag";

const MAX_CHUNKS_PER_PAGE = 60; // bounds embedding quota use and latency for huge pages
const RRF_K = 60; // standard constant; damps the gap between rank 1 and rank 2

export type SearchMode = "hybrid" | "bm25" | "vector";

export class PageIndex {
  private constructor(
    private chunks: Chunk[],
    private vectors: number[][] | null, // null => embeddings unavailable for this page
    private bm25: Bm25Index,
    public readonly embedError: string | null,
  ) {}

  static async build(allChunks: Chunk[]): Promise<PageIndex> {
    const chunks = allChunks.slice(0, MAX_CHUNKS_PER_PAGE);
    const bm25 = new Bm25Index(chunks);
    try {
      const vectors = await embedDocuments(chunks.map((c) => c.text));
      return new PageIndex(chunks, vectors, bm25, null);
    } catch (err) {
      console.error("embedding failed, using keyword-only:", err);
      return new PageIndex(chunks, null, bm25, err instanceof Error ? err.message : "embedding failed");
    }
  }

  get size() {
    return this.chunks.length;
  }

  get semantic() {
    return this.vectors !== null;
  }

  async search(query: string, topK: number, mode: SearchMode = "hybrid"): Promise<Hit[]> {
    const wide = Math.min(this.chunks.length, 20); // candidates each ranker contributes

    const keywordRanked = mode === "vector" && this.vectors ? [] : this.bm25.search(query, wide);

    let vectorRanked: Chunk[] = [];
    if (mode !== "bm25" && this.vectors) {
      try {
        const q = await embedQuery(query);
        const vectors = this.vectors;
        vectorRanked = this.chunks
          .map((c, i) => ({ c, s: dot(q, vectors[i]) }))
          .sort((a, b) => b.s - a.s)
          .slice(0, wide)
          .map((x) => x.c);
      } catch (err) {
        console.error("query embedding failed, keyword-only for this query:", err);
      }
    }

    // Reciprocal Rank Fusion: each ranker gives a chunk 1/(k + rank). Chunks that rank
    // well in BOTH lists float to the top; one list alone can still surface a chunk.
    const fused = new Map<number, number>();
    for (const list of [keywordRanked, vectorRanked]) {
      list.forEach((c, rank) => fused.set(c.id, (fused.get(c.id) ?? 0) + 1 / (RRF_K + rank + 1)));
    }
    const byId = new Map(this.chunks.map((c) => [c.id, c]));
    return [...fused.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topK)
      .map(([id, score]) => ({ ...byId.get(id)!, score }));
  }
}

// Per-process cache so re-reading a URL (e.g. a second question about the same page)
// costs no fetch and no embedding quota. On serverless it may miss; that's fine, it's an optimisation.
const CACHE_TTL_MS = 15 * 60_000;
const CACHE_MAX = 20;
const cache = new Map<string, { at: number; value: Promise<{ index: PageIndex; title: string }> }>();

export function cachedPage(
  url: string,
  load: () => Promise<{ index: PageIndex; title: string }>,
): Promise<{ index: PageIndex; title: string }> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const value = load();
  cache.set(url, { at: Date.now(), value });
  value.catch(() => cache.delete(url)); // never cache failures
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!); // evict oldest
  return value;
}
