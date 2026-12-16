// AI models from llama-swap. /running and /v1/models answer from llama-swap itself and never
// start an upstream, so polling them does not wake the GPU. For a llama.cpp router upstream
// that is already running, the router's log (/logs/stream/<id>) tells which of its presets is
// in memory. Logs are read from llama-swap's own buffer, so this does not count as a request
// to the model either: its idle timer keeps running and it still unloads on time.
import { readFile } from "node:fs/promises";
import { config } from "./config.ts";

export interface AiModel {
  id: string;
  name: string | null;
  description: string | null;
  /** the llama-swap model this id is an alias of, when it is one */
  aliasOf: string | null;
  /** loaded right now (or the alias's upstream is) */
  state: string | null; // ready, starting, stopping, ... ; null when not running
  ttl: number | null;
  link: string | null;
  /** upstreams only: a llama.cpp router whose aliases are its presets */
  router: boolean;
  /** a router's preset (an alias of a router): loading, loaded or stopping inside the router; null when not in memory */
  memory: "loading" | "loaded" | "stopping" | null;
}

interface RawModel {
  id: string;
  name?: string;
  description?: string;
  meta?: Record<string, unknown>;
}

interface RawRunning {
  model: string;
  state?: string;
  ttl?: number;
  name?: string;
  description?: string;
}

/**
 * Optional: the aliases and ttl of each model, from llama-swap.yaml (mounted read-only).
 * A small reader for the shape that file uses; anything it does not find is just missing.
 */
type SwapEntry = { aliases: string[]; ttl: number | null; router: boolean };

async function readSwapConfig(): Promise<Map<string, SwapEntry>> {
  const out = new Map<string, SwapEntry>();
  const file = config.llamaSwapConfig;
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return out;
  }
  let inModels = false;
  let current: string | null = null;
  let inAliases = false;
  for (const line of text.split("\n")) {
    if (/^\S/.test(line)) {
      inModels = /^models:\s*$/.test(line);
      current = null;
      continue;
    }
    if (!inModels) continue;
    const model = /^ {2}"?([^"\s:]+)"?:\s*$/.exec(line);
    if (model) {
      current = model[1];
      out.set(current, { aliases: [], ttl: null, router: false });
      inAliases = false;
      continue;
    }
    if (!current) continue;
    const entry = out.get(current)!;
    if (/^ {4}aliases:\s*$/.test(line)) {
      inAliases = true;
      continue;
    }
    const alias = /^ {6}- "?([^"\s]+)"?/.exec(line);
    if (inAliases && alias) {
      entry.aliases.push(alias[1]);
      continue;
    }
    if (/^ {4}\S/.test(line)) inAliases = false;
    // llama-server in router mode serves several models from one process
    if (/--models-(preset|dir|max)\b/.test(line)) entry.router = true;
    const ttl = /^ {4}ttl:\s*(\d+)/.exec(line);
    if (ttl) entry.ttl = Number(ttl[1]);
  }
  return out;
}

/**
 * Which presets a llama.cpp router has in memory, from its log as llama-swap keeps it:
 *   load: spawning server instance with name=<preset> on port <port>   -> loading
 *   [<port>] ... model loaded | listening on                          -> loaded
 *   stopping model instance name=<preset>                              -> stopping
 *   instance name=<preset> exited                                      -> gone
 * /logs/stream sends the buffered history first and then follows, so it is read for a moment
 * and dropped. An empty map when the log says nothing (or is not reachable).
 */
async function routerMemory(id: string): Promise<Map<string, "loading" | "loaded" | "stopping">> {
  const out = new Map<string, "loading" | "loaded" | "stopping">();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1200);
  let text = "";
  try {
    const res = await fetch(`${config.llamaSwapUrl}/logs/stream/${encodeURIComponent(id)}`, { signal: ctl.signal });
    if (!res.ok || !res.body) return out;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    while (text.length < 1_000_000) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
    }
  } catch {
    // the abort ends the read; whatever arrived is the history
  } finally {
    clearTimeout(timer);
    ctl.abort();
  }
  const byPort = new Map<string, string>();
  for (const line of text.split("\n")) {
    let m = /spawning server instance with name=(\S+) on port (\d+)/.exec(line);
    if (m) {
      byPort.set(m[2], m[1]);
      out.set(m[1], "loading");
      continue;
    }
    m = /^\[\s*(\d+)\].*(?:server_run_i: model loaded|listening on http)/.exec(line);
    if (m) {
      const name = byPort.get(m[1]);
      if (name && out.get(name) === "loading") out.set(name, "loaded");
      continue;
    }
    m = /stopping model instance name=(\S+)/.exec(line);
    if (m) {
      if (out.has(m[1])) out.set(m[1], "stopping");
      continue;
    }
    m = /instance name=(\S+) exited/.exec(line);
    if (m) out.delete(m[1]);
  }
  return out;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${config.llamaSwapUrl}${path}`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} from ${path}`);
  return (await res.json()) as T;
}


export class AiMonitor {
  private models: AiModel[] = [];
  private error: string | null = null;
  private updated = 0;
  private timer: NodeJS.Timeout | null = null;

  get enabled() {
    return !!config.llamaSwapUrl;
  }

  start() {
    if (!this.enabled) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), config.aiMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private async poll() {
    try {
      const [list, running, swap] = await Promise.all([
        getJson<{ data?: RawModel[] }>("/v1/models"),
        getJson<{ running?: RawRunning[] }>("/running"),
        readSwapConfig(),
      ]);
      const aliasOf = new Map<string, string>();
      for (const [name, c] of swap) for (const a of c.aliases) aliasOf.set(a, name);
      const run = new Map((running.running ?? []).map((r) => [r.model, r]));
      const isRouter = (id: string) =>
        config.llamaSwapRouters ? config.llamaSwapRouters.includes(id) : (swap.get(id)?.router ?? false);
      // only routers that are up: asking a stopped one would find nothing (and its old log could mislead)
      const memory = new Map<string, Map<string, "loading" | "loaded" | "stopping">>();
      await Promise.all(
        [...run.values()]
          .filter((r) => isRouter(r.model) && r.state === "ready")
          .map(async (r) => memory.set(r.model, await routerMemory(r.model))),
      );
      const ids = new Set<string>();
      const models: AiModel[] = [];
      const add = (id: string, raw?: RawModel) => {
        if (ids.has(id)) return;
        ids.add(id);
        const parent = aliasOf.get(id) ?? null;
        const r = run.get(id) ?? (parent ? run.get(parent) : undefined);
        models.push({
          id,
          name: raw?.name ?? run.get(id)?.name ?? null,
          description: raw?.description ?? run.get(id)?.description ?? null,
          aliasOf: parent,
          state: r?.state ?? null,
          ttl: swap.get(parent ?? id)?.ttl ?? r?.ttl ?? null,
          link: config.llamaSwapPublicUrl && config.llamaSwapUiModels.includes(id) ? `${config.llamaSwapPublicUrl}/upstream/${id}/` : null,
          router: !parent && isRouter(id),
          memory: parent && isRouter(parent) ? (memory.get(parent)?.get(id) ?? null) : null,
        });
      };
      for (const m of list.data ?? []) add(m.id, m);
      // a running model always shows, even when the list hides it
      for (const r of running.running ?? []) add(r.model);
      this.models = models;
      this.error = null;
      this.updated = Date.now();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  snapshot() {
    return {
      enabled: this.enabled,
      models: this.models,
      error: this.error,
      updated: this.updated,
      ui: config.llamaSwapPublicUrl ? `${config.llamaSwapPublicUrl}/ui` : null,
    };
  }
}
