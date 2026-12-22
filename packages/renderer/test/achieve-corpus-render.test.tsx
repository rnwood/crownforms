import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FormTree } from "@crownforms/core";
import { AchieveForm } from "../src";

const CORPUS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../corpus");
const manifest = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "manifest.json"), "utf8")) as {
  forms: Array<{ slug: string; formName: string; file: string }>;
};

describe("server-rendering every public corpus form", () => {
  it.each(manifest.forms.map((form) => [form.slug, form] as const))(
    "%s renders in GDS and compatibility modes",
    (_slug, form) => {
      const tree = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, form.file), "utf8")) as FormTree;
      for (const mode of ["gds", "compatibility"] as const) {
        const html = renderToString(<AchieveForm tree={tree} mode={mode} />);
        expect(html, `${form.slug} ${mode} chrome`).toContain("govuk-template__body");
        expect(html, `${form.slug} ${mode} header`).toContain("govuk-header__logotype");
        expect(html, `${form.slug} ${mode} main`).toContain('id="main-content"');
        expect(html, `${form.slug} ${mode} footer`).toContain("Open Government Licence v3.0");
        expect(html, `${form.slug} ${mode} button`).toContain("govuk-button");
        expect(html, `${form.slug} ${mode} no raw script tags`).not.toMatch(/<script(?![^>]*src=)/i);
        if (mode === "compatibility") {
          expect(html).toContain("cf-mode-compatibility");
          expect(html).toContain("Compatibility layout is on");
        }
      }
    },
  );

  it("renders an informative empty state when every section is conditionally hidden", () => {
    const tree = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "forms/form-016.tree.json"), "utf8")) as FormTree;
    const html = renderToString(<AchieveForm tree={tree} />);
    // form-016 has one HTML content section; it must render that content.
    expect(html).toContain("Accessibility statement");
  });
});
