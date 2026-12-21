// Research threads: types + a tiny client-side store.


export type ToolRun = { name: string; args: string; result: string };
export type Source = { n: number; url: string; title: string; read: boolean };
export type Message = {
  role: "user" | "assistant";
  content: string;
  tools?: ToolRun[];
  sources?: Source[];
  retrieval?: RetrievalMode; // assistant only: the mode the question was asked with
};
export type RetrievalMode = "hybrid" | "bm25";
export type Thread = {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
};

const KEY = "research-assistant:threads:v1";
const MAX_THREADS = 50; // localStorage is ~5 MB; keep the newest

type Listener = () => void;
const listeners = new Set<Listener>();
const EMPTY: Thread[] = [];
let cache: Thread[] | null = null;

function load(): Thread[] {
  if (cache) return cache;
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    cache = Array.isArray(parsed) ? parsed : [];
  } catch {
    cache = [];
  }
  return cache!;
}

function commit(next: Thread[]) {
  cache = next.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_THREADS);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    // Quota exceeded or storage disabled: keep working in memory.
  }
  listeners.forEach((l) => l());
}

export const threadStore = {
  subscribe(listener: Listener) {
    listeners.add(listener);
    // Keep tabs in sync.
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) {
        cache = null;
        listener();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", onStorage);
    };
  },
  getSnapshot: (): Thread[] => load(),
  getServerSnapshot: (): Thread[] => EMPTY,

  create(firstQuestion: string): Thread {
    const now = Date.now();
    const thread: Thread = {
      id: crypto.randomUUID(),
      title: firstQuestion.slice(0, 80),
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    commit([thread, ...load()]);
    return thread;
  },

  update(id: string, fn: (t: Thread) => Thread) {
    commit(load().map((t) => (t.id === id ? { ...fn(t), updatedAt: Date.now() } : t)));
  },

  remove(id: string) {
    commit(load().filter((t) => t.id !== id));
  },
};
