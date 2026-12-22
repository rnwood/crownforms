import { useEffect, useState, type MouseEvent, type ReactNode } from "react";

export interface ClientLocation {
  pathname: string;
  search: string;
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (options.replace) window.history.replaceState(null, "", to);
  else window.history.pushState(null, "", to);
  window.dispatchEvent(new Event("crownforms:navigate"));
}

export function useLocation(): ClientLocation {
  const [location, setLocation] = useState<ClientLocation>(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }));
  useEffect(() => {
    const update = (): void => setLocation({ pathname: window.location.pathname, search: window.location.search });
    window.addEventListener("popstate", update);
    window.addEventListener("crownforms:navigate", update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener("crownforms:navigate", update);
    };
  }, []);
  return location;
}

export function stripBasePath(basePath: string, pathname: string): string {
  if (!basePath) return pathname || "/";
  if (pathname === basePath) return "/";
  if (pathname.startsWith(`${basePath}/`)) return pathname.slice(basePath.length);
  return pathname || "/";
}

export function adminHref(basePath: string, path = ""): string {
  if (!path || path === "/") return `${basePath}/admin`;
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${basePath}/admin${normalized}`;
}

export function publicHref(basePath: string, path = "/"): string {
  if (!path.startsWith("/")) return `${basePath}/${path}`;
  return `${basePath}${path}`;
}

export function publicFormHref(basePath: string, formId: string): string {
  return `${basePath}/forms/${encodeURIComponent(formId)}`;
}

export function Link({
  href,
  className,
  children,
  title,
  target,
  onClick,
  "aria-current": ariaCurrent,
}: {
  href: string;
  className?: string;
  children: ReactNode;
  title?: string;
  target?: string;
  onClick?: () => void;
  "aria-current"?: "page" | "true" | undefined;
}) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (target && target !== "_self") return;
    event.preventDefault();
    onClick?.();
    navigate(href);
  };
  return (
    <a href={href} className={className} title={title} target={target} onClick={handleClick} aria-current={ariaCurrent}>
      {children}
    </a>
  );
}
