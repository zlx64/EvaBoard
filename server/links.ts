// Links for each container: its https:// site from the Caddyfile, else the LAN address of
// a port it publishes, plus any extra links from links.json. All three sources are optional.
import { readFile, stat } from "node:fs/promises";
import { config } from "./config.ts";
import type { ContainerInfo } from "./docker.ts";

export interface Link {
  /** empty for a LAN link when LAN_HOST is unset: the client fills in its own host name */
  url: string;
  /** the published port, for LAN links */
  port?: number;
  kind: "caddy" | "lan" | "custom";
  /** Caddy site that filters clients by address (remote_ip), directly or through a snippet */
  lanOnly?: boolean;
}

export interface CaddySite {
  host: string;
  url: string;
  upstreams: string[]; // "host:port" as written after reverse_proxy
  lanOnly: boolean;
}

/**
 * Reads site blocks from a Caddyfile: the address line, the snippets it imports and
 * the upstreams of each reverse_proxy (with the path of an enclosing handle block).
 */
export function parseCaddyfile(text: string): CaddySite[] {
  const sites: CaddySite[] = [];
  const lines = text.split("\n").map((l) => l.replace(/#.*$/, ""));
  // snippets that restrict by client address: a site importing one is LAN-only
  const restricting = new Set<string>();
  {
    let snippet: string | null = null;
    let d = 0;
    for (const raw of lines) {
      const line = raw.trim();
      if (d === 0) snippet = /^\(([^)]+)\)\s*\{/.exec(line)?.[1] ?? null;
      if (snippet && /\bremote_ip\b/.test(line)) restricting.add(snippet);
      d += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    }
  }
  let depth = 0;
  let site: CaddySite | null = null;
  const handlePaths: { depth: number; path: string }[] = [];
  const upstreamPaths = new Map<CaddySite, Map<string, string>>();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const opens = (line.match(/\{/g) ?? []).length;
    const closes = (line.match(/\}/g) ?? []).length;
    if (depth === 0 && line.endsWith("{")) {
      const addr = line.slice(0, -1).trim();
      // skip the global options block, snippets and plain-http listeners
      if (addr && !addr.startsWith("(") && !addr.startsWith("http://")) {
        const host = addr.split(/[,\s]+/)[0].replace(/^https:\/\//, "");
        site = { host, url: `https://${host}`, upstreams: [], lanOnly: false };
        sites.push(site);
        upstreamPaths.set(site, new Map());
      } else {
        site = null;
      }
    } else if (site) {
      const imported = /^import\s+(\S+)/.exec(line)?.[1];
      if ((imported && restricting.has(imported)) || /\bremote_ip\b/.test(line)) site.lanOnly = true;
      const handle = /^handle(?:_path)?\s+(\/\S*)\s*\{/.exec(line);
      if (handle) handlePaths.push({ depth: depth + 1, path: handle[1].replace(/\*$/, "") });
      const rp = /^reverse_proxy\s+(.*?)\s*\{?$/.exec(line);
      if (rp) {
        const parts = rp[1].split(/\s+/).filter((p) => p && !p.startsWith("@") && !p.startsWith("/"));
        const p = handlePaths.at(-1)?.path ?? "";
        for (const u of parts) {
          const up = u.replace(/^https?:\/\//, "");
          site.upstreams.push(up);
          if (p) upstreamPaths.get(site)!.set(up, p);
        }
      }
    }
    depth += opens - closes;
    while (handlePaths.length && handlePaths.at(-1)!.depth > depth) handlePaths.pop();
    if (depth === 0) site = null;
  }
  // an upstream reached only under a path (e.g. a websocket route) links to that path
  for (const s of sites) {
    const paths = upstreamPaths.get(s)!;
    s.upstreams = s.upstreams.map((u) => {
      const p = paths.get(u);
      return p ? `${u}|${p.replace(/\/ws$/, "/")}` : u;
    });
  }
  return sites;
}

let cache: { mtime: number; sites: CaddySite[] } | null = null;

export async function caddySites(): Promise<CaddySite[]> {
  try {
    const s = await stat(config.caddyfile);
    if (!cache || cache.mtime !== s.mtimeMs) {
      cache = { mtime: s.mtimeMs, sites: parseCaddyfile(await readFile(config.caddyfile, "utf8")) };
    }
    return cache.sites;
  } catch {
    return [];
  }
}

async function overrides(): Promise<Record<string, string | string[]>> {
  try {
    return JSON.parse(await readFile(config.linksFile, "utf8")) as Record<string, string | string[]>;
  } catch {
    return {};
  }
}


/** Links for every container, by container name, and Caddy sites that are not containers. */
export async function resolveLinks(
  containers: ContainerInfo[],
  /** for demo data: sites and extra links given directly instead of read from files */
  given?: { sites: CaddySite[]; extra: Record<string, string | string[]> },
): Promise<{
  byContainer: Record<string, Link[]>;
  other: { host: string; url: string; upstream: string; lanOnly: boolean }[];
}> {
  const names = new Set(containers.map((c) => c.name));
  const byContainer: Record<string, Link[]> = {};
  const push = (name: string, link: Link) => {
    const list = (byContainer[name] ??= []);
    if (!list.some((l) => l.url === link.url && l.port === link.port)) list.push(link);
  };
  const other: { host: string; url: string; upstream: string; lanOnly: boolean }[] = [];

  for (const site of given?.sites ?? (await caddySites())) {
    let matched = false;
    for (const entry of site.upstreams) {
      const [up, path] = entry.split("|");
      const host = up.split(":")[0];
      const url = path ? `${site.url}${path}` : site.url;
      if (names.has(host)) {
        push(host, { url, kind: "caddy", lanOnly: site.lanOnly });
        matched = true;
        // a gatekeeper container named <prefix><service> (e.g. anubis-jellyfin) links <service> too
        for (const prefix of config.proxyPrefixes) {
          const behind = host.startsWith(prefix) ? host.slice(prefix.length) : "";
          if (behind && names.has(behind)) push(behind, { url, kind: "caddy", lanOnly: site.lanOnly });
        }
      }
    }
    if (!matched && site.upstreams.length) {
      other.push({ host: site.host, url: site.url, upstream: site.upstreams[0].split("|")[0], lanOnly: site.lanOnly });
    }
  }

  for (const c of containers) {
    // published on all interfaces (not 127.0.0.1): reachable on the LAN
    const seen = new Set<number>();
    for (const p of [...c.ports].sort((a, b) => (a.publicPort ?? 0) - (b.publicPort ?? 0))) {
      if (!p.publicPort || p.type !== "tcp" || seen.has(p.publicPort)) continue;
      if (p.ip === "127.0.0.1" || p.ip === "::1" || config.lanPortsIgnore.includes(p.publicPort)) continue;
      seen.add(p.publicPort);
      push(c.name, { url: config.lanHost ? `http://${config.lanHost}:${p.publicPort}` : "", port: p.publicPort, kind: "lan" });
    }
  }

  for (const [name, v] of Object.entries(given?.extra ?? (await overrides()))) {
    for (const url of Array.isArray(v) ? v : [v]) push(name, { url, kind: "custom" });
  }
  return { byContainer, other };
}
