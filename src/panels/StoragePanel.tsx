import { EvaHexField } from "../components/evangelion/hex-field";
import { playSfx } from "../components/evangelion/sfx";
import { bytes, rate } from "../format";
import type { HostSnapshot } from "../types";
import { useSweep } from "../useSweep";
import { Panel } from "./Panel";

type Disk = HostSnapshot["disks"][number];

const ioText = (n: number | null) => (n == null ? "—" : rate(n).join(" "));

/** One DISKS path as an EVA-UI hex field: the share of cells taken is the share of space used. */
function DiskField({ disk }: { disk: Disk }) {
  const used = disk.total > 0 ? disk.used / disk.total : 0;
  const shown = useSweep(used);
  const p = used * 100;
  const tags = [{ code: "FREE", label: bytes(disk.free) }];
  if (disk.read != null || disk.write != null) tags.push({ code: "READ / WRITE", label: `${ioText(disk.read)} · ${ioText(disk.write)}` });
  return (
    <div className="eb-disk" data-level={p >= 95 ? "alert" : p >= 90 ? "warn" : undefined} onClick={() => playSfx("click")}>
      <EvaHexField
        mode="spread"
        spreadProgress={shown}
        nameplate={disk.label.toUpperCase()}
        eyebrow={`${(shown * 100).toFixed(0)}%`}
        title={`${bytes(disk.used)} / ${bytes(disk.total)}`}
        subtitle={[disk.fsType, disk.source ?? disk.path].filter(Boolean).join(" · ")}
        tags={tags}
        alarm={p >= 90 ? { line: "CAPACITY", word: p >= 95 ? "危険" : "警告" } : null}
        ariaLabel={`${disk.label}: ${p.toFixed(0)}% used, ${bytes(disk.free)} free of ${bytes(disk.total)}`}
      />
    </div>
  );
}

export function StoragePanel({ host }: { host: HostSnapshot }) {
  if (!host.disks.length) return null;
  const pools = host.zfs?.pools ?? [];
  return (
    <Panel code="02" title="Storage" jp="記憶領域" className="eb-storage">
      <div className="eb-disks">
        {host.disks.map((d) => (
          <DiskField key={d.path} disk={d} />
        ))}
      </div>
      {pools.length ? (
        <div className="eb-pools">
          <span className="eb-dim">ZFS POOLS</span>
          {pools.map((p) => (
            <span key={p.name} className="eu-badge" data-variant={p.state === "ONLINE" ? "mint" : "emergency"}>
              {p.name} {p.state}
            </span>
          ))}
        </div>
      ) : null}
    </Panel>
  );
}
