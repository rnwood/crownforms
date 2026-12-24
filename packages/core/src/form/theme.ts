/**
 * Flexible theme model for CrownForms.
 *
 * Themes are host-level presentation profiles. The built-in `gds` theme is the
 * default and keeps the standard GOV.UK Design System look. Custom themes can
 * extend it, and can be assigned to a service (form) or a group (container).
 * Service assignment overrides group assignment; service and group placeholder
 * values are merged before built-in service/form context is resolved.
 */
import type { FormDefinition } from "./model/types";

export const DEFAULT_THEME_ID = "gds";

export interface ThemeColors {
  brand: string;
  brandDark: string;
  text: string;
  mutedText: string;
  background: string;
  surface: string;
  border: string;
  link: string;
  linkHover: string;
  focus: string;
  focusText: string;
  error: string;
  success: string;
  headerBackground: string;
  headerText: string;
  footerBackground: string;
  footerText: string;
  buttonBackground: string;
  buttonText: string;
  buttonShadow: string;
  inputBackground: string;
  inputBorder: string;
}

export interface ThemeTypography {
  fontFamily: string;
  headingFontFamily: string;
  baseFontSize: string;
  lineHeight: string;
  headingWeight: string;
}

export interface ThemeLayout {
  contentMaxWidth: string;
  borderRadius: string;
  buttonRadius: string;
  spacing: string;
}

export interface ThemeAppearance {
  logoUrl?: string;
  logoAlt?: string;
  faviconUrl?: string;
  headerStyle: "gds" | "plain" | "hidden";
  /** `gds` uses the GOV.UK Design System chrome/controls; `white-label` renders the optional non-GDS shell and token-driven control styles. */
  rendererStyle?: "gds" | "white-label";
  showPhaseBanner: boolean;
  showFooter: boolean;
  showSkipLink: boolean;
  showServiceNavigation: boolean;
}

export interface ThemeTokens {
  colors: ThemeColors;
  typography: ThemeTypography;
  layout: ThemeLayout;
  appearance: ThemeAppearance;
}

export interface ThemeFooterLink {
  text: string;
  href: string;
}

export interface ThemeText {
  /** Document <html lang>. Default "en". */
  lang?: string;
  /** Document direction. Default "ltr". */
  direction?: "ltr" | "rtl";
  serviceName?: string;
  productName?: string;
  organisationName?: string;
  phase?: string;
  phaseText?: string;
  serviceUrl?: string;
  homepageUrl?: string;
  skipLinkText?: string;
  footerText?: string;
  footerCopyright?: string;
  contentLicence?: string;
  titleTemplate?: string;
  footerLinks?: ThemeFooterLink[];
}

