import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HOST_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const RENDERER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../renderer/src");

function read(...segments: string[]): string {
  return fs.readFileSync(path.join(...segments), "utf8");
}

describe("accessibility CSS regressions", () => {
  it("never removes focus outlines and provides visible focus styles", () => {
    const rendererCss = read(RENDERER_SRC, "styles.css");
    const hostCss = read(HOST_SRC, "client", "host-client.css");
    for (const css of [rendererCss, hostCss]) {
      expect(css).not.toMatch(/outline\s*:\s*(none|0)\b/i);
      expect(css).toMatch(/:focus-visible/);
    }
    expect(rendererCss).toContain(".cf-error-summary__dismiss:focus-visible");
    expect(rendererCss).toContain("overflow-wrap");
    expect(hostCss).toContain("scroll-margin-top");
    expect(hostCss).toContain("cf-embed-shell");
  });

  it("keeps landmark, skip-link and hidden-label handling in the renderers", () => {
    const page = read(RENDERER_SRC, "layout", "GovUkPage.tsx");
    expect(page).toContain("<header");
    expect(page).toContain("<main");
    expect(page).toContain("<footer");
    expect(page).toContain("govuk-skip-link");

    const formField = read(RENDERER_SRC, "form", "FormField.tsx");
    expect(formField).toContain("govuk-visually-hidden");
    expect(formField).toContain("autoComplete");
    expect(formField).not.toContain('autoComplete="off"');

    const achieveFields = read(RENDERER_SRC, "achieve", "fields", "TextFields.tsx");
    expect(achieveFields).toContain("fieldAutocomplete");
    expect(achieveFields).not.toContain('"off"');

    const achieveRenderer = read(RENDERER_SRC, "achieve", "AchieveFormRenderer.tsx");
    expect(achieveRenderer).toContain('id="main-content"');

    const embed = read(HOST_SRC, "client", "EmbeddedFormApp.tsx");
    expect(embed).toContain("<main");
  });
});
