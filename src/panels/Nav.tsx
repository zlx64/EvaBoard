import { EVA_THEMES, type EvaTheme } from "../components/evangelion/theme";
import type { Page } from "../useRoute";

const ITEMS: { page: Page; label: string; jp: string }[] = [
  { page: "system", label: "System resources", jp: "資源" },
  { page: "ai", label: "AI models", jp: "人工知能" },
  { page: "containers", label: "Containers", jp: "稼働" },
];

/** The page menu (EVA-UI tabs) and the design switch (EVA-UI segmented control). */
export function Nav({
  page,
  onPage,
  theme,
  onTheme,
  show,
  badges,
}: {
  page: Page;
  onPage: (p: Page) => void;
  theme: EvaTheme;
  onTheme: (t: EvaTheme) => void;
  /** pages whose source is configured; the others are left out of the menu */
  show: Record<Page, boolean>;
  badges: Partial<Record<Page, { text: string; alert?: boolean }>>;
}) {
  return (
    <nav className="eb-nav" aria-label="Pages">
      <div className="eu-tablist eb-tablist" role="tablist">
        {ITEMS.filter((i) => show[i.page]).map((i) => {
          const b = badges[i.page];
          return (
            <button
              key={i.page}
              type="button"
              role="tab"
              className="eu-tab eb-tab"
              aria-selected={page === i.page}
              data-selected={page === i.page ? "" : undefined}
              onClick={() => onPage(i.page)}
            >
              <span className="eb-tab-jp" aria-hidden>
                {i.jp}
              </span>
              <span>{i.label}</span>
              {b ? (
                <span className="eb-tab-badge" data-alert={b.alert ? "" : undefined}>
                  {b.text}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div className="eu-seg eu-theme-seg eb-theme" role="radiogroup" aria-label="Design style">
        {EVA_THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            role="radio"
            className="eu-seg-item"
            aria-checked={theme === t.id}
            data-selected={theme === t.id ? "" : undefined}
            onClick={() => onTheme(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
    </nav>
  );
}
