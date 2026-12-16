import { EvaHexField } from "../components/evangelion/hex-field";
import { EvaMeter } from "../components/evangelion/meter";
import { playSfx } from "../components/evangelion/sfx";
import { bytes, rate } from "../format";
import type { HostSnapshot } from "../types";
import { useSweep } from "../useSweep";
import { Panel } from "./Panel";

type Disk = HostSnapshot["disks"][number];

const ioText = (n: number | null) => (n == null ? "—" : rate(n).join(" "));

/**
 * Disk traffic as the hex field's activity, on a log scale: idle holds still,
 * about 1 MiB/s barely stirs, 10 MiB/s boils, 500 MiB/s and up is flat out.
 * Undefined (the field's own boil) when the filesystem has no counters.
 */
function activityOf(d: Disk): number | undefined {
  if (d.read == null && d.write == null) return undefined;
  const mib = ((d.read ?? 0) + (d.write ?? 0)) / 1024 / 1024;
  return Math.min(1, Math.log10(1 + mib) / Math.log10(501));
}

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
        activity={activityOf(disk)}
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
  const { memory: m, zfs } = host;
  if (!host.disks.length && !zfs && !m.swapTotal) return null;
  const pools = zfs?.pools ?? [];
  return (
    <Panel code="02" title="Storage" jp="記憶領域" className="eb-storage">
      <div className="eb-disks">
        {host.disks.map((d) => (
          <DiskField key={d.path} disk={d} />
        ))}
      </div>
      {zfs || m.swapTotal > 0 ? (
        <div className="eb-storage-meters">
          {zfs ? (
            <EvaMeter
              label={`ZFS ARC · ${pools.map((p) => `${p.name} ${p.state}`).join(" · ") || "no pools"}`}
              value={zfs.arcSize}
              max={zfs.arcMax || zfs.arcSize || 1}
              tone={pools.some((p) => p.state !== "ONLINE") ? "red" : "amber"}
              showValue
              formatValue={(v) => `${bytes(v)} / ${bytes(zfs.arcMax, 0)}`}
              box
            />
          ) : null}
          {m.swapTotal > 0 ? (
            <EvaMeter
              label="SWAP"
              value={m.swapUsed}
              max={m.swapTotal}
              low={m.swapTotal * 0.25}
              high={m.swapTotal * 0.5}
              marks={false}
              optimum={0}
              showValue
              formatValue={(v) => `${bytes(v)} / ${bytes(m.swapTotal, 0)}`}
              box
            />
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}
