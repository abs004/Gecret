import { useEffect, useRef } from "react";

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

// Load the Turnstile script once. On failure the promise is cleared so Retry can re-inject it.
let scriptPromise = null;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = SCRIPT_URL;
      script.async = true;
      script.onload = () => {
        if (window.turnstile) resolve(window.turnstile);
        else reject(new Error("Turnstile unavailable"));
      };
      script.onerror = () => {
        scriptPromise = null;
        script.remove();
        reject(new Error("Turnstile failed to load"));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

/**
 * Renders an explicit Turnstile widget. Remounts (removing the old widget) whenever
 * `resetKey` changes, because Turnstile tokens are single-use.
 */
export default function Turnstile({ siteKey, resetKey, onToken, onError }) {
  const containerRef = useRef(null);
  const callbacks = useRef({ onToken, onError });
  callbacks.current = { onToken, onError };

  useEffect(() => {
    let cancelled = false;
    let widgetId = null;
    callbacks.current.onToken(null);

    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !containerRef.current) return;
        try {
          widgetId = turnstile.render(containerRef.current, {
            sitekey: siteKey,
            theme: "dark",
            callback: (token) => {
              if (!cancelled) callbacks.current.onToken(token);
            },
            "expired-callback": () => {
              if (!cancelled) callbacks.current.onToken(null);
            },
            "timeout-callback": () => {
              if (!cancelled) callbacks.current.onToken(null);
            },
            "error-callback": () => {
              if (!cancelled) {
                callbacks.current.onToken(null);
                callbacks.current.onError?.();
              }
            },
          });
        } catch {
          if (!cancelled) callbacks.current.onError?.();
        }
      })
      .catch(() => {
        if (!cancelled) callbacks.current.onError?.();
      });

    return () => {
      cancelled = true;
      if (widgetId != null && window.turnstile) {
        try {
          window.turnstile.remove(widgetId);
        } catch {
          // Widget already gone; nothing to clean up.
        }
      }
    };
  }, [siteKey, resetKey]);

  return <div ref={containerRef} className="turnstile" />;
}
