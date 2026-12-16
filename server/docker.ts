// Containers and their resource use, read from the read-only Docker socket proxy.
// Only GET /containers/json and GET /containers/{id}/stats are used.
import { config } from "./config.ts";

export interface ContainerPort {
  ip: string;
  privatePort: number;
  publicPort?: number;
  type: string;
}

export interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string; // running, exited, restarting, paused, created, dead
  status: string; // "Up 3 days (healthy)"
  health: "healthy" | "unhealthy" | "starting" | null;
  created: number;
  project: string | null;
  service: string | null;
  networkMode: string;
  ports: ContainerPort[];
  cpu: number | null; // percent of one core x cores, like `docker stats`
  memUsage: number | null;
  memLimit: number | null;
}

interface RawContainer {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Status: string;
  Created: number;
  Labels: Record<string, string>;
  Ports: { IP?: string; PrivatePort: number; PublicPort?: number; Type: string }[];
  HostConfig?: { NetworkMode?: string };
}

interface RawStats {
  cpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number; online_cpus?: number };
  memory_stats?: { usage?: number; limit?: number; stats?: Record<string, number> };
}

async function getJson<T>(url: string, timeoutMs = 8000): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} from ${new URL(url).pathname}`);
  return (await res.json()) as T;
}

const healthOf = (status: string): ContainerInfo["health"] =>
  /\(healthy\)/.test(status) ? "healthy" : /\(unhealthy\)/.test(status) ? "unhealthy" : /health: starting/.test(status) ? "starting" : null;

export class DockerMonitor {
  private containers: ContainerInfo[] = [];
  private prev = new Map<string, { cpu: number; system: number }>();
  private error: string | null = null;
  private updated = 0;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  get enabled() {
    return !!config.dockerUrl;
  }

  start() {
    if (!this.enabled) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), config.dockerMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      const raw = await getJson<RawContainer[]>(`${config.dockerUrl}/containers/json?all=1`);
      const stats = await Promise.all(
        raw.map((c) =>
          c.State === "running"
            ? getJson<RawStats>(`${config.dockerUrl}/containers/${c.Id}/stats?stream=false&one-shot=true`).catch(() => null)
            : Promise.resolve(null),
        ),
      );
      const seen = new Set<string>();
      this.containers = raw.map((c, i) => {
        seen.add(c.Id);
        const s = stats[i];
        let cpu: number | null = null;
        let memUsage: number | null = null;
        let memLimit: number | null = null;
        if (s?.cpu_stats) {
          // one-shot stats carry no precpu sample, so the delta is taken against our last poll
          const total = s.cpu_stats.cpu_usage?.total_usage ?? 0;
          const system = s.cpu_stats.system_cpu_usage ?? 0;
          const p = this.prev.get(c.Id);
          if (p && system > p.system) {
            cpu = ((total - p.cpu) / (system - p.system)) * (s.cpu_stats.online_cpus ?? 1) * 100;
          }
          this.prev.set(c.Id, { cpu: total, system });
        }
        if (s?.memory_stats?.usage != null) {
          // what `docker stats` shows: usage minus page cache (cgroup v2 inactive_file)
          const cache = s.memory_stats.stats?.inactive_file ?? s.memory_stats.stats?.total_inactive_file ?? 0;
          memUsage = Math.max(0, s.memory_stats.usage - cache);
          memLimit = s.memory_stats.limit ?? null;
        }
        return {
          id: c.Id.slice(0, 12),
          name: (c.Names[0] ?? c.Id).replace(/^\//, ""),
          image: c.Image.replace(/@sha256:[0-9a-f]+$/, ""),
          state: c.State,
          status: c.Status,
          health: healthOf(c.Status),
          created: c.Created,
          project: c.Labels["com.docker.compose.project"] ?? null,
          service: c.Labels["com.docker.compose.service"] ?? null,
          networkMode: c.HostConfig?.NetworkMode ?? "default",
          ports: c.Ports.map((p) => ({ ip: p.IP ?? "", privatePort: p.PrivatePort, publicPort: p.PublicPort, type: p.Type })),
          cpu,
          memUsage,
          memLimit,
        };
      });
      for (const id of this.prev.keys()) if (!seen.has(id)) this.prev.delete(id);
      this.error = null;
      this.updated = Date.now();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.busy = false;
    }
  }

  snapshot() {
    return { enabled: this.enabled, containers: this.containers, error: this.error, updated: this.updated };
  }
}
