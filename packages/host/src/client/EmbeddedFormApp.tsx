import { useEffect, useMemo, useRef, useState } from "react";
import { createFormAuthorityClient } from "@crownforms/core";
import { CaptchaWidget, ServerFormRenderer } from "@crownforms/renderer";
import type { BootstrapConfig } from "./bootstrap";
import { CaptchaGate } from "./CaptchaGate";
import { createUploadsAdapter } from "./upload-client";
import { createPaymentsAdapter } from "./payments-client";

const RESIZE_MESSAGE = "crownforms:embed:resize";

function isEmbedded(): boolean {
  try {
    return window.parent !== window;
  } catch {
    return true;
  }
}

/**
 * Minimal, chrome-free form page served at /embed/forms/<id>. It talks to the
 * host's /embed/api endpoints so anonymous sessions work in third-party
 * iframes, and reports its height to the embedding page for auto-resizing.
 */
export function EmbeddedFormApp({ bootstrap }: { bootstrap: BootstrapConfig }) {
  const formId = bootstrap.formId;
  const form = bootstrap.forms.find((candidate) => candidate.id === formId);
  const [initialSessionId] = useState<string | undefined>(() => {
    if (!formId || typeof window === "undefined") return undefined;
    try {
      return window.localStorage.getItem(`crownforms:embed:draft:${formId}`) ?? undefined;
    } catch {
      return undefined;
    }
  });
  const captchaTokenRef = useRef<string | null>(null);
  const captchaConsumedRef = useRef(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const sessionCaptchaRequired = Boolean(
    bootstrap.captcha && bootstrap.captcha.required && bootstrap.captcha.protect.includes("session"),
  );
  const submitCaptchaRequired = Boolean(
    bootstrap.captcha && bootstrap.captcha.required && bootstrap.captcha.protect.includes("submit"),
  );
  const client = useMemo(
    () =>
      createFormAuthorityClient({
        baseUrl: `${bootstrap.basePath}/embed/api`,
        ...(bootstrap.captcha
          ? {
              headers: () =>
                captchaTokenRef.current
                  ? { [bootstrap.captcha!.tokenHeader]: captchaTokenRef.current }
                  : {},
            }
          : {}),
      }),
    [bootstrap.basePath, bootstrap.captcha],
  );
  const uploads = useMemo(
    () =>
      createUploadsAdapter({
        baseUrl: `${bootstrap.basePath}/embed/api`,
        enabled: bootstrap.uploads?.enabled,
        ...(bootstrap.uploads?.maxBytes !== undefined ? { maxBytes: bootstrap.uploads.maxBytes } : {}),
      }),
    [bootstrap.basePath, bootstrap.uploads?.enabled, bootstrap.uploads?.maxBytes],
  );
  const payments = useMemo(
    () =>
      createPaymentsAdapter({
        baseUrl: `${bootstrap.basePath}/embed/api`,
        enabled: bootstrap.payments?.enabled,
      }),
    [bootstrap.basePath, bootstrap.payments?.enabled],
  );
  const shellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bootstrap.theme) {
      document.documentElement.lang = bootstrap.theme.text.lang || "en";
      document.documentElement.dir = bootstrap.theme.text.direction || "ltr";
    }
    if (bootstrap.requireLogin) {
      document.title = "Sign in required - CrownForms";
      return;
    }
    if (form) document.title = bootstrap.theme?.documentTitle || `${form.title} - CrownForms`;
  }, [bootstrap.requireLogin, bootstrap.theme, form]);

  useEffect(() => {
    const post = (): void => {
      if (!isEmbedded()) return;
      const shell = shellRef.current;
      if (!shell) return;
      const height = Math.ceil(
        Math.max(
          shell.getBoundingClientRect().height,
          document.body.scrollHeight,
          document.documentElement.scrollHeight,
        ),
      );
      window.parent.postMessage({ type: RESIZE_MESSAGE, height }, "*");
    };
    post();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(post);
      if (shellRef.current) observer.observe(shellRef.current);
      observer.observe(document.body);
    }
    window.addEventListener("resize", post);
    window.addEventListener("load", post);
    const timers = [window.setTimeout(post, 100), window.setTimeout(post, 500)];
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", post);
      window.removeEventListener("load", post);
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, []);

  const loginHref = `${bootstrap.basePath}/login?returnTo=${encodeURIComponent(
    `${bootstrap.basePath}/embed/forms/${encodeURIComponent(formId ?? "")}`,
  )}`;

  return (
    <div
      className={`cf-embed-shell${bootstrap.theme ? " cf-theme" : ""}`}
      ref={shellRef}
      {...(bootstrap.theme
        ? {
            "data-theme-id": bootstrap.theme.id,
            "data-cf-header-style": bootstrap.theme.tokens.appearance.headerStyle,
            lang: bootstrap.theme.text.lang,
            dir: bootstrap.theme.text.direction,
          }
        : {})}
    >
      {bootstrap.theme ? <style>{bootstrap.theme.css}</style> : null}
      {bootstrap.requireLogin ? (
        <main className="govuk-main-wrapper">
          <h1 className="govuk-heading-l">{form?.title ?? "Sign in to continue"}</h1>
          <p className="govuk-body">This form requires you to sign in with an identity provider before you can complete it.</p>
          <p className="govuk-body">
            <a className="govuk-button" href={loginHref} target="_blank" rel="noreferrer">
              Sign in
            </a>
          </p>
          <p className="govuk-body-s">
            Sign-in opens in a new tab. After signing in, reload this embedded form.
          </p>
        </main>
      ) : form && formId && sessionCaptchaRequired && bootstrap.captcha && !captchaToken ? (
        <main className="govuk-main-wrapper">
          <CaptchaGate
            captcha={bootstrap.captcha}
            title={form.title}
            onVerified={(token) => {
              captchaTokenRef.current = token;
              setCaptchaToken(token);
            }}
          />
        </main>
      ) : form && formId ? (
        <ServerFormRenderer
          key={form.id}
          client={client}
          formId={form.id}
          {...(initialSessionId ? { sessionId: initialSessionId } : {})}
          uploads={uploads}
          payments={payments}
          theme={bootstrap.theme}
          chrome={false}
          afterForm={
            submitCaptchaRequired && bootstrap.captcha ? (
              <div className="govuk-form-group cf-captcha-submit">
                <p className="govuk-body-s">Complete the security check before submitting your answers.</p>
                <CaptchaWidget
                  provider={bootstrap.captcha.provider}
                  siteKey={bootstrap.captcha.siteKey}
                  scriptUrl={bootstrap.captcha.scriptUrl}
                  action={bootstrap.captcha.expectedAction}
                  label="Verify you are human before submitting"
                  onToken={(token) => {
                    captchaTokenRef.current = token;
                  }}
                />
              </div>
            ) : undefined
          }
          onResponse={(response) => {
            if (submitCaptchaRequired && !captchaConsumedRef.current) {
              captchaConsumedRef.current = true;
              captchaTokenRef.current = null;
            }
            try {
              if (response.view.phase === "success") {
                window.localStorage.removeItem(`crownforms:embed:draft:${formId}`);
              } else {
                window.localStorage.setItem(`crownforms:embed:draft:${formId}`, response.view.sessionId);
              }
            } catch {
              // Storage may be unavailable in third-party or private browsing contexts.
            }
          }}
        />
      ) : (
        <main className="govuk-main-wrapper">
          <div className="govuk-error-summary" role="alert">
            <h1 className="govuk-error-summary__title">Form not found</h1>
            <div className="govuk-error-summary__body">
              <p className="govuk-body">
                The form &ldquo;{formId ?? ""}&rdquo; is not published on this host.
              </p>
            </div>
          </div>
        </main>
      )}
    </div>
  );
}
