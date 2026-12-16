// Host resources from /proc and /sys. In the container these are the host's own
// numbers: /proc/stat, /proc/meminfo and /proc/loadavg are not namespaced, and the
// container runs on the host network, so /proc/net/dev is the host's too.
import { readFile, readdir, readlink, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { config } from "./config.ts";

export interface CpuInfo {
  model: string;
  cores: number;
  threads: number;
}

export interface DiskUsage {
  label: string;
  path: string;
  total: number;
  used: number;
  free: number;
}

export interface TempReading {
  chip: string;
  label: string;
  celsius: number;
}

export interface ZfsPool {
  name: string;
  state: string;
}

export interface HostSample {
  t: number;
  cpu: number; // percent of all threads
  mem: number; // percent used (MemTotal - MemAvailable)
  rx: number; // bytes per second
  tx: number;
}

export interface HostSnapshot {
  hostname: string;
  kernel: string;
  uptime: number;
  load: [number, number, number];
  cpu: CpuInfo & { percent: number; perCore: number[] };
  memory: { total: number; used: number; available: number; cached: number; swapTotal: number; swapUsed: number };
  // used excludes the ZFS ARC; zfs.arcSize shows it
  zfs: { arcSize: number; arcMax: number; pools: ZfsPool[] } | null;
  disks: DiskUsage[];
  temps: TempReading[];
  network: { iface: string; rx: number; tx: number };
  history: HostSample[];
}

type CpuTimes = { idle: number; total: number };

async function readText(p: string): Promise<string | null> {
  try {
    return await readFile(p, "utf8");
  } catch {
    return null;
  }
}

function parseCpuTimes(stat: string): CpuTimes[] {
  // first line is the aggregate "cpu", then cpu0, cpu1, ...
  return stat
    .split("\n")
    .filter((l) => /^cpu\d* /.test(l))
    .map((l) => {
      const v = l.trim().split(/\s+/).slice(1).map(Number);
      const idle = (v[3] ?? 0) + (v[4] ?? 0); // idle + iowait
      const total = v.slice(0, 8).reduce((a, b) => a + b, 0); // without guest (already in user)
      return { idle, total };
    });
}

const pct = (a: CpuTimes, b: CpuTimes) => {
  const dt = b.total - a.total;
  return dt > 0 ? Math.min(100, Math.max(0, (1 - (b.idle - a.idle) / dt) * 100)) : 0;
};

function parseMeminfo(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const m = /^(\w+(?:\(\w+\))?):\s+(\d+)(?:\s+kB)?/.exec(line);
    if (m) out[m[1]] = Number(m[2]) * (line.includes("kB") ? 1024 : 1);
  }
  return out;
}

function parseNetDev(text: string): Map<string, { rx: number; tx: number }> {
  const out = new Map<string, { rx: number; tx: number }>();
  for (const line of text.split("\n").slice(2)) {
    const m = /^\s*([^:]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2].trim().split(/\s+/).map(Number);
    out.set(m[1], { rx: v[0] ?? 0, tx: v[8] ?? 0 });
  }
  return out;
}

const VIRTUAL_IFACE = /^(lo|docker\d*|veth|br-|virbr|tailscale|wg|zt|tun|tap)/;

async function readCpuInfo(): Promise<CpuInfo> {
  const text = (await readText("/proc/cpuinfo")) ?? "";
  const model = /model name\s*:\s*(.+)/.exec(text)?.[1]?.trim() ?? os.cpus()[0]?.model ?? "CPU";
  const threads = (text.match(/^processor\s*:/gm) ?? []).length || os.cpus().length;
  const coreIds = new Set(
    [...text.matchAll(/physical id\s*:\s*(\d+)[\s\S]*?core id\s*:\s*(\d+)/g)].map((m) => `${m[1]}:${m[2]}`),
  );
  return { model, threads, cores: coreIds.size || threads };
}

async function readDisks(): Promise<DiskUsage[]> {
  const out: DiskUsage[] = [];
  for (const d of config.disks) {
    try {
      const s = await statfs(d.path);
      const total = s.blocks * s.bsize;
      const free = s.bavail * s.bsize;
      const used = total - s.bfree * s.bsize;
      out.push({ label: d.label, path: d.path, total, used, free });
    } catch {
      // path not mounted in this environment: leave it out
    }
  }
  return out;
}

/**
 * Temperatures from hwmon. The driver behind each chip is found with readlink only,
 * which never reaches the driver; chips whose driver or name is in HWMON_SKIP are not
 * read at all (some GPUs wake from runtime suspend on any sysfs read).
 */
async function readTemps(): Promise<TempReading[]> {
  const base = "/sys/class/hwmon";
  let entries: string[];
  try {
    entries = await readdir(base);
  } catch {
    return [];
  }
  const out: TempReading[] = [];
  for (const e of entries) {
    const dir = path.join(base, e);
    let driver = "";
    try {
      driver = path.basename(await readlink(path.join(dir, "device", "driver")));
    } catch {
      // virtual chips (acpitz, coretemp on some kernels) have no device/driver link
    }
    if (config.hwmonSkip.includes(driver)) continue;
    const name = (await readText(path.join(dir, "name")))?.trim() ?? e;
    if (config.hwmonSkip.includes(name)) continue;
    let files: string[];
    try {
      files = await readdir(dir);
    } catch {
      continue;
    }
    for (const f of files.filter((f) => /^temp\d+_input$/.test(f))) {
      const raw = await readText(path.join(dir, f));
      if (!raw) continue;
      const label = (await readText(path.join(dir, f.replace("_input", "_label"))))?.trim() ?? f.replace("_input", "");
      out.push({ chip: name, label, celsius: Number(raw) / 1000 });
    }
  }
  return out;
}

