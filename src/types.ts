// The /api/summary payload. Types come straight from the server modules.
import type { AiModel } from "../server/ai.ts";
import type { ContainerInfo } from "../server/docker.ts";
import type { HostSnapshot } from "../server/host.ts";
import type { Link } from "../server/links.ts";

export type { AiModel, ContainerInfo, HostSnapshot, Link };

export type Container = ContainerInfo & { links: Link[] };

export interface Summary {
  time: number;
  host: HostSnapshot;
  docker: { enabled: boolean; containers: Container[]; error: string | null; updated: number };
  otherSites: { host: string; url: string; upstream: string; lanOnly: boolean }[];
  ai: { enabled: boolean; models: AiModel[]; error: string | null; updated: number; ui: string | null };
}
