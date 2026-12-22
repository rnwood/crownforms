# CrownForms designer

The designer is a Fluent UI React Components v9 workspace inside the playground. It starts from the real AchieveForms definitions in the corpus and supports inspecting, editing, and creating new single-form definitions. It is lazy-loaded from `?view=designer` so the citizen-facing GDS preview keeps a smaller bundle.

## Opening the designer

- From the landing page choose **Inspect** on any corpus row.
- From the GDS preview choose **Open designer** in the playground controls.
- Deep link: `/?form=form-006&view=designer` (optionally add `mode=compatibility`).

The workspace has three panes:

1. **Structure** — a filterable Fluent `Tree` of sections, fields and resolved subform children. Branch and leaf icons plus tinted badges show node kind/type. Selecting a node drives the inspector.
2. **Inspector** — Fluent tabs for **Overview**, **Logic & validation**, **Choices** and **JSON**, with read-only inspection notes (for example a label that looks like an internal camelCase data name, missing dataName, active HTML in source content, or a missing subform).
3. **Live preview** — the engine running the current working definition with no page chrome, in GDS or compatibility mode. It updates from a deferred copy of the working tree so typing stays responsive. Preview submissions are local mock submissions.

## Editing existing forms

Edits are applied to a working copy in memory. The source corpus files are never written by the browser.

- **Overview**: section name; root form/service name and description; field label, `dataName`, field type, help text, required/read-only/hidden/summary switches, default value, choice/HTML content; subform definition (`formId`), display name and repeatable flag. HTML and static-text fields expose an editable content box, sanitised by the renderer at preview time.
- **Structure actions**: add a field to the selected section (unique `newFieldN` data name), add a root section, delete a field or section (last section is protected), move a field up or down. Deleting or moving is reflected in selection.
- **Field type changes**: switching types seeds sensible defaults — choices for radio/checkbox/select, HTML content for HTML/static text, repeat settings for subforms, upload limits for uploads. Switching to subform selects the first loaded subform if one exists.
- **Choices**: add, delete and rename choices (label and stored value); switch `allowMultiple`, `allowOther`, list source and select placeholder.
- **Subforms**: subforms are loaded from the definition tree and edited through the same inspector. Because subforms live once per `formId`, editing fields inside a shared subform changes that definition within the current working document (all references in the same document see the edit).

## Formula editor

Every condition property (`displayCondition`, `mandatoryCondition`, `readonlyCondition`, `validationCondition`; section `displayCondition` and `validation`) uses the same editor component.

### Syntax highlighting

`ExpressionEditor` overlays a transparent `<textarea>` on a synchronised `<pre>` rendering highlighted spans:

- `{tokens}` — blue token chips
- strings — green
- keywords/operators such as `and`, `or`, `is`, `icontains` — purple
- function names before `(` — blue bold
- numbers, operators and punctuation each have distinct colours

The editor exposes `aria-label="<label> formula"` and is keyboard-friendly. Validation runs on every change through the core compiler; malformed formulas show the syntax error message without throwing.

### Context-aware autocomplete

Autocomplete is driven by the caret and surrounding text:

- Inside `{...}` it searches the available identifiers for the current form: every leaf field token (including nested subform paths such as `landlordDetails/postcode`), both raw and `:display` choice modifiers, built-ins (`today`, `current_time`, `current_date`, `product1`, `form_name`) and query tokens. Path matches rank above label-only matches, so typing `{con` proposes `{contact}` before unrelated tokens whose description contains "context".
- After an operand (for example once `}` has been typed), word prefixes propose operators (`and`, `or`, `is`, `isnt`, `icontains`, `matches`, comparisons, etc.) with plain-language explanations.
- At operand positions word prefixes propose functions (`if(`, `count(`, `dayName(`, `startsWith(`, etc.), matching tokens and boolean literals/`not`.
- `ArrowUp`/`ArrowDown` moves through proposals, `Enter`/`Tab` accepts, `Escape` closes. Selecting a proposal replaces the active token/word and restores the caret after the update.

### Integrated formula help

Below the editor, a compact Fluent `TabList` provides:

- **Fields & tokens** — clickable identifier chips that insert `{token}` at the caret.
- **Functions** — signature, description and click-to-insert for each supported function.
- **Operators** — symbol and semantics, including the AchieveForms shared `and`/`or` precedence warning; click to insert.
- **Examples** — common working formulas, click to insert.

The panel also shows live **Valid expression** / syntax-error status, function and token counts, and the current evaluation result (`Currently: true/false/...`) resolved against the live preview engine's current values.

### Visual expression builder

The **Visual builder** button opens a Fluent `Dialog` that parses the current formula into a recursive tree and generates plain AchieveForms syntax.

Supported structure:

- **Groups** with mode **All conditions (and)**, **Any condition (or)** or **Negated (not)**. Groups can be nested arbitrarily via **Add nested group**; each nested group can be removed independently. Switching a group to Negated keeps its first child and wraps it in `not (...)`.
- **Conditions** consisting of a left operand, an operator and (for non-boolean operators) a right operand.
- **Operands** are typed:
  - **Identifier** - selected from the available field/token identifiers (with searchable labels).
  - **Value** - free text or numbers; quoted automatically.
  - **Boolean literal** - `true` or `false`, emitted unquoted.
  - **Function call** - selected from the function catalog with typed arguments. Each argument is itself an operand, so calls can nest (for example `round(sum({price}, {fee}), 2)` or `if({subscribe}, {email}, '')`). `concat`/`sum`/`round`/`dateFormat`/`datediff` show optional arguments with add/remove controls; fixed-arity functions show the required arguments. Comparisons belong at the condition level (for example left operand `count({items})`, operator `>`, right operand `0`), not inside a function argument. If a function argument needs a condition, switch that argument to **Condition**.
  - **Condition** - an embedded comparison or nested group, enabling expressions such as `if({a} is 'x', 'yes', 'no')`.
  - **Calculation** - arithmetic (`+`, `-`, `*`, `/`, `%`) over nested operands, for example `({amount} + '10') > '100'`.
  - **Negated value** - a leading `!` over a nested operand, preserving vendor expressions such as `{x} is not ''`.
- **Operators** include equality/inequality, containment and case-insensitive containment and negations, regex `matches`, membership (`in`/`notin`), numeric/date comparisons, **is true** (use a boolean function call or identifier directly, e.g. `startsWith({postcode}, 'CH')`), **is false** (negated boolean result) and AchieveForms postfix operators `hasnovaluelist`/`hasvaluelist`.

The builder parses existing formulas into its tree rather than treating them as plain text. The pure parser/renderer (`parseFormulaForBuilder` → `nodeToExpression`) is covered by `apps/playground/test/formula-builder.test.ts`, which:

- round-trips hand-written examples covering groups, mixed `and`/`or`, negation, function calls, condition operands, calculations, membership, booleans and `is not`;
- runs over **every conditional expression** across all corpus root forms and subforms (1,033 expressions) and verifies each one parses, regenerates valid syntax, compiles, and re-parses to a stable expression. The test asserts 100% coverage of the checked-in corpus.

Generated syntax is canonical (for example `=` becomes `is`, values are quoted, group boundaries are parenthesised), so an existing formula may look different after applying even though its semantics are preserved. If a future formula uses syntax outside the supported grammar, the dialog warns, starts with a blank condition, and leaves the original untouched unless the user applies the replacement; the code editor remains the escape hatch.

## Drafts, import and export

- **Save draft** writes the current working tree to `localStorage` under `crownforms.designer.drafts.v1`. Drafts are listed first in the form picker and get URL slugs like `draft:AF-Form-…`.
- **Preview form** auto-saves unsaved edits as a draft before opening the normal GDS preview, so preview always reflects the working copy. A clean corpus document previews directly.
- **New form** creates a new AchieveForms-style definition with generated `AF-Form`, `AF-Section`, `AF-Field` and category ids, a first section and one starter text question. It is saved as a draft immediately and opened in the designer.
- **Import** accepts either `{ root, subforms }` JSON trees or a single AchieveForms definition with `formName` and `sections` (subforms optional). Imported documents become drafts.
- **Export** downloads the current working tree as `<form-name>.achieve.json`.
- **Discard changes** reloads the last saved draft (or the original corpus tree). **Delete draft** removes a local draft and returns to the landing page.
- Leaving or switching forms with unsaved changes asks for confirmation.

## Files

- `apps/playground/src/DesignerPage.tsx` — workspace, mutation helpers, draft actions and inspector panels.
- `apps/playground/src/designer-model.ts` — tree/flat node model, locators, filter, statistics and formula token collection.
- `apps/playground/src/designer-store.ts` — generated ids, blank AchieveForms section/field/form templates, localStorage drafts.
- `apps/playground/src/ExpressionEditor.tsx` — highlighted editor, autocomplete, formula help, recursive visual builder, Operand/Condition/Group editors.
- `apps/playground/src/FluentSelect.tsx` — Fluent `Menu` + `Button` select control used throughout the designer (chosen over Fluent `Dropdown` after pointer clicks were lost to a focus re-render edge case in the current React 19 / Fluent 9 combination).
- `apps/playground/e2e/playground.spec.ts` — browser flows for editing, nested builder, new form, drafts/export and preview.

## Current limits

- One root definition at a time; there is no visual multi-form service graph or AchieveForms process/stage editor.
- Draft persistence is per browser; there is no server-side draft store, revision history or merge UI.
- JSON tab is read-only; edits happen via structured controls.
- Formula builder covers the existing-expression grammar above; unusual forms can always fall back to the code editor.
- The designer still edits AchieveForms definitions and formula syntax. GOSS iCM and Jadu XFP inputs are converted into neutral forms and rendered by `NeutralFormRenderer`; neutral-native designer authoring and vendor export are the next step. See [`neutral.md`](neutral.md).
- Local drafts are test fixtures for development. Export JSON if you need a durable, portable copy.
