import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import {
  Avatar,
  Badge,
  Button,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  NavDivider,
  NavDrawer,
  NavItem,
  NavSectionHeader,
  Text,
  Toolbar,
  ToolbarButton,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  ChevronDownRegular,
  NavigationRegular,
  OpenRegular,
  PanelLeftContractRegular,
  PanelLeftExpandRegular,
  SignOutRegular,
} from "@fluentui/react-icons";
import type { AdminUser } from "../../admin-types";
import { adminHref, navigate } from "../router";
import { Icon } from "../icons";

interface NavItemDef {
  path: string;
  label: string;
  icon: string;
  description?: string;
  isActive: (routePath: string) => boolean;
}

interface NavGroupDef {
  id: string;
  label: string;
  items: NavItemDef[];
}

const NAV_GROUPS: NavGroupDef[] = [
  {
    id: "home",
    label: "",
    items: [{ path: "/", label: "Overview", icon: "overview", isActive: (route) => route === "/" }],
  },
  {
    id: "build",
    label: "Build",
    items: [
      {
        path: "/forms",
        label: "Services & flows",
        icon: "flows",
        isActive: (route) =>
          route.startsWith("/forms") ||
          route.startsWith("/designer") ||
          route.startsWith("/containers") ||
          route.startsWith("/examples"),
      },
      {
        path: "/data-sources",
        label: "Data sources",
        icon: "datasources",
        isActive: (route) => route.startsWith("/data-sources") || route.startsWith("/lookups"),
      },
      {
        path: "/connectors",
        label: "Connectors",
        icon: "connectors",
        isActive: (route) => route.startsWith("/connectors"),
      },
      {
        path: "/themes",
        label: "Themes",
        icon: "themes",
        isActive: (route) => route.startsWith("/themes"),
      },
    ],
  },
  {
    id: "operate",
    label: "Operate",
    items: [
      { path: "/analytics", label: "Analytics", icon: "submissions", isActive: (route) => route.startsWith("/analytics") },
      { path: "/submissions", label: "Submissions", icon: "submissions", isActive: (route) => route.startsWith("/submissions") },
      { path: "/cases", label: "Cases", icon: "submissions", isActive: (route) => route.startsWith("/cases") },
      { path: "/webhooks", label: "Event subscriptions", icon: "connectors", isActive: (route) => route.startsWith("/webhooks") || route.startsWith("/events") },
      { path: "/outbox", label: "Outbox", icon: "outbox", isActive: (route) => route.startsWith("/outbox") },
      { path: "/sessions", label: "Sessions", icon: "sessions", isActive: (route) => route.startsWith("/sessions") },
    ],
  },
  {
    id: "access",
    label: "Access",
    items: [
      { path: "/access", label: "Permissions", icon: "roles", isActive: (route) => route.startsWith("/access") || route.startsWith("/roles") },
      { path: "/people", label: "People & teams", icon: "people", isActive: (route) => route.startsWith("/people") },
      { path: "/providers", label: "Identity providers", icon: "providers", isActive: (route) => route.startsWith("/providers") },
      {
        path: "/security",
        label: "MFA & security",
        icon: "shield",
        isActive: (route) => route.startsWith("/security") || route.startsWith("/mfa"),
      },
    ],
  },
  {
    id: "system",
    label: "System",
    items: [
      { path: "/maintenance", label: "Maintenance", icon: "maintenance", isActive: (route) => route.startsWith("/maintenance") },
    ],
  },
];

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

const SIDEBAR_STORAGE_KEY = "crownforms.admin.sidebarCollapsed.v2";

