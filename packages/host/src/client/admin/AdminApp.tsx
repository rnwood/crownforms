import { useEffect, useState } from "react";
import type { AdminSessionInfo } from "../../admin-types";
import type { BootstrapConfig } from "../bootstrap";
import { adminApi, getErrorMessage } from "../api";
import { adminHref, Link, navigate, stripBasePath, useLocation } from "../router";
import { EmptyState } from "../components";
import { AdminLayout } from "./AdminLayout";
import { AdminLogin } from "./AdminLogin";
import { AdminOverview } from "./AdminOverview";
import { AdminForms } from "./AdminForms";
import { AdminFormDesigner } from "./AdminFormDesigner";
import { AdminPublishForm } from "./AdminPublishForm";
import { AdminFormDetail } from "./AdminFormDetail";
import { AdminSubmissions } from "./AdminSubmissions";
import { AdminSubmissionDetail } from "./AdminSubmissionDetail";
import { AdminOutbox } from "./AdminOutbox";
import { AdminSessions } from "./AdminSessions";
import { AdminMaintenance } from "./AdminMaintenance";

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
        <span className="cf-spinner" aria-hidden="true" />
        <span>Loading admin console…</span>
      </div>
    );
  }

  if (authError) {
    return (
      <div className="cf-admin-boot">
        <div className="cf-notice cf-notice--error" role="alert">
          <div className="cf-notice__content">
            <strong>Could not check the admin session.</strong> {authError}
          </div>
          <button type="button" className="cf-btn cf-btn--secondary cf-btn--small" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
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
  } else if (routePath === "/designer") {
    content = <AdminFormDesigner basePath={bootstrap.basePath} searchParams={search} />;
  } else if (routePath === "/forms") {
    content = <AdminForms basePath={bootstrap.basePath} />;
  } else if (routePath === "/forms/publish") {
    content = <AdminPublishForm basePath={bootstrap.basePath} />;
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
  } else if (routePath === "/outbox") {
    content = <AdminOutbox basePath={bootstrap.basePath} />;
  } else if (routePath === "/sessions") {
    content = <AdminSessions basePath={bootstrap.basePath} />;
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
