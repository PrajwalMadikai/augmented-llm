// STAGE 2: tools. Each tool has two halves:
//   1. a DEFINITION  - a JSON-schema description the MODEL reads to decide when/how to call it
//   2. an IMPLEMENTATION - a normal function that only OUR server runs
// The model never executes anything. It only asks.

import { search } from "@/lib/rag";

type Args = Record<string, unknown>;

// ---------- calculator (no eval! eval on model output would be a security hole) ----------
// Tiny recursive-descent parser: expr = term (('+'|'-') term)*, etc.
function calculate(expression: string): number {
  const src = expression.replace(/\s+/g, "");
  if (!/^[0-9+\-*/%^().]*$/.test(src) || src.length === 0 || src.length > 200) {
    throw new Error("Only numbers and + - * / % ^ ( ) are allowed");
  }
  let pos = 0;
  const peek = () => src[pos];

  function parseExpr(): number {
    let v = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = src[pos++];
      const r = parseTerm();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  function parseTerm(): number {
    let v = parsePower();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = src[pos++];
      const r = parsePower();
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  }
  function parsePower(): number {
    const base = parseUnary();
    if (peek() === "^") {
      pos++;
      return Math.pow(base, parsePower()); // right-associative
    }
    return base;
  }
  function parseUnary(): number {
    if (peek() === "-") {
      pos++;
      return -parseUnary();
    }
    if (peek() === "+") {
      pos++;
      return parseUnary();
    }
    return parseAtom();
  }
  function parseAtom(): number {
    if (peek() === "(") {
      pos++;
      const v = parseExpr();
      if (src[pos++] !== ")") throw new Error("Missing closing parenthesis");
      return v;
    }
    const m = /^[0-9]*\.?[0-9]+/.exec(src.slice(pos));
    if (!m) throw new Error(`Unexpected character at position ${pos}`);
    pos += m[0].length;
    return parseFloat(m[0]);
  }

  const result = parseExpr();
  if (pos !== src.length) throw new Error(`Unexpected character at position ${pos}`);
  if (!Number.isFinite(result)) throw new Error("Result is not a finite number");
  return result;
}

// ---------- weather via Open-Meteo (free, no API key) ----------
async function getWeather(city: string): Promise<string> {
  const geo = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(city)}`,
    { signal: AbortSignal.timeout(8000) },
  ).then((r) => r.json());
  const place = geo.results?.[0];
  if (!place) throw new Error(`Could not find a place called "${city}"`);

  const w = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,wind_speed_10m,weather_code`,
    { signal: AbortSignal.timeout(8000) },
  ).then((r) => r.json());
  const c = w.current;
  return JSON.stringify({
    place: `${place.name}, ${place.country}`,
    temperature_c: c.temperature_2m,
    wind_kmh: c.wind_speed_10m,
    weather_code: c.weather_code, // WMO code; the model can interpret it
  });
}

// ---------- registry ----------
type Tool = {
  definition: {
    type: "function";
    function: { name: string; description: string; parameters: object };
  };
  run: (args: Args) => Promise<string>;
};

const tools: Record<string, Tool> = {
  get_current_time: {
    definition: {
      type: "function",
      function: {
        name: "get_current_time",
        // The description is a prompt: it's how the model decides WHEN to use the tool.
        description:
          "Get the current date and time. Use for any question about 'now', today's date, or the time in a place.",
        parameters: {
          type: "object",
          properties: {
            timezone: {
              type: "string",
              description: "IANA timezone, e.g. 'Asia/Kolkata' or 'America/New_York'. Defaults to UTC.",
            },
          },
        },
      },
    },
    run: async (args) => {
      const timeZone = typeof args.timezone === "string" ? args.timezone : "UTC";
      return new Intl.DateTimeFormat("en-US", {
        dateStyle: "full",
        timeStyle: "long",
        timeZone,
      }).format(new Date());
    },
  },

  calculate: {
    definition: {
      type: "function",
      function: {
        name: "calculate",
        description:
          "Evaluate an arithmetic expression exactly. Use for any non-trivial math instead of doing it yourself. Supports + - * / % ^ and parentheses.",
        parameters: {
          type: "object",
          properties: {
            expression: { type: "string", description: "e.g. '(12.5 * 3) / 4 + 2^8'" },
          },
          required: ["expression"],
        },
      },
    },
    run: async (args) => String(calculate(String(args.expression ?? ""))),
  },

  get_weather: {
    definition: {
      type: "function",
      function: {
        name: "get_weather",
        description: "Get the current weather for a city.",
        parameters: {
          type: "object",
          properties: { city: { type: "string", description: "City name, e.g. 'Mumbai'" } },
          required: ["city"],
        },
      },
    },
    run: async (args) => getWeather(String(args.city ?? "")),
  },

  // STAGE 3: retrieval exposed as a tool ("agentic RAG"). The model decides WHEN to
  // look things up and chooses the query, so it can search more than once.
  search_knowledge: {
    definition: {
      type: "function",
      function: {
        name: "search_knowledge",
        description:
          "Search the project's own documents (architecture, tools, retrieval design). " +
          "Use for ANY question about how this app/project works. Returns the most relevant passages with their source files.",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Short keyword-style search query, e.g. 'how does tool calling work'",
            },
          },
          required: ["query"],
        },
      },
    },
    run: async (args) => {
      const hits = await search(String(args.query ?? ""), 3);
      if (hits.length === 0) return "No relevant passages found in the knowledge base.";
      return JSON.stringify(
        hits.map((h) => ({ source: h.source, section: h.heading, passage: h.text })),
      );
    },
  },
};

export const toolDefinitions = Object.values(tools).map((t) => t.definition);

// Run a tool by name. Errors become TEXT returned to the model (not crashes),
// so the model can read the problem and recover or explain it.
export async function runTool(name: string, rawArgs: string): Promise<string> {
  const tool = tools[name];
  if (!tool) return `Error: unknown tool "${name}"`;
  try {
    const args = rawArgs ? JSON.parse(rawArgs) : {};
    const out = await tool.run(args);
    return out.slice(0, 4000); // cap size: tool output goes back into the prompt (costs tokens)
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
}
