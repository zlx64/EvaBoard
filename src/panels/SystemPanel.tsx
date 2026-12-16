import { useMemo } from "react";
import { EvaAreaChart, type AreaDatum } from "../components/evangelion/area-chart";
import { EvaLevelBars } from "../components/evangelion/level-bars";
import { clock } from "../format";
import type { HostSnapshot } from "../types";
import { Panel } from "./Panel";

const MiB = 1024 * 1024;

export function SystemPanel({ host }: { host: HostSnapshot }) {
  const history: AreaDatum[] = useMemo(
    () => host.history.map((s) => ({ t: clock(s.t), cpu: +s.cpu.toFixed(1), mem: +s.mem.toFixed(1), rx: s.rx / MiB, tx: s.tx / MiB })),
    [host.history],
  );
  // ranges in samples; the server keeps one every 5 s by default
  const step = host.history.length > 1 ? (host.history.at(-1)!.t - host.history[0].t) / (host.history.length - 1) : 5000;
  const ranges = [
    { label: "5M", points: Math.max(2, Math.round(300_000 / step)) },
    { label: "15M", points: Math.max(2, Math.round(900_000 / step)) },
    { label: "1H", points: Math.max(2, Math.round(3_600_000 / step)) },
  ];

  return (
    <Panel code="01" title="System resources" jp="資源状況" className="eb-system">
      <div className="eb-sys-grid">
        <div className="eb-sys-charts">
          <EvaAreaChart
            title="CPU / Memory"
            titleJp="負荷履歴"
            data={history}
            xKey="t"
            series={[
              { key: "cpu", label: "CPU %", tone: "amber" },
              { key: "mem", label: "MEM %", tone: "mint" },
            ]}
            curve="linear"
            axes
            legend
            height={180}
            ranges={ranges}
            formatY={(v) => `${Math.round(v)}`}
          />
          <EvaAreaChart
            title={`Network · ${host.network.iface || "—"}`}
            titleJp="通信量"
            data={history}
            xKey="t"
            series={[
              { key: "rx", label: "RX MiB/s", tone: "blue" },
              { key: "tx", label: "TX MiB/s", tone: "red" },
            ]}
            curve="linear"
            stacked
            axes
            legend
            height={180}
            ranges={ranges}
            formatY={(v) => (v === 0 ? "0" : v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v >= 0.01 ? v.toFixed(2) : `${(v * 1024).toFixed(1)}K`)}
          />
        </div>

        <div className="eb-sys-side">
          <EvaLevelBars
            label="CORE LOAD"
            thresholdLabel={`${host.cpu.cores}C / ${host.cpu.threads}T`}
            columns={host.cpu.perCore.map((v, i) => ({
              key: `c${i}`,
              label: `${i}`,
              value: v,
              tone: v > 90 ? "red" : v > 60 ? "amber" : "mint",
            }))}
            segments={10}
            box
          />
          <div className="eu-life-box eb-temps">
            <div className="eu-life-head">
              <span>THERMAL</span>
              <span className="eb-dim">熱</span>
            </div>
            {host.temps.length ? (
              host.temps.slice(0, 8).map((t) => (
                <div key={`${t.chip}-${t.label}`} className="eu-kv-row">
                  <span>
                    {t.chip} · {t.label}
                  </span>
                  <strong className={t.celsius >= 80 ? "eu-txt-alert" : t.celsius >= 65 ? "eb-txt-amber" : undefined}>
                    {t.celsius.toFixed(1)}°C
                  </strong>
                </div>
              ))
            ) : (
              <div className="eu-kv-row">
                <span>no sensors readable</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}
