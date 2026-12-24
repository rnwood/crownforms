import type { ReactNode } from "react";
import type { ResolvedTheme } from "@crownforms/core";
import {
  GOVUK_FOOTER_CROWN_SVG,
  GOVUK_FOOTER_LICENCE_SVG,
  GOVUK_HEADER_LOGO_SVG,
} from "../govuk-markup";

export interface GovUkNavigationItem {
  text: string;
  href: string;
  active?: boolean;
  current?: boolean;
}

export interface GovUkHeaderProps {
  homepageUrl?: string;
  productName?: string;
  theme?: ResolvedTheme;
}

/** GOV.UK Frontend v6 header (crown + GOV.UK logotype), or a theme-provided logo. */
export function GovUkHeader({ homepageUrl = "https://www.gov.uk/", productName, theme }: GovUkHeaderProps) {
  const logoUrl = theme?.tokens.appearance.logoUrl;
  const logoAlt = theme?.tokens.appearance.logoAlt ?? productName ?? "Home";
  return (
    <div className="govuk-header">
      <div className="govuk-header__container govuk-width-container">
        <div className="govuk-header__logo">
          <a href={homepageUrl} className="govuk-header__homepage-link">
            {logoUrl ? (
              <img className="cf-theme-logo" src={logoUrl} alt={logoAlt} />
            ) : (
              <span dangerouslySetInnerHTML={{ __html: GOVUK_HEADER_LOGO_SVG }} />
            )}
          </a>
          {productName ? <span className="govuk-header__product-name">{productName}</span> : null}
        </div>
      </div>
    </div>
  );
}

export interface GovUkServiceNavigationProps {
  serviceName: string;
  serviceUrl?: string;
  navigation?: GovUkNavigationItem[];
  navigationLabel?: string;
  navigationId?: string;
  ariaLabel?: string;
}