export interface CrownFormsTheme {
  id: string;
  name: string;
  description?: string;
  builtIn?: boolean;
  tokens: ThemeTokens;
  text: ThemeText;
  customCss?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ThemePlaceholderValues {
  [key: string]: string;
}

export interface ThemeContext {
  [key: string]: string | undefined;
}

export interface ResolvedTheme {
  id: string;
  name: string;
  builtIn: boolean;
  tokens: ThemeTokens;
  /** Text with all `{{placeholder}}` tokens resolved for this form/group context. */
  text: ThemeText & {
    serviceName: string;
    productName: string;
    phase: string;
  };
  context: ThemeContext;
  customCss?: string;
  documentTitle: string;
  css: string;
  variables: Record<string, string>;
}

export const DEFAULT_PHASE_TEXT = "This is a new service - your feedback will help us to improve it.";

export const DEFAULT_GDS_THEME: CrownFormsTheme = {
  id: DEFAULT_THEME_ID,
  name: "GOV.UK Design System (default)",
  description:
    "The GDS-first CrownForms default. Applies standard GOV.UK colours, typography and layout.",
  builtIn: true,
  tokens: {
    colors: {
      brand: "#1d70b8",
      brandDark: "#003078",
      text: "#0b0c0c",
      mutedText: "#505a5f",
      background: "#ffffff",
      surface: "#f3f2f1",
      border: "#b1b4b6",
      link: "#1d70b8",
      linkHover: "#003078",
      focus: "#ffdd00",
      focusText: "#0b0c0c",
      error: "#d4351c",
      success: "#00703c",
      headerBackground: "#0b0c0c",
      headerText: "#ffffff",
      footerBackground: "#f3f2f1",
      footerText: "#0b0c0c",
      buttonBackground: "#00703c",
      buttonText: "#ffffff",
      buttonShadow: "#002d18",
      inputBackground: "#ffffff",
      inputBorder: "#0b0c0c",
    },
    typography: {
      fontFamily: '"GDS Transport", arial, sans-serif',
      headingFontFamily: '"GDS Transport", arial, sans-serif',
      baseFontSize: "19px",
      lineHeight: "1.3157894737",
      headingWeight: "700",
    },
    layout: {
      contentMaxWidth: "960px",
      borderRadius: "0px",
      buttonRadius: "0px",
      spacing: "1",
    },
    appearance: {
      headerStyle: "gds",
      rendererStyle: "gds",
      showPhaseBanner: true,
      showFooter: true,
      showSkipLink: true,
      showServiceNavigation: true,
    },
  },
  text: {
    lang: "en",
    direction: "ltr",
    serviceName: "",
    productName: "",
    organisationName: "",
    phase: "beta",
    phaseText: DEFAULT_PHASE_TEXT,
    homepageUrl: "https://www.gov.uk/",
    skipLinkText: "Skip to main content",
    footerCopyright: "Crown copyright",
    titleTemplate: "{{serviceName}} - CrownForms",
    footerLinks: [],
  },
};

const COLOR_TOKEN_KEYS: ReadonlyArray<keyof ThemeColors> = [
  "brand",
  "brandDark",
  "text",
  "mutedText",
  "background",
  "surface",
  "border",
  "link",
  "linkHover",
  "focus",
  "focusText",
  "error",
  "success",
  "headerBackground",
  "headerText",
  "footerBackground",
  "footerText",
  "buttonBackground",
  "buttonText",
  "buttonShadow",
  "inputBackground",
  "inputBorder",
];

const SAFE_CSS_COLOR = /^(#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%/\s+-]+\)|[a-zA-Z]{3,24})$/;
const SAFE_CSS_VALUE = /^[#(),.%\w\s+'"\-/]+$/;
const SAFE_URL = /^(https?:\/\/|\/(?!\/)|data:image\/(?:png|jpe?g|gif|webp|svg\+xml);base64,)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanString(value: unknown, maxLength = 500): string | undefined {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : undefined;
}

function cleanCssColor(value: unknown, fallback: string): string {
  const text = cleanString(value, 80);
  if (!text) return fallback;
  return SAFE_CSS_COLOR.test(text) ? text : fallback;
}

function cleanCssValue(value: unknown, fallback: string): string {
  const text = cleanString(value, 160);
  if (!text) return fallback;
  return SAFE_CSS_VALUE.test(text) ? text : fallback;
}

function cleanUrl(value: unknown): string | undefined {
  const text = cleanString(value, 2000);
  if (!text) return undefined;
  return SAFE_URL.test(text) ? text : undefined;
}

/** Strip constructs that could break out of the generated style element or fetch remote code. */
export function sanitizeThemeCss(value: unknown): string | undefined {
  const text = cleanString(value, 20_000);
  if (!text) return undefined;
  const cleaned = text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<\/?style[^>]*>/gi, "")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/@import\b[^;]*;?/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/url\s*\(\s*(?:['"]\s*)?(?:javascript|vbscript|data:text\/html)[^)]*\)/gi, "")
    .replace(/javascript\s*:/gi, "")
    .replace(/behavior\s*:[^;]*;?/gi, "");
  return cleaned.trim() || undefined;
}

/** Deep-merge arbitrary validated theme JSON onto the GDS default. */
export function normaliseTheme(input: unknown, options: { id?: string; builtIn?: boolean } = {}): CrownFormsTheme {
  const raw = isRecord(input) ? input : {};
  const rawTokens = isRecord(raw.tokens) ? raw.tokens : {};
  const rawColors = isRecord(rawTokens.colors) ? rawTokens.colors : {};
  const rawTypography = isRecord(rawTokens.typography) ? rawTokens.typography : {};
  const rawLayout = isRecord(rawTokens.layout) ? rawTokens.layout : {};
  const rawAppearance = isRecord(rawTokens.appearance) ? rawTokens.appearance : {};
  const rawText = isRecord(raw.text) ? raw.text : {};
  const base = DEFAULT_GDS_THEME;

  const colors = Object.fromEntries(
    COLOR_TOKEN_KEYS.map((key) => [key, cleanCssColor(rawColors[key], base.tokens.colors[key])]),
  ) as unknown as ThemeColors;

  const typography: ThemeTypography = {
    fontFamily: cleanCssValue(rawTypography.fontFamily, base.tokens.typography.fontFamily),
    headingFontFamily: cleanCssValue(rawTypography.headingFontFamily, base.tokens.typography.headingFontFamily),
    baseFontSize: cleanCssValue(rawTypography.baseFontSize, base.tokens.typography.baseFontSize),
    lineHeight: cleanCssValue(rawTypography.lineHeight, base.tokens.typography.lineHeight),
    headingWeight: cleanCssValue(rawTypography.headingWeight, base.tokens.typography.headingWeight),
  };

  const layout: ThemeLayout = {
    contentMaxWidth: cleanCssValue(rawLayout.contentMaxWidth, base.tokens.layout.contentMaxWidth),
    borderRadius: cleanCssValue(rawLayout.borderRadius, base.tokens.layout.borderRadius),
    buttonRadius: cleanCssValue(rawLayout.buttonRadius, base.tokens.layout.buttonRadius),
    spacing: cleanCssValue(rawLayout.spacing, base.tokens.layout.spacing),
  };

  const headerStyle: ThemeAppearance["headerStyle"] =
    rawAppearance.headerStyle === "plain" || rawAppearance.headerStyle === "hidden" || rawAppearance.headerStyle === "gds"
      ? rawAppearance.headerStyle
      : base.tokens.appearance.headerStyle;
  const rendererStyle: ThemeAppearance["rendererStyle"] =
    rawAppearance.rendererStyle === "white-label" || rawAppearance.rendererStyle === "gds"
      ? rawAppearance.rendererStyle
      : (base.tokens.appearance.rendererStyle ?? "gds");
  const appearance: ThemeAppearance = {
    headerStyle,
    rendererStyle,
    showPhaseBanner:
      typeof rawAppearance.showPhaseBanner === "boolean"
        ? rawAppearance.showPhaseBanner
        : base.tokens.appearance.showPhaseBanner,
    showFooter:
      typeof rawAppearance.showFooter === "boolean" ? rawAppearance.showFooter : base.tokens.appearance.showFooter,
    showSkipLink:
      typeof rawAppearance.showSkipLink === "boolean"
        ? rawAppearance.showSkipLink
        : base.tokens.appearance.showSkipLink,
    showServiceNavigation:
      typeof rawAppearance.showServiceNavigation === "boolean"
        ? rawAppearance.showServiceNavigation
        : base.tokens.appearance.showServiceNavigation,
  };
  const logoUrl = cleanUrl(rawAppearance.logoUrl);
  if (logoUrl) appearance.logoUrl = logoUrl;
  const logoAlt = cleanString(rawAppearance.logoAlt, 160);
  if (logoAlt) appearance.logoAlt = logoAlt;
  const faviconUrl = cleanUrl(rawAppearance.faviconUrl);
  if (faviconUrl) appearance.faviconUrl = faviconUrl;

  const direction = rawText.direction === "rtl" || rawText.direction === "ltr" ? rawText.direction : "ltr";
  const text: ThemeText = {
    lang: cleanString(rawText.lang, 20) || "en",
    direction,
    serviceName: cleanString(rawText.serviceName, 300) ?? "",
    productName: cleanString(rawText.productName, 200) ?? "",
    organisationName: cleanString(rawText.organisationName, 300) ?? "",
    phase: cleanString(rawText.phase, 60) ?? base.text.phase,
    phaseText: cleanString(rawText.phaseText, 1000) ?? base.text.phaseText,
    serviceUrl: cleanString(rawText.serviceUrl, 2000) ?? "",
    homepageUrl: cleanUrl(rawText.homepageUrl) ?? base.text.homepageUrl,
    skipLinkText: cleanString(rawText.skipLinkText, 200) ?? base.text.skipLinkText,
    footerText: cleanString(rawText.footerText, 2000) ?? "",
    footerCopyright: cleanString(rawText.footerCopyright, 300) ?? base.text.footerCopyright,
    contentLicence: cleanString(rawText.contentLicence, 2000),
    titleTemplate: cleanString(rawText.titleTemplate, 300) ?? base.text.titleTemplate,
    footerLinks: Array.isArray(rawText.footerLinks)
      ? rawText.footerLinks
          .filter((item): item is Record<string, unknown> => isRecord(item))
          .map((item) => ({
            text: cleanString(item.text, 200) ?? "",
            href: cleanUrl(item.href) ?? "",
          }))
          .filter((item) => item.text !== "" && item.href !== "")
          .slice(0, 12)
      : [],
  };

  const id = cleanString(options.id ?? raw.id, 80)?.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "custom-theme";
  const name = cleanString(raw.name, 120) || "Custom theme";
  const theme: CrownFormsTheme = {
    id,
    name,
    ...(cleanString(raw.description, 1000) ? { description: cleanString(raw.description, 1000) } : {}),
    ...(options.builtIn || raw.builtIn === true ? { builtIn: true } : {}),
    tokens: { colors, typography, layout, appearance },
    text,
    ...(sanitizeThemeCss(raw.customCss) ? { customCss: sanitizeThemeCss(raw.customCss) } : {}),
    ...(cleanString(raw.createdAt, 80) ? { createdAt: cleanString(raw.createdAt, 80) } : {}),
    ...(cleanString(raw.updatedAt, 80) ? { updatedAt: cleanString(raw.updatedAt, 80) } : {}),
  };
  return theme;
}

/** Render `{{placeholder}}` tokens with a strict, missing-safe replacement. */
export function renderThemeTemplate(template: string | undefined, context: ThemeContext): string {
  if (!template) return "";
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => context[key] ?? "");
}

export function buildThemeContext(input: {
  form?: FormDefinition | null;
  formId?: string;
  groupName?: string;
  placeholders?: ThemePlaceholderValues;
  organisationName?: string;
  phase?: string;
  now?: Date;
} = {}): ThemeContext {
  const form = input.form ?? null;
  const title = form?.title ?? form?.name ?? "";
  const context: ThemeContext = {
    serviceName: title,
    serviceTitle: title,
    formTitle: title,
    formName: form?.name ?? "",
    formId: input.formId ?? form?.id ?? "",
    groupName: input.groupName ?? "",
    containerName: input.groupName ?? "",
    organisationName: input.organisationName ?? "",
    phase: input.phase ?? "beta",
    phaseText: DEFAULT_PHASE_TEXT,
    year: String((input.now ?? new Date()).getUTCFullYear()),
    productName: "CrownForms",
  };
  if (input.placeholders) {
    for (const [key, value] of Object.entries(input.placeholders)) {
      if (typeof value === "string" && /^[a-zA-Z0-9_.-]+$/.test(key)) context[key] = value;
    }
  }
  return context;
}

export function themeCssVariables(theme: CrownFormsTheme): Record<string, string> {
  const c = theme.tokens.colors;
  const t = theme.tokens.typography;
  const l = theme.tokens.layout;
  return {
    "--cf-color-brand": c.brand,
    "--cf-color-brand-dark": c.brandDark,
    "--cf-color-text": c.text,
    "--cf-color-muted-text": c.mutedText,
    "--cf-color-background": c.background,
    "--cf-color-surface": c.surface,
    "--cf-color-border": c.border,
    "--cf-color-link": c.link,
    "--cf-color-link-hover": c.linkHover,
    "--cf-color-focus": c.focus,
    "--cf-color-focus-text": c.focusText,
    "--cf-color-error": c.error,
    "--cf-color-success": c.success,
    "--cf-color-header-background": c.headerBackground,
    "--cf-color-header-text": c.headerText,
    "--cf-color-footer-background": c.footerBackground,
    "--cf-color-footer-text": c.footerText,
    "--cf-color-button-background": c.buttonBackground,
    "--cf-color-button-text": c.buttonText,
    "--cf-color-button-shadow": c.buttonShadow,
    "--cf-color-input-background": c.inputBackground,
    "--cf-color-input-border": c.inputBorder,
    "--cf-font-family": t.fontFamily,
    "--cf-font-heading-family": t.headingFontFamily,
    "--cf-font-size-base": t.baseFontSize,
    "--cf-line-height-base": t.lineHeight,
    "--cf-heading-weight": t.headingWeight,
    "--cf-content-max-width": l.contentMaxWidth,
    "--cf-border-radius": l.borderRadius,
    "--cf-button-radius": l.buttonRadius,
    "--cf-spacing": l.spacing,
  };
}

/** CSS emitted for both real pages and the admin preview. Tokens are variables so previews can override locally. */
export function themeBaseCss(): string {
  return `
.cf-theme {
  background-color: var(--cf-color-background);
  color: var(--cf-color-text);
  font-family: var(--cf-font-family);
  direction: inherit;
}
.cf-theme .govuk-width-container { max-width: var(--cf-content-max-width); }
.cf-theme .govuk-header { background-color: var(--cf-color-header-background); color: var(--cf-color-header-text); }
.cf-theme .govuk-header__link, .cf-theme .govuk-header__link:link, .cf-theme .govuk-header__link:visited,
.cf-theme .govuk-header__homepage-link, .cf-theme .govuk-header__product-name { color: var(--cf-color-header-text); }
.cf-theme .cf-theme-logo { display: block; max-height: 36px; width: auto; max-width: 240px; }
.cf-theme .govuk-service-navigation { background-color: var(--cf-color-surface); border-bottom-color: var(--cf-color-border); }
.cf-theme .govuk-service-navigation__link, .cf-theme .govuk-service-navigation__text { color: var(--cf-color-text); font-family: var(--cf-font-family); }
.cf-theme .govuk-body, .cf-theme .govuk-label, .cf-theme .govuk-hint, .cf-theme .govuk-fieldset__legend,
.cf-theme .govuk-heading-xl, .cf-theme .govuk-heading-l, .cf-theme .govuk-heading-m, .cf-theme .govuk-heading-s,
.cf-theme .govuk-table, .cf-theme .govuk-summary-list { font-family: var(--cf-font-family); color: var(--cf-color-text); }
.cf-theme .govuk-heading-xl, .cf-theme .govuk-heading-l, .cf-theme .govuk-heading-m, .cf-theme .govuk-heading-s {
  font-family: var(--cf-font-heading-family); font-weight: var(--cf-heading-weight);
}
.cf-theme .govuk-body, .cf-theme .govuk-label, .cf-theme .govuk-hint, .cf-theme .govuk-list { font-size: var(--cf-font-size-base); line-height: var(--cf-line-height-base); }
.cf-theme .govuk-link { color: var(--cf-color-link); }
.cf-theme .govuk-link:hover { color: var(--cf-color-link-hover); }
.cf-theme .govuk-link:focus { color: var(--cf-color-focus-text); background-color: var(--cf-color-focus); outline-color: transparent; box-shadow: 0 -2px var(--cf-color-focus), 0 4px var(--cf-color-focus-text); }
.cf-theme .govuk-button { background-color: var(--cf-color-button-background); color: var(--cf-color-button-text); border-radius: var(--cf-button-radius); font-family: var(--cf-font-family); }
.cf-theme .govuk-button:hover { filter: brightness(0.92); }
.cf-theme .govuk-button:focus { outline: 3px solid transparent; background-color: var(--cf-color-focus); color: var(--cf-color-focus-text); box-shadow: inset 0 0 0 1px var(--cf-color-focus-text); }
.cf-theme .govuk-button, .cf-theme .govuk-input, .cf-theme .govuk-textarea, .cf-theme .govuk-select { border-radius: var(--cf-border-radius); }
.cf-theme .govuk-input, .cf-theme .govuk-textarea, .cf-theme .govuk-select { background-color: var(--cf-color-input-background); border-color: var(--cf-color-input-border); }
.cf-theme .govuk-phase-banner__content__tag { background-color: var(--cf-color-brand); color: var(--cf-color-button-text); }
.cf-theme .govuk-footer { background-color: var(--cf-color-footer-background); color: var(--cf-color-footer-text); border-top-color: var(--cf-color-border); }
.cf-theme .govuk-footer__link, .cf-theme .govuk-footer__heading, .cf-theme .govuk-footer__licence-description { color: var(--cf-color-footer-text); }
.cf-theme .govuk-footer__link:hover { color: var(--cf-color-link-hover); }
.cf-theme .govuk-error-message, .cf-theme .govuk-error-summary__title, .cf-theme .govuk-error-summary__body a { color: var(--cf-color-error); }
.cf-theme .govuk-panel--confirmation { background-color: var(--cf-color-success); color: var(--cf-color-button-text); }
.cf-theme .govuk-panel--confirmation .govuk-panel__title,
.cf-theme .govuk-panel--confirmation .govuk-panel__body,
.cf-theme .govuk-panel--confirmation .govuk-panel__body .govuk-body,
.cf-theme .govuk-panel--confirmation .govuk-panel__body p,
.cf-theme .govuk-panel--confirmation .govuk-panel__body strong { color: var(--cf-color-button-text); }
.cf-theme .cf-theme-preview { background-color: var(--cf-color-background); color: var(--cf-color-text); }
`;
}

function themeAppearanceCss(theme: CrownFormsTheme): string {
  const rules: string[] = [];
  if (theme.tokens.appearance.headerStyle === "hidden") {
    rules.push(".cf-theme .govuk-header { display: none; }");
  } else if (theme.tokens.appearance.headerStyle === "plain") {
    rules.push(
      ".cf-theme .govuk-header { background-color: var(--cf-color-background); color: var(--cf-color-text); border-bottom: 1px solid var(--cf-color-border); }",
      ".cf-theme .govuk-header__link, .cf-theme .govuk-header__homepage-link, .cf-theme .govuk-header__product-name { color: var(--cf-color-text); }",
    );
  }
  return rules.join("\n");
}

/** CSS for the optional non-GDS/white-label shell and token-driven controls (scoped to `.cf-wl`). */
export function whiteLabelBaseCss(): string {
  return `
.cf-wl {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background-color: var(--cf-color-background, #ffffff);
  color: var(--cf-color-text, #0b0c0c);
  font-family: var(--cf-font-family, system-ui, sans-serif);
  font-size: var(--cf-font-size-base, 19px);
  line-height: var(--cf-line-height-base, 1.5);
}
.cf-wl *, .cf-wl *::before, .cf-wl *::after { box-sizing: border-box; }
.cf-wl__header { background-color: var(--cf-color-header-background, #111827); color: var(--cf-color-header-text, #ffffff); padding: 14px 0; }
.cf-wl__container { width: 100%; max-width: var(--cf-content-max-width, 960px); margin: 0 auto; padding: 0 16px; }
.cf-wl__header-inner { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.cf-wl__brand { display: inline-flex; align-items: center; gap: 10px; color: inherit; text-decoration: none; font-weight: 700; font-size: 18px; }
.cf-wl__brand:hover { text-decoration: underline; }
.cf-wl__brand img { display: block; max-height: 36px; max-width: 220px; width: auto; }
.cf-wl__service-name { font-size: 16px; opacity: 0.92; }
.cf-wl__main { flex: 1 1 auto; padding: 28px 0 40px; }
.cf-wl__footer { background-color: var(--cf-color-footer-background, #f3f2f1); color: var(--cf-color-footer-text, #0b0c0c); border-top: 1px solid var(--cf-color-border, #b1b4b6); padding: 16px 0; font-size: 14px; }
.cf-wl__footer-links { display: flex; flex-wrap: wrap; gap: 12px; margin: 0 0 6px; padding: 0; list-style: none; }
.cf-wl__skip-link { position: absolute; left: -9999px; top: 0; z-index: 100; padding: 8px 12px; background: var(--cf-color-focus, #ffdd00); color: var(--cf-color-focus-text, #0b0c0c); }
.cf-wl__skip-link:focus { left: 8px; top: 8px; }
.cf-wl h1, .cf-wl .govuk-heading-xl { font-family: var(--cf-font-heading-family, var(--cf-font-family, system-ui, sans-serif)); font-weight: var(--cf-heading-weight, 700); font-size: 32px; line-height: 1.15; margin: 0 0 18px; color: var(--cf-color-text, #0b0c0c); }
.cf-wl h2, .cf-wl .govuk-heading-l { font-family: var(--cf-font-heading-family, var(--cf-font-family, system-ui, sans-serif)); font-weight: var(--cf-heading-weight, 700); font-size: 24px; line-height: 1.2; margin: 24px 0 12px; color: var(--cf-color-text, #0b0c0c); }
.cf-wl h3, .cf-wl .govuk-heading-m, .cf-wl .govuk-heading-s, .cf-wl .govuk-fieldset__legend { font-family: var(--cf-font-heading-family, var(--cf-font-family, system-ui, sans-serif)); font-weight: var(--cf-heading-weight, 700); color: var(--cf-color-text, #0b0c0c); }
.cf-wl .govuk-body, .cf-wl p, .cf-wl .govuk-label, .cf-wl .govuk-hint, .cf-wl .govuk-list, .cf-wl .govuk-summary-list, .cf-wl .govuk-table, .cf-wl .govuk-fieldset__legend { font-family: var(--cf-font-family, system-ui, sans-serif); color: var(--cf-color-text, #0b0c0c); }
.cf-wl .govuk-hint { color: var(--cf-color-muted-text, #505a5f); }
.cf-wl .govuk-link, .cf-wl a { color: var(--cf-color-link, #1d70b8); }
.cf-wl .govuk-link:hover, .cf-wl a:hover { color: var(--cf-color-link-hover, #003078); }
.cf-wl .govuk-link:focus, .cf-wl a:focus, .cf-wl button:focus, .cf-wl .govuk-button:focus, .cf-wl .govuk-input:focus, .cf-wl .govuk-textarea:focus, .cf-wl .govuk-select:focus {
  outline: 3px solid var(--cf-color-focus, #ffdd00); outline-offset: 2px; background-color: var(--cf-color-focus, #ffdd00); color: var(--cf-color-focus-text, #0b0c0c);
}
.cf-wl .govuk-button { font-family: var(--cf-font-family, system-ui, sans-serif); background-color: var(--cf-color-button-background, #1d70b8); color: var(--cf-color-button-text, #ffffff); border: 0; border-radius: var(--cf-button-radius, 6px); box-shadow: 0 2px 0 var(--cf-color-button-shadow, #003078); padding: 10px 18px; font-weight: 600; cursor: pointer; }
.cf-wl .govuk-button:hover { filter: brightness(0.92); }
.cf-wl .govuk-button--secondary { background-color: var(--cf-color-surface, #f3f2f1); color: var(--cf-color-text, #0b0c0c); border: 1px solid var(--cf-color-border, #b1b4b6); box-shadow: none; }
.cf-wl .govuk-button--warning { background-color: var(--cf-color-error, #b91c1c); color: var(--cf-color-button-text, #ffffff); }
.cf-wl .govuk-input, .cf-wl .govuk-textarea, .cf-wl .govuk-select { font-family: var(--cf-font-family, system-ui, sans-serif); background-color: var(--cf-color-input-background, #ffffff); color: var(--cf-color-text, #0b0c0c); border: 1px solid var(--cf-color-input-border, #6b7280); border-radius: var(--cf-border-radius, 6px); padding: 8px 10px; width: 100%; max-width: 100%; }
.cf-wl .govuk-input--error, .cf-wl .govuk-textarea--error { border-color: var(--cf-color-error, #b91c1c); }
.cf-wl .govuk-error-message, .cf-wl .govuk-error-summary__title, .cf-wl .govuk-error-summary__body a { color: var(--cf-color-error, #b91c1c); }
.cf-wl .govuk-error-summary { border: 3px solid var(--cf-color-error, #b91c1c); border-radius: var(--cf-border-radius, 6px); padding: 16px; background: var(--cf-color-background, #ffffff); }
.cf-wl .govuk-back-link { color: var(--cf-color-link, #1d70b8); font-family: var(--cf-font-family, system-ui, sans-serif); }
.cf-wl .govuk-form-group { margin-bottom: 20px; }
.cf-wl .govuk-label { display: block; font-weight: 600; margin-bottom: 6px; }
.cf-wl .govuk-fieldset { border: 0; padding: 0; margin: 0 0 20px; min-width: 0; }
.cf-wl .govuk-radios__item, .cf-wl .govuk-checkboxes__item { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 8px; }
.cf-wl .govuk-summary-list__row { display: grid; grid-template-columns: minmax(160px, 35%) 1fr; gap: 12px; padding: 8px 0; border-bottom: 1px solid var(--cf-color-border, #e5e7eb); }
.cf-wl .govuk-summary-list__key { font-weight: 600; margin: 0; }
.cf-wl .govuk-summary-list__value { margin: 0; overflow-wrap: anywhere; }
.cf-wl .govuk-summary-list__actions { margin: 0; }
.cf-wl .govuk-panel--confirmation, .cf-wl__panel { background-color: var(--cf-color-surface, #f3f2f1); color: var(--cf-color-text, #0b0c0c); border-left: 6px solid var(--cf-color-success, #00703c); border-radius: var(--cf-border-radius, 6px); padding: 24px; margin-bottom: 20px; }
.cf-wl__panel--plain { border-left-color: var(--cf-color-brand, #1d70b8); }
.cf-wl__panel h1 { margin-top: 0; }
.cf-wl__reference { margin: 8px 0 0; font-size: 16px; color: var(--cf-color-muted-text, #505a5f); }
.cf-wl__reference strong { display: block; font-size: 22px; color: var(--cf-color-text, #0b0c0c); margin-top: 4px; }
.cf-wl__section { margin: 18px 0; }
.cf-wl__actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 18px; }
.cf-wl__list { margin: 8px 0 0; padding-left: 20px; }
.cf-wl__footer-text { margin: 0; }
.cf-wl--embed { min-height: 0; }
.cf-wl--embed .cf-wl__main { padding: 12px 0; }
`;
}

export function renderThemeCss(theme: CrownFormsTheme): string {
  const variables = themeCssVariables(theme);
  const root = Object.entries(variables)
    .map(([name, value]) => `${name}: ${value};`)
    .join(" ");
  const custom = sanitizeThemeCss(theme.customCss);
  return `.cf-theme { ${root} }\n${themeBaseCss()}\n${themeAppearanceCss(theme)}\n${whiteLabelBaseCss()}${custom ? `\n${custom}` : ""}`;
}

export function resolveTheme(themeInput: unknown, contextInput: ThemeContext = {}): ResolvedTheme {
  const theme = normaliseTheme(themeInput);
  const baseContext = buildThemeContext();
  const context: ThemeContext = { ...baseContext, ...contextInput };
  if (!context.serviceName) context.serviceName = context.formTitle || context.formName || "";
  if (!context.serviceTitle) context.serviceTitle = context.serviceName;
  if (!context.formTitle) context.formTitle = context.serviceName;
  if (!context.title) context.title = context.serviceName;
  if (!context.productName) context.productName = "CrownForms";
  if (!context.phase) context.phase = theme.text.phase ?? "beta";
  if (!context.phaseText) context.phaseText = theme.text.phaseText ?? DEFAULT_PHASE_TEXT;

  const resolvedText = {
    ...theme.text,
    serviceName: renderThemeTemplate(theme.text.serviceName, context) || context.serviceName || context.productName,
    productName: renderThemeTemplate(theme.text.productName, context),
    organisationName: renderThemeTemplate(theme.text.organisationName, context),
    phase: renderThemeTemplate(theme.text.phase, context) || context.phase,
    phaseText: renderThemeTemplate(theme.text.phaseText, context) || context.phaseText,
    serviceUrl: renderThemeTemplate(theme.text.serviceUrl, context),
    homepageUrl: renderThemeTemplate(theme.text.homepageUrl, context),
    skipLinkText: renderThemeTemplate(theme.text.skipLinkText, context) || "Skip to main content",
    footerText: renderThemeTemplate(theme.text.footerText, context),
    footerCopyright: renderThemeTemplate(theme.text.footerCopyright, context),
    contentLicence:
      theme.text.contentLicence === undefined ? undefined : renderThemeTemplate(theme.text.contentLicence, context),
    titleTemplate: renderThemeTemplate(theme.text.titleTemplate, context),
    footerLinks: (theme.text.footerLinks ?? []).map((link) => ({
      text: renderThemeTemplate(link.text, context),
      href: renderThemeTemplate(link.href, context),
    })),
  } as ResolvedTheme["text"];

  const titleContext: ThemeContext = {
    ...context,
    serviceName: resolvedText.serviceName,
    productName: resolvedText.productName || context.productName || "CrownForms",
    organisationName: resolvedText.organisationName ?? context.organisationName ?? "",
    title: resolvedText.serviceName,
  };
  const template = theme.text.titleTemplate?.trim() || "{{serviceName}} - CrownForms";
  const documentTitle = renderThemeTemplate(template, titleContext).replace(/\s+-\s+$/, "").trim() || resolvedText.serviceName;

  return {
    id: theme.id,
    name: theme.name,
    builtIn: Boolean(theme.builtIn),
    tokens: theme.tokens,
    text: resolvedText,
    context,
    ...(theme.customCss ? { customCss: theme.customCss } : {}),
    documentTitle,
    css: renderThemeCss(theme),
    variables: themeCssVariables(theme),
  };
}

/** Resolve a theme assignment with group/container inheritance and placeholder merging. */
export function resolveAssignedTheme(input: {
  themes: readonly CrownFormsTheme[];
  serviceThemeId?: string | null;
  groupThemeId?: string | null;
  form?: FormDefinition | null;
  formId?: string;
  groupName?: string;
  groupPlaceholders?: ThemePlaceholderValues;
  servicePlaceholders?: ThemePlaceholderValues;
  now?: Date;
}): ResolvedTheme {
  const themeId = input.serviceThemeId || input.groupThemeId || DEFAULT_THEME_ID;
  const theme =
    input.themes.find((candidate) => candidate.id === themeId) ??
    input.themes.find((candidate) => candidate.id === DEFAULT_THEME_ID) ??
    DEFAULT_GDS_THEME;
  const placeholders = {
    ...(input.groupPlaceholders ?? {}),
    ...(input.servicePlaceholders ?? {}),
  };
  const context = buildThemeContext({
    form: input.form,
    formId: input.formId,
    groupName: input.groupName,
    placeholders,
    ...(input.now ? { now: input.now } : {}),
  });
  const resolved = resolveTheme(theme, context);
  return {
    ...resolved,
    context: {
      ...resolved.context,
      themeId: theme.id,
      themeName: theme.name,
      inherited: input.serviceThemeId ? "service" : input.groupThemeId ? "group" : "default",
    },
  };
}
