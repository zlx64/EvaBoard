import { EvaStatusPlate, type EvaStatusTone } from "../components/evangelion/sync/status-plate";
import type { Summary } from "../types";

const TONE_JP: Record<EvaStatusTone, string> = { neutral: "待機", ok: "正常", warn: "警告", alert: "警報" };

export function Header({ data, tone, stale, now }: { data: Summary | null; tone: EvaStatusTone; stale: boolean; now: number }) {
  const t = new Date(now);
  const hh = String(t.getHours()).padStart(2, "0");
  const mm = String(t.getMinutes()).padStart(2, "0");
  const ss = String(t.getSeconds()).padStart(2, "0");
  return (
    <header className="eb-top" data-bloom-occlude>
      <div className="eb-brand">
        <span className="eb-brand-mark" aria-hidden />
        <div>
          <div className="eb-brand-name">EVABOARD</div>
          <div className="eb-brand-sub">
            <span>総合監視システム</span>
            <span className="eb-sep">//</span>
            <span>{data?.host.hostname?.toUpperCase() ?? "CONNECTING"}</span>
          </div>
        </div>
      </div>
      <div className="eb-top-meta">
        <div className="eb-top-cell">
          <span className="eb-k">KERNEL</span>
          <span className="eb-v">{data?.host.kernel ?? "—"}</span>
        </div>
        <div className="eb-top-cell">
          <span className="eb-k">CPU</span>
          <span className="eb-v">{data?.host.cpu.model.replace(/\(R\)|\(TM\)|12th Gen /g, "") ?? "—"}</span>
        </div>
        <div className="eb-top-cell">
          <span className="eb-k">LINK</span>
          <span className={stale ? "eb-v eu-txt-alert" : "eb-v eu-txt-mint"}>{stale ? "SIGNAL LOST" : "ONLINE"}</span>
        </div>
      </div>
      <div className="eb-clock" aria-label="Local time">
        <span className="eb-clock-hm">
          {hh}:{mm}
        </span>
        <span className="eb-clock-s">{ss}</span>
      </div>
      <EvaStatusPlate tone={tone} labelJp={TONE_JP[tone]} className="eb-top-plate" />
    </header>
  );
}
