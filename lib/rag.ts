 
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export type Chunk = { id: number; source: string; heading: string; text: string };
export type Hit = Chunk & { score: number };

const KNOWLEDGE_DIR = path.join(process.cwd(), "knowledge");
const CHUNK_TARGET = 600; // characters; small enough to be focused, big enough to have context

 
function chunkMarkdown(source: string, markdown: string, startId: number): Chunk[] {
  const chunks: Chunk[] = [];
  let heading = source;
  let buf = "";
  let id = startId;

  const flush = () => {
    const text = buf.trim();
    if (text) chunks.push({ id: id++, source, heading, text: `${heading}\n${text}` });
    buf = "";
  };

  for (const block of markdown.split(/\n{2,}/)) {
    const lines = block.split("\n");
    // A heading line starts a new section => close the current chunk.
    if (/^#{1,6}\s/.test(lines[0])) {
      flush();
      heading = lines[0].replace(/^#{1,6}\s+/, "");
      const rest = lines.slice(1).join("\n");
      if (rest.trim()) buf = rest;
      continue;
    }
    if (buf && buf.length + block.length > CHUNK_TARGET) flush();
    buf += (buf ? "\n\n" : "") + block;
  }
  flush();
  return chunks;
}

const STOPWORDS = new Set(
  "a an and are as at be but by for from has have how i in is it its of on or that the this to was what when where which who why with you your do does can".split(
    " ",
  ),
);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    // crude stemming so "tools" matches "tool" and "chunks" matches "chunk"
    .map((t) => (t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t));
}

// ---------- the index ----------
type Index = {
  chunks: Chunk[];
  termFreqs: Map<string, number>[]; // per chunk: term -> count
  docLens: number[];
  avgLen: number;
  docFreq: Map<string, number>; // term -> number of chunks containing it
};

let indexPromise: Promise<Index> | null = null; // built once per server process, then cached

async function buildIndex(): Promise<Index> {
  const files = (await readdir(KNOWLEDGE_DIR)).filter((f) => f.endsWith(".md")).sort();
  const chunks: Chunk[] = [];
  for (const file of files) {
    const md = await readFile(path.join(KNOWLEDGE_DIR, file), "utf8");
    chunks.push(...chunkMarkdown(file, md, chunks.length));
  }

  const termFreqs: Map<string, number>[] = [];
  const docLens: number[] = [];
  const docFreq = new Map<string, number>();
  for (const chunk of chunks) {
    const tokens = tokenize(chunk.text);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    termFreqs.push(tf);
    docLens.push(tokens.length);
    for (const t of tf.keys()) docFreq.set(t, (docFreq.get(t) ?? 0) + 1);
  }
  const avgLen = docLens.reduce((a, b) => a + b, 0) / Math.max(docLens.length, 1);
  return { chunks, termFreqs, docLens, avgLen, docFreq };
}

function getIndex() {
  return (indexPromise ??= buildIndex().catch((err) => {
    indexPromise = null; // don't cache a failure
    throw err;
  }));
}

 
const K1 = 1.5;
const B = 0.75;

export async function search(query: string, topK = 3): Promise<Hit[]> {
  const idx = await getIndex();
  const terms = [...new Set(tokenize(query))];
  const N = idx.chunks.length;

  const hits: Hit[] = [];
  idx.chunks.forEach((chunk, i) => {
    let score = 0;
    for (const term of terms) {
      const tf = idx.termFreqs[i].get(term);
      if (!tf) continue;
      const df = idx.docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const norm = tf + K1 * (1 - B + (B * idx.docLens[i]) / idx.avgLen);
      score += idf * ((tf * (K1 + 1)) / norm);
    }
    if (score > 0) hits.push({ ...chunk, score });
  });

  return hits.sort((a, b) => b.score - a.score).slice(0, topK);
}