async function readZfs(): Promise<HostSnapshot["zfs"]> {
  const arc = await readText("/proc/spl/kstat/zfs/arcstats");
  if (!arc) return null;
  const get = (k: string) => Number(new RegExp(`^${k}\\s+\\d+\\s+(\\d+)`, "m").exec(arc)?.[1] ?? 0);
  const pools: ZfsPool[] = [];
  try {
    for (const name of await readdir("/proc/spl/kstat/zfs")) {
      const state = await readText(`/proc/spl/kstat/zfs/${name}/state`);
      if (state) pools.push({ name, state: state.trim() });
    }
  } catch {
    // no pools
  }
  return { arcSize: get("size"), arcMax: get("c_max"), pools };
}

const arcSize = (arcstats: string | null) => Number(/^size\s+\d+\s+(\d+)/m.exec(arcstats ?? "")?.[1] ?? 0);

/** Used memory. The ZFS ARC is a cache the kernel gives back under pressure, but
 *  MemAvailable does not count it, so it is taken off "used" (as free(1) users expect). */
const usedMemory = (m: Record<string, number>, arc: number) =>
  Math.max(0, (m.MemTotal ?? 0) - (m.MemAvailable ?? 0) - arc);

/** Samples CPU, memory and network on an interval and keeps a rolling history. */
export class HostMonitor {
  private prevCpu: CpuTimes[] = [];
  private prevNet: { t: number; rx: number; tx: number } | null = null;
  private history: HostSample[] = [];
  private cpuInfo: CpuInfo | null = null;
  private last = { cpu: 0, perCore: [] as number[], rx: 0, tx: 0, iface: "" };
  private timer: NodeJS.Timeout | null = null;

  start() {
    void this.sample();
    this.timer = setInterval(() => void this.sample(), config.sampleMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private async sample() {
    const [stat, meminfo, netdev, arc] = await Promise.all([
      readText("/proc/stat"),
      readText("/proc/meminfo"),
      readText("/proc/net/dev"),
      readText("/proc/spl/kstat/zfs/arcstats"),
    ]);
    const t = Date.now();
    if (stat) {
      const cur = parseCpuTimes(stat);
      if (this.prevCpu.length === cur.length) {
        this.last.cpu = pct(this.prevCpu[0], cur[0]);
        this.last.perCore = cur.slice(1).map((c, i) => pct(this.prevCpu[i + 1], c));
      }
      this.prevCpu = cur;
    }
    if (netdev) {
      const ifaces = parseNetDev(netdev);
      let iface = config.netIface;
      if (!iface || !ifaces.has(iface)) {
        // the physical interface that moved the most bytes
        let best = -1;
        for (const [name, v] of ifaces) {
          if (VIRTUAL_IFACE.test(name)) continue;
          if (v.rx + v.tx > best) {
            best = v.rx + v.tx;
            iface = name;
          }
        }
      }
      const v = ifaces.get(iface);
      if (v) {
        if (this.prevNet) {
          const dt = (t - this.prevNet.t) / 1000;
          this.last.rx = Math.max(0, (v.rx - this.prevNet.rx) / dt);
          this.last.tx = Math.max(0, (v.tx - this.prevNet.tx) / dt);
        }
        this.prevNet = { t, ...v };
        this.last.iface = iface;
      }
    }
    let mem = 0;
    if (meminfo) {
      const m = parseMeminfo(meminfo);
      mem = m.MemTotal ? (usedMemory(m, arcSize(arc)) / m.MemTotal) * 100 : 0;
    }
    if (this.prevCpu.length) {
      this.history.push({ t, cpu: this.last.cpu, mem, rx: this.last.rx, tx: this.last.tx });
      if (this.history.length > config.historyLength) this.history.shift();
    }
  }

  async snapshot(): Promise<HostSnapshot> {
    this.cpuInfo ??= await readCpuInfo();
    const [meminfo, uptime, loadavg, disks, temps, zfs] = await Promise.all([
      readText("/proc/meminfo"),
      readText("/proc/uptime"),
      readText("/proc/loadavg"),
      readDisks(),
      readTemps(),
      readZfs(),
    ]);
    const m = parseMeminfo(meminfo ?? "");
    const load = (loadavg ?? "0 0 0").split(" ").slice(0, 3).map(Number) as [number, number, number];
    const kernel = (await readText("/proc/sys/kernel/osrelease"))?.trim() ?? os.release();
    return {
      hostname: (await readText("/proc/sys/kernel/hostname"))?.trim() ?? os.hostname(),
      kernel,
      uptime: Number((uptime ?? "0").split(" ")[0]),
      load,
      cpu: { ...this.cpuInfo, percent: this.last.cpu, perCore: this.last.perCore },
      memory: {
        total: m.MemTotal ?? 0,
        available: m.MemAvailable ?? 0,
        used: usedMemory(m, zfs?.arcSize ?? 0),
        cached: (m.Cached ?? 0) + (m.Buffers ?? 0),
        swapTotal: m.SwapTotal ?? 0,
        swapUsed: (m.SwapTotal ?? 0) - (m.SwapFree ?? 0),
      },
      zfs,
      disks,
      temps,
      network: { iface: this.last.iface, rx: this.last.rx, tx: this.last.tx },
      history: this.history.slice(),
    };
  }
}
