// STAGE 2: chat + tool-calling loop.
import { runTool, toolDefinitions } from "@/lib/tools";

type ChatMessage = { role: "user" | "assistant"; content: string };

const MODEL = process.env.LLM_MODEL;

const SYSTEM_PROMPT =
  "You are a helpful, concise assistant. You have tools: use them for the current time, " +
  "arithmetic, and weather instead of guessing. For questions about how this project or app " +
  "works, call search_knowledge and answer ONLY from the passages it returns; cite the source " +
  "file names in parentheses, e.g. (retrieval.md). If the passages don't contain the answer, " +
  "say you couldn't find it rather than guessing. If you don't know something, say so.";

const MAX_MESSAGES = 30;
const MAX_CHARS_PER_MESSAGE = 4000;
// Safety valve: a confused model could call tools forever. Cap the rounds.
const MAX_STEPS = 5;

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

// The conversation sent to the model can now contain 2 extra message kinds:
//  - assistant messages carrying `tool_calls` (the model asking)
//  - `tool` messages carrying results (us answering)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LLMMessage = Record<string, any>;

async function callLLM(apiKey: string, messages: LLMMessage[], allowTools: boolean) {
  // Models occasionally emit malformed tool-call JSON; the provider answers 400
  // "tool_use_failed". Sampling is random, so simply asking again usually works.
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 800,
        messages,
        // On the final allowed step we withhold tools to FORCE a text answer.
        ...(allowTools ? { tools: toolDefinitions, tool_choice: "auto" } : {}),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      return data.choices[0].message as LLMMessage;
    }
    const detail = await res.text().catch(() => "");
    console.error("LLM error", res.status, detail);
    const retryable = res.status === 400 && detail.includes("tool_use_failed");
    if (!retryable || attempt >= MAX_ATTEMPTS) throw new Error(`Upstream error (${res.status})`);
  }
}

export async function POST(request: Request) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return Response.json({ error: "GROQ_API_KEY is not set" }, { status: 500 });
  if (!MODEL) return Response.json({ error: "LLM_MODEL is not set" }, { status: 500 });

  const body = await request.json().catch(() => null);
  if (!body || !isValid(body.messages)) {
    return Response.json({ error: "Invalid messages" }, { status: 400 });
  }

  const convo: LLMMessage[] = [{ role: "system", content: SYSTEM_PROMPT }, ...body.messages];

  // We stream EVENTS to the browser, one JSON object per line (NDJSON):
  //   {"type":"tool","name":...,"args":...,"result":...}
  //   {"type":"text","text":"final answer"}
  //   {"type":"error","message":...}
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: object) =>
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      try {
        for (let step = 0; step < MAX_STEPS; step++) {
          const allowTools = step < MAX_STEPS - 1;
          const msg = await callLLM(apiKey, convo, allowTools);

          // No tool calls => this is the final answer. Done.
          if (!msg.tool_calls?.length) {
            send({ type: "text", text: msg.content ?? "" });
            break;
          }

          // Otherwise: record the model's request, run each tool, append the results.
          convo.push(msg);
          for (const call of msg.tool_calls) {
            const result = await runTool(call.function.name, call.function.arguments);
            send({
              type: "tool",
              name: call.function.name,
              args: call.function.arguments,
              result,
            });
            convo.push({ role: "tool", tool_call_id: call.id, content: result });
          }
          // ...and loop: call the model again, now that it can see the results.
        }
      } catch (err) {
        send({ type: "error", message: err instanceof Error ? err.message : "Unknown error" });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
  });
}
