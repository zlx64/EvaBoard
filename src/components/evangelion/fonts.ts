/**
 * The EVA-UI faces for a Vite app. Upstream loads them with next/font; here they
 * are self-hosted from @fontsource (no request leaves the LAN) and the CSS
 * variables the stylesheets read are set on .eva-fonts. The faces: Barlow Condensed (telop), League Gothic (display),
 * Share Tech Mono (mono) and Shippori Mincho B1 (kanji) for Original, and Geist /
 * Geist Mono for the Modern and Mono themes. EvaShell puts
 * evaFontVariables on the element with class eva-root.
 *
 * Adapted from EVA-UI fonts.ts (MIT, Soham Waychal).
 */
import "@fontsource/barlow-condensed/500.css";
import "@fontsource/barlow-condensed/700.css";
import "@fontsource/league-gothic/400.css";
import "@fontsource/share-tech-mono/400.css";
import "@fontsource/shippori-mincho-b1/800.css";
import "@fontsource-variable/geist/index.css";
import "@fontsource-variable/geist-mono/index.css";
import "./styles/evangelion-fonts.css";

export const evaFontVariables = "eva-fonts";
