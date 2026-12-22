# Service Designer

The default host embeds the reusable Fluent UI v9 **Service Designer** from `@crownforms/designer`. It edits each service's flow (stages, routes, conditions and flow actions) and the Service Designer form trees behind its form steps (sections, fields, choices, conditions, lookups, subform references and form metadata), publishing both together as immutable `crownforms/form` versions.

Open the service from the combined **Services & flows** grid (click a service row or use its **…** menu), from **New form**, or from **Import example** on `/admin/forms`. Direct routes are `/admin/designer?form=<id>`, `/admin/designer?new=1` and `/admin/designer?import=1` (after choosing an example or fetching a public URL). Everything runs in the browser against the host admin API; nothing is uploaded to a third party.

## Header and tabs

The editor has one compact header with a back link to **Services & flows**, the service title and toolbar actions (Preview, Import JSON, Export tree, Reset and Publish new version). Tabs use icons and compact labels that wrap when needed:

- **Flow** (first and default) — the React Flow (`@xyflow/react`) node canvas and step inspector. Each stage is a draggable node with connection handles for the default next step and conditional routes, plus obvious node actions: **Edit form** (form steps), **Edit step**, **Add route** and **Add action**. The inspector edits step titles, Crown Expression conditions, fallback next steps, flow routes (order, label, condition and target) and flow actions (title, type, condition and JSON configuration); connectors can also be selected and edited on the canvas. **Add condition/redirect/action stage** adds a stage after the selected step, **Auto layout** re-arranges the graph, and the canvas includes zoom/fit controls and a minimap. Form steps open **Edit form** to jump into the form editor for that step's section; **Back to flow** returns to the flow editor with the step still selected. The flow editor uses Crown Expression syntax for stage conditions, route conditions and action guards.
- **Form editor** — the Service Designer inspector and live preview workspace for the form step's questions and conditions, with **Back to flow** at the top.
- **Form details** — form ID, name, description, version label and status, plus flow stage count.
- **Versions** — inline version history with sections/fields and flow stage/route/action counts, plus actions to switch the current version.
- **Access & settings** — form access, inherited top-level/container permissions (with links to edit them) and settings.
- **Embed** — iframe and `<crownforms-form>` web-component instructions for the published form.

The console sidebar collapses automatically to an icon rail in the editor; selecting a structure item or navigation link leaves the workspace room to fill the viewport.

## Flow editor

Opening any service (or any version) lands on the **Flow** tab. The flow is the service people complete, so it is edited before the form questions:

- Each stage is a React Flow node showing its type, title, ID, section, condition, action badges and route count, with obvious buttons on the node itself. Drag nodes to arrange them, drag between handles to change or add routes, and use the canvas controls to zoom, fit and navigate the minimap.
- Selecting a step opens the **Flow inspector**. For form steps, **Edit form** switches to the **Form editor** tab with that section selected and shows the step name in the toolbar context; **Back to flow** returns with the step still selected.
- Adding or deleting sections in the form editor keeps the flow in sync: form stages follow section additions/removals/renames, while custom condition/redirect/action stages, routes and actions are preserved.
- Publishing saves the edited flow and form together using the same section-id and link reconciliation rules as before. Version summaries and the service detail page **Flow** tab show the persisted flow stages, routes, conditions and actions.

## Structure and inspector

The **Form editor** tab shows the selected item's properties on the left and the **Live preview** on the right.

