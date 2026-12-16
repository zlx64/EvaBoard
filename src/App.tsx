import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EvaAlertFlash } from "./components/evangelion/alert-flash";
import { EvaPostLayer } from "./components/evangelion/post/post-layer";
import { playSfx } from "./components/evangelion/sfx";
import { bootStep, cover, fitCover, setLoaderTheme, settled, uncover, useCurtain } from "./boot";
import { EvaShell } from "./components/evangelion/shell";
import { EvaPostProvider } from "./components/evangelion/theme";
import { EvaStatTile, type EvaStatTone } from "./components/evangelion/sync/stat-tile";
import type { EvaStatusTone } from "./components/evangelion/sync/status-plate";
import { duration, pct, rate } from "./format";
import { AiPage } from "./panels/AiPanel";
import { ContainersPanel, containerTone } from "./panels/ContainersPanel";
import { Header } from "./panels/Header";
import { Nav } from "./panels/Nav";
import { Panel } from "./panels/Panel";
import { StoragePanel } from "./panels/StoragePanel";
import { SystemPanel } from "./panels/SystemPanel";
import type { Summary } from "./types";
import { useRoute, type Page } from "./useRoute";
import { useFx } from "./useFx";
import { useSound } from "./useSound";
import { useSummary } from "./useSummary";
import { useTheme } from "./useTheme";

interface Issue {
  level: "warn" | "alert";
  text: string;
}

function findIssues(d: Summary): Issue[] {
  const out: Issue[] = [];
  for (const c of d.docker.containers) {
    const t = containerTone(c);
    if (t === "alert") out.push({ level: "alert", text: `${c.name}: ${c.health === "unhealthy" ? "unhealthy" : c.state}` });
  }
  for (const disk of d.host.disks) {
    const p = (disk.used / disk.total) * 100;
    if (p >= 90) out.push({ level: p >= 95 ? "alert" : "warn", text: `disk ${disk.label} at ${p.toFixed(0)}%` });
  }
  for (const pool of d.host.zfs?.pools ?? []) {
    if (pool.state !== "ONLINE") out.push({ level: "alert", text: `zfs ${pool.name} ${pool.state}` });
  }
  const memP = (d.host.memory.used / d.host.memory.total) * 100;
  if (memP >= 90) out.push({ level: "warn", text: `memory at ${memP.toFixed(0)}%` });
  for (const t of d.host.temps) if (t.celsius >= 85) out.push({ level: "warn", text: `${t.chip} ${t.label} ${t.celsius.toFixed(0)}°C` });
  if (d.docker.error) out.push({ level: "alert", text: "docker API unreachable" });
  return out;
}

const SEEN_KEY = "evaboard.alarms-seen";

const PAGE_LABEL: Record<Page, string> = { system: "SYSTEM RESOURCES", ai: "AI MODELS", containers: "CONTAINERS" };
const pageLabel = (p: Page, sub: string | null) => PAGE_LABEL[p] + (sub ? ` / ${sub.toUpperCase()}` : "");

/**
 * A red alarm this browser tab has not shown yet takes over the screen for a few seconds
 * (EVA-UI Alert Flash; Escape or a click closes it) with the alert cue. Shown ones are kept for the tab's
 * session, so a reload does not repeat them; one that clears and comes back is new again.
 */
function useTakeover(issues: Issue[] | null) {
  const seen = useRef<Set<string> | null>(null);
  const [takeover, setTakeover] = useState<string | null>(null);
  // null until the first summary arrives, so an empty start does not wipe what this tab has seen
  const key =
    issues
      ?.filter((i) => i.level === "alert")
      .map((i) => i.text)
      .join("\n") ?? null;
  useEffect(() => {
    if (key === null) return;
    if (!seen.current) {
      try {
        seen.current = new Set(JSON.parse(window.sessionStorage.getItem(SEEN_KEY) ?? "[]") as string[]);
      } catch {
        seen.current = new Set();
      }
    }
    const current = key ? key.split("\n") : [];
    const fresh = current.filter((t) => !seen.current!.has(t));
    seen.current = new Set(current);
    try {
      window.sessionStorage.setItem(SEEN_KEY, JSON.stringify(current));
    } catch {
      // not kept: a reload shows it again
    }
    if (fresh.length) {
      setTakeover(fresh.join(" · "));
      playSfx("alert");
    }
  }, [key]);
  useEffect(() => {
    if (!takeover) return;
    const close = () => setTakeover(null);
    // added after this click (if any) has finished, so the click that caused nothing closes nothing
    const id = window.setTimeout(() => window.addEventListener("pointerdown", close, { once: true }), 0);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("pointerdown", close);
    };
  }, [takeover]);
  return { takeover, close: () => setTakeover(null) };
}