/** GOV.UK Frontend v6 service navigation, optionally containing navigation links. */
export function GovUkServiceNavigation({
  serviceName,
  serviceUrl,
  navigation = [],
  navigationLabel = "Menu",
  navigationId = "navigation",
  ariaLabel = "Service information",
}: GovUkServiceNavigationProps) {
  const hasNavigation = navigation.length > 0;
  const collapsible = navigation.length > 1;
  return (
    <section aria-label={ariaLabel} className="govuk-service-navigation" data-module="govuk-service-navigation">
      <div className="govuk-width-container">
        <div className="govuk-service-navigation__container">
          <span className="govuk-service-navigation__service-name">
            {serviceUrl ? (
              <a href={serviceUrl} className="govuk-service-navigation__link">
                {serviceName}
              </a>
            ) : (
              <span className="govuk-service-navigation__text">{serviceName}</span>
            )}
          </span>
          {hasNavigation ? (
            <nav aria-label={navigationLabel} className="govuk-service-navigation__wrapper">
              {collapsible ? (
                <button
                  type="button"
                  className="govuk-service-navigation__toggle govuk-js-service-navigation-toggle"
                  aria-controls={navigationId}
                  hidden
                  aria-hidden="true"
                >
                  {navigationLabel}
                </button>
              ) : null}
              <ul className="govuk-service-navigation__list" id={navigationId}>
                {navigation.map((item) => {
                  const active = Boolean(item.active || item.current);
                  return (
                    <li
                      key={`${item.href}-${item.text}`}
                      className={`govuk-service-navigation__item${active ? " govuk-service-navigation__item--active" : ""}`}
                    >
                      <a
                        className="govuk-service-navigation__link"
                        href={item.href}
                        aria-current={active ? (item.current ? "page" : "true") : undefined}
                      >
                        {active ? (
                          <strong className="govuk-service-navigation__active-fallback">{item.text}</strong>
                        ) : (
                          item.text
                        )}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </nav>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export interface GovUkPhaseBannerProps {
  phase?: "alpha" | "beta" | string;
  text?: ReactNode;
}

/** GOV.UK phase banner. */
export function GovUkPhaseBanner({
  phase = "alpha",
  text = "This is a new service – your feedback will help us to improve it.",
}: GovUkPhaseBannerProps) {
  return (
    <div className="govuk-phase-banner govuk-width-container">
      <p className="govuk-phase-banner__content">
        <strong className="govuk-tag govuk-phase-banner__content__tag">{phase}</strong>
        <span className="govuk-phase-banner__text">{text}</span>
      </p>
    </div>
  );
}

export interface GovUkFooterLink {
  text: string;
  href: string;
}

export interface GovUkFooterProps {
  metaLinks?: GovUkFooterLink[];
  metaText?: ReactNode;
  contentLicence?: ReactNode | null;
  copyright?: ReactNode;
  showCrown?: boolean;
}

/** GOV.UK Frontend v6 footer with OGL licence and Crown copyright. */
export function GovUkFooter({
  metaLinks = [],
  metaText,
  contentLicence,
  copyright = "© Crown copyright",
  showCrown = true,
}: GovUkFooterProps) {
  return (
    <div className="govuk-footer">
      <div className="govuk-width-container">
        {showCrown ? <span dangerouslySetInnerHTML={{ __html: GOVUK_FOOTER_CROWN_SVG }} /> : null}
        <div className="govuk-footer__meta">
          <div className="govuk-footer__meta-item govuk-footer__meta-item--grow">
            {metaLinks.length > 0 || metaText ? (
              <>
                <h2 className="govuk-visually-hidden">Support links</h2>
                {metaLinks.length > 0 ? (
                  <ul className="govuk-footer__inline-list">
                    {metaLinks.map((link) => (
                      <li key={`${link.href}-${link.text}`} className="govuk-footer__inline-list-item">
                        <a className="govuk-footer__link" href={link.href}>
                          {link.text}
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {metaText ? <div className="govuk-footer__meta-custom">{metaText}</div> : null}
              </>
            ) : null}
            {contentLicence !== null ? (
              <>
                <span dangerouslySetInnerHTML={{ __html: GOVUK_FOOTER_LICENCE_SVG }} />
                <span className="govuk-footer__licence-description">
                  {contentLicence ?? (
                    <>
                      All content is available under the{" "}
                      <a
                        className="govuk-footer__link"
                        href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"
                        rel="license"
                      >
                        Open Government Licence v3.0
                      </a>
                      , except where otherwise stated
                    </>
                  )}
                </span>
              </>
            ) : null}
          </div>
          <div className="govuk-footer__meta-item">
            <a
              className="govuk-footer__link govuk-footer__copyright-logo"
              href="https://www.nationalarchives.gov.uk/information-management/re-using-public-sector-information/uk-government-licensing-framework/crown-copyright/"
            >
              {copyright}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface GovUkPageProps {
  serviceName: string;
  serviceUrl?: string;
  homepageUrl?: string;
  productName?: string;
  navigation?: GovUkNavigationItem[];
  phase?: string | false;
  phaseText?: ReactNode;
  beforeContent?: ReactNode;
  children?: ReactNode;
  width?: "default" | "wide";
  mainId?: string;
  mainClasses?: string;
  skipLinkText?: string;
  footerMetaLinks?: GovUkFooterLink[];
  footerMetaText?: ReactNode;
  footerContentLicence?: ReactNode | null;
  footerCopyright?: ReactNode;
  className?: string;
  /** Resolved host theme. When omitted the standard GOV.UK chrome is used. */
  theme?: ResolvedTheme;
}

/**
 * Full GOV.UK page chrome. Render this at the root of a service (or use the
 * `AchieveForm` convenience component, which includes it by default).
 */
export function GovUkPage({
  serviceName,
  serviceUrl,
  homepageUrl,
  productName,
  navigation = [],
  phase = "alpha",
  phaseText,
  beforeContent,
  children,
  width = "default",
  mainId = "main-content",
  mainClasses = "",
  skipLinkText = "Skip to main content",
  footerMetaLinks = [],
  footerMetaText,
  footerContentLicence,
  footerCopyright,
  className = "",
  theme,
}: GovUkPageProps) {
  const appearance = theme?.tokens.appearance;
  const themedServiceName = theme?.text.serviceName || serviceName;
  const themedProductName = theme ? theme.text.productName || productName : productName;
  const themedHomepageUrl = theme?.text.homepageUrl || homepageUrl;
  const themedServiceUrl = theme?.text.serviceUrl || serviceUrl;
  const themedSkipLinkText = theme?.text.skipLinkText || skipLinkText;
  const themedPhase = theme
    ? appearance?.showPhaseBanner === false
      ? false
      : theme.text.phase || phase || "alpha"
    : phase;
  const themedPhaseText = theme?.text.phaseText || phaseText;
  const themedFooterLinks =
    theme && theme.text.footerLinks && theme.text.footerLinks.length > 0
      ? theme.text.footerLinks
      : footerMetaLinks;
  const themedFooterText = theme?.text.footerText || footerMetaText;
  const themedContentLicence =
    theme?.text.contentLicence !== undefined ? theme.text.contentLicence : footerContentLicence;
  const themedCopyright = theme?.text.footerCopyright || footerCopyright;
  const showHeader = !theme || appearance?.headerStyle !== "hidden";
  const showServiceNavigation = !theme || appearance?.showServiceNavigation !== false;
  const showSkipLink = !theme || appearance?.showSkipLink !== false;
  const showFooter = !theme || appearance?.showFooter !== false;
  const themeStyle = theme ? theme.css : undefined;
  const classes = ["govuk-template__body", "cf-page", theme ? "cf-theme" : "", className].filter(Boolean).join(" ");
  return (
    <div
      className={classes}
      {...(theme
        ? {
            "data-theme-id": theme.id,
            "data-cf-header-style": appearance?.headerStyle ?? "gds",
            lang: theme.text.lang,
            dir: theme.text.direction,
          }
        : {})}
    >
      {themeStyle ? <style>{themeStyle}</style> : null}
      {showSkipLink ? (
        <a href={`#${mainId}`} className="govuk-skip-link" data-module="govuk-skip-link">
          {themedSkipLinkText}
        </a>
      ) : null}
      {showHeader ? (
        <header className="govuk-template__header">
          <GovUkHeader homepageUrl={themedHomepageUrl} productName={themedProductName} theme={theme} />
          {showServiceNavigation ? (
            <GovUkServiceNavigation serviceName={themedServiceName} serviceUrl={themedServiceUrl} navigation={navigation} />
          ) : null}
        </header>
      ) : null}
      {width === "wide" ? <GovUkPhaseBanner phase={themedPhase || "alpha"} text={themedPhaseText} /> : null}
      <div className={`govuk-width-container${width === "wide" ? " govuk-width-container--wide cf-width-wide" : ""}`}>
        {beforeContent}
        {width !== "wide" && themedPhase !== false ? <GovUkPhaseBanner phase={themedPhase} text={themedPhaseText} /> : null}
        <main className={`govuk-main-wrapper ${mainClasses}`.trim()} id={mainId}>
          {children}
        </main>
      </div>
      {showFooter ? (
        <footer className="govuk-template__footer">
          <GovUkFooter
            metaLinks={themedFooterLinks}
            metaText={themedFooterText}
            contentLicence={themedContentLicence}
            copyright={themedCopyright}
          />
        </footer>
      ) : null}
    </div>
  );
}
