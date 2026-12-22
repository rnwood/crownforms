# Designers

The playground includes two editors:

- the **AchieveForms designer** (`/?form=form-006&view=designer`), built with Fluent UI v9, for AchieveForms definitions; and
- the **React Flow flow designer** (`/?form=form:<id>&view=flow` or `/?form=form:new&view=flow`), for common-format multi-stage services.

Both run entirely in the browser. Drafts live in `localStorage`; nothing is uploaded.
The React Flow designer is described in [form-format.md](form-format.md#react-flow-flow-designer).

## AchieveForms designer

Open it from **Inspect** in the AchieveForms table, **Open designer** in the preview, or directly with `?form=<slug>&view=designer`.

### Structure and fields

- The left-hand tree lists the form, its sections and fields, including children of resolved subforms. Filter by label, data name or type; collapse/expand branches.
- Selecting a section or field opens its properties:
  - **Section**: title, display condition, validation condition and validation message.
  - **Field**: label, data name, type, help text, default value, flags (mandatory, read-only, hidden, summary), lookup settings (`lookup`, `listSource`), subform reference and repeat settings (repeatable, minimum/maximum repeats and messages), and choice list (label/value pairs) for radio, checkbox and select fields.
- Add and delete fields, add root sections, move fields up/down and add or delete choices.
- **Overview** edits the form/service name and description. **JSON** shows the current definition (read-only).

### Expression editor

All conditions use the expression editor:

- **Logic & validation** lists each condition (display, required, read-only and custom validation for fields; display and validation for sections) as a compact card showing only its current formula or a **Not set** state. Select **Edit** to open the condition dialog; **Cancel** discards draft changes, **Apply condition** saves them and **Remove condition** clears the rule.
- Inside the condition dialog the full expression editor provides:
  - syntax-highlighted editable formula with an overlaid mirror layer;
  - autocomplete for identifiers, functions and operators, triggered while typing or after `{`;
  - live validation with an error message and, where values are available, a "Currently" result;
  - formula help with tabs for fields & tokens, functions, operators and examples;
  - a **Visual builder** that opens inline in the dialog with the current expression parsed into nested ALL/ANY/NOT groups, comparisons, function calls and calculations. Users who are not comfortable with syntax can edit the tree and apply it to regenerate AchieveForms-syntax text.
- Lookup integration settings and validation/message fields are grouped into separate tidy sections below Conditions.

In the AchieveForms designer the editor uses AchieveForms dialect (`{field}` tokens, `is`/`isnt`, AchieveForms function names and its shared `and`/`or` precedence).

### Drafts, import and export

- **New form** starts a blank AchieveForms definition.
- **Save draft** stores the working definition in browser `localStorage`; drafts can be reopened or deleted.
- **Import** accepts an AchieveForms tree (`{ root, subforms }`) or a single form definition.
- **Export** downloads the working definition as a JSON tree.
- **Preview** opens the current working copy as a live GDS or compatibility preview (and saves a draft).
- **Inspect live form state** toggles the preview panel from the live preview to the state inspector for the same current preview engine instance: diagnostics, values, visible validation errors and summary model. Answers entered in the preview are preserved when switching back, and **Reset preview** clears the state and returns to the preview.

### Keyboard and accessibility notes

Controls are labelled; the editor uses semantic form controls and the playground is covered by axe scans. Automated checks do not replace a manual accessibility audit.

The default host admin console also embeds the same form designer at `/admin/designer` via `FormDesignerWorkspace` from `@crownforms/designer`; the playground and host therefore share the same structure/properties/conditions/preview implementation instead of duplicating it.

### Current limits

- The AchieveForms designer edits AchieveForms definitions and formula syntax. Multi-stage services and flows are authored in the React Flow flow designer; other platform definitions convert to the common format and render there.
- The JSON tab is read-only; edits happen through the structured controls.
- The visual builder covers the AchieveForms expression grammar used by the sample forms. Unusual expressions can always be edited in the code editor.
- Drafts are local to this browser. Export JSON for a durable copy.
- The designer does not edit AchieveForms process/stage documents, integrations or server-side scripts.
