import { useCallback, useEffect, useState } from "react";

/** The three menu pages; `sub` is the AI upstream opened on the AI page (#ai/<id>). */
export type Page = "system" | "ai" | "containers";
export interface Route {
  page: Page;
  sub: string | null;
}

const PAGES: Page[] = ["system", "ai", "containers"];

function parse(hash: string): Route {
  const [page, ...rest] = hash.replace(/^#\/?/, "").split("/");
  const p = PAGES.includes(page as Page) ? (page as Page) : "system";
  const sub = p === "ai" && rest.length ? decodeURIComponent(rest.join("/")) : null;
  return { page: p, sub };
}

/** Hash routing (#system, #ai, #ai/llm, #containers), so pages can be bookmarked and Back works. */
export function useRoute() {
  const [route, setRoute] = useState<Route>(() => parse(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parse(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const go = useCallback((page: Page, sub: string | null = null) => {
    window.location.hash = sub ? `${page}/${encodeURIComponent(sub)}` : page;
  }, []);
  return { route, go };
}
