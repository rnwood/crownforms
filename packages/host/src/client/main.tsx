import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { createFormAuthorityClient } from "@crownforms/core";
import { GovUkPage, ServerFormRenderer } from "@crownforms/renderer";
import "govuk-frontend/dist/govuk/govuk-frontend.min.css";
import "@crownforms/renderer/styles.css";
import "./host-client.css";

interface BootstrapForm {
  id: string;
  title: string;
  description?: string;
  version: string;
}

interface BootstrapConfig {
  basePath: string;
  forms: BootstrapForm[];
  formId?: string;
}

function readBootstrap(): BootstrapConfig {
  const element = document.getElementById("crownforms-bootstrap");
  if (!element?.textContent) return { basePath: "", forms: [] };
  try {
    const parsed = JSON.parse(element.textContent) as Partial<BootstrapConfig>;
    return {
      basePath: typeof parsed.basePath === "string" ? parsed.basePath : "",
      forms: Array.isArray(parsed.forms) ? parsed.forms : [],
      ...(typeof parsed.formId === "string" ? { formId: parsed.formId } : {}),
    };
  } catch {
    return { basePath: "", forms: [] };
  }
}

function HostApp() {
  const bootstrap = useMemo(readBootstrap, []);
  const query = new URLSearchParams(window.location.search);
  const formId = bootstrap.formId ?? query.get("form") ?? undefined;
  const form = bootstrap.forms.find((candidate) => candidate.id === formId);
  const homeHref = `${bootstrap.basePath}/`;
  const [client] = useState(() => createFormAuthorityClient({ baseUrl: bootstrap.basePath }));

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
        {bootstrap.forms.length === 0 ? (
          <p className="govuk-body">No forms are published yet.</p>
        ) : (
          <ul className="govuk-list govuk-list--bullet cf-host-form-list">
            {bootstrap.forms.map((item) => (
              <li key={item.id}>
                <a className="govuk-link" href={`${bootstrap.basePath}/forms/${encodeURIComponent(item.id)}`}>
                  {item.title}
                </a>
                {item.description ? <p className="govuk-body-s govuk-!-margin-bottom-0">{item.description}</p> : null}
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

const container = document.getElementById("root");
if (container) createRoot(container).render(<HostApp />);
