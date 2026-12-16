/**
 * Base EVA-UI stylesheets (tokens, primitives). Component-specific stylesheets
 * are imported by each component, so installing a single primitive doesn't
 * pull unrelated styles.
 *
 * EvaBoard ships the Original theme only, so the Modern/Mono overrides
 * (evangelion-themes.css upstream) are not vendored. Add that file from the
 * registry and import it here to enable <EvaShell theme="modern" | "mono">.
 */
import "./evangelion.css";
