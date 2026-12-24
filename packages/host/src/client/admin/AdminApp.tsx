import { useEffect, useState, type FormEvent } from "react";
import {
  Button,
  Card,
  Field,
  Input,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarTitle,
  Spinner,
  Text,
  Title2,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  startAuthentication,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { ArrowClockwiseRegular, SignOutRegular } from "@fluentui/react-icons";
import type { AdminSessionInfo } from "../../admin-types";
import type { BootstrapConfig } from "../bootstrap";
import { adminApi, getErrorMessage } from "../api";
import { adminHref, Link, navigate, stripBasePath, useLocation } from "../router";
import { EmptyState } from "../components";
import { AdminLayout } from "./AdminLayout";
import { AdminLogin } from "./AdminLogin";
import { AdminOverview } from "./AdminOverview";
import { AdminBuildPage } from "./AdminBuildPage";
import { AdminFormDesigner } from "./AdminFormDesigner";
import { AdminFormDetail } from "./AdminFormDetail";
import { AdminSubmissions } from "./AdminSubmissions";
import { AdminSubmissionDetail } from "./AdminSubmissionDetail";
import { AdminCases } from "./AdminCases";
import { AdminAnalytics } from "./AdminAnalytics";
import { AdminEvents } from "./AdminEvents";
import { AdminOutbox } from "./AdminOutbox";
import { AdminSessions } from "./AdminSessions";
import { AdminMaintenance } from "./AdminMaintenance";
import { AdminAccess } from "./AdminAccess";
import { AdminPeople } from "./AdminPeople";
import { AdminProviders } from "./AdminProviders";
import { AdminDataSources } from "./AdminDataSources";
import { AdminConnectors } from "./AdminConnectors";
import { AdminThemes } from "./AdminThemes";
import { AdminMfa } from "./AdminMfa";
import { AdminModal } from "./AdminModal";

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function routeFromLocation(basePath: string, pathname: string): string {
  const relative = stripBasePath(basePath, pathname);
  if (relative === "/admin" || relative === "/admin/") return "/";
  if (relative.startsWith("/admin/")) {
    const rest = relative.slice("/admin".length).replace(/\/+$/, "");
    return rest || "/";
  }
  return "/";
}

function RedirectToBuild({ basePath }: { basePath: string }) {
  useEffect(() => {
    navigate(adminHref(basePath, "/forms"), { replace: true });
  }, [basePath]);
  return null;
}

export function AdminApp({ bootstrap }: { bootstrap: BootstrapConfig }) {
  const location = useLocation();
  const [sessionInfo, setSessionInfo] = useState<AdminSessionInfo | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [mfaPrompt, setMfaPrompt] = useState<{
    open: boolean;
    enrolled?: boolean;
    confirmed?: boolean;
    passkeys?: number;
    message?: string;
  }>({ open: false });
  const [mfaPromptCode, setMfaPromptCode] = useState("");
  const [mfaPromptBusy, setMfaPromptBusy] = useState(false);
  const [mfaPromptError, setMfaPromptError] = useState<string | null>(null);
  const routePath = routeFromLocation(bootstrap.basePath, location.pathname);

  useEffect(() => {
    const handleMfaRequired = (event: Event): void => {
      const detail = (event as CustomEvent<{ details?: { enrolled?: boolean; confirmed?: boolean; passkeys?: number }; message?: string }>).detail;
      setMfaPrompt({
        open: true,
        ...(typeof detail?.details?.enrolled === "boolean" ? { enrolled: detail.details.enrolled } : {}),
        ...(typeof detail?.details?.confirmed === "boolean" ? { confirmed: detail.details.confirmed } : {}),
        ...(typeof detail?.details?.passkeys === "number" ? { passkeys: detail.details.passkeys } : {}),
        ...(detail?.message ? { message: detail.message } : {}),
      });
      setMfaPromptCode("");
      setMfaPromptError(null);
    };
    window.addEventListener("crownforms:mfa-required", handleMfaRequired);
    return () => window.removeEventListener("crownforms:mfa-required", handleMfaRequired);
  }, []);

  useEffect(() => {
    let cancelled = false;
    adminApi<AdminSessionInfo>(bootstrap.basePath, "/session")
      .then((info) => {
        if (!cancelled) {
          setSessionInfo(info);
          setAuthError(null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) setAuthError(getErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setLoadingAuth(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bootstrap.basePath]);

  useEffect(() => {
    if (!loadingAuth && sessionInfo?.authenticated && routePath === "/login") {
      navigate(adminHref(bootstrap.basePath, "/"), { replace: true });
    }
  }, [bootstrap.basePath, loadingAuth, routePath, sessionInfo?.authenticated]);

  if (loadingAuth) {
    return (
      <div className="cf-admin-boot" role="status" aria-live="polite">
        <Spinner label="Loading admin console…" />
      </div>
    );
  }

  if (authError) {
    return (
      <div className="cf-admin-boot">
        <MessageBar intent="error" layout="multiline">
          <MessageBarBody>
            <MessageBarTitle>Could not check the admin session.</MessageBarTitle>
            {authError}
          </MessageBarBody>
          <MessageBarActions
            containerAction={
              <Button appearance="secondary" size="small" icon={<ArrowClockwiseRegular />} onClick={() => window.location.reload()}>
                Reload
              </Button>
            }
          />
        </MessageBar>
      </div>
    );
  }

  if (!sessionInfo) return null;

  if (!sessionInfo.authenticated || !sessionInfo.user) {
    const returnPath = routePath === "/login" ? "/" : `${routePath}${location.search}`;
    return (
      <AdminLogin
        basePath={bootstrap.basePath}
        sessionInfo={sessionInfo}
        onAuthenticated={(info) => {
          setSessionInfo(info);
          navigate(adminHref(bootstrap.basePath, returnPath), { replace: true });
        }}
      />
    );
  }

  if (routePath === "/login") return null;

  const user = sessionInfo.user;
  const search = new URLSearchParams(location.search);

  const canAccessAdmin =
    user.globalAdmin ||
    (user.permissions ?? []).some((permission) => permission === "*" || permission === "admin.access");
  if (!canAccessAdmin) {
    return (
      <div className="cf-admin-boot">
        <Card style={{ maxWidth: 460, padding: 24, margin: 16 }}>
          <Title2>No admin access</Title2>
          <Text>
            You are signed in as {user.displayName}, but your account does not have the admin.access permission. Ask a
            Global Admin to grant admin.access to you, a team you belong to, or All Authenticated Users.
          </Text>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <Button
              appearance="secondary"
              icon={<SignOutRegular />}
              onClick={() => {
                void adminApi(bootstrap.basePath, "/logout", { method: "POST" }).finally(() => {
                  setSessionInfo({ ...sessionInfo, authenticated: false, user: undefined });
                });
              }}
            >
              Sign out
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const handleLogout = async (): Promise<void> => {
    try {
      await adminApi(bootstrap.basePath, "/logout", { method: "POST" });
    } catch {
      // Clear the local state even if the session was already gone.
    }
    setSessionInfo((current) => (current ? { ...current, authenticated: false, user: undefined } : current));
    navigate(adminHref(bootstrap.basePath, "/login"), { replace: true });
  };

  let content;
  let formDetailMatch: RegExpExecArray | null = null;
  let submissionDetailMatch: RegExpExecArray | null = null;
  if (routePath === "/") {
    content = <AdminOverview basePath={bootstrap.basePath} />;
  } else if (routePath === "/forms" || routePath === "/containers" || routePath === "/examples" || routePath === "/examples/preview" || routePath === "/examples/designer" || routePath === "/examples/flow") {
    content = <AdminBuildPage basePath={bootstrap.basePath} openImportOnMount={routePath === "/examples"} />;
  } else if (routePath === "/designer") {
    const designerTarget = search.get("form") || search.get("new") === "1" || search.get("import") === "1";
    content = designerTarget ? (
      <AdminFormDesigner basePath={bootstrap.basePath} searchParams={search} />
    ) : (
      <AdminBuildPage basePath={bootstrap.basePath} />
    );
  } else if (routePath === "/forms/publish") {
    content = <RedirectToBuild basePath={bootstrap.basePath} />;
  } else if ((formDetailMatch = /^\/forms\/([^/]+)$/.exec(routePath))) {
    content = (
      <AdminFormDetail
        key={decodeSegment(formDetailMatch[1]!)}
        basePath={bootstrap.basePath}
        formId={decodeSegment(formDetailMatch[1]!)}
        searchParams={search}
      />
    );
  } else if (routePath === "/submissions") {
    content = <AdminSubmissions basePath={bootstrap.basePath} />;
  } else if (routePath === "/analytics") {
    content = <AdminAnalytics basePath={bootstrap.basePath} />;
  } else if (routePath === "/cases") {
    content = <AdminCases basePath={bootstrap.basePath} />;
  } else if (routePath === "/webhooks" || routePath === "/events") {
    content = <AdminEvents basePath={bootstrap.basePath} />;
  } else if ((submissionDetailMatch = /^\/submissions\/([^/]+)$/.exec(routePath))) {
    content = (
      <AdminSubmissionDetail
        key={decodeSegment(submissionDetailMatch[1]!)}
        basePath={bootstrap.basePath}
        sessionId={decodeSegment(submissionDetailMatch[1]!)}
      />
    );
  } else if (routePath === "/data-sources" || routePath === "/lookups") {
    content = <AdminDataSources basePath={bootstrap.basePath} />;
  } else if (routePath === "/connectors") {
    content = <AdminConnectors basePath={bootstrap.basePath} />;
  } else if (routePath === "/themes") {
    content = <AdminThemes basePath={bootstrap.basePath} />;
  } else if (routePath === "/security" || routePath === "/mfa" || routePath === "/mfa-settings") {
    content = <AdminMfa basePath={bootstrap.basePath} />;
  } else if (routePath === "/outbox") {
    content = <AdminOutbox basePath={bootstrap.basePath} />;
  } else if (routePath === "/sessions") {
    content = <AdminSessions basePath={bootstrap.basePath} />;
  } else if (routePath === "/access" || routePath === "/roles") {
    content = <AdminAccess basePath={bootstrap.basePath} />;
  } else if (routePath === "/people") {
    content = <AdminPeople basePath={bootstrap.basePath} />;
  } else if (routePath === "/providers") {
    content = <AdminProviders basePath={bootstrap.basePath} />;
  } else if (routePath === "/maintenance") {
    content = <AdminMaintenance basePath={bootstrap.basePath} />;
  } else {
    content = (
      <EmptyState
        title="Page not found"
        action={
          <Link className="cf-btn cf-btn--primary" href={adminHref(bootstrap.basePath, "/")}>
            Back to overview
          </Link>
        }
      >
        <p>The admin page you requested does not exist.</p>
      </EmptyState>
    );
  }

  const submitMfaPrompt = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (mfaPromptBusy) return;
    const code = mfaPromptCode.trim();
    if (!code) {
      setMfaPromptError("Enter an authentication or recovery code.");
      return;
    }
    setMfaPromptBusy(true);
    setMfaPromptError(null);
    try {
      await adminApi(bootstrap.basePath, "/mfa/verify", { method: "POST", json: { code } });
      setMfaPrompt({ open: false });
      setMfaPromptCode("");
    } catch (reason: unknown) {
      setMfaPromptError(getErrorMessage(reason));
    } finally {
      setMfaPromptBusy(false);
    }
  };
  const verifyMfaPromptWithPasskey = async (): Promise<void> => {
    if (mfaPromptBusy) return;
    setMfaPromptBusy(true);
    setMfaPromptError(null);
    try {
      const { options } = await adminApi<{ options: PublicKeyCredentialRequestOptionsJSON }>(
        bootstrap.basePath,
        "/mfa/passkeys/verify/options",
        { method: "POST", json: {} },
      );
      let response;
      try {
        response = await startAuthentication({ optionsJSON: options });
      } catch (reason: unknown) {
        throw new Error(
          reason instanceof Error && reason.name === "NotAllowedError"
            ? "Passkey verification was cancelled or timed out."
            : getErrorMessage(reason),
        );
      }
      await adminApi(bootstrap.basePath, "/mfa/passkeys/verify", { method: "POST", json: { response } });
      setMfaPrompt({ open: false });
      setMfaPromptCode("");
    } catch (reason: unknown) {
      setMfaPromptError(getErrorMessage(reason));
    } finally {
      setMfaPromptBusy(false);
    }
  };
  const mfaNeedsSetup = mfaPrompt.confirmed === false || mfaPrompt.enrolled === false;

  return (
    <>
      <AdminLayout basePath={bootstrap.basePath} user={user} routePath={routePath} onLogout={handleLogout}>
        {content}
      </AdminLayout>
      <AdminModal
        open={mfaPrompt.open}
        title={mfaNeedsSetup ? "Set up multi-factor authentication" : "Verify with multi-factor authentication"}
        subtitle={mfaPrompt.message ?? "Your host requires MFA step-up before this action can continue."}
        onClose={() => {
          if (!mfaPromptBusy) setMfaPrompt({ open: false });
        }}
        footer={
          mfaNeedsSetup ? (
            <>
              <Button
                appearance="secondary"
                onClick={() => setMfaPrompt({ open: false })}
                disabled={mfaPromptBusy}
              >
                Cancel
              </Button>
              <Button
                appearance="primary"
                onClick={() => {
                  setMfaPrompt({ open: false });
                  navigate(adminHref(bootstrap.basePath, "/security"));
                }}
              >
                Open MFA settings
              </Button>
            </>
          ) : (
            <>
              <Button
                appearance="secondary"
                onClick={() => setMfaPrompt({ open: false })}
                disabled={mfaPromptBusy}
              >
                Cancel
              </Button>
              {(mfaPrompt.passkeys ?? 0) > 0 ? (
                <Button
                  appearance="secondary"
                  onClick={() => void verifyMfaPromptWithPasskey()}
                  disabled={mfaPromptBusy}
                >
                  {mfaPromptBusy ? "Waiting." : "Use passkey"}
                </Button>
              ) : null}
              <Button
                appearance="primary"
                type="submit"
                form="cf-mfa-stepup-form"
                disabled={mfaPromptBusy || mfaPromptCode.trim() === ""}
              >
                {mfaPromptBusy ? "Verifying." : "Verify"}
              </Button>
            </>
          )
        }
      >
        {mfaNeedsSetup ? (
          <div>
            <Text>
              Multi-factor authentication is required for this account before you can continue. Set up an authenticator
              app and recovery codes in MFA &amp; security, then retry your action.
            </Text>
          </div>
        ) : (
          <form id="cf-mfa-stepup-form" onSubmit={(event) => void submitMfaPrompt(event)} noValidate>
            <Field
              label="Authentication or recovery code"
              validationMessage={mfaPromptError ?? undefined}
              validationState={mfaPromptError ? "error" : "none"}
            >
              <Input
                autoFocus
                value={mfaPromptCode}
                onChange={(_event, input) => setMfaPromptCode(input.value)}
                autoComplete="one-time-code"
                placeholder="123456 or XXXX-XXXXX"
                aria-label="Authentication or recovery code"
              />
            </Field>
          </form>
        )}
      </AdminModal>
    </>
  );
}
