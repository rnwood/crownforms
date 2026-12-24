import { describe, expect, it } from "vitest";
import {
  DEFAULT_GDS_THEME,
  buildThemeContext,
  normaliseTheme,
  renderThemeCss,
  renderThemeTemplate,
  resolveAssignedTheme,
  resolveTheme,
  sanitizeThemeCss,
  themeCssVariables,
  type CrownFormsTheme,
  type FormDefinition,
} from "../src";

function sampleForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "housing-form",
    name: "Housing form",
    title: "Housing repair request",
    sections: [],
  };
}

describe("flexible themes", () => {
  it("keeps GDS defaults and produces stable CSS variables", () => {
    const theme = normaliseTheme({});
    expect(theme.tokens.colors.brand).toBe("#1d70b8");
    expect(theme.tokens.appearance.headerStyle).toBe("gds");
    expect(theme.text.productName).toBe("");
    const resolved = resolveTheme(DEFAULT_GDS_THEME, { serviceName: "Housing repair request" });
    expect(resolved.id).toBe("gds");
    expect(resolved.text.serviceName).toBe("Housing repair request");
    expect(resolved.documentTitle).toBe("Housing repair request - CrownForms");
    expect(resolved.variables["--cf-color-brand"]).toBe("#1d70b8");
    expect(resolved.css).toContain("--cf-color-button-background: #00703c");
    expect(resolved.css).not.toContain("@import");
  });

  it("sanitises unsafe CSS values, URLs and custom CSS", () => {
    const theme = normaliseTheme({
      name: "Unsafe input",
      tokens: {
        colors: { brand: "red;}</style><script>alert(1)</script>", headerBackground: "rgb(1, 2, 3)" },
        appearance: { logoUrl: "javascript:alert(1)", faviconUrl: "data:image/png;base64,AAAA" },
      },
      customCss: "@import url('https://evil.test/x.css'); .x { background: url(javascript:alert(1)); color: red } </style><script>alert(1)</script>",
    });
    expect(theme.tokens.colors.brand).toBe("#1d70b8");
    expect(theme.tokens.colors.headerBackground).toBe("rgb(1, 2, 3)");
    expect(theme.tokens.appearance.logoUrl).toBeUndefined();
    expect(theme.tokens.appearance.faviconUrl).toBe("data:image/png;base64,AAAA");
    expect(theme.customCss).not.toContain("@import");
    expect(theme.customCss).not.toContain("javascript:");
    expect(theme.customCss).not.toContain("</style>");
    expect(sanitizeThemeCss("color: red; behavior: url(x)")).toBe("color: red;");
    expect(theme.tokens.colors.headerBackground).toBe("rgb(1, 2, 3)");
  });

  it("renders placeholders and resolves group/service inheritance", () => {
    const brandTheme: CrownFormsTheme = normaliseTheme(
      {
        id: "council",
        name: "Council brand",
        tokens: {
          colors: { brand: "#005a9c", headerBackground: "#ffffff", headerText: "#102a43" },
          appearance: { headerStyle: "plain", logoUrl: "https://example.test/logo.png", logoAlt: "Example Council" },
        },
        text: {
          serviceName: "{{directorate}} — {{serviceName}}",
          organisationName: "{{organisationName}}",
          productName: "{{organisationName}}",
          phase: "beta",
          phaseText: "{{organisationName}} beta service",
          titleTemplate: "{{serviceName}} | {{organisationName}}",
          footerText: "{{organisationName}} · {{year}}",
          contentLicence: "© {{organisationName}} {{year}}",
        },
        customCss: ".govuk-button { letter-spacing: 0.01em; }",
      },
      { id: "council" },
    );
    const groupTheme = normaliseTheme({ id: "group", name: "Group theme", tokens: { colors: { brand: "#123456" } } }, { id: "group" });
    const age = new Date("2026-12-24T12:00:00Z");

    const fromDefault = resolveAssignedTheme({
      themes: [DEFAULT_GDS_THEME, brandTheme, groupTheme],
      form: sampleForm(),
      now: age,
    });
    expect(fromDefault.id).toBe("gds");
    expect(fromDefault.text.serviceName).toBe("Housing repair request");
    expect(fromDefault.context.inherited).toBe("default");

    const fromGroup = resolveAssignedTheme({
      themes: [DEFAULT_GDS_THEME, brandTheme, groupTheme],
      groupThemeId: "group",
      groupPlaceholders: { organisationName: "Example Council" },
      groupName: "Housing",
      form: sampleForm(),
      now: age,
    });
    expect(fromGroup.id).toBe("group");
    expect(fromGroup.tokens.colors.brand).toBe("#123456");
    expect(fromGroup.context.inherited).toBe("group");
    expect(fromGroup.text.serviceName).toBe("Housing repair request");

    const fromService = resolveAssignedTheme({
      themes: [DEFAULT_GDS_THEME, brandTheme, groupTheme],
      serviceThemeId: "council",
      groupThemeId: "group",
      groupPlaceholders: { organisationName: "Example Council", directorate: "Group directorate" },
      servicePlaceholders: { directorate: "Housing" },
      form: sampleForm(),
      groupName: "Housing",
      now: age,
    });
    expect(fromService.id).toBe("council");
    expect(fromService.context.inherited).toBe("service");
    expect(fromService.text.serviceName).toBe("Housing — Housing repair request");
    expect(fromService.text.organisationName).toBe("Example Council");
    expect(fromService.text.productName).toBe("Example Council");
    expect(fromService.text.phaseText).toBe("Example Council beta service");
    expect(fromService.text.footerText).toBe("Example Council · 2026");
    expect(fromService.text.contentLicence).toBe("© Example Council 2026");
    expect(fromService.documentTitle).toBe("Housing — Housing repair request | Example Council");
    expect(fromService.css).toContain("--cf-color-brand: #005a9c");
    expect(fromService.css).toContain("letter-spacing");
    expect(fromService.context.directorate).toBe("Housing");
    expect(fromService.tokens.appearance.headerStyle).toBe("plain");
    expect(fromService.tokens.appearance.logoUrl).toBe("https://example.test/logo.png");
  });

  it("omits content licence when unset and supports template helpers", () => {
    const resolved = resolveTheme(DEFAULT_GDS_THEME, buildThemeContext({ form: sampleForm(), now: new Date("2026-12-24T00:00:00Z") }));
    expect(resolved.text.contentLicence).toBeUndefined();
    expect(resolved.context.year).toBe("2026");
    expect(renderThemeTemplate("Hello {{name}} {{missing}}!", { name: "Ada" })).toBe("Hello Ada !");
    const css = renderThemeCss(
      normaliseTheme({
        name: "Hidden header",
        tokens: { appearance: { headerStyle: "hidden", showFooter: false, showPhaseBanner: false } },
      }),
    );
    expect(css).toContain(".cf-theme .govuk-header { display: none; }");
    expect(themeCssVariables(normaliseTheme({}))["--cf-font-family"]).toContain("GDS Transport");
  });
});
