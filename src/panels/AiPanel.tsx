import { EvaStatusPlate } from "../components/evangelion/sync/status-plate";
import type { AiModel, Summary } from "../types";
import { Panel } from "./Panel";

const stateLabel = (s: string | null) => (s ? s.toUpperCase() : "UNLOADED");

/** llama-swap upstreams as console chambers, with each upstream's aliases under it. */
export function AiPanel({ ai }: { ai: Summary["ai"] }) {
  const upstreams = ai.models.filter((m) => !m.aliasOf);
  const aliases = (id: string) => ai.models.filter((m) => m.aliasOf === id);
  const loaded = upstreams.filter((m) => m.state);
  const tone = ai.error ? "alert" : loaded.some((m) => m.state !== "ready") ? "warn" : loaded.length ? "ok" : "neutral";

  return (
    <Panel
      code="02"
      title="AI models"
      jp="人工知能"
      className="eb-ai"
      aside={
        <EvaStatusPlate
          tone={tone}
          live={false}
          label={ai.error ? "NO SIGNAL" : loaded.length ? `${loaded.length} LOADED` : "GPU IDLE"}
        />
      }
    >
      {ai.error ? <p className="eb-error">llama-swap unreachable: {ai.error}</p> : null}
      <div className="eb-chambers">
        {upstreams.map((m) => (
          <Chamber key={m.id} model={m} aliases={aliases(m.id)} />
        ))}
        {!upstreams.length && !ai.error ? <p className="eb-dim">No models reported.</p> : null}
      </div>
      <div className="eb-ai-foot">
        <span>
          Loaded models unload after {Math.round((upstreams.find((m) => m.ttl)?.ttl ?? 900) / 60)} min idle. Status comes from
          llama-swap only, which never loads a model to answer.
        </span>
        {ai.ui ? (
          <a className="eu-btn" href={ai.ui} target="_blank" rel="noreferrer">
            llama-swap UI
          </a>
        ) : null}
      </div>
    </Panel>
  );
}

function Chamber({ model, aliases }: { model: AiModel; aliases: AiModel[] }) {
  const vote = model.state === "ready" ? undefined : model.state ? "deliberating" : "idle";
  return (
    <article className="eu-chamber-card eb-chamber" data-vote={vote}>
      <div className="eu-chamber-code">MODEL · {model.id}</div>
      <div className="eu-chamber-name">{model.id.toUpperCase()}</div>
      {model.name ? <div className="eb-chamber-desc">{model.name}</div> : null}
      {aliases.length ? (
        <div className="eb-chamber-aliases">
          {aliases.map((a) => (
            <span key={a.id}>{a.id}</span>
          ))}
        </div>
      ) : null}
      <div className="eu-chamber-verdict">{stateLabel(model.state)}</div>
      {model.link ? (
        <a className="eb-chamber-link" href={model.link} target="_blank" rel="noreferrer" title="Opening it loads this model">
          OPEN UI ↗
        </a>
      ) : null}
    </article>
  );
}
