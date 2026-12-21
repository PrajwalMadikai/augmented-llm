// Retrieval toolkit: chunking + a BM25 keyword index. Pure in-memory, works on any text.

export type Chunk = { id: number; source: string; heading: string; text: string };
export type Hit = Chunk & { score: number };

const CHUNK_TARGET = 600; // characters; small enough to be focused, big enough to carry context
const MIN_CHUNK_CHARS = 60;
// Back-matter sections are lists of titles/links/names: they match keywords but never answer questions.
const SKIP_SECTIONS = /^(references|external links|see also|further reading|notes|citations|bibliography|footnotes)$/i;

// Why chunk? You can't paste whole documents into a prompt (cost + limits), and a whole page
// ranks poorly because the relevant paragraph is buried. Split on "#" headings first (natural
// topic boundaries), then pack paragraphs up to CHUNK_TARGET. Each chunk keeps its heading.
export function chunkMarkdown(source: string, markdown: string, startId = 0): Chunk[] {
  const chunks: Chunk[] = [];
  let heading = source;
  let buf = "";
  let id = startId;

  const flush = () => {
    const text = buf.trim();
    // Skip chunks with almost no real prose (empty sections, reference-number lists):
    // they only add noise that can outrank real answers.
    const letters = (text.match(/[a-z]/gi) ?? []).length;
    if (text.length >= MIN_CHUNK_CHARS && letters / text.length > 0.5 && !SKIP_SECTIONS.test(heading.trim())) {
      chunks.push({ id: id++, source, heading, text: `${heading}\n${text}` });
    }
    buf = "";
  };

  const push = (block: string) => {
    // A single huge paragraph would make a huge chunk: hard-split it.
    for (let i = 0; i < block.length; i += CHUNK_TARGET * 1.5) {
      const piece = block.slice(i, i + CHUNK_TARGET * 1.5);
      if (buf && buf.length + piece.length > CHUNK_TARGET) flush();
      buf += (buf ? "\n\n" : "") + piece;
    }
  };

  for (const block of markdown.split(/\n{2,}/)) {
    const lines = block.split("\n");
    if (/^#{1,6}\s/.test(lines[0])) {
      flush();
      heading = lines[0].replace(/^#{1,6}\s+/, "");
      const rest = lines.slice(1).join("\n");
      if (rest.trim()) push(rest);
      continue;
    }
    push(block);
  }
  flush();
  return chunks;
}

const STOPWORDS = new Set(
  "a an and are as at be but by for from has have how i in is it its of on or that the this to was what when where which who why with you your do does can".split(
    " ",
  ),
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    // crude stemming so "tools" matches "tool" and "chunks" matches "chunk"
    .map((t) => (t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t));
}

// BM25: score(chunk) = sum over query terms of  IDF(term) * saturatedTermFrequency
//  - IDF: rare words matter more ("BM25" says more than "project")
//  - saturation (k1): the 10th mention of a word adds much less than the 1st
//  - length norm (b): long chunks don't win just by having more words
const K1 = 1.5;
const B = 0.75;

export class Bm25Index {
  private termFreqs: Map<string, number>[] = [];
  private docLens: number[] = [];
  private docFreq = new Map<string, number>(); // term -> number of chunks containing it
  private avgLen: number;

  constructor(public readonly chunks: Chunk[]) {
    for (const chunk of chunks) {
      const tokens = tokenize(chunk.text);
      const tf = new Map<string, number>();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      this.termFreqs.push(tf);
      this.docLens.push(tokens.length);
      for (const t of tf.keys()) this.docFreq.set(t, (this.docFreq.get(t) ?? 0) + 1);
    }
    this.avgLen = this.docLens.reduce((a, b) => a + b, 0) / Math.max(chunks.length, 1);
  }

  // Returns ONLY chunks sharing at least one query word (score > 0), best first.
  search(query: string, topK: number): Hit[] {
    const terms = [...new Set(tokenize(query))];
    const N = this.chunks.length;
    const hits: Hit[] = [];
    this.chunks.forEach((chunk, i) => {
      let score = 0;
      for (const term of terms) {
        const tf = this.termFreqs[i].get(term);
        if (!tf) continue;
        const df = this.docFreq.get(term) ?? 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const norm = tf + K1 * (1 - B + (B * this.docLens[i]) / this.avgLen);
        score += idf * ((tf * (K1 + 1)) / norm);
      }
      if (score > 0) hits.push({ ...chunk, score });
    });
    return hits.sort((a, b) => b.score - a.score).slice(0, topK);
  }
}
