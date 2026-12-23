import { useEffect, useState } from "react";
import {
  Button,
  Card,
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
import { AdminOutbox } from "./AdminOutbox";
import { AdminSessions } from "./AdminSessions";
import { AdminMaintenance } from "./AdminMaintenance";
import { AdminAccess } from "./AdminAccess";
import { AdminPeople } from "./AdminPeople";
import { AdminProviders } from "./AdminProviders";
import { AdminDataSources } from "./AdminDataSources";
import { AdminConnectors } from "./AdminConnectors";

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
  const routePath = routeFromLocation(bootstrap.basePath, location.pathname);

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

  return (
    <AdminLayout basePath={bootstrap.basePath} user={user} routePath={routePath} onLogout={handleLogout}>
      {content}
    </AdminLayout>
  );
}
