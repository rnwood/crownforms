import { useEffect, useState } from "react";
import { GovUkAlert, GovUkPage } from "@crownforms/renderer";
import type { BootstrapConfig } from "./bootstrap";
import { getErrorMessage } from "./api";
import { signInWithPasskey } from "./passkey-login";

function readReturnTo(basePath: string): string {
  const params = new URLSearchParams(window.location.search);
  const value = params.get("returnTo");
  if (value && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) return value;
  return `${basePath}/`;
}

export function PublicLoginPage({ bootstrap }: { bootstrap: BootstrapConfig }) {
  const [error, setError] = useState<string | null>(() => new URLSearchParams(window.location.search).get("error"));
  const [errorDismissed, setErrorDismissed] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const providers = bootstrap.auth?.providers ?? [];
  const user = bootstrap.auth?.user;
  const returnTo = readReturnTo(bootstrap.basePath);
  const fakeProvider = providers.find((provider) => provider.type === "fake");
  const externalProviders = providers.filter((provider) => provider.type !== "fake");

  useEffect(() => {
    document.title = "Sign in - CrownForms";
  }, []);

  const handlePasskeySignIn = async (): Promise<void> => {
    if (passkeyBusy) return;
    setPasskeyBusy(true);
    setError(null);
    setErrorDismissed(false);
    try {
      await signInWithPasskey(bootstrap.basePath);
      window.location.assign(returnTo);
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
    } finally {
      setPasskeyBusy(false);
    }
  };

  return (
    <GovUkPage
      serviceName="CrownForms"
      phase="beta"
      phaseText="This is a new service - your feedback will help us to improve it."
      footerMetaLinks={[]}
    >
      <div className="govuk-grid-row">
        <div className="govuk-grid-column-two-thirds">
          <h1 className="govuk-heading-xl">Sign in</h1>
          {error && !errorDismissed ? (
            <GovUkAlert
              id="cf-login-error"
              title="There was a problem signing in"
              onDismiss={() => setErrorDismissed(true)}
            >
              <p className="govuk-body">{error}</p>
            </GovUkAlert>
          ) : null}

          {user ? (
            <>
              <p className="govuk-body">
                You are signed in as <strong>{user.displayName}</strong>
                {user.email ? <> ({user.email})</> : null}.
              </p>
              <div className="govuk-button-group">
                <a className="govuk-button" href={returnTo}>
                  Continue
                </a>
                <a
                  className="govuk-button govuk-button--secondary"
                  href={`${bootstrap.basePath}/auth/logout?returnTo=${encodeURIComponent(`${bootstrap.basePath}/`)}`}
                >
                  Sign out
                </a>
              </div>
            </>
          ) : (
            <>
              <p className="govuk-body">
                Some forms are open to everyone; others require you to sign in with a configured identity provider.
              </p>
              {bootstrap.auth?.passkeyLogin ? (
                <div className="govuk-form-group">
                  <button
                    type="button"
                    className="govuk-button govuk-button--secondary"
                    disabled={passkeyBusy}
                    onClick={() => void handlePasskeySignIn()}
                  >
                    {passkeyBusy ? "Waiting for passkey…" : "Sign in with a passkey"}
                  </button>
                  <p className="govuk-hint govuk-!-margin-bottom-0">
                    Use a passkey registered to your account on this device or a security key.
                  </p>
                </div>
              ) : null}
              {providers.length === 0 ? (
                <div className="govuk-warning-text">
                  <span className="govuk-warning-text__icon" aria-hidden="true">
                    !
                  </span>
                  <strong className="govuk-warning-text__text">
                    <span className="govuk-visually-hidden">Warning</span>
                    No identity providers are enabled on this host yet.
                  </strong>
                </div>
              ) : null}
              {externalProviders.length > 0 ? (
                <ul className="govuk-list cf-public-provider-list">
                  {externalProviders.map((provider) => (
                    <li key={provider.id}>
                      <a
                        className="govuk-button"
                        href={`${bootstrap.basePath}/auth/login/${encodeURIComponent(provider.id)}?returnTo=${encodeURIComponent(returnTo)}`}
                      >
                        Continue with {provider.label}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}
              {fakeProvider ? (
                <div className="govuk-inset-text">
                  <h2 className="govuk-heading-m">Fake development login</h2>
                  <p className="govuk-body">
                    No password is required. This provider is a development placeholder; configure real identity providers before
                    production.
                  </p>
                  <form method="post" action={`${bootstrap.basePath}/auth/fake`} className="govuk-form-group">
                    <input type="hidden" name="returnTo" value={returnTo} />
                    <label className="govuk-label" htmlFor="fake-display-name">
                      Display name
                    </label>
                    <input
                      className="govuk-input govuk-!-width-two-thirds"
                      id="fake-display-name"
                      name="displayName"
                      type="text"
                      autoComplete="name"
                      required
                    />
                    <button type="submit" className="govuk-button govuk-button--secondary govuk-!-margin-top-4">
                      Continue with fake development login
                    </button>
                  </form>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </GovUkPage>
  );
}
