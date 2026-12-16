export const bytes = (n: number | null | undefined, digits = 1): string => {
  if (n == null || !Number.isFinite(n)) return "—";
  const u = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : digits)} ${u[i]}`;
};

/** Splits a byte count into value and unit, for stat tiles. */
export const bytesParts = (n: number, digits = 1): [string, string] => {
  const [v, u] = bytes(n, digits).split(" ");
  return [v, u ?? ""];
};

export const rate = (n: number): [string, string] => {
  const [v, u] = bytesParts(n, 1);
  return [v, `${u}/s`];
};

export const pct = (n: number | null | undefined, digits = 0) =>
  n == null || !Number.isFinite(n) ? "—" : `${n.toFixed(digits)}%`;

export const duration = (seconds: number): string => {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
};

import type { Link } from "./types";

/** A LAN link without a configured host points at the host name this page was opened with. */
export const linkUrl = (l: Link) => l.url || `http://${window.location.hostname}:${l.port}`;

export const clock = (t: number) =>
  new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
