// Sample data for development and screenshots (EVABOARD_DEMO=1 or --demo). A made-up
// home server with common self-hosted apps on the example domain home.arpa.
import type { AiModel } from "./ai.ts";
import type { ContainerInfo } from "./docker.ts";
import type { HostSample } from "./host.ts";
import { parseCaddyfile, resolveLinks } from "./links.ts";

const GiB = 1024 ** 3;

type Spec = [name: string, image: string, cpu: number, memMiB: number, ports?: [string, number, number][], extra?: Partial<ContainerInfo>];

const SPECS: Spec[] = [
  ["jellyfin", "jellyfin/jellyfin:10.11", 1.4, 820, [["0.0.0.0", 8096, 8096]]],
  ["navidrome", "deluan/navidrome:0.58", 0.3, 140],
  ["immich-server", "ghcr.io/immich-app/immich-server:v2", 2.1, 1100],
  ["immich-ml", "ghcr.io/immich-app/immich-machine-learning:v2", 0.4, 900],
  ["postgres", "postgres:17", 0.6, 380, [["127.0.0.1", 5432, 5432]]],
  ["redis", "redis:8", 0.2, 40],
  ["qbittorrent", "linuxserver/qbittorrent:5.1", 4.8, 450, [["127.0.0.1", 8080, 8080], ["0.0.0.0", 6881, 6881]]],
  ["sonarr", "linuxserver/sonarr:4.0", 0.6, 310],
  ["radarr", "linuxserver/radarr:6.0", 0.5, 290],
  ["prowlarr", "linuxserver/prowlarr:2.0", 0.2, 170],
  ["caddy", "caddy:2.10", 0.7, 64, [["0.0.0.0", 80, 80], ["0.0.0.0", 443, 443]]],
  ["authelia", "authelia/authelia:4.39", 0.1, 45],
  ["home-assistant", "ghcr.io/home-assistant/home-assistant:2026.12", 1.2, 520, [], { networkMode: "host" }],
  ["mosquitto", "eclipse-mosquitto:2", 0.1, 12, [["0.0.0.0", 1883, 1883]]],
  ["llama-swap", "ghcr.io/mostlygeek/llama-swap:cuda", 0.9, 1400, [["127.0.0.1", 9292, 8080]]],
  ["open-webui", "ghcr.io/open-webui/open-webui:main", 0.4, 610],
  ["searxng", "searxng/searxng:latest", 0.2, 140, [["0.0.0.0", 8888, 8080]]],
  ["syncthing", "syncthing/syncthing:2.0", 0.4, 120, [["0.0.0.0", 8384, 8384], ["0.0.0.0", 22000, 22000]]],
  ["vaultwarden", "vaultwarden/server:1.34", 0.1, 50],
  ["uptime-kuma", "louislam/uptime-kuma:2", 0.8, 160],
  ["docker-proxy", "lscr.io/linuxserver/socket-proxy:latest", 0.0, 8, [["127.0.0.1", 2375, 2375]]],
];

const DEMO_CADDYFILE = `
(lan) {
	@outside not remote_ip private_ranges
	respond @outside 403
}
media.home.arpa {
	reverse_proxy jellyfin:8096
}
music.home.arpa {
	import lan
	reverse_proxy navidrome:4533
}
photos.home.arpa {
	reverse_proxy immich-server:2283
}
torrent.home.arpa {
	import lan
	reverse_proxy qbittorrent:8080
}
sonarr.home.arpa {
	import lan
	reverse_proxy sonarr:8989
}
radarr.home.arpa {
	import lan
	reverse_proxy radarr:7878
}
prowlarr.home.arpa {
	import lan
	reverse_proxy prowlarr:9696
}
auth.home.arpa {
	reverse_proxy authelia:9091
}
ai.home.arpa {
	import lan
	reverse_proxy llama-swap:8080
}
chat.home.arpa {
	reverse_proxy open-webui:8080
}
search.home.arpa {
	reverse_proxy searxng:8080
}
vault.home.arpa {
	reverse_proxy vaultwarden:80
}
status.home.arpa {
	import lan
	reverse_proxy uptime-kuma:3001
}
router.home.arpa {
	import lan
	reverse_proxy 192.0.2.1
}
`;

const wobble = (base: number, t: number, k: number) => Math.max(0, base * (1 + 0.35 * Math.sin(t / 7000 + k) + 0.15 * Math.sin(t / 1900 + k * 3)));

function history(now: number): HostSample[] {
  const out: HostSample[] = [];
  for (let i = 239; i >= 0; i--) {
    const t = now - i * 15000;
    const k = t / 60000;
    out.push({
      t,
      cpu: 14 + 9 * Math.sin(k / 3) + 6 * Math.sin(k * 1.7) + (Math.sin(k * 5.3) > 0.92 ? 30 : 0),
      mem: 38 + 2 * Math.sin(k / 9),
      rx: 2.4e6 * (1.2 + Math.sin(k / 2)) + (Math.sin(k * 0.9) > 0.8 ? 3.1e7 : 0),
      tx: 6e5 * (1.3 + Math.sin(k / 3 + 1)),
    });
  }
  return out;
}

