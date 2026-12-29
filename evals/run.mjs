// Eval harness: asks the running app a fixed set of questions in each retrieval mode and scores the
// answers with DETERMINISTIC checks (no judge LLM, so no extra cost and fully repeatable scoring).
//
// Usage:  npm run dev   (in one terminal)
//         npm run eval  (in another)        optional: EVAL_URL, EVAL_MODES=hybrid,bm25, EVAL_ONLY=rrf-k,ssrf
//
// Metrics per question
//   citationCoverage  fraction of factual sentences that end in a [n] marker
//   validCitations    fraction of [n] markers that point to a source that was actually READ
//   recall            fraction of expectAny groups where at least one keyword/regex appears in the answer
//   refused           (unanswerable questions) did the model admit it couldn't find the answer?
//   pagesRead         how many read_page calls it made;  ms: wall time
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const URL_ = process.env.EVAL_URL ?? "http://localhost:3000/api/chat";
const MODES = (process.env.EVAL_MODES ?? "hybrid,bm25").split(",");
const ONLY = process.env.EVAL_ONLY?.split(",");
const PAUSE_MS = Number(process.env.EVAL_PAUSE_MS ?? 4000); // be gentle with free-tier rate limits

const questions = JSON.parse(readFileSync(join(here, "questions.json"), "utf8")).filter(
  (q) => !ONLY || ONLY.includes(q.id),
);

const REFUSAL = /couldn.?t (?:find|locate)|could not (?:find|locate)|(?:not|n.?t) (?:be )?able to (?:find|locate|verify)|no (?:information|sources?|evidence|reliable|public)|unable to (?:find|locate|verify)|cannot be (?:determined|found)|don.?t have|not (?:contain|mention|provide|available)/i;

async function ask(question, retrieval) {
  const t0 = Date.now();
  const res = await fetch(URL_, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: question }], retrieval }),
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const out = { text: "", sources: [], pagesRead: 0, error: null, ms: 0 };
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      if (ev.type === "text") out.text = ev.text;
      else if (ev.type === "sources") out.sources = ev.sources;
      else if (ev.type === "tool" && ev.name === "read_page") out.pagesRead++;
      else if (ev.type === "error") out.error = ev.message;
    }
  }
  out.ms = Date.now() - t0;
  return out;
}

// Sentences that assert something: long enough, not a heading/bullet-only label.
function citationStats(text, sources) {
  const readIds = new Set(sources.filter((s) => s.read).map((s) => s.n));
  const sentences = text
    .replace(/\n+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z*\-\d])/)
    .map((s) => s.trim())
    .filter((s) => s.replace(/\[\d+\]/g, "").length > 25);
  const cited = sentences.filter((s) => /\[\d+\]\s*[.!?*)]*\s*$/.test(s) || /\[\d+\]/.test(s));
  const markers = [...text.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  const valid = markers.filter((n) => readIds.has(n));
  return {
    citationCoverage: sentences.length ? cited.length / sentences.length : 0,
    validCitations: markers.length ? valid.length / markers.length : 0,
    markers: markers.length,
  };
}

function recall(text, groups) {
  if (!groups.length) return null;
  const hit = groups.filter((g) => g.some((k) => text.toLowerCase().includes(k.toLowerCase())));
  return hit.length / groups.length;
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (x) => (Number.isNaN(x) ? "  -  " : `${(x * 100).toFixed(0)}%`.padStart(5));

const results = [];
mkdirSync(join(here, "results"), { recursive: true });
const file = join(here, "results", `${process.env.EVAL_LABEL ?? "run"}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
const save = (summary) => writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), modes: MODES, summary, results }, null, 2));
for (const q of questions) {
  for (const mode of MODES) {
    process.stdout.write(`${q.id.padEnd(16)} ${mode.padEnd(7)} ... `);
    let r;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        r = await ask(q.question, mode);
      } catch (e) {
        r = { text: "", sources: [], pagesRead: 0, error: String(e.message ?? e), ms: 0 };
      }
      // Free-tier rate limit: wait out the per-minute window and retry, rather than scoring it as a model failure.
      if (!r.error?.includes("rate limit") || attempt === 3) break;
      process.stdout.write("(rate-limited, waiting 65s) ");
      await new Promise((r2) => setTimeout(r2, 65_000));
    }
    const failed = !!r.error || !r.text;
    const cite = citationStats(r.text, r.sources);
    const row = {
      id: q.id,
      mode,
      failed,
      error: r.error,
      ms: r.ms,
      pagesRead: r.pagesRead,
      ...cite,
      recall: recall(r.text, q.expectAny ?? []),
      refused: q.expectRefusal ? REFUSAL.test(r.text) : null,
      answer: r.text,
    };
    results.push(row);
    save(null); // incremental: a stopped run keeps everything finished so far
    console.log(
      failed
        ? `FAILED (${r.error ?? "empty"})`
        : `cite ${pct(row.citationCoverage)}  valid ${pct(row.validCitations)}  recall ${pct(row.recall ?? NaN)}` +
            (row.refused !== null ? `  refused=${row.refused}` : "") +
            `  pages ${row.pagesRead}  ${(row.ms / 1000).toFixed(1)}s`,
    );
    await new Promise((r2) => setTimeout(r2, PAUSE_MS));
  }
}

console.log("\n=== Summary (answerable questions only; failed runs excluded) ===");
console.log("mode      n  cite   valid  recall  pages  secs");
const summary = {};
for (const mode of MODES) {
  const rows = results.filter((r) => r.mode === mode && !r.failed && r.refused === null);
  const s = {
    n: rows.length,
    failed: results.filter((r) => r.mode === mode && r.failed).length,
    citationCoverage: mean(rows.map((r) => r.citationCoverage)),
    validCitations: mean(rows.filter((r) => r.markers).map((r) => r.validCitations)),
    recall: mean(rows.filter((r) => r.recall !== null).map((r) => r.recall)),
    pagesRead: mean(rows.map((r) => r.pagesRead)),
    secs: mean(rows.map((r) => r.ms / 1000)),
  };
  const ref = results.filter((r) => r.mode === mode && r.refused !== null && !r.failed);
  s.refusalRate = ref.length ? ref.filter((r) => r.refused).length / ref.length : NaN;
  summary[mode] = s;
  console.log(
    `${mode.padEnd(8)} ${String(s.n).padStart(2)} ${pct(s.citationCoverage)} ${pct(s.validCitations)}  ${pct(s.recall)}   ${s.pagesRead.toFixed(1).padStart(4)}  ${s.secs.toFixed(1).padStart(4)}` +
      `   unanswerable-refused ${pct(s.refusalRate)}  failed ${s.failed}`,
  );
}

save(summary);
console.log(`\nFull answers saved to ${file}`);
