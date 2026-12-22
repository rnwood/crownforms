import type { ReactNode } from "react";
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
}

/** GOV.UK Frontend v6 header (crown + GOV.UK logotype). */
export function GovUkHeader({ homepageUrl = "https://www.gov.uk/", productName }: GovUkHeaderProps) {
  return (
    <div className="govuk-header">
      <div className="govuk-header__container govuk-width-container">
        <div className="govuk-header__logo">
          <a
            href={homepageUrl}
            className="govuk-header__homepage-link"
            dangerouslySetInnerHTML={{ __html: GOVUK_HEADER_LOGO_SVG }}
          />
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
}: GovUkPageProps) {
  return (
    <div className={`govuk-template__body cf-page ${className}`.trim()}>
      <a href={`#${mainId}`} className="govuk-skip-link" data-module="govuk-skip-link">
        {skipLinkText}
      </a>
      <header className="govuk-template__header">
        <GovUkHeader homepageUrl={homepageUrl} productName={productName} />
        <GovUkServiceNavigation serviceName={serviceName} serviceUrl={serviceUrl} navigation={navigation} />
      </header>
      {width === "wide" ? <GovUkPhaseBanner phase={phase || "alpha"} text={phaseText} /> : null}
      <div className={`govuk-width-container${width === "wide" ? " govuk-width-container--wide cf-width-wide" : ""}`}>
        {beforeContent}
        {width !== "wide" && phase !== false ? <GovUkPhaseBanner phase={phase} text={phaseText} /> : null}
        <main className={`govuk-main-wrapper ${mainClasses}`.trim()} id={mainId}>
          {children}
        </main>
      </div>
      <footer className="govuk-template__footer">
        <GovUkFooter metaLinks={footerMetaLinks} metaText={footerMetaText} contentLicence={footerContentLicence} copyright={footerCopyright} />
      </footer>
    </div>
  );
}
