import { useEffect, useId, useRef, useState } from "react";

export interface CaptchaWidgetProps {
  /** turnstile | recaptcha | hcaptcha | mock (or provider alias). */
  provider: string;
  siteKey: string;
  /** Called with the provider token when solved; null when expired/unchecked/errored. */
  onToken: (token: string | null) => void;
  /** Optional custom script URL (proxy/self-hosted/CSP). */
  scriptUrl?: string;
  /** Optional expected action passed to Turnstile. */
  action?: string;
  /** Widget theme for providers that support it. */
  theme?: "light" | "dark" | "auto";
  className?: string;
  /** Label used for the deterministic mock provider checkbox. */
  label?: string;
}

type CaptchaWindow = Window & {
  turnstile?: {
    render: (element: HTMLElement, options: Record<string, unknown>) => string;
    remove?: (widgetId: string) => void;
    reset?: (widgetId?: string) => void;
  };
  grecaptcha?: {
    ready: (callback: () => void) => void;
    render: (element: HTMLElement, options: Record<string, unknown>) => number;
    reset?: (widgetId?: number) => void;
  };
  hcaptcha?: {
    render: (element: HTMLElement, options: Record<string, unknown>) => string;
    remove?: (widgetId: string) => void;
    reset?: (widgetId?: string) => void;
  };
};

function normalizeProvider(provider: string): "turnstile" | "recaptcha" | "hcaptcha" | "mock" {
  const value = String(provider ?? "").trim().toLowerCase();
  if (value === "recaptcha" || value === "recaptcha-v2" || value === "recaptcha-v3" || value === "google-recaptcha") return "recaptcha";
  if (value === "turnstile" || value === "cloudflare-turnstile" || value === "cf-turnstile") return "turnstile";
  if (value === "hcaptcha" || value === "h-captcha") return "hcaptcha";
  return "mock";
}

function defaultScriptUrl(provider: "turnstile" | "recaptcha" | "hcaptcha" | "mock"): string | undefined {
  switch (provider) {
    case "turnstile":
      return "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    case "recaptcha":
      return "https://www.google.com/recaptcha/api.js?render=explicit";
    case "hcaptcha":
      return "https://js.hcaptcha.com/1/api.js?render=explicit";
    default:
      return undefined;
  }
}

function loadScript(src: string, provider: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new Error("Document is unavailable."));
      return;
    }
    const existing = document.querySelector<HTMLScriptElement>(`script[data-cf-captcha-provider="${provider}"]`);
    if (existing) {
      if (existing.dataset.loaded === "true") {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("CAPTCHA script failed to load.")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.defer = true;
    script.dataset.cfCaptchaProvider = provider;
    script.addEventListener(
      "load",
      () => {
        script.dataset.loaded = "true";
        resolve();
      },
      { once: true },
    );
    script.addEventListener("error", () => reject(new Error("CAPTCHA script failed to load.")), { once: true });
    document.head.appendChild(script);
  });
}

/**
 * Renders a CAPTCHA widget for Turnstile, reCAPTCHA, hCaptcha or the
 * deterministic mock provider (checkbox that yields `pass:mock`). Calls
 * `onToken` with the token, or null on expiry/uncheck/error.
 */
export function CaptchaWidget({
  provider,
  siteKey,
  onToken,
  scriptUrl,
  action,
  theme = "light",
  className,
  label = "Verify you are human",
}: CaptchaWidgetProps) {
  const normalized = normalizeProvider(provider);
  const reactId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const tokenCallbackRef = useRef(onToken);
  tokenCallbackRef.current = onToken;
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (normalized === "mock") return;
    if (!siteKey.trim()) {
      setError("CAPTCHA is not configured.");
      return;
    }
    let cancelled = false;
    let widgetId: string | number | undefined;
    setError(null);
    const src = scriptUrl || defaultScriptUrl(normalized);
    if (!src) {
      setError("CAPTCHA provider is not supported.");
      return;
    }
    const element = containerRef.current;
    if (!element) return;
    void loadScript(src, normalized)
      .then(() => {
        if (cancelled) return;
        const captchaWindow = window as CaptchaWindow;
        const common = {
          sitekey: siteKey,
          callback: (token: string) => tokenCallbackRef.current(token || null),
          "expired-callback": () => tokenCallbackRef.current(null),
          "error-callback": () => tokenCallbackRef.current(null),
        };
        if (normalized === "turnstile") {
          if (!captchaWindow.turnstile) throw new Error("Turnstile is not available.");
          element.innerHTML = "";
          widgetId = captchaWindow.turnstile.render(element, {
            ...common,
            theme,
            ...(action ? { action } : {}),
          });
        } else if (normalized === "recaptcha") {
          if (!captchaWindow.grecaptcha) throw new Error("reCAPTCHA is not available.");
          captchaWindow.grecaptcha.ready(() => {
            if (cancelled || !containerRef.current || !captchaWindow.grecaptcha) return;
            containerRef.current.innerHTML = "";
            widgetId = captchaWindow.grecaptcha.render(containerRef.current, {
              ...common,
              theme,
            });
          });
        } else if (normalized === "hcaptcha") {
          if (!captchaWindow.hcaptcha) throw new Error("hCaptcha is not available.");
          element.innerHTML = "";
          widgetId = captchaWindow.hcaptcha.render(element, {
            ...common,
            theme,
            ...(action ? { action } : {}),
          });
        }
      })
      .catch(() => {
        if (cancelled) return;
        tokenCallbackRef.current(null);
        setError("The CAPTCHA could not be loaded. Check your connection and try again.");
      });
    return () => {
      cancelled = true;
      if (widgetId === undefined) return;
      const captchaWindow = window as CaptchaWindow;
      try {
        if (normalized === "turnstile") captchaWindow.turnstile?.remove?.(String(widgetId));
        else if (normalized === "hcaptcha") captchaWindow.hcaptcha?.remove?.(String(widgetId));
      } catch {
        // Ignore cleanup failures.
      }
    };
  }, [action, normalized, retry, scriptUrl, siteKey, theme]);

  if (normalized === "mock") {
    const checkboxId = `cf-captcha-${reactId.replace(/[^A-Za-z0-9_-]/g, "")}`;
    return (
      <div className={`govuk-form-group cf-captcha-widget${className ? ` ${className}` : ""}`}>
        <div className="govuk-checkboxes" data-module="govuk-checkboxes">
          <div className="govuk-checkboxes__item">
            <input
              className="govuk-checkboxes__input"
              id={checkboxId}
              name="cf-captcha-mock"
              type="checkbox"
              onChange={(event) => {
                if (event.currentTarget.checked) tokenCallbackRef.current(`pass:${siteKey || "mock"}`);
                else tokenCallbackRef.current(null);
              }}
            />
            <label className="govuk-label govuk-checkboxes__label" htmlFor={checkboxId}>
              {label}
            </label>
          </div>
        </div>
        <p className="govuk-hint govuk-!-font-size-16">Test CAPTCHA is enabled for this environment.</p>
      </div>
    );
  }

  return (
    <div className={`govuk-form-group cf-captcha-widget${className ? ` ${className}` : ""}`}>
      {error ? (
        <div role="alert">
          <p className="govuk-error-message">{error}</p>
          <button
            type="button"
            className="govuk-button govuk-button--secondary"
            onClick={() => setRetry((value) => value + 1)}
          >
            Reload CAPTCHA
          </button>
        </div>
      ) : null}
      <div ref={containerRef} data-captcha-provider={normalized} data-sitekey={siteKey} />
    </div>
  );
}
