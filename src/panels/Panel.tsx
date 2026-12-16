import type { ReactNode } from "react";

/** A framed console panel: number, English title, kanji title, and an optional right slot. */
export function Panel({
  code,
  title,
  jp,
  aside,
  className,
  children,
}: {
  code: string;
  title: string;
  jp?: string;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={["eb-panel", className].filter(Boolean).join(" ")} aria-label={title}>
      <header className="eb-panel-head">
        <span className="eb-panel-code">{code}</span>
        <h2 className="eb-panel-title">{title}</h2>
        {jp ? <span className="eb-panel-jp">{jp}</span> : null}
        {aside ? <div className="eb-panel-aside">{aside}</div> : null}
      </header>
      <div className="eb-panel-body">{children}</div>
    </section>
  );
}
