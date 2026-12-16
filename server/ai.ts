// AI models from llama-swap. Only /running and /v1/models are read: both answer from
// llama-swap itself and never start an upstream, so polling them does not wake the GPU.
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
async function readSwapConfig(): Promise<Map<string, { aliases: string[]; ttl: number | null }>> {
  const out = new Map<string, { aliases: string[]; ttl: number | null }>();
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
      out.set(current, { aliases: [], ttl: null });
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
    const ttl = /^ {4}ttl:\s*(\d+)/.exec(line);
    if (ttl) entry.ttl = Number(ttl[1]);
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
