const MODEL = "gemini-embedding-001";
const DIMS = 256; // the model supports shrinking its output; 256 is plenty for retrieval and 12x smaller than 3072
const BATCH_SIZE = 100; // API limit per batch request
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}`;

type TaskType = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

// Scale to length 1. Shrunken (256-dim) outputs aren't unit length, and with unit vectors
// "cosine similarity" becomes a plain dot product.
function normalize(v: number[]): number[] {
  const len = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / len);
}

export function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Free tiers rate-limit (429) and APIs hiccup (5xx). Retry with exponential backoff.
async function post(url: string, body: object): Promise<Response> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  let lastStatus = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return res;
    lastStatus = res.status;
    if (res.status !== 429 && res.status < 500) break; // a 4xx like 400 won't fix itself
    await sleep(500 * 2 ** attempt);
  }
  throw new Error(`Embedding API error (${lastStatus})`);
}

export async function embedDocuments(texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE);
    const res = await post(`${ENDPOINT}:batchEmbedContents`, {
      requests: batch.map((text) => ({
        model: `models/${MODEL}`,
        content: { parts: [{ text }] },
        taskType: "RETRIEVAL_DOCUMENT" satisfies TaskType,
        outputDimensionality: DIMS,
      })),
    });
    const data = await res.json();
    for (const e of data.embeddings) out.push(normalize(e.values));
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[]> {
  const res = await post(`${ENDPOINT}:embedContent`, {
    content: { parts: [{ text }] },
    taskType: "RETRIEVAL_QUERY" satisfies TaskType,
    outputDimensionality: DIMS,
  });
  const data = await res.json();
  return normalize(data.embedding.values);
}
