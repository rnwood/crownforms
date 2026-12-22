import { createRoot } from "react-dom/client";
import "govuk-frontend/dist/govuk/govuk-frontend.min.css";
import "@crownforms/renderer/styles.css";
import "./host-client.css";
import { readBootstrap } from "./bootstrap";
import { PublicApp } from "./PublicApp";
import { AdminApp } from "./admin/AdminApp";

const bootstrap = readBootstrap();

function App() {
  const pathname = window.location.pathname;
  const adminPrefix = `${bootstrap.basePath}/admin`;
  const isAdmin = bootstrap.basePath
    ? pathname === adminPrefix || pathname.startsWith(`${adminPrefix}/`)
    : pathname === "/admin" || pathname.startsWith("/admin/");
  return isAdmin ? <AdminApp bootstrap={bootstrap} /> : <PublicApp bootstrap={bootstrap} />;
}

const container = document.getElementById("root");
if (container) createRoot(container).render(<App />);
