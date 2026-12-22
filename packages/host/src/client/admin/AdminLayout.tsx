import { useEffect, useState, type ReactNode } from "react";
import type { AdminUser } from "../../admin-types";
import { Link, adminHref } from "../router";
import { Icon } from "../icons";

interface NavItem {
  path: string;
  label: string;
  icon: string;
  isActive: (routePath: string) => boolean;
}

const NAV_ITEMS: NavItem[] = [
  { path: "/", label: "Overview", icon: "overview", isActive: (route) => route === "/" },
  {
    path: "/designer",
    label: "Form designer",
    icon: "designer",
    isActive: (route) => route.startsWith("/designer"),
  },
  { path: "/forms", label: "Forms & versions", icon: "forms", isActive: (route) => route.startsWith("/forms") },
  {
    path: "/submissions",
    label: "Submissions",
    icon: "submissions",
    isActive: (route) => route.startsWith("/submissions"),
  },
  { path: "/outbox", label: "Outbox", icon: "outbox", isActive: (route) => route.startsWith("/outbox") },
  { path: "/sessions", label: "Sessions", icon: "sessions", isActive: (route) => route.startsWith("/sessions") },
  {
    path: "/maintenance",
    label: "Maintenance",
    icon: "maintenance",
    isActive: (route) => route.startsWith("/maintenance"),
  },
];

export function AdminLayout({
  basePath,
  user,
  routePath,
  onLogout,
  children,
}: {
  basePath: string;
  user: AdminUser;
  routePath: string;
  onLogout: () => Promise<void> | void;
  children: ReactNode;
}) {
  const [navOpen, setNavOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    setNavOpen(false);
  }, [routePath]);

  const initials = user.displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "A";

  const handleLogout = async (): Promise<void> => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div className={`cf-admin-shell${navOpen ? " cf-admin-shell--nav-open" : ""}`}>
      <button
        type="button"
        className="cf-admin-backdrop"
        aria-label="Close navigation"
        tabIndex={navOpen ? 0 : -1}
        onClick={() => setNavOpen(false)}
      />
      <aside className="cf-admin-sidebar" aria-label="Admin sidebar">
        <Link href={adminHref(basePath, "/")} className="cf-admin-brand">
          <span className="cf-admin-brand__mark" aria-hidden="true">
            <Icon name="shield" size={20} />
          </span>
          <span className="cf-admin-brand__text">
            <strong>CrownForms</strong>
            <span>Admin console</span>
          </span>
        </Link>

        <nav className="cf-admin-nav" aria-label="Admin navigation">
          <span className="cf-admin-nav__label">Manage</span>
          {NAV_ITEMS.map((item) => {
            const active = item.isActive(routePath);
            return (
              <Link
                key={item.path}
                href={adminHref(basePath, item.path)}
                className={`cf-admin-nav__link${active ? " cf-admin-nav__link--active" : ""}`}
                aria-current={active ? "page" : undefined}
              >
                <Icon name={item.icon} size={18} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="cf-admin-sidebar__footer">
          <div className="cf-admin-user">
            <span className="cf-admin-user__avatar" aria-hidden="true">
              {initials}
            </span>
            <span className="cf-admin-user__details">
              <strong title={user.displayName}>{user.displayName}</strong>
              <span>{user.roleLabel}</span>
            </span>
          </div>
          <button type="button" className="cf-admin-signout" onClick={() => void handleLogout()} disabled={loggingOut}>
            <Icon name="logout" size={16} />
            {loggingOut ? "Signing out…" : "Sign out"}
          </button>
          <a className="cf-admin-public-link" href={`${basePath}/`} target="_blank" rel="noreferrer">
            View public site
            <Icon name="external" size={13} />
          </a>
        </div>
      </aside>

      <div className="cf-admin-main">
        <header className="cf-admin-topbar">
          <button
            type="button"
            className="cf-admin-menu-toggle"
            aria-label="Toggle navigation"
            aria-expanded={navOpen}
            onClick={() => setNavOpen((value) => !value)}
          >
            <Icon name="menu" size={20} />
            Menu
          </button>
          <div className="cf-admin-topbar__title">Administration</div>
          <div className="cf-admin-topbar__meta">
            <span className="cf-env-pill">Fake login</span>
            <span className="cf-admin-topbar__user">{user.displayName}</span>
          </div>
        </header>
        <main className="cf-admin-content" id="admin-main">
          {children}
        </main>
      </div>
    </div>
  );
}
