
type ChatMessage = { role: "user" | "assistant"; content: string };

const MODEL = process.env.OPENAI_MODEL ?? "gpt-4o-mini";

const SYSTEM_PROMPT =
  "You are a helpful, concise assistant. If you don't know something, say so.";

const MAX_MESSAGES = 30;
const MAX_CHARS_PER_MESSAGE = 4000;

function isValid(messages: unknown): messages is ChatMessage[] {
  return (
    Array.isArray(messages) &&
    messages.length > 0 &&
    messages.length <= MAX_MESSAGES &&
    messages.every(
      (m) =>
        m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.length <= MAX_CHARS_PER_MESSAGE,
    )
  );
}

export async function POST(request: Request) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return Response.json({ error: "OPENAI_API_KEY is not set" }, { status: 500 });
  }

  const body = await request.json().catch(() => null);
  if (!body || !isValid(body.messages)) {
    return Response.json({ error: "Invalid messages" }, { status: 400 });
  }

  // The API is STATELESS: it remembers nothing between calls.
  // "Memory" within a chat = we resend the whole history every time.
  const upstream = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: MODEL,
      stream: true, // ask for tokens as they're generated (server-sent events)
      max_tokens: 800, // cost cap per reply
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...body.messages],
    }),
  });

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => "");
    console.error("OpenAI error", upstream.status, detail);
    return Response.json(
      { error: `Upstream error (${upstream.status})` },
      { status: 502 },
    );
  }

  // OpenAI streams "server-sent events": lines like
  //   data: {"choices":[{"delta":{"content":"Hel"}}]}
  //   data: [DONE]
  // We parse those and forward ONLY the text, so the browser stays simple.
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";

  const textStream = upstream.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        // A network chunk can end mid-line, so keep the leftover in a buffer.
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") return;
          try {
            const token = JSON.parse(data).choices?.[0]?.delta?.content;
            if (token) controller.enqueue(encoder.encode(token));
          } catch {
            // ignore partial/non-JSON lines
          }
        }
      },
    }),
  );

  return new Response(textStream, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
