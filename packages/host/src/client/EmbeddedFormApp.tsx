import { useEffect, useMemo, useRef } from "react";
import { createFormAuthorityClient } from "@crownforms/core";
import { ServerFormRenderer } from "@crownforms/renderer";
import type { BootstrapConfig } from "./bootstrap";
import { createUploadsAdapter } from "./upload-client";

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
  const client = useMemo(
    () => createFormAuthorityClient({ baseUrl: `${bootstrap.basePath}/embed/api` }),
    [bootstrap.basePath],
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
  const shellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bootstrap.requireLogin) {
      document.title = "Sign in required - CrownForms";
      return;
    }
    if (form) document.title = `${form.title} - CrownForms`;
  }, [bootstrap.requireLogin, form]);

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
    <div className="cf-embed-shell" ref={shellRef}>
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
      ) : form && formId ? (
        <ServerFormRenderer key={form.id} client={client} formId={form.id} uploads={uploads} chrome={false} />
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