const useStyles = makeStyles({
  shell: {
    display: "flex",
    minHeight: "100vh",
    width: "100%",
    backgroundColor: tokens.colorNeutralBackground2,
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyBase,
  },
  sidebar: {
    display: "flex",
    flexDirection: "column",
    width: "264px",
    flexShrink: 0,
    backgroundColor: tokens.colorNeutralBackground1,
    borderRight: `1px solid ${tokens.colorNeutralStroke2}`,
    transitionProperty: "width",
    transitionDuration: tokens.durationNormal,
    transitionTimingFunction: tokens.curveEasyEase,
    position: "sticky",
    top: 0,
    height: "100vh",
    boxSizing: "border-box",
    zIndex: 10,
  },
  sidebarCollapsed: {
    width: "56px",
  },
  brandRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "4px",
    padding: "14px 10px 10px 16px",
    minHeight: "64px",
    boxSizing: "border-box",
  },
  brandRowCollapsed: {
    flexDirection: "column",
    justifyContent: "center",
    padding: "8px 4px 6px",
    gap: "10px",
    minHeight: "48px",
  },
  brandLink: {
    display: "flex",
    alignItems: "center",
    textDecoration: "none",
    color: tokens.colorNeutralForeground1,
    minWidth: 0,
    borderRadius: tokens.borderRadiusMedium,
    padding: "2px",
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "2px",
    },
  },
  logo: {
    display: "block",
    height: "25px",
    width: "auto",
  },
  mark: {
    display: "block",
    height: "24px",
    width: "auto",
    clipPath: "inset(0 2px 0 0)",
    marginRight: "-2px",
  },
  navWrap: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    padding: "2px 8px 10px",
    display: "flex",
    flexDirection: "column",
  },
  navDrawer: {
    backgroundColor: "transparent",
    borderRight: "none",
    width: "100%",
    flex: 1,
    padding: 0,
  },
  navItem: {
    backgroundColor: "transparent",
    ":hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
    },
    ":hover:active": {
      backgroundColor: tokens.colorNeutralBackground1Pressed,
    },
  },
  navItemActive: {
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground2,
    ":hover": {
      backgroundColor: tokens.colorBrandBackground2Hover,
    },
    ":hover:active": {
      backgroundColor: tokens.colorBrandBackground2Pressed,
    },
  },
  navSectionHeader: {
    paddingTop: "8px",
    paddingBottom: "4px",
    marginTop: "2px",
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
  },
  navDivider: {
    marginTop: "6px",
    marginBottom: "2px",
  },
  rail: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "3px",
    padding: "6px 4px",
    flex: 1,
    overflowY: "auto",
  },
  railDivider: {
    width: "24px",
    marginTop: "4px",
    marginBottom: "4px",
  },
  railItem: {
    width: "40px",
    height: "40px",
    minWidth: "40px",
    padding: 0,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: "transparent",
    color: tokens.colorNeutralForeground2,
    ":hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
      color: tokens.colorNeutralForeground1,
    },
  },
  railItemActive: {
    width: "40px",
    height: "40px",
    minWidth: "40px",
    padding: 0,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground2,
    fontWeight: tokens.fontWeightSemibold,
    ":hover": {
      backgroundColor: tokens.colorBrandBackground2Hover,
      color: tokens.colorBrandForeground2,
    },
  },
  sidebarFooter: {
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    padding: "10px 8px 10px",
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  userRow: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    minWidth: 0,
    padding: "4px 6px 8px",
  },
  userText: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    lineHeight: tokens.lineHeightBase200,
  },
  userName: {
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase300,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  userRole: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  footerAction: {
    justifyContent: "flex-start",
    color: tokens.colorNeutralForeground2,
  },
  main: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
  },
  topbar: {
    display: "none",
    position: "sticky",
    top: 0,
    zIndex: 5,
    alignItems: "center",
    columnGap: "8px",
    minHeight: "48px",
    padding: "6px 14px",
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    boxSizing: "border-box",
    "@media (max-width: 900px)": {
      display: "flex",
    },
  },
  topbarTitleWrap: {
    display: "flex",
    flexDirection: "column",
    lineHeight: tokens.lineHeightBase200,
    marginRight: "auto",
    minWidth: 0,
  },
  topbarTitle: {
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase400,
    color: tokens.colorNeutralForeground1,
  },
  topbarCrumb: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
    textTransform: "uppercase",
    letterSpacing: "0.06em",
  },
  menuToggle: {
    display: "none",
    "@media (max-width: 900px)": {
      display: "inline-flex",
    },
  },
  topbarMeta: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    marginLeft: "auto",
  },
  userMenuButton: {
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    paddingLeft: "4px",
  },
  userMenuName: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
    "@media (max-width: 720px)": {
      display: "none",
    },
  },
  userMenuHeader: {
    display: "flex",
    flexDirection: "column",
    padding: "6px 12px 8px",
    rowGap: "2px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    marginBottom: "4px",
  },
  content: {
    flex: 1,
    minWidth: 0,
    padding: "24px 28px 48px",
    boxSizing: "border-box",
    "@media (max-width: 900px)": {
      padding: "16px 14px 32px",
    },
  },
  contentInner: {
    maxWidth: "1440px",
    marginLeft: "auto",
    marginRight: "auto",
    display: "flex",
    flexDirection: "column",
    rowGap: "20px",
  },
  mobileSidebar: {
    width: "280px",
    "@media (min-width: 901px)": {
      display: "none",
    },
  },
  mobileNavWrap: {
    flex: 1,
    overflowY: "auto",
    padding: "0 8px 12px",
  },
  desktopSidebar: {
    display: "flex",
    "@media (max-width: 900px)": {
      display: "none",
    },
  },
});

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function handleLinkClick(event: MouseEvent<HTMLElement>, href: string, after?: () => void): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  after?.();
  navigate(href);
}

