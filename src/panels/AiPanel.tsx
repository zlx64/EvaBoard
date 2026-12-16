import { useMemo } from "react";
import { EvaProgress } from "../components/evangelion/progress";
import { playSfx } from "../components/evangelion/sfx";
import {
  EvaSystemMap,
  type EvaSystemMapData,
  type SystemMapNode,
  type SystemMapStatus,
  type SystemMapVerdict,
} from "../components/evangelion/system-map";
import { EvaStatusPlate } from "../components/evangelion/sync/status-plate";
import type { AiModel, Summary } from "../types";
import { Panel } from "./Panel";

type Ai = Summary["ai"];

const stateLabel = (s: string | null) => (s ? s.toUpperCase() : "UNLOADED");

/** llama-swap's process state as a map status: in memory is ok, on its way in or out is warn. */
const upstreamStatus = (m: AiModel): SystemMapStatus => (m.state === "ready" ? "ok" : m.state ? "warn" : "idle");

/** A router preset: only the one the router holds is in memory. */
const presetStatus = (m: AiModel): SystemMapStatus => (m.memory === "loaded" ? "ok" : m.memory ? "warn" : "idle");
const presetLabel = (m: AiModel) => (m.memory ? m.memory.toUpperCase() : "UNLOADED");

/** Label and code for a slab: the id cut at its last "-" once it is long (QWEN-IMAGE·TURBO). */
function slabName(id: string): { label: string; code?: string } {
  const up = id.toUpperCase();
  if (up.length <= 12) return { label: up };
  const cut = up.lastIndexOf("-");
  return cut >= 4 ? { label: up.slice(0, cut), code: up.slice(cut + 1) } : { label: up };
}

/** The triad's verdict plate: 可決 when in memory, 審議 on its way in or out, none when idle. */
const verdictOf = (status: SystemMapStatus): SystemMapVerdict | undefined =>
  status === "ok" ? "approve" : status === "warn" ? "pending" : undefined;

/** Triad slabs (the EVA-UI decision screen) for up to six units, small cluster slabs past that. */
const mapLayout = (count: number) => (count >= 1 && count <= 6 ? ("triad" as const) : ("auto" as const));

const minutes = (ttl: number | null) => (ttl ? `${Math.round(ttl / 60)} MIN` : "NONE");

function aiTone(ai: Ai) {
  const loaded = ai.models.filter((m) => !m.aliasOf && m.state);
  return ai.error ? "alert" : loaded.some((m) => m.state !== "ready") ? "warn" : loaded.length ? "ok" : "neutral";
}

/** The AI models page: the overview, or one upstream opened from it. */
export function AiPage({ ai, open, onOpen }: { ai: Ai; open: string | null; onOpen: (id: string | null) => void }) {
  const upstream = open ? ai.models.find((m) => m.id === open && !m.aliasOf) : undefined;
  // opening an upstream confirms, going back cuts (EVA-UI sound cues, when sound is on)
  const go = (id: string | null) => {
    playSfx(id ? "confirm" : "cut");
    onOpen(id);
  };
  return upstream ? <AiDetail ai={ai} model={upstream} onBack={() => go(null)} /> : <AiOverview ai={ai} onOpen={go} />;
}

