import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CaptchaWidget, GovUkPage, ServerFormRenderer } from "@crownforms/renderer";
import type { BootstrapConfig } from "./bootstrap";
import { CaptchaGate } from "./CaptchaGate";
import { Link, publicFormHref, useLocation } from "./router";
import { createPaymentsAdapter } from "./payments-client";
import { createOfflineBlobStore } from "./offline-storage";
import { createOfflineCapableClient, createOfflineUploadsAdapter } from "./offline-client";
import { OfflineStatusBanner } from "./OfflineStatusBanner";

export function PublicApp({ bootstrap }: { bootstrap: BootstrapConfig }) {
  const location = useLocation();
  const query = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const formId = bootstrap.formId ?? query.get("form") ?? undefined;
  const form = bootstrap.forms.find((candidate) => candidate.id === formId);
  const homeHref = `${bootstrap.basePath}/`;
  const authUser = bootstrap.auth?.user;
  const captchaTokenRef = useRef<string | null>(null);
  const captchaConsumedForSessionRef = useRef(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [offlineResources] = useState(() => {
    const blobStore = createOfflineBlobStore();
    const uploadsHandle = createOfflineUploadsAdapter({
      baseUrl: bootstrap.basePath,
      enabled: bootstrap.uploads?.enabled,
      ...(bootstrap.uploads?.maxBytes !== undefined ? { maxBytes: bootstrap.uploads.maxBytes } : {}),
      blobStore,
    });
    return { blobStore, uploadsHandle };
  });
  const [client] = useState(() =>
    createOfflineCapableClient({
      baseUrl: bootstrap.basePath,
      ...(bootstrap.captcha
        ? {
            headers: () =>
              captchaTokenRef.current
                ? { [bootstrap.captcha!.tokenHeader]: captchaTokenRef.current }
                : {},
          }
        : {}),
      blobStore: offlineResources.blobStore,
      uploadStoredAttachment: offlineResources.uploadsHandle.uploadStoredAttachment,
      uploadsBaseUrl: bootstrap.basePath,
      uploadsEnabled: bootstrap.uploads?.enabled ?? false,
      ...(bootstrap.uploads?.maxBytes !== undefined ? { uploadsMaxBytes: bootstrap.uploads.maxBytes } : {}),
    }),
  );
  useEffect(() => () => client.dispose(), [client]);
  const [initialSessionId] = useState<string | undefined>(() => {
    const fromQuery = query.get("session")?.trim();
    if (fromQuery) return fromQuery;
    if (!formId || typeof window === "undefined") return undefined;
    try {
      return window.localStorage.getItem(`crownforms:draft:${formId}`) ?? undefined;
    } catch {
      return undefined;
    }
  });
  const [currentSessionId, setCurrentSessionId] = useState<string | undefined>(initialSessionId);
  const [submitted, setSubmitted] = useState(false);
  const [resumeEmail, setResumeEmail] = useState("");
  const [resumeBusy, setResumeBusy] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resumeLink, setResumeLink] = useState<string | null>(null);
  const [resumeExpiresAt, setResumeExpiresAt] = useState<string | null>(null);
  const uploads = offlineResources.uploadsHandle.adapter;
  const payments = useMemo(
    () => createPaymentsAdapter({ baseUrl: bootstrap.basePath, enabled: bootstrap.payments?.enabled }),
    [bootstrap.basePath, bootstrap.payments?.enabled],
  );

  useEffect(() => {
    if (!form) return;
    document.title = bootstrap.theme?.documentTitle || `${form.title} - CrownForms`;
    if (bootstrap.theme) {
      document.documentElement.lang = bootstrap.theme.text.lang || "en";
      document.documentElement.dir = bootstrap.theme.text.direction || "ltr";
    }
  }, [bootstrap.theme, form]);

  if (!formId) {
    return (
      <GovUkPage
        serviceName="CrownForms"
        phase="beta"
        phaseText="This is a new service - your feedback will help us to improve it."
        footerMetaLinks={[]}
      >
        <h1 className="govuk-heading-xl">Available forms</h1>
        <p className="govuk-body">
          <Link className="govuk-link" href={`${bootstrap.basePath}/case-status`}>
            Track an existing case
          </Link>
        </p>
        <p className="govuk-body-s cf-public-auth-bar">
          {authUser ? (
            <>
              Signed in as <strong>{authUser.displayName}</strong>
              {authUser.email ? <> ({authUser.email})</> : null}.{" "}
              <a
                className="govuk-link"
                href={`${bootstrap.basePath}/auth/logout?returnTo=${encodeURIComponent(homeHref)}`}
              >
                Sign out
              </a>
            </>
          ) : (
            <>
              <a className="govuk-link" href={`${bootstrap.basePath}/login?returnTo=${encodeURIComponent(homeHref)}`}>
                Sign in
              </a>{" "}
              to access forms that are restricted to signed-in users.
            </>
          )}
        </p>
        {bootstrap.forms.length === 0 ? (
          <p className="govuk-body">No forms are published yet.</p>
        ) : (
          <ul className="govuk-list govuk-list--bullet cf-host-form-list">
            {bootstrap.forms.map((item) => (
              <li key={item.id}>
                <Link className="govuk-link" href={publicFormHref(bootstrap.basePath, item.id)}>
                  {item.title}
                </Link>
                {item.description ? <p className="govuk-body-s govuk-!-margin-bottom-0">{item.description}</p> : null}
                <p className="govuk-body-s govuk-!-margin-bottom-0 cf-muted">
                  {item.anonymousCompletable ? "Open to everyone" : "Sign in required"}
                </p>
              </li>
            ))}
          </ul>
        )}
      </GovUkPage>
    );
  }

  if (!form) {
    return (
      <GovUkPage
        serviceName="CrownForms"
        phase="beta"
        phaseText="This is a new service - your feedback will help us to improve it."
        footerMetaLinks={[]}
      >
        <h1 className="govuk-heading-xl">Form not found</h1>
        <p className="govuk-body">The form &ldquo;{formId}&rdquo; is not published on this host.</p>
        <p className="govuk-body">
          <a className="govuk-link" href={homeHref}>
            Return to the list of forms
          </a>
        </p>
      </GovUkPage>
    );
  }

  const sessionCaptchaRequired = Boolean(
    bootstrap.captcha && bootstrap.captcha.required && bootstrap.captcha.protect.includes("session"),
  );
  const submitCaptchaRequired = Boolean(
    bootstrap.captcha && bootstrap.captcha.required && bootstrap.captcha.protect.includes("submit"),
  );

  if (sessionCaptchaRequired && bootstrap.captcha && !captchaToken) {
    return (
      <GovUkPage
        serviceName={form.title}
        phase="beta"
        phaseText="This is a new service - your feedback will help us to improve it."
        theme={bootstrap.theme}
      >
        <CaptchaGate
          captcha={bootstrap.captcha}
          title={form.title}
          onVerified={(token) => {
            captchaTokenRef.current = token;
            setCaptchaToken(token);
          }}
        />
      </GovUkPage>
    );
  }

  const requestResumeLink = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!form || !currentSessionId || resumeBusy) return;
    setResumeBusy(true);
    setResumeError(null);
    setResumeLink(null);
    try {
      const response = await fetch(`${bootstrap.basePath}/resume/request`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ formId: form.id, sessionId: currentSessionId, email: resumeEmail }),
      });
      const body = (await response.json()) as {
        resumeUrl?: string;
        expiresAt?: string;
        error?: { message?: string };
      };
      if (!response.ok) throw new Error(body.error?.message || "Could not create a resume link.");
      setResumeLink(body.resumeUrl ?? null);
      setResumeExpiresAt(body.expiresAt ?? null);
    } catch (reason: unknown) {
      setResumeError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setResumeBusy(false);
    }
  };

  const resumePanel = !bootstrap.embed && !submitted ? (
    <details className="govuk-details cf-resume-details" data-module="govuk-details">
      <summary className="govuk-details__summary">
        <span className="govuk-details__summary-text">Save and come back later</span>
      </summary>
      <div className="govuk-details__text">
        <p className="govuk-body">
          Your answers are saved as you go. Enter an email address to get a single-use link that brings you back to
          this draft.
        </p>
        {resumeLink ? (
          <div className="govuk-inset-text" role="status">
            <p className="govuk-body govuk-!-font-weight-bold">Your resume link is ready</p>
            <p className="govuk-body">
              <a className="govuk-link govuk-link--no-visited-state" href={resumeLink}>
                {resumeLink}
              </a>
            </p>
            <p className="govuk-body-s">
              This link can be used once{resumeExpiresAt ? ` and expires at ${new Date(resumeExpiresAt).toLocaleString()}` : ""}.
            </p>
          </div>
        ) : null}
        {resumeError ? (
          <p className="govuk-error-message" role="alert">
            {resumeError}
          </p>
        ) : null}
        {currentSessionId ? (
          <form onSubmit={(event) => void requestResumeLink(event)} noValidate>
            <div className="govuk-form-group">
              <label className="govuk-label" htmlFor="cf-resume-email">
                Email for your resume link
              </label>
              <input
                className="govuk-input govuk-input--width-20"
                id="cf-resume-email"
                name="resumeEmail"
                type="email"
                autoComplete="email"
                value={resumeEmail}
                onChange={(event) => setResumeEmail(event.target.value)}
                required
              />
            </div>
            <button className="govuk-button govuk-button--secondary" type="submit" disabled={resumeBusy}>
              {resumeBusy ? "Creating link." : "Create resume link"}
            </button>
          </form>
        ) : (
          <p className="govuk-body-s">Your draft will be available once you start the form.</p>
        )}
      </div>
    </details>
  ) : undefined;

  const submitCaptchaPanel =
    submitCaptchaRequired && bootstrap.captcha && !submitted ? (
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
    ) : null;
  const afterForm = resumePanel || submitCaptchaPanel ? (
    <>
      <OfflineStatusBanner client={client} />
      {resumePanel}
      {submitCaptchaPanel}
    </>
  ) : (
    <OfflineStatusBanner client={client} />
  );

  return (
    <ServerFormRenderer
      key={form.id}
      client={client}
      formId={form.id}
      {...(initialSessionId ? { sessionId: initialSessionId } : {})}
      uploads={uploads}
      payments={payments}
      theme={bootstrap.theme}
      afterForm={afterForm}
      backHref={homeHref}
      onResponse={(response) => {
        const sessionId = response.view.sessionId;
        setCurrentSessionId(sessionId);
        if (submitCaptchaRequired && !captchaConsumedForSessionRef.current) {
          // The session-creation token is single-use; require a fresh token before submit.
          captchaConsumedForSessionRef.current = true;
          captchaTokenRef.current = null;
        }
        if (response.view.phase === "success") {
          setSubmitted(true);
          try {
            window.localStorage.removeItem(`crownforms:draft:${form.id}`);
          } catch {
            // Storage may be unavailable in private browsing.
          }
        } else {
          try {
            window.localStorage.setItem(`crownforms:draft:${form.id}`, sessionId);
          } catch {
            // Ignore storage failures.
          }
        }
      }}
      onBackToStart={() => {
        window.location.href = homeHref;
      }}
      page={{
        serviceName: form.title,
        phase: "beta",
        phaseText: "This is a new service - your feedback will help us to improve it.",
      }}
    />
  );
}
