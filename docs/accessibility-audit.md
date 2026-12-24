# WCAG 2.2 AA audit report and evidence

Snapshot: **24 December 2026**. Scope: public form (`FormRenderer`/`ServerFormRenderer`/host public pages), embedded form, admin console and designer surfaces. Status: **automated evidence passes; manual audit sign-off remains open** (requires a human accessibility specialist and real assistive-technology sessions).

## Automated evidence

| Check | Command | Result |
| --- | --- | --- |
| Renderer unit/accessibility tests | `pnpm --filter @crownforms/renderer test` | 10 files / 60 tests passing |
| Host CSS/focus/contrast guards | `pnpm --filter @crownforms/host test -- --run test/accessibility.test.ts` | passing |
| Playwright axe WCAG 2.2 AA journey (public form, validation, check answers, confirmation, embed, mobile 320px, admin examples dialog, designer condition dialog) | `pnpm --filter @crownforms/host exec playwright test e2e/accessibility.spec.ts` | 4/4 passing |
| Visual regression baselines (public form, validation error, check answers) | `pnpm --filter @crownforms/host exec playwright test e2e/visual.spec.ts` | 1/1 passing against committed snapshots |

The axe run uses tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` and fails on `critical`/`serious` violations. It includes keyboard focus movement to the error summary, focus-visible styling checks, error summary link focus, Escape/Enter dismissal, reflow at 320px, embedded form and dialog scans.

Fixed during this work: the default theme's `.cf-theme .govuk-body` colour rule overrode GOV.UK confirmation panel body text, producing a serious contrast violation (`#0b0c0c` on `#00703c`). The theme CSS now explicitly keeps `.govuk-panel--confirmation` descendants at the contrasting panel text colour and the axe journey passes.

## Manual WCAG 2.2 AA checklist (pending human sign-off)

Owner: accessibility lead / service owner (to be recorded in the release ticket). Date: ________. Auditor: ________. Build/commit: ________.

1. **Keyboard only:** complete a public form, embed and `/login` using Tab/Shift+Tab/Enter/Space/Escape. Every control, summary link, dismiss button, upload remove button, `allowOther` companion input and admin dialog is reachable and operable in reading order.
2. **Focus visible:** confirm a clearly visible indicator at every stop, including buttons, links, inputs, summary links, dismiss controls, admin sidebar/top bar and dialogs; sticky chrome must not obscure focused elements.
3. **Errors:** submit empty required fields; focus moves to "There is a problem"; each summary link moves focus to its field; errors have `aria-describedby`; Escape and close dismiss non-blocking alerts without removing inline errors; resubmitting restores the summary.
4. **Zoom/reflow:** at 200% browser zoom and 320px viewport (and 400% desktop), no horizontal scrolling on public form, check answers, confirmation, embed, login or admin pages; no clipped text or unusable controls.
5. **Screen reader spot check (NVDA/VoiceOver):** programmatic names on all controls (including visually hidden labels), grouped legends, hints/errors read with controls, confirmation panel announced, landmarks and skip link working.
6. **Autofill:** identity, email, phone, address/postcode, date of birth and password fields receive sensible suggestions; password fields never use `autocomplete="off"`.
7. **Touch/mobile:** on a real device, actions fire on release (not touch-down), targets are usable, uploads/choices remain reachable and orientation changes preserve layout.
8. **Contrast and non-colour cues:** normal text 4.5:1, large text 3:1, UI/focus indicators 3:1; links distinguishable beyond colour; statuses include text.
9. **Content structure:** one logical `h1` per page/section, descending headings, semantic lists, no empty headings/landmarks, embedded frames keep a meaningful title.
10. **New field types:** render and complete email/phone/url/password/range/rating/ranking/matrix/address/signature/payment/image controls with keyboard and screen reader; confirm canvas signature has an accessible alternative/instructions consistent with the product's assisted-digital policy.
11. **Themes and locales:** check the default GDS theme and at least one custom theme; check English and Welsh translation fixture; check an RTL (`ar`) fixture for direction and reading order.
12. **Admin data tables:** confirm row actions are labelled with their row context, dialogs trap/restore focus, and destructive actions have confirmation/undo semantics appropriate to risk.

## Open remediation / limitations

- Manual audit and sign-off above must be completed before claiming certification.
- Native signature canvas and map/coordinate controls need a documented assisted-digital/manual-alternative policy.
- Visual regression baselines are currently generated on Windows (`*-chromium-win32.png`); CI on Linux must regenerate baselines in its pinned image or run the visual job in a Windows/container-matched environment.