/* ---- overview ------------------------------------------------------------ */
function AiOverview({ ai, onOpen }: { ai: Ai; onOpen: (id: string) => void }) {
  const upstreams = ai.models.filter((m) => !m.aliasOf);
  const aliases = (id: string) => ai.models.filter((m) => m.aliasOf === id);
  const loaded = upstreams.filter((m) => m.state);

  // llama-swap in the centre, one slab per upstream; a slab opens that upstream
  const map = useMemo<EvaSystemMapData>(() => {
    const nodes: SystemMapNode[] = [
      { id: "__swap", label: "LLAMA-SWAP", kind: "proxy", status: ai.error ? "fail" : "ok", meta: [`UPSTREAMS : ${upstreams.length}`] },
      ...upstreams.map((m) => {
        const inside = m.router ? aliases(m.id).find((a) => a.memory) : undefined;
        const status = upstreamStatus(m);
        return {
          id: m.id,
          ...slabName(m.id),
          kind: m.router ? "llama.cpp router" : "upstream",
          status,
          verdict: verdictOf(status),
          value: inside
            ? `${inside.id.toUpperCase()} ${inside.memory === "loaded" ? "IN MEMORY" : presetLabel(inside)}`
            : m.router && m.state
              ? `ROUTER · ${stateLabel(m.state)}`
              : stateLabel(m.state),
          meta: [`ID : ${m.id}`, `PRESETS : ${aliases(m.id).length}`, `UNLOAD : ${minutes(m.ttl)}`],
        };
      }),
    ];
    return {
      nodes,
      center: "__swap",
      layout: mapLayout(upstreams.length),
      links: upstreams.map((m) => ({ from: "__swap", to: m.id, weight: 3 as const, status: m.state ? undefined : ("offline" as const) })),
      plate: {
        code: "AI-01",
        lines: [`LOADED : ${loaded.length ? loaded.map((m) => m.id.toUpperCase()).join(", ") : "NONE"}`, `MODEL IDS : ${ai.models.length}`, "SELECT A UNIT TO OPEN IT"],
        title: "人工知能",
      },
    };
  }, [ai]);

  return (
    <Panel
      code="02"
      title="AI models"
      jp="人工知能"
      className="eb-ai"
      aside={<EvaStatusPlate tone={aiTone(ai)} live={false} label={ai.error ? "NO SIGNAL" : loaded.length ? `${loaded.length} LOADED` : "GPU IDLE"} />}
    >
      {ai.error ? <p className="eb-error">llama-swap unreachable: {ai.error}</p> : null}
      {upstreams.length ? (
        <EvaSystemMap
          {...map}
          className="eb-ai-map"
          selected={null}
          onSelect={(n) => (n && n.id !== "__swap" ? onOpen(n.id) : undefined)}
          aria-label="AI upstreams"
        />
      ) : null}
      <div className="eb-chambers">
        {upstreams.map((m) => (
          <Chamber key={m.id} model={m} aliases={aliases(m.id)} onOpen={() => onOpen(m.id)} />
        ))}
        {!upstreams.length && !ai.error ? <p className="eb-dim">No models reported.</p> : null}
      </div>
      <Foot ai={ai} ttl={upstreams.find((m) => m.ttl)?.ttl ?? null} />
    </Panel>
  );
}

function Chamber({ model, aliases, onOpen }: { model: AiModel; aliases: AiModel[]; onOpen: () => void }) {
  const vote = model.state === "ready" ? undefined : model.state ? "deliberating" : "idle";
  const inside = aliases.filter((a) => a.memory);
  return (
    <article className="eu-chamber-card eb-chamber" data-vote={vote}>
      <button type="button" className="eb-chamber-open" onClick={onOpen} aria-label={`Open ${model.id}`}>
        <span className="eu-chamber-code">{model.router ? "ROUTER" : "MODEL"} · {model.id}</span>
        <span className="eu-chamber-name">{model.id.toUpperCase()}</span>
        {model.name ? <span className="eb-chamber-desc">{model.name}</span> : null}
        {aliases.length ? (
          <span className="eb-chamber-aliases">
            {aliases.map((a) => (
              <span key={a.id} data-memory={a.memory ?? undefined}>
                {a.id}
              </span>
            ))}
          </span>
        ) : null}
        <span className="eu-chamber-verdict">{inside.length ? `${inside[0].id} · ${presetLabel(inside[0])}` : stateLabel(model.state)}</span>
      </button>
      {model.link ? (
        <a className="eb-chamber-link" href={model.link} target="_blank" rel="noreferrer" title="Opening it loads this model">
          OPEN UI ↗
        </a>
      ) : null}
    </article>
  );
}

