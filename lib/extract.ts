// HTML -> clean text with "## heading" lines, so the chunker can split on structure.
// Deliberately dependency-free. For messy real-world pages a library like
// @mozilla/readability is a good upgrade; the interface (html in, text out) wouldn't change.

const ENTITIES: Record<string, string> = {
  "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'",
  "&nbsp;": " ", "&ndash;": "–", "&mdash;": "—", "&hellip;": "…", "&rsquo;": "’", "&lsquo;": "‘",
};

function decodeEntities(s: string): string {
  return s
    .replace(/&[a-z]+;|&#39;/gi, (m) => ENTITIES[m.toLowerCase()] ?? m)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)));
}

export function extractText(html: string): { title: string; text: string } {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").trim();

  // Prefer the main content region if the page declares one.
  const region =
    /<main[\s>][\s\S]*?<\/main>/i.exec(html)?.[0] ??
    /<article[\s>][\s\S]*?<\/article>/i.exec(html)?.[0] ??
    /<body[\s>][\s\S]*<\/body>/i.exec(html)?.[0] ??
    html;

  let t = region
    // drop things that are never article content
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|template|form|nav|footer|aside|header)\b[\s\S]*?<\/\1>/gi, " ")
    // headings -> "## text" on their own line
    .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, (_, h) => `\n\n## ${h.replace(/<[^>]+>/g, "").trim()}\n\n`)
    // block-level boundaries -> paragraph breaks
    .replace(/<\/(p|div|section|ul|ol|table|blockquote|pre|tr)>/gi, "\n\n")
    .replace(/<(br|hr)\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<[^>]+>/g, "");

  t = decodeEntities(t)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { title, text: t };
}
