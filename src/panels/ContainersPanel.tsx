import { useMemo, useState } from "react";
import { EvaStatusPlate, type EvaStatusTone } from "../components/evangelion/sync/status-plate";
import { bytes, linkUrl, pct } from "../format";
import type { Container, Summary } from "../types";
import { Panel } from "./Panel";

type Filter = "all" | "running" | "attention";
type Sort = "name" | "cpu" | "mem";

export function containerTone(c: Container): EvaStatusTone {
  if (c.health === "unhealthy" || c.state === "dead" || c.state === "restarting") return "alert";
  if (c.health === "starting" || c.state === "paused" || c.state === "created") return "warn";
  if (c.state === "running") return "ok";
  return "neutral"; // exited: often on purpose (cron stops qBittorrent and llama-cpp)
}

const LABEL: Record<string, string> = { running: "ACTIVE", exited: "STOPPED", restarting: "RESTART", paused: "PAUSED", dead: "DEAD", created: "CREATED" };

const plateLabel = (c: Container) => (c.health === "unhealthy" ? "UNHEALTHY" : LABEL[c.state] ?? c.state.toUpperCase());

export function ContainersPanel({ docker }: { docker: Summary["docker"] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("name");
  const [query, setQuery] = useState("");
  const list = docker.containers;
  const running = list.filter((c) => c.state === "running").length;
  const attention = list.filter((c) => containerTone(c) === "alert" || containerTone(c) === "warn").length;

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list
      .filter((c) => (filter === "running" ? c.state === "running" : filter === "attention" ? ["alert", "warn"].includes(containerTone(c)) : true))
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q))
      .sort((a, b) =>
        sort === "cpu" ? (b.cpu ?? -1) - (a.cpu ?? -1) : sort === "mem" ? (b.memUsage ?? -1) - (a.memUsage ?? -1) : a.name.localeCompare(b.name),
      );
  }, [list, filter, sort, query]);

  return (
    <Panel
      code="03"
      title="Containers"
      jp="稼働状況"
      className="eb-containers"
      aside={
        <span className="eb-count">
          <b>{running}</b>/{list.length} ACTIVE
          {attention ? <em> · {attention} ATTENTION</em> : null}
        </span>
      }
    >
      {docker.error ? <p className="eb-error">Docker API unreachable: {docker.error}</p> : null}

      <div className="eb-hexmap" aria-label="Container map">
        {[...list].sort((a, b) => a.name.localeCompare(b.name)).map((c) => (
          <a
            key={c.id}
            className="eb-hex"
            data-tone={containerTone(c)}
            href={c.links[0] ? linkUrl(c.links[0]) : undefined}
            target="_blank"
            rel="noreferrer"
            title={`${c.name} · ${c.status}`}
            aria-disabled={!c.links.length || undefined}
          >
            <span>{c.name.replace(/^anubis-/, "anb-").replace(/^crowdsec-/, "cs-").replace(/^beszel-/, "bsz-")}</span>
          </a>
        ))}
      </div>

      <div className="eb-toolbar">
        <div className="eu-seg" role="radiogroup" aria-label="Filter">
          {(["all", "running", "attention"] as Filter[]).map((f) => (
            <button key={f} type="button" role="radio" aria-checked={filter === f} className="eu-seg-item" data-tone={f === "attention" ? "alert" : undefined} onClick={() => setFilter(f)}>
              {f.toUpperCase()}
            </button>
          ))}
        </div>
        <div className="eu-seg" role="radiogroup" aria-label="Sort">
          {(["name", "cpu", "mem"] as Sort[]).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={sort === s} className="eu-seg-item" onClick={() => setSort(s)}>
              SORT {s.toUpperCase()}
            </button>
          ))}
        </div>
        <input className="eu-input eb-search" type="search" placeholder="FILTER BY NAME OR IMAGE" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter by name or image" />
      </div>

      <div className="eu-table-wrap">
        <table className="eu-table eb-table">
          <thead>
            <tr>
              <th>STATE</th>
              <th>CONTAINER</th>
              <th className="eb-num">CPU</th>
              <th className="eb-num">MEMORY</th>
              <th>STATUS</th>
              <th>ACCESS</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} data-tone={containerTone(c)}>
                <td>
                  <EvaStatusPlate tone={containerTone(c)} label={plateLabel(c)} live={false} className="eb-plate-sm" />
                </td>
                <td>
                  <div className="eb-cname">{c.name}</div>
                  <div className="eb-cimage">{c.image}</div>
                </td>
                <td className="eb-num eu-td-mono">
                  {c.cpu == null ? "—" : pct(c.cpu, 1)}
                  {c.cpu != null ? <span className="eb-bar" style={{ ["--w" as string]: `${Math.min(100, c.cpu)}%` }} /> : null}
                </td>
                <td className="eb-num eu-td-mono">{bytes(c.memUsage)}</td>
                <td className="eb-status">{c.status}</td>
                <td>
                  <div className="eb-links">
                    {c.links.map((l) => (
                      <a key={linkUrl(l)} className="eb-link" data-kind={l.kind} href={linkUrl(l)} target="_blank" rel="noreferrer" title={l.kind === "caddy" ? (l.lanOnly ? "Caddy, LAN only" : "Caddy, public") : l.kind === "lan" ? "Published port on the LAN" : "Custom link"}>
                        {linkUrl(l).replace(/^https?:\/\//, "").replace(/\/$/, "")}
                      </a>
                    ))}
                    {!c.links.length ? <span className="eb-dim">{c.networkMode === "host" ? "host network" : "internal only"}</span> : null}
                  </div>
                </td>
              </tr>
            ))}
            {!rows.length ? (
              <tr>
                <td colSpan={6} className="eb-dim">
                  No containers match.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
