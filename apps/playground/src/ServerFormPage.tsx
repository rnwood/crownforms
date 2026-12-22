import { useMemo } from "react";
import { createFormAuthorityClient } from "@crownforms/core";
import { ServerFormRenderer } from "@crownforms/renderer";

interface ServerFormPageProps {
  onExit: () => void;
}

/**
 * Playground demo for the authoritative backend (`scripts/run-authority-demo.mjs`).
 * The browser only renders server view state and sends commands through the
 * `/server-api` Vite proxy; no conditions or calculations are trusted locally.
 */
export function ServerFormPage({ onExit }: ServerFormPageProps) {
  const client = useMemo(
    () =>
      createFormAuthorityClient({
        baseUrl: "/server-api",
        // Local demo authentication: the demo backend maps this header to a principal.
        headers: () => ({ "x-user": "demo-user" }),
      }),
    [],
  );

  return (
    <ServerFormRenderer
      client={client}
      formId="server-demo"
      backHref="/"
      onBackToStart={onExit}
      onSubmitted={(response) => {
        console.info("Authoritative submission confirmed", response.view.confirmation);
      }}
      page={{
        serviceName: "CrownForms authoritative demo",
        beforeContent: (
          <div className="govuk-width-container">
            <a
              href="/"
              className="govuk-back-link"
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                onExit();
              }}
            >
              Back to playground
            </a>
          </div>
        ),
      }}
    />
  );
}
