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
  /** from mountinfo: "ext4" and "/dev/nvme0n1p2", or "zfs" and "tank/data"; null if not found */
  fsType: string | null;
  source: string | null;
  /** bytes per second over the last sample; null when the filesystem has no counters to read */
  read: number | null;
  write: number | null;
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

interface Mount {
  point: string;
  dev: string; // "major:minor"
  fsType: string;
  source: string;
}

// mountinfo escapes space, tab, newline and backslash as \ooo
const unescapeMount = (s: string) => s.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));

function parseMountinfo(text: string): Mount[] {
  const out: Mount[] = [];
  for (const line of text.split("\n")) {
    const [pre, post] = line.split(" - ");
    if (!post) continue;
    const f = pre.split(" ");
    const [fsType, source] = post.split(" ");
    out.push({ point: unescapeMount(f[4] ?? ""), dev: f[2] ?? "", fsType, source: unescapeMount(source ?? "") });
  }
  return out;
}

/** The mount a path lives on: the longest mount point that contains it. */
function mountOf(mounts: Mount[], p: string): Mount | null {
  let best: Mount | null = null;
  for (const m of mounts) {
    const inside = m.point === "/" || p === m.point || p.startsWith(`${m.point}/`);
    if (inside && (!best || m.point.length > best.point.length)) best = m;
  }
  return best;
}

/** Cumulative bytes read and written, by block device ("major:minor"), from /proc/diskstats. */
function parseDiskstats(text: string): Map<string, { read: number; write: number }> {
  const out = new Map<string, { read: number; write: number }>();
  for (const line of text.split("\n")) {
    const v = line.trim().split(/\s+/);
    if (v.length < 10) continue;
    // sectors are always 512 bytes here, whatever the device's own sector size
    out.set(`${v[0]}:${v[1]}`, { read: Number(v[5]) * 512, write: Number(v[9]) * 512 });
  }
  return out;
}

/** ZFS keeps per-dataset counters in /proc/spl/kstat/zfs/<pool>/objset-*; the file for each dataset is remembered. */
const objsetFiles = new Map<string, string>();
// datasets with no objset file are looked for again only after a minute (a pool can hold hundreds)
const objsetMissing = new Map<string, number>();

async function zfsDatasetIo(dataset: string): Promise<{ read: number; write: number } | null> {
  const parse = (text: string | null) => {
    if (!text || /^dataset_name\s+\d+\s+(.+)$/m.exec(text)?.[1] !== dataset) return null;
    const get = (k: string) => Number(new RegExp(`^${k}\\s+\\d+\\s+(\\d+)`, "m").exec(text)?.[1] ?? NaN);
    const read = get("nread");
    const write = get("nwritten");
    return Number.isFinite(read) && Number.isFinite(write) ? { read, write } : null;
  };
  const known = objsetFiles.get(dataset);
  if (known) {
    const hit = parse(await readText(known));
    if (hit) return hit;
    objsetFiles.delete(dataset);
  }
  if (Date.now() - (objsetMissing.get(dataset) ?? 0) < 60_000) return null;
  const dir = `/proc/spl/kstat/zfs/${dataset.split("/")[0]}`;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    objsetMissing.set(dataset, Date.now());
    return null;
  }
  for (const n of names.filter((n) => n.startsWith("objset-"))) {
    const file = `${dir}/${n}`;
    const hit = parse(await readText(file));
    if (hit) {
      objsetFiles.set(dataset, file);
      objsetMissing.delete(dataset);
      return hit;
    }
  }
  objsetMissing.set(dataset, Date.now());
  return null;
}

type DiskIo = { read: number | null; write: number | null };

async function readDisks(io: Map<string, DiskIo>): Promise<DiskUsage[]> {
  const mounts = parseMountinfo((await readText("/proc/self/mountinfo")) ?? "");
  const out: DiskUsage[] = [];
  for (const d of config.disks) {
    try {
      const s = await statfs(d.path);
      const total = s.blocks * s.bsize;
      const free = s.bavail * s.bsize;
      const used = total - s.bfree * s.bsize;
      const m = mountOf(mounts, d.path);
      const rw = io.get(d.path) ?? { read: null, write: null };
      out.push({ label: d.label, path: d.path, total, used, free, fsType: m?.fsType ?? null, source: m?.source ?? null, ...rw });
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
  // disk I/O: the last cumulative counters per DISKS path, and the rates worked out from them
  private prevIo = new Map<string, { t: number; read: number; write: number }>();
  private diskIo = new Map<string, DiskIo>();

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
    await this.sampleDiskIo(t);
    if (this.prevCpu.length) {
      this.history.push({ t, cpu: this.last.cpu, mem, rx: this.last.rx, tx: this.last.tx });
      if (this.history.length > config.historyLength) this.history.shift();
    }
  }

  /** Bytes per second read and written on each DISKS path: block devices from /proc/diskstats,
   *  ZFS datasets from their objset kstats. Filesystems with neither (btrfs, overlay) get null. */
  private async sampleDiskIo(t: number) {
    const [mountinfo, diskstats] = await Promise.all([readText("/proc/self/mountinfo"), readText("/proc/diskstats")]);
    const mounts = parseMountinfo(mountinfo ?? "");
    const devs = parseDiskstats(diskstats ?? "");
    for (const d of config.disks) {
      const m = mountOf(mounts, d.path);
      const cur = !m ? null : m.fsType === "zfs" ? await zfsDatasetIo(m.source) : (devs.get(m.dev) ?? null);
      const prev = this.prevIo.get(d.path);
      if (!cur) {
        this.prevIo.delete(d.path);
        this.diskIo.set(d.path, { read: null, write: null });
        continue;
      }
      if (prev && t > prev.t) {
        const dt = (t - prev.t) / 1000;
        this.diskIo.set(d.path, { read: Math.max(0, (cur.read - prev.read) / dt), write: Math.max(0, (cur.write - prev.write) / dt) });
      }
      this.prevIo.set(d.path, { t, ...cur });
    }
  }

  async snapshot(): Promise<HostSnapshot> {
    this.cpuInfo ??= await readCpuInfo();
    const [meminfo, uptime, loadavg, disks, temps, zfs] = await Promise.all([
      readText("/proc/meminfo"),
      readText("/proc/uptime"),
      readText("/proc/loadavg"),
      readDisks(this.diskIo),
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