function Foot({ ai, ttl }: { ai: Ai; ttl: number | null }) {
  return (
    <div className="eb-ai-foot">
      <span>
        {ttl ? `Loaded models unload after ${Math.round(ttl / 60)} min idle. ` : ""}Status comes from llama-swap only (its model list, what is
        running, and a running router's log), so looking never loads a model.
      </span>
      {ai.ui ? (
        <a className="eu-btn" href={ai.ui} target="_blank" rel="noreferrer">
          llama-swap UI
        </a>
      ) : null}
    </div>
  );
}

/* ---- one upstream --------------------------------------------------------- */
function AiDetail({ ai, model, onBack }: { ai: Ai; model: AiModel; onBack: () => void }) {
  const presets = ai.models.filter((m) => m.aliasOf === model.id);
  const inside = presets.filter((p) => p.memory);
  const knowsMemory = model.router;
  // something on its way into or out of memory: the EVA-UI sweep runs until it settles
  const shifting = inside.find((p) => p.memory !== "loaded");
  const moving =
    model.state && model.state !== "ready"
      ? `${model.id.toUpperCase()} ${model.state.toUpperCase()}`
      : shifting
        ? `${shifting.id.toUpperCase()} ${shifting.memory === "stopping" ? "UNLOADING" : "LOADING INTO MEMORY"}`
        : null;

  const map = useMemo<EvaSystemMapData>(() => {
    const centre: SystemMapNode = {
      id: model.id,
      label: model.id.toUpperCase(),
      kind: model.router ? "llama.cpp router" : "upstream",
      status: upstreamStatus(model),
      meta: [`STATE : ${stateLabel(model.state)}`, `UNLOAD : ${minutes(model.ttl)}`],
    };
    const nodes: SystemMapNode[] = presets.map((p) => {
      // an alias of a plain upstream is the same process: it is in memory when the upstream is
      const status = knowsMemory ? presetStatus(p) : upstreamStatus(model);
      return {
        id: p.id,
        ...slabName(p.id),
        kind: knowsMemory ? "preset" : "alias",
        status,
        verdict: verdictOf(status),
        value: knowsMemory ? (p.memory === "loaded" ? "IN MEMORY" : presetLabel(p)) : stateLabel(model.state),
        meta: [`ID : ${p.id}`, knowsMemory ? `IN MEMORY : ${p.memory ? "YES" : "NO"}` : `ALIAS OF : ${model.id.toUpperCase()}`],
      };
    });
    const lines = [
      `STATE : ${stateLabel(model.state)}`,
      knowsMemory ? `IN MEMORY : ${inside.length ? inside.map((p) => `${p.id.toUpperCase()} (${presetLabel(p)})`).join(", ") : "NONE"}` : `ALIASES : ${presets.length}`,
      `UNLOAD AFTER : ${minutes(model.ttl)} IDLE`,
    ];
    if (!presets.length)
      return {
        nodes: [{ ...centre, value: stateLabel(model.state) }],
        layout: "ring",
        plate: { code: model.id.toUpperCase(), lines, title: "演算" },
      };
    return {
      nodes: [centre, ...nodes],
      center: model.id,
      layout: mapLayout(presets.length),
      links: presets.map((p) => ({
        from: model.id,
        to: p.id,
        weight: 3 as const,
        status: (knowsMemory ? p.memory : model.state) ? undefined : ("offline" as const),
      })),
      plate: {
        code: model.id.toUpperCase(),
        lines,
        title: "演算",
        result: model.state ? { label: inside.length || !knowsMemory ? "稼働" : "待機", tone: "ok" } : { label: "停止", tone: "warn" },
      },
    };
  }, [model, ai]);

  return (
    <Panel
      code="02"
      title={model.id}
      jp={model.router ? "推論" : "人工知能"}
      className="eb-ai"
      aside={
        <div className="eb-detail-aside">
          <EvaStatusPlate tone={model.state === "ready" ? "ok" : model.state ? "warn" : "neutral"} live={false} label={stateLabel(model.state)} />
          <button type="button" className="eu-btn" data-variant="nominal" onClick={onBack}>
            ← All models
          </button>
        </div>
      }
    >
      {model.name || model.description ? (
        <p className="eb-detail-desc">
          {model.name}
          {model.name && model.description ? " · " : ""}
          {model.description}
        </p>
      ) : null}
      <EvaSystemMap {...map} className="eb-ai-map" aria-label={`${model.id} and its models`} />
      {moving ? <EvaProgress indeterminate tone="amber" label={moving} className="eb-ai-moving" box /> : null}

      {presets.length ? (
        <div className="eu-table-wrap eb-detail-table">
          <table className="eu-table">
            <thead>
              <tr>
                <th>{knowsMemory ? "Preset" : "Alias"}</th>
                <th>In memory</th>
                <th>Request it as</th>
              </tr>
            </thead>
            <tbody>
              {presets.map((p) => {
                const on = knowsMemory ? p.memory : model.state;
                return (
                  <tr key={p.id} data-on={on ? "" : undefined}>
                    <td className="eb-cname">{p.id}</td>
                    <td>
                      <span className="eb-mem" data-state={knowsMemory ? (p.memory ?? "none") : model.state ? "loaded" : "none"}>
                        {knowsMemory ? presetLabel(p) : stateLabel(model.state)}
                      </span>
                    </td>
                    <td className="eb-cimage">"model": "{p.id}"</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="eb-ai-foot">
        <span>
          {model.router
            ? model.state
              ? "The router holds one preset at a time; a request for another one swaps it in. What is in memory is read from the router's log."
              : "The router is stopped, so no preset is in memory. The next request starts it."
            : model.state
              ? "This upstream is running."
              : "Not loaded. The next request for it (or opening its UI) loads it and unloads whatever else holds the GPU."}
        </span>
        {model.link ? (
          <a className="eu-btn" href={model.link} target="_blank" rel="noreferrer" title="Opening it loads this model">
            Open UI ↗
          </a>
        ) : null}
      </div>
    </Panel>
  );
}
