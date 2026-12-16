// EvaBoard API and static file server. No framework: node:http and the built client in dist/.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import path from "node:path";
import { AiMonitor } from "./ai.ts";
import { config } from "./config.ts";
import { demoSummary } from "./demo.ts";
import { DockerMonitor } from "./docker.ts";
import { HostMonitor } from "./host.ts";
import { resolveLinks } from "./links.ts";

const host = new HostMonitor();
const docker = new DockerMonitor();
const ai = new AiMonitor();
if (!config.demo) {
  host.start();
  docker.start();
  ai.start();
}

async function summary() {
  if (config.demo) return demoSummary();
  const d = docker.snapshot();
  const links = await resolveLinks(d.containers);
  return {
    time: Date.now(),
    host: await host.snapshot(),
    docker: {
      ...d,
      containers: d.containers.map((c) => ({ ...c, links: links.byContainer[c.name] ?? [] })),
    },
    otherSites: links.other,
    ai: ai.snapshot(),
  };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

function send(res: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}

async function serveStatic(urlPath: string, res: ServerResponse) {
  const root = path.resolve(config.staticDir);
  let file = path.resolve(root, "." + decodeURIComponent(urlPath));
  if (!file.startsWith(root)) return send(res, 403, "forbidden");
  try {
    if ((await stat(file)).isDirectory()) file = path.join(file, "index.html");
  } catch {
    file = path.join(root, "index.html"); // single-page app: unknown paths get the shell
  }
  try {
    await stat(file);
  } catch {
    return send(res, 404, "not found");
  }
  const hashed = /\/assets\//.test(file);
  res.writeHead(200, {
    "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
    "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
  });
  createReadStream(file).pipe(res);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed");
  try {
    if (url.pathname === "/api/summary") {
      return send(res, 200, JSON.stringify(await summary()), "application/json");
    }
    if (url.pathname === "/healthz") return send(res, 200, "ok");
    if (url.pathname.startsWith("/api/")) return send(res, 404, "not found");
    return await serveStatic(url.pathname, res);
  } catch (e) {
    console.error(e);
    return send(res, 500, "internal error");
  }
});

server.listen(config.port, config.host, () => {
  console.log(`evaboard listening on http://${config.host}:${config.port}${config.demo ? " (demo data)" : ""}`);
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    host.stop();
    docker.stop();
    ai.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