export async function demoSummary() {
  const now = Date.now();
  const containers: ContainerInfo[] = SPECS.map(([name, image, cpu, mem, ports = [], extra = {}], i) => {
    const exited = name === "qbittorrent";
    const unhealthy = name === "immich-ml";
    return {
      id: (0x1a2b3c4d5e6f + i * 7919).toString(16).slice(0, 12),
      name,
      image,
      state: exited ? "exited" : "running",
      status: exited ? "Exited (0) 2 hours ago" : unhealthy ? "Up 3 hours (unhealthy)" : `Up ${2 + (i % 5)} days${i % 3 === 0 ? " (healthy)" : ""}`,
      health: unhealthy ? "unhealthy" : i % 3 === 0 && !exited ? "healthy" : null,
      created: Math.floor(now / 1000) - 86400 * (3 + i),
      project: "home",
      service: name,
      networkMode: "home_default",
      ports: ports.map(([ip, pub, priv]) => ({ ip, publicPort: pub, privatePort: priv, type: "tcp" })),
      cpu: exited ? null : wobble(cpu, now, i),
      memUsage: exited ? null : mem * 1024 * 1024 * (1 + 0.04 * Math.sin(now / 9000 + i)),
      memLimit: exited ? null : 32 * GiB,
      ...extra,
    };
  });
  const links = await resolveLinks(containers, {
    sites: parseCaddyfile(DEMO_CADDYFILE),
    extra: { "home-assistant": "https://ha.home.arpa" },
  });
  const hist = history(now);
  const last = hist[hist.length - 1];
  const base = { description: null, ttl: 900, link: null, router: false, memory: null } as const;
  const models: AiModel[] = [
    { ...base, id: "llm", name: "llama.cpp router (use a preset name below)", aliasOf: null, state: "ready", router: true },
    { ...base, id: "qwen3-30b-a3b", name: null, aliasOf: "llm", state: "ready", memory: "loaded" },
    { ...base, id: "gemma-3-27b", name: null, aliasOf: "llm", state: "ready" },
    { ...base, id: "mistral-small-24b", name: null, aliasOf: "llm", state: "ready" },
    { ...base, id: "phi-4", name: null, aliasOf: "llm", state: "ready" },
    { ...base, id: "embed", name: "Embeddings", aliasOf: null, state: null, ttl: 300 },
    { ...base, id: "sdxl", name: "Stable Diffusion XL", description: "Text-to-image.", aliasOf: null, state: null, ttl: 600, link: "https://ai.home.arpa/upstream/sdxl/" },
  ];
  const perCore = Array.from({ length: 8 }, (_, i) => Math.max(0, Math.min(100, last.cpu + 18 * Math.sin(now / 3000 + i * 1.3))));
  return {
    time: now,
    host: {
      hostname: "magi-01",
      kernel: "6.14.0-generic",
      uptime: 86400 * 23 + 3600 * 7 + 1260,
      load: [1.12, 0.94, 0.88] as [number, number, number],
      cpu: { model: "Demo CPU 8-thread", cores: 4, threads: 8, percent: last.cpu, perCore },
      memory: { total: 32 * GiB, used: last.mem * 0.32 * GiB, available: 32 * GiB * (1 - last.mem / 100), cached: 6.1 * GiB, swapTotal: 4 * GiB, swapUsed: 0.1 * GiB },
      zfs: { arcSize: 9.3 * GiB, arcMax: 16 * GiB, pools: [{ name: "tank", state: "ONLINE" }] },
      disks: [
        { label: "root", path: "/", total: 1e12, used: 0.41e12, free: 0.59e12, fsType: "ext4", source: "/dev/nvme0n1p2", read: 1.2e6 + 0.8e6 * Math.sin(now / 7000), write: 3.4e6 + 2e6 * Math.sin(now / 5000) },
        { label: "data", path: "/data", total: 8e12, used: 7.3e12, free: 0.7e12, fsType: "zfs", source: "tank/data", read: 48e6 + 20e6 * Math.sin(now / 9000), write: 6.5e6 },
        { label: "scratch", path: "/scratch", total: 2e12, used: 0.12e12, free: 1.88e12, fsType: "btrfs", source: "/dev/sda1", read: null, write: null },
      ],
      temps: [
        { chip: "coretemp", label: "Package id 0", celsius: 46 + 6 * Math.sin(now / 8000) },
        { chip: "nvme", label: "Composite", celsius: 41.9 },
      ],
      network: { iface: "eth0", rx: last.rx, tx: last.tx },
      history: hist,
    },
    docker: {
      enabled: true,
      containers: containers.map((c) => ({ ...c, links: links.byContainer[c.name] ?? [] })),
      error: null,
      updated: now,
    },
    otherSites: links.other,
    ai: { enabled: true, models, error: null, updated: now, ui: "https://ai.home.arpa/ui" },
  };
}