const toneOf = (v: number, warn: number, alert: number): EvaStatTone => (v >= alert ? "alert" : v >= warn ? "warn" : "default");

export function App() {
  const { data, error } = useSummary(5000);
  const { route, go } = useRoute();
  const { theme, setTheme } = useTheme();
  const { sound, setSound } = useSound();
  const { fx, setFx } = useFx();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const curtain = useCurtain();
  const hasData = !!data;
  useEffect(() => setLoaderTheme(theme), [theme]);
  useEffect(() => {
    if (hasData) bootStep("link", "ok", "ONLINE");
    else if (error) bootStep("link", "fail", `RETRYING · ${error}`);
  }, [hasData, error]);

  const issues = useMemo(() => (data ? findIssues(data) : []), [data]);
  // alarms take over the screen only once the loading screen is gone
  const { takeover, close } = useTakeover(data && !curtain.covered ? issues : null);
  // a page whose source is switched off falls back to System resources
  const page: Page =
    data && ((route.page === "ai" && !data.ai.enabled) || (route.page === "containers" && !data.docker.enabled && !data.otherSites.length))
      ? "system"
      : route.page;
  const badges = useMemo(() => {
    if (!data) return {};
    const out: Partial<Record<Page, { text: string; alert?: boolean }>> = {};
    if (data.docker.enabled) {
      const bad = data.docker.containers.filter((c) => containerTone(c) === "alert").length;
      out.containers = { text: bad ? `${bad} !` : String(data.docker.containers.filter((c) => c.state === "running").length), alert: bad > 0 };
    }
    if (data.ai.enabled) {
      const loaded = data.ai.models.filter((m) => !m.aliasOf && m.state).length;
      out.ai = { text: data.ai.error ? "!" : loaded ? `${loaded} ON` : "IDLE", alert: !!data.ai.error };
    }
    return out;
  }, [data]);
  const stale = !!error || (data ? now - data.time > 20_000 : false);
  const pageKey = `${page}/${route.sub ?? ""}`;
  const linkState = { ok: !stale, text: stale ? `RETRYING${error ? ` · ${error}` : ""}` : "ONLINE" };

  // a page change: the loading screen closes over the old page first, then the new one is put behind it
  const navigate = useCallback(
    (p: Page, sub: string | null = null) => {
      const key = `${p}/${sub ?? ""}`;
      if (key === pageKey) return;
      void cover(key, pageLabel(p, sub), linkState).then(() => {
        go(p, sub);
        window.scrollTo(0, 0);
        fitCover();
      });
    },
    // linkState is read when the change starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pageKey, go, stale, error],
  );
  // Back, Forward or a typed address change the page without navigate(): cover it before it paints
  const shownKey = useRef(pageKey);
  useLayoutEffect(() => {
    if (shownKey.current === pageKey) return;
    shownKey.current = pageKey;
    if (curtain.covered && (curtain.forKey === null || curtain.forKey === pageKey)) return;
    void cover(pageKey, pageLabel(page, route.sub), linkState, true);
    window.scrollTo(0, 0);
    fitCover();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageKey]);
  // the screen opens once the page it waits for is fully drawn
  useEffect(() => {
    if (!hasData || !curtain.covered) return;
    if (curtain.forKey !== null && curtain.forKey !== pageKey) return;
    let alive = true;
    bootStep("render", "wait", "DRAWING");
    void settled(
      () => alive,
      (text) => alive && bootStep("render", "wait", text),
    ).then(() => {
      if (!alive) return;
      bootStep("render", "ok", "READY");
      uncover();
    });
    return () => {
      alive = false;
    };
  }, [hasData, curtain, pageKey]);
  const tone: EvaStatusTone = !data ? "neutral" : stale || issues.some((i) => i.level === "alert") ? "alert" : issues.length ? "warn" : "ok";

  return (
    <EvaShell theme={theme} postProcessing={fx} className="eb-shell">
      {/* EVA-UI post-processing: WebGPU grain, vignette and bloom in Modern and Mono (P toggles it) */}
      <EvaPostProvider enabled={fx} onEnabledChange={setFx}>
        <EvaPostLayer theme={theme} />
      </EvaPostProvider>
      <Header data={data} tone={tone} stale={stale} now={now} />
      <Nav
        page={page}
        onPage={(p) => navigate(p)}
        theme={theme}
        onTheme={setTheme}
        show={{ system: true, ai: !data || data.ai.enabled, containers: !data || data.docker.enabled || data.otherSites.length > 0 }}
        badges={badges}
        sound={sound}
        onSound={setSound}
        fx={fx}
        onFx={(on) => {
          playSfx("click");
          setFx(on);
        }}
      />
      <EvaAlertFlash
        open={!!takeover}
        variant="emergency"
        word="EMERGENCY"
        jp="非常事態"
        duration={4000}
        onDone={close}
      />
      {/* until the first data arrives the loading screen (index.html, src/boot.ts) covers the page */}
      {!data ? null : (
        <main className="eb-main" key={`${page}/${route.sub ?? ""}`}>
          {issues.length || stale ? (
            <div className="eb-alarm" role="alert">
              <div className="eb-alarm-flash">
                <EvaAlertFlash
                  contained
                  variant={tone === "alert" ? "danger" : "alert"}
                  word={tone === "alert" ? "WARNING" : "CAUTION"}
                  jp={tone === "alert" ? "警告" : "注意"}
                  align="center"
                  rate={1}
                />
              </div>
              <ul className="eb-alarm-list">
                {stale ? <li data-level="alert">dashboard API not answering{error ? `: ${error}` : ""}</li> : null}
                {issues.map((i) => (
                  <li key={i.text} data-level={i.level}>
                    {i.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {page === "system" ? (
            <>
              <div className="eb-tiles" style={{ ["--tiles" as string]: 5 + Number(data.docker.enabled) + Number(data.ai.enabled) }}>
                <EvaStatTile label="CPU" labelJp="演算" value={pct(data.host.cpu.percent, 0).replace("%", "")} unit="%" caption={`load ${data.host.load.map((l) => l.toFixed(2)).join(" ")}`} tone={toneOf(data.host.cpu.percent, 75, 90)} />
                <EvaStatTile
                  label="MEMORY"
                  labelJp="記憶"
                  value={((data.host.memory.used / data.host.memory.total) * 100).toFixed(0)}
                  unit="%"
                  caption={`${(data.host.memory.used / 1024 ** 3).toFixed(1)} of ${(data.host.memory.total / 1024 ** 3).toFixed(0)} GiB`}
                  tone={toneOf((data.host.memory.used / data.host.memory.total) * 100, 80, 90)}
                />
                <EvaStatTile label="NET IN" labelJp="受信" value={rate(data.host.network.rx)[0]} unit={rate(data.host.network.rx)[1]} caption={data.host.network.iface || "—"} />
                <EvaStatTile label="NET OUT" labelJp="送信" value={rate(data.host.network.tx)[0]} unit={rate(data.host.network.tx)[1]} caption={data.host.network.iface || "—"} />
                {data.docker.enabled ? <EvaStatTile
                  label="CONTAINERS"
                  labelJp="稼働"
                  value={data.docker.containers.filter((c) => c.state === "running").length}
                  unit={`/${data.docker.containers.length}`}
                  caption={`${data.docker.containers.filter((c) => containerTone(c) === "alert").length} need attention`}
                  tone={data.docker.containers.some((c) => containerTone(c) === "alert") ? "alert" : "ok"}
                /> : null}
                {data.ai.enabled ? <EvaStatTile
                  label="AI"
                  labelJp="人工知能"
                  value={data.ai.models.filter((m) => !m.aliasOf && m.state).length}
                  unit="loaded"
                  caption={`${data.ai.models.filter((m) => !m.aliasOf).length} upstreams · ${data.ai.models.length} ids`}
                  tone={data.ai.error ? "alert" : "default"}
                /> : null}
                <EvaStatTile label="UPTIME" labelJp="稼働時間" value={duration(data.host.uptime)} caption={data.host.hostname} />
              </div>

              <SystemPanel host={data.host} />
              <StoragePanel host={data.host} />
            </>
          ) : null}

          {page === "ai" ? <AiPage ai={data.ai} open={route.sub} onOpen={(id) => navigate("ai", id)} /> : null}

          {page === "containers" ? (
            <>
              {data.docker.enabled ? <ContainersPanel docker={data.docker} /> : null}
              {data.otherSites.length ? (
                <Panel code="04" title="Other services" jp="外部" className="eb-other">
                  <p className="eb-dim eb-other-note">Sites in the Caddyfile that no container on this host serves.</p>
                  <div className="eb-links">
                    {data.otherSites.map((s) => (
                      <a key={s.host} className="eb-link" data-kind="caddy" href={s.url} target="_blank" rel="noreferrer" title={`→ ${s.upstream}`}>
                        {s.host}
                      </a>
                    ))}
                  </div>
                </Panel>
              ) : null}
            </>
          ) : null}

          <footer className="eb-foot">
            <span>EVABOARD</span>
            <span>UPDATED {new Date(data.time).toLocaleTimeString([], { hour12: false })}</span>
            <span>UI: EVA-UI (MIT)</span>
          </footer>
        </main>
      )}
    </EvaShell>
  );
}
