# Power Pages examples

Power Pages forms are imported as an unpacked portal source map
(`Record<relativePath, text>`). Both data model layouts are understood.

## Supported file shapes

- **Classic / standard data model ALM YAML (`adx_*` keys)** — this is also what
  normal `pac pages download --modelVersion 2` writes for enhanced-data-model
  sites (the CLI converts `powerpagecomponent.content` back to `adx_*` names):
  - `.basicform.yml` + optional `.basicform.basicformmetadata.yml` — single-form mode.
  - `.advancedform.yml` + `.advancedformstep.yml` files + optional
    `.advancedformstep.advancedformmetadata.yml` — multistep forms
    (`adx_webform` / `adx_webformstep`), including Load Form / Load Tab steps,
    Condition steps (`adx_condition`, `adx_nextstep`,
    `adx_conditiondefaultnextstep`) and Redirect steps (`adx_redirecturl` /
    `adx_redirectwebpage`).
- **Modern / enhanced data model layouts**:
  - flat records with `id` and unprefixed content-property names (`name`,
    `entityname`, `formname`, `startstep`, `nextstep`, …), as used by the Git
    integration / `.powerpages-site` download format;
  - records with properties wrapped in a `content` object or JSON string (raw
    `powerpagecomponent.content`);
  - advanced forms with steps nested under `webFormSteps` (or
    `content.webFormSteps`), and metadata embedded in the form/step under
    `basicFormMetadata` / `advancedFormMetadata` / `metadata` arrays or in
    companion metadata files (`.basicformmetadata.yml` /
    `.advancedformmetadata.yml`).
  - Metadata without a parent lookup is associated by folder when the layout
    allows it.
  - `.yml` and `.yaml` are both accepted; step types and metadata types accept
    numeric option-set values or documented string names.
- Optional `entity-schema.json` (`{ entities: { logicalName: { attributes: {…} } } }`)
  supplying Dataverse attribute types, choices, min/max, max length and required
  flags, because a Power Pages ALM export references a Dataverse form by name
  (`adx_formname`) rather than embedding the table schema.

The modern shape can be produced by
`exportNeutralToPowerPages(form, { schema: "modern" })` /
`exportNeutralToPowerPagesZip(form, { schema: "modern" })`; `schema: "classic"`
writing `adx_*` keys is the default.

## `starter-portal/` — real public definitions

Six YAML files copied byte-for-byte from the MIT-licensed public repository
[`sundayaz400/az400additionalfiles`](https://github.com/sundayaz400/az400additionalfiles)
at commit `49ea68a5c4da1ba8c500b80201d2026bceb9c181` (a fork/template of the
Microsoft "Power Apps Portals ALM Sample" starter portal):

- `basic-forms/job-posting/Job-posting.basicform.yml` — single-form mode (`ce_job`, form "Information").
- `basic-forms/new-ticket/New-ticket.basicform.yml` — single-form mode (`ce_ticket`, form "Portal - Create").
- `advanced-forms/application/Application.advancedform.yml` and its three steps: `01 - Personal Information` (Load Tab form), `02 - Condition` (`ce_currentlyemployed == true`, true → `03 - Employment Information`, no default branch) and `03 - Employment Information` (Load Tab form, terminal).

The starter portal does not include the referenced Dataverse form XML or
metadata, so these convert with sections and flow stages but no field metadata
(0 fields). They are the schema basis for single and multistep flow conversion.

## `synthetic-metadata/` — authored metadata example

An authored example (not a real council form) that exercises the same Power
Pages YAML shapes with `.basicformmetadata.yml`,
`.advancedformstep.advancedformmetadata.yml` and `entity-schema.json`:

- **Contact Us** basic form — seven metadata fields (text, email, phone,
  select, textarea, checkbox), required/validation messages, prepopulated state
  and a redirect-after-success action.
- **Service Application** multistep form — branded step names, Load Tab form
  steps with metadata, a condition step branching on `pqvd_eligible == true` to
  an eligible form step or a redirect step, field prepopulation and a step
  success message.

Provenance and licence notes are in [`../sources.json`](../sources.json).

## Conversion mapping

- **Basic forms** become one form section/stage plus a confirmation stage with
  success-message and redirect actions; fields come from `basicformmetadata`
  (or the entity schema when no metadata files exist).
- **Multistep forms** become flow stages:
  - Load Form (`100000001`) / Load Tab (`100000002`) → `form` stages linked by
    `adx_nextstep` (terminal steps lead to confirmation).
  - Condition (`100000000`) → `condition` stage; `adx_condition` is translated
    to Crown Expression and true/default routes use `adx_nextstep` and
    `adx_conditiondefaultnextstep`.
  - Redirect (`100000003`) → `redirect` stage with a redirect action.
  - Retired Load User Control (`100000004`) / unknown types → `action` stage
    with a warning and raw step preserved.
- **Condition expressions**: `=`, `==`, `!=`, `>`, `<`, `>=`, `<=`, `&`, `|`,
  `!`, parentheses, `and`/`or`/`not`, `&&`/`||`, and LIKE forms (`=*`, `==*`,
  `~=`, `!=*` with `*` wildcards) translate to Crown Expression. Function-style
  `contains()`, `isnull()` and `isnotnull()` are also accepted. Unsupported
  syntax is preserved with a warning and the route is disabled.
- **Metadata**: attributes map to fields using the companion entity schema for
  type/options; without a schema, types are inferred from attribute names.
  Localised labels/descriptions, required/validation messages, prepopulation
  and on-save metadata are mapped or preserved as metadata. Section/tab/subgrid/
  notes/timeline rows are preserved in metadata.
