// Runtime settings, all from the environment. Nothing here names a particular machine:
// every connection is set per deployment, and a source left unset is simply not shown.
const env = process.env;

const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);
const list = (v: string | undefined, d = "") =>
  (v ?? d)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const url = (v: string | undefined) => (v ? v.replace(/\/$/, "") : "");

export const config = {
  /** Address and port the HTTP server binds to. */
  host: env.EVABOARD_HOST ?? "0.0.0.0",
  port: num(env.EVABOARD_PORT, 7660),
  /** Docker Engine API over HTTP, ideally a read-only socket proxy. Empty disables the container panel. */
  dockerUrl: url(env.DOCKER_URL ?? "http://127.0.0.1:2375"),
  /** llama-swap API, as this server reaches it. Unset hides the AI page. Only /running, /v1/models and the
   *  log of a running llama.cpp router are read; none of them starts a model. */
  llamaSwapUrl: url(env.LLAMA_SWAP_URL),
  /** llama-swap as a browser reaches it, for links to its UI. Unset: no links. */
  llamaSwapPublicUrl: url(env.LLAMA_SWAP_PUBLIC_URL),
  /** llama-swap models that serve a web UI under /upstream/<model>/ (comma separated). */
  llamaSwapUiModels: list(env.LLAMA_SWAP_UI_MODELS),
  /** llama-swap models that are llama.cpp routers (--models-preset / --models-dir), comma separated.
   *  Unset: found in llama-swap.yaml. Their presets show as loaded or not from the router's log. */
  llamaSwapRouters: env.LLAMA_SWAP_ROUTERS === undefined ? null : list(env.LLAMA_SWAP_ROUTERS),
  /** Optional llama-swap.yaml, for each model's aliases and TTL. */
  llamaSwapConfig: env.LLAMA_SWAP_CONFIG ?? "/config/llama-swap.yaml",
  /** Optional Caddyfile, to turn containers into https links. */
  caddyfile: env.CADDYFILE ?? "/config/Caddyfile",
  /** Name prefixes of proxy containers that sit in front of another (anubis-<service> links <service>). */
  proxyPrefixes: list(env.LINK_PROXY_PREFIXES, "anubis-"),
  /** Optional JSON file { "container": "url" | ["url", ...] } that adds links. */
  linksFile: env.LINKS_FILE ?? "/config/links.json",
  /** Host name or IP for links to published ports. Unset: the host name the browser used to open the dashboard. */
  lanHost: env.LAN_HOST ?? "",
  /** Published ports that are not web UIs, never linked. */
  lanPortsIgnore: list(env.LAN_PORTS_IGNORE, "80,443,6881,22000,21027").map(Number).filter(Boolean),
  /** Host paths whose usage is shown; "label=path" pairs, comma separated. */
  disks: list(env.DISKS, "root=/").map((s) => {
    const [label, path] = s.includes("=") ? s.split("=", 2) : [s, s];
    return { label, path };
  }),
  /** hwmon chips (driver or chip name) that are never read, e.g. a GPU that wakes on any sysfs read. */
  hwmonSkip: list(env.HWMON_SKIP),
  /** Network interface for the traffic chart. Unset: the busiest physical interface. */
  netIface: env.NET_IFACE ?? "",
  /** Host sample interval and how many samples to keep (default 5 s x 720 = 1 h). */
  sampleMs: num(env.SAMPLE_MS, 5000),
  historyLength: num(env.HISTORY_LENGTH, 720),
  /** Docker stats interval. Each sweep asks every running container once. */
  dockerMs: num(env.DOCKER_MS, 10000),
  aiMs: num(env.AI_MS, 10000),
  /** Serve built-in sample data instead of reading the host (for development and screenshots). */
  demo: env.EVABOARD_DEMO === "1" || process.argv.includes("--demo"),
  staticDir: env.STATIC_DIR ?? new URL("../dist/", import.meta.url).pathname,
};
