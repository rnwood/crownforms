import type { ReactNode } from "react";
import { whiteLabelBaseCss, type ResolvedTheme } from "@crownforms/core";

export interface WhiteLabelPageProps {
  children: ReactNode;
  beforeContent?: ReactNode;
  serviceName: string;
  organisationName?: string;
  productName?: string;
  footerText?: string;
  footerLinks?: Array<{ text: string; href: string }>;
  homepageUrl?: string;
  serviceUrl?: string;
  skipLinkText?: string;
  mainId?: string;
  className?: string;
  showHeader?: boolean;
  showFooter?: boolean;
  showSkipLink?: boolean;
  theme?: ResolvedTheme;
}

/**
 * Optional non-GDS/white-label page shell. Uses a neutral header/main/footer
 * driven entirely by the resolved theme tokens (colours, typography, width,
 * logo, organisation name and footer text) without GOV.UK crown branding.
 */
export function WhiteLabelPage({
  children,
  beforeContent,
  serviceName,
  organisationName,
  productName,
  footerText,
  footerLinks = [],
  homepageUrl = "/",
  serviceUrl,
  skipLinkText = "Skip to main content",
  mainId = "main-content",
  className,
  showHeader = true,
  showFooter = true,
  showSkipLink = true,
  theme,
}: WhiteLabelPageProps) {
  const appearance = theme?.tokens.appearance;
  const headerVisible = showHeader && appearance?.headerStyle !== "hidden";
  const footerVisible = showFooter && appearance?.showFooter !== false;
  const skipVisible = showSkipLink && appearance?.showSkipLink !== false;
  const brand = organisationName || productName || serviceName || theme?.text.organisationName || "";
  const logoUrl = appearance?.logoUrl;
  const logoAlt = appearance?.logoAlt ?? (brand || serviceName);
  const headerClass = `cf-wl__header${appearance?.headerStyle === "plain" ? " cf-wl__header--plain" : ""}`;
  const brandContent = logoUrl ? (
    <img src={logoUrl} alt={logoAlt} />
  ) : (
    <span>{brand || serviceName}</span>
  );
  const serviceVisible = Boolean(serviceName) && serviceName !== brand;
  return (
    <div
      className={`cf-theme cf-wl${className ? ` ${className}` : ""}`}
      data-renderer="white-label"
      data-theme-id={theme?.id}
      data-cf-header-style={appearance?.headerStyle}
      lang={theme?.text.lang ?? "en"}
      dir={theme?.text.direction ?? "ltr"}
    >
      <style>{theme?.css ?? whiteLabelBaseCss()}</style>
      {skipVisible ? (
        <a className="cf-wl__skip-link" href={`#${mainId}`}>
          {skipLinkText || theme?.text.skipLinkText || "Skip to main content"}
        </a>
      ) : null}
      {headerVisible ? (
        <header className={headerClass} role="banner">
          <div className="cf-wl__container cf-wl__header-inner">
            <a className="cf-wl__brand" href={homepageUrl}>
              {brandContent}
            </a>
            {serviceVisible ? (
              serviceUrl ? (
                <a className="cf-wl__service-name" href={serviceUrl}>
                  {serviceName}
                </a>
              ) : (
                <span className="cf-wl__service-name">{serviceName}</span>
              )
            ) : null}
          </div>
        </header>
      ) : null}
      <main id={mainId} className="cf-wl__main">
        <div className="cf-wl__container">
          {beforeContent}
          {children}
        </div>
      </main>
      {footerVisible ? (
        <footer className="cf-wl__footer" role="contentinfo">
          <div className="cf-wl__container">
            {footerLinks.length > 0 ? (
              <ul className="cf-wl__footer-links">
                {footerLinks.map((link) => (
                  <li key={`${link.href}-${link.text}`}>
                    <a href={link.href}>{link.text}</a>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="cf-wl__footer-text">
              {footerText || theme?.text.footerText || brand || theme?.text.footerCopyright || "CrownForms"}
            </p>
          </div>
        </footer>
      ) : null}
    </div>
  );
}