- The inspector header shows `Section:`, `Field:` or `Subform:` with the item name and an outlined **Show structure** icon.
- Clicking **Show structure** opens a floating **Structure** panel over the same space as the inspector. It lists the form's sections, fields and resolved subform children, with a filter by label, data name or type, expand/collapse controls and node counts.
- Selecting a row in the structure tree closes the overlay and shows that item's properties. The inspector has **Overview**, **Logic & validation**, **Choices** (for choice fields) and **JSON** tabs.
- **Section** properties cover the section name, display and validation conditions and validation message. Root sections show the root form name/description; subform sections show and edit the subform definition's own name/description instead, so root metadata cannot be edited from a subform section.
- **Field** properties cover label, data name, field type, help text, mandatory/read-only/hidden/summary flags, typed options (`prefix`, `suffix`, `decimalPlaces`, `inputMaskPlaceholder`, `dateFormat`, `timeFormat`, `displayStyle` and range controls), default value settings, lookup settings (`lookup`, `listSource`), subform reference/repeat settings (repeatable, minimum/maximum repeats and messages) and choice label/value pairs for radio, checkbox and select fields.
- The field type picker supports all Service Designer types including `hidden`, `password`, `range` and `spacer`. Changing type prompts before clearing properties that do not apply to the new type (for example `children` when leaving subform, `lookup` on non-lookup fields, `listOfValues` when leaving a choice field, or upload/date/number-specific props).
- **Subform** fields can be inspected and edited through the same inspector, including their loaded subform definitions. The subform definition picker lists loaded subforms and offers **Create new subform…**; unlinked subform fields show guidance and quick **Create new subform** action. The inspector can also edit the linked subform name/description, clone the subform and add a field or section to it.
- **Structure** panel includes subform definition tools: create a new subform definition with a generated unique `AF-Form-*` id, clone an existing definition with fresh ids, edit its name/description and add a section to it. Adding a field or section from the preview or inspector targets the owning form (root or the selected subform) rather than always the root; duplicate dataName checks are scoped to that owning form. `addRootSection` accepts a target form reference.
- **Data name** edits are applied with **Apply data name** (or Enter/blur) and rewrite references across the owning form and all forms/subforms: Achieve `{oldName}` tokens, nested `{subform/oldName}` / `{subform:oldName}` paths where applicable, `{oldName:display}`/`:label` suffixes and Crown identifiers in condition/default/validation/formula props. String literals and partial-word matches are preserved, and alias/extension metadata is updated when present.
- **Default value editor** exposes default type (`specific`, `text`, `today`, `expression`) mapped to `defaultValue`, `defaultValueText` and `defaultType`. Expression defaults can be edited in a validated Service Designer expression dialog with completion and help.
- **Advanced properties** on field and section overviews provides a validated JSON editor for the preserved raw Service Designer props (`extensions.achieve.properties` on conversion), with apply/reset and clear parse errors. Applying replaces the raw properties object so removed keys are removed; conversion writes the result back into props/extensions.
- **Choices** editor includes move up/down controls, a per-choice `disabled` toggle, and bulk paste/import (one choice per line, `label|value` or a plain label that generates a stored value). Existing extra choice properties are preserved when labels, values, disabled state or order change.
- Fields and sections can be moved up or down; added/deleted as appropriate; new items are selected automatically, highlighted in the preview and scrolled into view. No follow-up notice is needed.

## Live preview

The preview renders the current tree through the Service Designer renderer with every section and field visible, including elements hidden at runtime.

- Hidden sections and fields are shown inside a dashed, shaded panel with a subtle eye-off icon at the top right. Hovering, focusing or clicking the icon shows a tooltip with the reason (for example the failing display condition). A **Show hidden fields** switch in the preview toolbar (on by default) hides or restores them; elements become normal preview content as soon as their condition is satisfied.
- Clicking a preview field or section selects the matching item in the inspector. The currently selected field or section is highlighted in the preview; selecting from the structure tree scrolls it into view. Hidden nested subform children are highlighted too.
- The preview toolbar contains:
  - **Show hidden fields** switch;
  - **Inspect live form state** toggle, which replaces the preview with the live engine inspector for the same preview instance (diagnostics, values, validation errors and summary model); answers are preserved when switching back;
  - a split **Add field** / **Add section** dropdown (primary action adds a field to the owning section; the arrow menu offers Add field or Add section);
  - an icon-only **Reset preview** button that clears preview state and returns from the inspector to the form.

## Conditions and expressions

All conditions use the unified condition dialog:

- **Logic & validation** lists each condition (display, required, read-only and custom validation for fields; display and validation for sections) as a compact card showing only its current formula or a **Not set** state. Select **Edit** to open the condition dialog; **Cancel** discards draft changes, **Apply condition** saves them and **Remove condition** clears the rule.
- The dialog has two modes on the same draft:
  - **Formula editor** — a CodeMirror 6 editor with dialect-aware syntax highlighting, inline error squiggles, undo/redo and caret-anchored, context-sensitive completion. Completion opens while typing, inside `{field}` tokens and after `(`, `,` or `{`, or on demand with **Ctrl+Space**; it ranks field paths (including nested `landlordDetails/postcode` paths), functions and operators, and function entries show their parameter list. Accepting a function inserts balanced brackets and moves straight into the first argument. A signature tooltip shows the enclosing call, highlights the active parameter and explains it; the caret-help bar beneath the editor explains whatever field, function, operator or literal the insertion point is on, with the current value where it can be resolved. Live validation shows an error message, a "Currently" result where values are available, and formula help tabs for fields & tokens, functions, operators and examples.
  - **Visual builder** — parses the current expression into nested ALL/ANY/NOT groups, comparisons, function calls, calculations and (in Crown Expression mode) list literals, edits the tree in place and writes generated text back to the same draft. Switching modes keeps the draft; **Apply condition** saves it.
- In Service Designer the editor uses the Service Designer dialect (`{field}` tokens, `is`/`isnt`, Service Designer function names and its `and`/`or` precedence).

## Import, export and publishing

- **New form** starts a blank Service Designer definition.
- **Import JSON** loads an inline Service Designer tree (`{ root, subforms }`) or single form definition.
- **Export tree** downloads the working definition as a JSON tree.
- Loading an existing form and publishing both use `exportToAchieveTreeWithIssues`. Export issues (severity, code, message and path) are listed in a **Export issues** warning/error bar above the designer rather than silently dropped. Publishing with export warnings asks for confirmation; export errors block publishing until fixed.
- **Publish new version** saves the working form tree and flow as an immutable `crownforms/form` version with an optional version label. Existing forms preserve original section ids (matched by id, then title) and custom flow stages/routes/actions even when sections are added or removed: stages for removed sections are removed and links/routes repaired, stages for new sections are inserted and chained in, and save/integration/confirmation actions are reused rather than regenerated. Edits made in the flow editor are reconciled with the form's sections and published with the same version. New forms and blank designs get a new generated flow. Published forms can then be embedded or opened from the public site.
- Importing an example (from the sample library or a public Service Designer URL) opens it as an unpublished new form in the designer; it does not become a live form until published.
- **Preview** opens the published form when available; **Reset** discards working changes and restores the loaded definition (and its loaded export issues).

The flow editor and form editor edit the definition in browser memory until published; the flow draft is kept while switching between the **Flow** and **Form editor** tabs.

## Admin embedding and accessibility

The same `FormDesignerWorkspace` from `@crownforms/designer` is embedded by the default host admin console at `/admin/designer` inside the **Form editor** tab, alongside the default host flow editor in the **Flow** tab. The combined `/admin/forms` grid opens the flow editor first. There is no separate examples designer route.

Controls are labelled; the editor uses semantic Fluent UI controls and the admin/designer journeys are covered by Playwright and axe WCAG 2.2 AA scans. Automated checks do not replace a manual accessibility audit.

## Current limits

- The flow editor edits the common-format flow (`form.flow`: stage titles, Crown Expression conditions, routes and flow actions) and the form editor edits Service Designer form trees with associated conditions, choices, lookups and subform references. Stage dependencies, integrations and server-side scripts still require raw definition JSON or source files; the editor does not edit imported Service Designer process/stage documents directly. Form steps are managed from the form editor section list, not deleted individually from the flow editor.
- The JSON tab is read-only; edits happen through the structured controls (including the **Advanced properties** JSON editor in each overview).
- Per-choice conditions/metadata beyond label/value/disabled are preserved as raw properties rather than exposed with dedicated controls.
- Subform definitions can be created, cloned and edited; deleting an unreferenced subform definition is not exposed in the designer UI.
- The visual builder covers the Service Designer expression grammar used by the sample forms. Unusual expressions can always be edited in the code editor.
- Unimplemented vendor features are reported as warnings on the affected nodes rather than executed.