function initialsFor(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "A"
  );
}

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
  const styles = useStyles();
  const userRoleLabel = user.globalAdmin ? "Global Admin" : "Authenticated user";
  const [navOpen, setNavOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    setNavOpen(false);
  }, [routePath]);

  // Fluent modal/overlay focus traps can leave hidden tabster sentinel elements
  // in the document after the overlay closes.
  // Fluent Toolbar's arrow-navigation focus group injects hidden Tabster
  // sentinel elements that are flagged by automated accessibility checks.
  // Remove them whenever no modal dialog is open; dialogs keep their trap
  // sentinels until they close.
  useEffect(() => {
    const cleanup = (): void => {
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      document.querySelectorAll("i[data-tabster-dummy]").forEach((node) => node.remove());
    };
    const observer = new MutationObserver(cleanup);
    observer.observe(document.body, { childList: true, subtree: true });
    cleanup();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (navOpen) return;
    const timer = window.setTimeout(() => {
      document.querySelectorAll("i[data-tabster-dummy]").forEach((node) => node.remove());
    }, 0);
    return () => window.clearTimeout(timer);
  }, [navOpen, routePath]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? "1" : "0");
    } catch {
      // Storage might be unavailable; collapse still works in memory.
    }
  }, [collapsed]);

  const activeItem = ALL_NAV_ITEMS.find((item) => item.isActive(routePath)) ?? ALL_NAV_ITEMS[0]!;
  const initials = initialsFor(user.displayName);
  const logoUrl = `${basePath}/assets/crownforms-logo.png`;
  const markUrl = `${basePath}/assets/crownforms-mark.png`;

  const handleLogout = async (): Promise<void> => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  const renderGroupedNav = (afterClick?: () => void) =>
    NAV_GROUPS.map((group, groupIndex) => (
      <div key={group.id}>
        {groupIndex > 0 ? <NavDivider className={styles.navDivider} /> : null}
        {group.label ? <NavSectionHeader className={styles.navSectionHeader}>{group.label}</NavSectionHeader> : null}
        {group.items.map((item) => {
          const href = adminHref(basePath, item.path);
          const active = item === activeItem;
          return (
            <NavItem
              key={item.path}
              as="a"
              href={href}
              value={item.path}
              icon={<Icon name={item.icon} size={18} />}
              aria-current={active ? "page" : undefined}
              className={active ? styles.navItemActive : styles.navItem}
              onClick={(event) => handleLinkClick(event, href, afterClick)}
            >
              {item.label}
            </NavItem>
          );
        })}
      </div>
    ));

  return (
    <div className={mergeClasses(styles.shell, "cf-admin-shell", collapsed && "cf-admin-shell--collapsed")} data-collapsed={collapsed ? "true" : "false"}>
      <aside
        className={mergeClasses(styles.sidebar, collapsed && styles.sidebarCollapsed, styles.desktopSidebar)}
        aria-label="Admin sidebar"
      >
        <div className={mergeClasses(styles.brandRow, collapsed && styles.brandRowCollapsed)}>
          <a
            href={adminHref(basePath, "/")}
            className={styles.brandLink}
            aria-label="CrownForms admin overview"
            onClick={(event) => handleLinkClick(event, adminHref(basePath, "/"))}
          >
            {collapsed ? (
              <img src={markUrl} alt="CrownForms" className={styles.mark} />
            ) : (
              <img src={logoUrl} alt="CrownForms" className={styles.logo} />
            )}
          </a>
          <Tooltip content={collapsed ? "Expand navigation" : "Collapse navigation"} relationship="label" withArrow>
            <Button
              appearance="subtle"
              size="small"
              icon={collapsed ? <PanelLeftExpandRegular /> : <PanelLeftContractRegular />}
              aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            />
          </Tooltip>
        </div>

        {collapsed ? (
          <nav className={styles.rail} aria-label="Admin navigation">
            {NAV_GROUPS.map((group, groupIndex) => (
              <div key={group.id} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
                {groupIndex > 0 ? <NavDivider className={styles.railDivider} /> : null}
                {group.items.map((item) => {
                  const href = adminHref(basePath, item.path);
                  const active = item === activeItem;
                  return (
                    <Tooltip key={item.path} content={item.label} relationship="label" withArrow>
                      <NavItem
                        as="a"
                        href={href}
                        value={item.path}
                        icon={<Icon name={item.icon} size={20} />}
                        aria-label={item.label}
                        aria-current={active ? "page" : undefined}
                        className={active ? styles.railItemActive : styles.railItem}
                        onClick={(event) => handleLinkClick(event, href)}
                      />
                    </Tooltip>
                  );
                })}
              </div>
            ))}
          </nav>
        ) : (
          <div className={styles.navWrap}>
            <NavDrawer
              open
              type="inline"
              selectedValue={activeItem.path}
              className={styles.navDrawer}
              aria-label="Admin navigation"
            >
              {renderGroupedNav(() => setCollapsed(true))}
            </NavDrawer>
          </div>
        )}

        {collapsed ? null : (
          <div className={styles.sidebarFooter}>
            <div className={styles.userRow}>
              <Avatar name={user.displayName} initials={initials} size={32} color="brand" />
              <div className={styles.userText}>
                <span className={styles.userName} title={user.displayName}>
                  {user.displayName}
                </span>
                <span className={styles.userRole} title={userRoleLabel}>
                  {userRoleLabel}
                </span>
              </div>
              <Tooltip content={loggingOut ? "Signing out…" : "Sign out"} relationship="label" withArrow>
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<SignOutRegular />}
                  aria-label={loggingOut ? "Signing out" : "Sign out"}
                  onClick={() => void handleLogout()}
                  disabled={loggingOut}
                  style={{ flexShrink: 0 }}
                />
              </Tooltip>
            </div>
            <Toolbar aria-label="Account actions" size="small" vertical>
              <ToolbarButton
                as="a"
                href={`${basePath}/`}
                target="_blank"
                rel="noreferrer"
                icon={<OpenRegular />}
                className={styles.footerAction}
              >
                View public site
              </ToolbarButton>
            </Toolbar>
          </div>
        )}
      </aside>

      {navOpen ? (
        <NavDrawer
          open
          onOpenChange={(_event, data) => setNavOpen(data.open)}
          type="overlay"
          position="start"
          selectedValue={activeItem.path}
          className={styles.mobileSidebar}
          aria-label="Admin navigation"
        >
          <div className={styles.brandRow}>
            <img src={logoUrl} alt="CrownForms" className={styles.logo} />
            <Button appearance="subtle" size="small" aria-label="Close navigation" onClick={() => setNavOpen(false)}>
              Close
            </Button>
          </div>
          <div className={styles.mobileNavWrap}>{renderGroupedNav(() => setNavOpen(false))}</div>
        </NavDrawer>
      ) : null}

      <div className={styles.main}>
        <Toolbar aria-label="Admin top bar" className={styles.topbar}>
          <ToolbarButton
            className={styles.menuToggle}
            icon={<NavigationRegular />}
            aria-label="Open navigation"
            onClick={() => setNavOpen(true)}
          />
          <div className={styles.topbarMeta}>
            <Badge appearance="tint" color="warning" size="small">
              Fake login
            </Badge>
            <Menu positioning="below-end">
              <MenuTrigger disableButtonEnhancement>
                <Button
                  appearance="subtle"
                  className={styles.userMenuButton}
                  aria-label={`${user.displayName} account menu`}
                >
                  <img
                    src={markUrl}
                    alt=""
                    aria-hidden="true"
                    style={{ width: 24, height: 24, flexShrink: 0, display: "block" }}
                  />
                  <span className={styles.userMenuName}>{user.displayName}</span>
                  <ChevronDownRegular />
                </Button>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  <div className={styles.userMenuHeader}>
                    <Text weight="semibold">{user.displayName}</Text>
                    <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                      {userRoleLabel}
                      {user.email ? ` · ${user.email}` : ""}
                    </Text>
                  </div>
                  <MenuItem
                    icon={<OpenRegular />}
                    onClick={() => window.open(`${basePath}/`, "_blank", "noopener,noreferrer")}
                  >
                    View public site
                  </MenuItem>
                  <MenuItem icon={<SignOutRegular />} onClick={() => void handleLogout()} disabled={loggingOut}>
                    {loggingOut ? "Signing out…" : "Sign out"}
                  </MenuItem>
                </MenuList>
              </MenuPopover>
            </Menu>
          </div>
        </Toolbar>
        <main className={styles.content} id="admin-main">
          <div className={styles.contentInner}>{children}</div>
        </main>
      </div>
    </div>
  );
}
