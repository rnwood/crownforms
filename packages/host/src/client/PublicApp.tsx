import { useEffect, useMemo, useState } from "react";
import { createFormAuthorityClient } from "@crownforms/core";
import { GovUkPage, ServerFormRenderer } from "@crownforms/renderer";
import type { BootstrapConfig } from "./bootstrap";
import { Link, publicFormHref, useLocation } from "./router";
import { createUploadsAdapter } from "./upload-client";

export function PublicApp({ bootstrap }: { bootstrap: BootstrapConfig }) {
  const location = useLocation();
  const query = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const formId = bootstrap.formId ?? query.get("form") ?? undefined;
  const form = bootstrap.forms.find((candidate) => candidate.id === formId);
  const homeHref = `${bootstrap.basePath}/`;
  const authUser = bootstrap.auth?.user;
  const [client] = useState(() => createFormAuthorityClient({ baseUrl: bootstrap.basePath }));
  const uploads = useMemo(
    () =>
      createUploadsAdapter({
        baseUrl: bootstrap.basePath,
        enabled: bootstrap.uploads?.enabled,
        ...(bootstrap.uploads?.maxBytes !== undefined ? { maxBytes: bootstrap.uploads.maxBytes } : {}),
      }),
    [bootstrap.basePath, bootstrap.uploads?.enabled, bootstrap.uploads?.maxBytes],
  );

  useEffect(() => {
    if (!form) return;
    document.title = `${form.title} - CrownForms`;
  }, [form]);

  if (!formId) {
    return (
      <GovUkPage
        serviceName="CrownForms"
        phase="beta"
        phaseText="This is a new service - your feedback will help us to improve it."
        footerMetaLinks={[]}
      >
        <h1 className="govuk-heading-xl">Available forms</h1>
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

  return (
    <ServerFormRenderer
      key={form.id}
      client={client}
      formId={form.id}
      uploads={uploads}
      backHref={homeHref}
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
