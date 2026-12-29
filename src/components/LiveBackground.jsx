import { Component, Suspense, lazy, useCallback, useEffect, useState } from "react";

// Master switch for the animated background. Set to false to ship the static
// CSS background only (MicroSlats and ogl are then never loaded).
export const BACKGROUND_ENABLED = true;

const INTRO_DURATION_MS = 1200;
const COARSE_INTRO_DELAY_MS = INTRO_DURATION_MS + 100;
const IDLE_TIMEOUT_MS = 2000;
const FALLBACK_DELAY_MS = 200;
const SLAT_ACCENT_MIX = 0.35;
const GLINT_WHITE_MIX = 0.35;

const MicroSlats = lazy(() => import("./MicroSlats.jsx"));

const FALLBACK_ACCENT = [2, 221, 130];
const FALLBACK_BACKGROUND = [9, 11, 15];

function parseCssColor(value, fallback) {
  if (typeof value !== "string") return fallback;
  const color = value.trim();
  const shortHex = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  if (shortHex) {
    return [
      parseInt(shortHex[1] + shortHex[1], 16),
      parseInt(shortHex[2] + shortHex[2], 16),
      parseInt(shortHex[3] + shortHex[3], 16),
    ];
  }
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (hex) {
    return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16)];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(color);
  if (rgb) {
    return [
      Math.round(Number(rgb[1])),
      Math.round(Number(rgb[2])),
      Math.round(Number(rgb[3])),
    ];
  }
  return fallback;
}

function mixColor(from, to, amount) {
  return from.map((channel, index) => Math.round(channel + (to[index] - channel) * amount));
}

function toHex([r, g, b]) {
  return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

function buildPalette(accent, background) {
  return {
    // Accent mixed ~35% into the page background: low contrast on purpose.
    color: toHex(mixColor(background, accent, SLAT_ACCENT_MIX)),
    // A lighter tint of the accent (not white) for occasional glints.
    glintColor: toHex(mixColor(accent, [255, 255, 255], GLINT_WHITE_MIX)),
    backgroundColor: toHex(background),
  };
}

const FALLBACK_PALETTE = buildPalette(FALLBACK_ACCENT, FALLBACK_BACKGROUND);

function readThemePalette() {
  if (typeof window === "undefined") return FALLBACK_PALETTE;
  const styles = window.getComputedStyle(document.documentElement);
  const accent = parseCssColor(styles.getPropertyValue("--accent"), FALLBACK_ACCENT);
  const background = parseCssColor(styles.getPropertyValue("--bg"), FALLBACK_BACKGROUND);
  return buildPalette(accent, background);
}

function supportsWebGL2() {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function canAnimateBackground() {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  if (navigator.connection?.saveData === true) return false;
  if (typeof navigator.hardwareConcurrency === "number" && navigator.hardwareConcurrency <= 2) return false;
  return supportsWebGL2();
}

function isCoarsePointer() {
  if (typeof window === "undefined") return false;
  return Boolean(
    window.matchMedia?.("(pointer: coarse)").matches || window.matchMedia?.("(hover: none)").matches,
  );
}

class BackgroundErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function ReadyMicroSlats({ onReady, ...props }) {
  useEffect(() => {
    onReady();
  }, [onReady]);
  return <MicroSlats {...props} />;
}

export default function LiveBackground() {
  const [eligible] = useState(() => BACKGROUND_ENABLED && canAnimateBackground());
  const [mounted, setMounted] = useState(false);
  const [canvasVisible, setCanvasVisible] = useState(false);
  const [palette, setPalette] = useState(FALLBACK_PALETTE);
  const [coarsePointer] = useState(isCoarsePointer);
  const [documentHidden, setDocumentHidden] = useState(
    () => typeof document !== "undefined" && document.hidden,
  );
  const [introDone, setIntroDone] = useState(false);

  useEffect(() => {
    setPalette(readThemePalette());
  }, []);

  useEffect(() => {
    if (!eligible) return undefined;
    let cancelled = false;
    let idleId = null;
    let timeoutId = null;
    const mount = () => {
      if (!cancelled) setMounted(true);
    };

    if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(mount, { timeout: IDLE_TIMEOUT_MS });
    } else {
      timeoutId = window.setTimeout(mount, FALLBACK_DELAY_MS);
    }

    return () => {
      cancelled = true;
      if (idleId !== null) window.cancelIdleCallback?.(idleId);
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    };
  }, [eligible]);

  useEffect(() => {
    const onVisibilityChange = () => setDocumentHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  useEffect(() => {
    if (!mounted || !coarsePointer) return undefined;
    const timer = window.setTimeout(() => setIntroDone(true), COARSE_INTRO_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [mounted, coarsePointer]);

  const handleReady = useCallback(() => setCanvasVisible(true), []);

  return (
    <div className="live-background" aria-hidden="true">
      {eligible && mounted ? (
        <div className={canvasVisible ? "live-background__canvas is-visible" : "live-background__canvas"}>
          <BackgroundErrorBoundary>
            <Suspense fallback={null}>
              <ReadyMicroSlats
                onReady={handleReady}
                preset="tide"
                color={palette.color}
                glintColor={palette.glintColor}
                backgroundColor={palette.backgroundColor}
                glint={0.3}
                contrast={1.0}
                speed={0.35}
                fog={0.6}
                perspective={0.5}
                slatWidth={8}
                slatHeight={22}
                gap={3}
                roundness={0.8}
                cursorStrength={0.8}
                trail={1.2}
                lean={0}
                swirl={0}
                intro
                introDuration={1.2}
                interactive
                paused={documentHidden || (coarsePointer && introDone)}
              />
            </Suspense>
          </BackgroundErrorBoundary>
        </div>
      ) : null}
    </div>
  );
}
