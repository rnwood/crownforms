# AchieveForms designer

The default host embeds the reusable Fluent UI v9 **AchieveForms designer** from `@crownforms/designer`. It edits AchieveForms form trees (sections, fields, choices, conditions, lookups, subform references and form metadata) and publishes them as immutable `crownforms/form` versions.

Open the designer from the combined **Forms & containers** grid (click a form row or use its **…** menu), from **New form**, or from **Import example** on `/admin/forms`. Direct routes are `/admin/designer?form=<id>`, `/admin/designer?new=1` and `/admin/designer?import=1` (after choosing an example or fetching a public URL). Everything runs in the browser against the host admin API; nothing is uploaded to a third party.

## Header and tabs

The designer has one compact header with a back link, the form title and toolbar actions (Preview, Import JSON, Export tree, Reset and Publish new version). Tabs use icons and compact labels that wrap when needed:

- **Designer** — the inspector and live preview workspace.
- **Form details** — form ID, name, description, version label and status.
- **Versions** — inline version history with actions to switch the current version or delete unpublished versions.
- **Access & settings** — form access, inherited top-level/container permissions (with links to edit them) and settings.
- **Embed** — iframe and `<crownforms-form>` web-component instructions for the published form.

The console sidebar collapses automatically to an icon rail in the designer; selecting a structure item or navigation link leaves the workspace room to fill the viewport.

## Structure and inspector

The **Designer** tab shows the selected item's properties on the left and the **Live preview** on the right.

- The inspector header shows `Section:`, `Field:` or `Subform:` with the item name and an outlined **Show structure** icon.
- Clicking **Show structure** opens a floating **Structure** panel over the same space as the inspector. It lists the form's sections, fields and resolved subform children, with a filter by label, data name or type, expand/collapse controls and node counts.
- Selecting a row in the structure tree closes the overlay and shows that item's properties. The inspector has **Overview**, **Logic & validation**, **Choices** (for choice fields) and **JSON** tabs.
- **Section** properties cover the section name, display and validation conditions and validation message.
- **Field** properties cover label, data name, field type, help text, default value, mandatory/read-only/hidden/summary flags, lookup settings (`lookup`, `listSource`), subform reference/repeat settings (repeatable, minimum/maximum repeats and messages) and choice label/value pairs for radio, checkbox and select fields.
- **Subform** fields can be inspected and edited through the same inspector, including their loaded subform definitions.
- Fields and sections can be moved up or down; added/deleted as appropriate; new items are selected automatically, highlighted in the preview and scrolled into view. No follow-up notice is needed.

## Live preview

The preview renders the current tree through the AchieveForms renderer with every section and field visible, including elements hidden at runtime.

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
  - **Formula editor** — syntax-highlighted editable formula with an overlaid mirror layer, context-aware autocomplete for identifiers, functions and operators triggered while typing or after `{`, live validation with an error message and, where values are available, a "Currently" result, and formula help tabs for fields & tokens, functions, operators and examples.
  - **Visual builder** — parses the current expression into nested ALL/ANY/NOT groups, comparisons, function calls and calculations, edits the tree in place and writes generated AchieveForms-syntax text back to the same draft. Switching modes keeps the draft; **Apply condition** saves it.
- In the AchieveForms designer the editor uses the AchieveForms dialect (`{field}` tokens, `is`/`isnt`, AchieveForms function names and its `and`/`or` precedence).

## Import, export and publishing

- **New form** starts a blank AchieveForms definition.
- **Import JSON** loads an inline AchieveForms tree (`{ root, subforms }`) or single form definition.
- **Export tree** downloads the working definition as a JSON tree.
- **Publish new version** saves the working tree as an immutable `crownforms/form` version with an optional version label. Existing forms with unchanged section counts preserve original section ids, custom flow stages and metadata; new forms and blank designs get a new flow. Published forms can then be embedded or opened from the public site.
- Importing an example (from the sample library or a public AchieveForms URL) opens it as an unpublished new form in the designer; it does not become a live form until published.
- **Preview** opens the published form when available; **Reset** discards working changes and restores the loaded definition.

The designer edits the definition in browser memory until published.

## Admin embedding and accessibility

The same `FormDesignerWorkspace` from `@crownforms/designer` is embedded by the default host admin console at `/admin/designer` and in the combined `/admin/forms` tree grid's designer view. There is no separate examples designer route.

Controls are labelled; the editor uses semantic Fluent UI controls and the admin/designer journeys are covered by Playwright and axe WCAG 2.2 AA scans. Automated checks do not replace a manual accessibility audit.

## Current limits

- The designer edits AchieveForms form trees and associated conditions, choices, lookups and subform references. It does not edit AchieveForms process/stage documents, integrations or server-side scripts.
- The JSON tab is read-only; edits happen through the structured controls.
- The visual builder covers the AchieveForms expression grammar used by the sample forms. Unusual expressions can always be edited in the code editor.
- Unimplemented vendor features are reported as warnings on the affected nodes rather than executed.
