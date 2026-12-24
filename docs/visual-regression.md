# Visual regression and screenshot baselines

Playwright visual regression baselines protect the key public form journeys from accidental CSS/markup regressions.

## Location and command

- Spec: `packages/host/e2e/visual.spec.ts`
- Baselines: `packages/host/e2e/visual.spec.ts-snapshots/*.png`
- Run: `pnpm test:visual` (or `pnpm --filter @crownforms/host exec playwright test e2e/visual.spec.ts`)
- Refresh baselines after an intentional UI change: `pnpm --filter @crownforms/host exec playwright test e2e/visual.spec.ts --update-snapshots`

The spec publishes a fixed form (`visual-regression-e2e`) and captures full-page screenshots at 1280×900 for:

1. `public-form.png` — initial public form with standard GDS chrome and the save/resume details region.
2. `validation-error.png` — required-field validation state with focused error summary and inline errors.
3. `check-answers.png` — check-your-answers summary before submission.

The confirmation panel is covered by axe tests rather than a pixel baseline because the generated reference number varies per submission; mask the reference element if adding a confirmation screenshot.

## Baseline policy

- Playwright appends the platform suffix (currently `-chromium-win32.png`). Baselines are environment-sensitive: generate them on the same OS/browser/font stack used by CI (prefer a pinned Playwright container) and review diffs before updating.
- Fix flaky rendering sources (animations disabled, network idle, fixed test data) rather than loosening the threshold. Current diff allowance is Playwright default with `animations: "disabled"`.
- Existing axe/keyboard/reflow coverage stays in `packages/host/e2e/accessibility.spec.ts`; visual baselines complement, not replace, those checks.
- Do not update snapshots to hide an unintended regression: inspect the diff image/actual/expected files Playwright writes under `test-results/`.

## Current evidence (24 December 2026)

- Baseline generation: `pnpm exec playwright test e2e/visual.spec.ts --update-snapshots` wrote three snapshots (public form ~65 KB, validation error ~83 KB, check answers ~78 KB).
- Verification run without updates: `1 passed`.
