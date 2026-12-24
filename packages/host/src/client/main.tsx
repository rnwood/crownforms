import { createRoot } from "react-dom/client";
import { FluentProvider } from "@fluentui/react-components";
import "govuk-frontend/dist/govuk/govuk-frontend.min.css";
import "@crownforms/renderer/styles.css";
import "@xyflow/react/dist/style.css";
import "./host-client.css";
import "./admin/flow/flow.css";
import { readBootstrap } from "./bootstrap";
import { PublicApp } from "./PublicApp";
import { PublicLoginPage } from "./PublicLoginPage";
import { PublicCaseStatusPage } from "./PublicCaseStatusPage";
import { EmbeddedFormApp } from "./EmbeddedFormApp";
import { AdminApp } from "./admin/AdminApp";
import { adminTheme } from "./admin/adminTheme";

const bootstrap = readBootstrap();

function App() {
  const pathname = window.location.pathname;
  const adminPrefix = `${bootstrap.basePath}/admin`;
  const isAdmin = bootstrap.basePath
    ? pathname === adminPrefix || pathname.startsWith(`${adminPrefix}/`)
    : pathname === "/admin" || pathname.startsWith("/admin/");
  if (isAdmin) {
    return (
      <FluentProvider theme={adminTheme} style={{ minHeight: "100vh" }}>
        <AdminApp bootstrap={bootstrap} />
      </FluentProvider>
    );
  }
  if (bootstrap.page === "login") return <PublicLoginPage bootstrap={bootstrap} />;
  if (bootstrap.page === "case-status") return <PublicCaseStatusPage bootstrap={bootstrap} />;
  if (bootstrap.embed) return <EmbeddedFormApp bootstrap={bootstrap} />;
  return <PublicApp bootstrap={bootstrap} />;
}

const container = document.getElementById("root");
if (container) createRoot(container).render(<App />);

// Register the offline app-shell service worker for public/admin pages. API
// requests, submissions and admin mutations are never cached by the worker.
if (typeof window !== "undefined" && typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  if (window.location.protocol === "http:" || window.location.protocol === "https:") {
    window.addEventListener("load", () => {
      const scope = bootstrap.basePath ? `${bootstrap.basePath}/` : "/";
      navigator.serviceWorker
        .register(`${bootstrap.basePath}/sw.js`, { scope })
        .catch(() => {
          // Offline app-shell caching is progressive enhancement; the form still works online.
        });
    });
  }
}
