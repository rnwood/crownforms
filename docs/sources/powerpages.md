## Power Pages (Microsoft Dataverse)

### Two data models and two YAML shapes

Power Pages has two Dataverse data models. Both are supported:

| | Standard (classic) data model | Enhanced (modern) data model |
| --- | --- | --- |
| Storage in Dataverse | Dedicated tables: `adx_entityform`, `adx_entityformmetadata`, `adx_webform`, `adx_webformstep`, `adx_webformmetadata` | Rows in the `powerpagecomponent` system table, with component-specific properties as JSON in `content`; component types **15** Basic Form, **16** Basic Form Metadata, **19** Advanced Form, **20** Advanced Form Step, **21** Advanced Form Metadata. `mspp_*` virtual tables expose read-only versions. |
| Normal CLI download / upload | `pac pages download --modelVersion 1` produces `adx_*` YAML records in `basic-forms/` and `advanced-forms/` | `pac pages download --modelVersion 2` produces the **same `adx_*` YAML layout**; the CLI reads `powerpagecomponent.content` and writes classic field names back. |
| Git-integration / `.powerpages-site` / raw component layout | — | Flat records with `id` and unprefixed property names (`name`, `entityname`, `formname`, `startstep`, …), wrapper `content` JSON/objects, and metadata that can be embedded or split into one file per metadata record. |
| Converter input | **Supported** (`.basicform.yml`, `.advancedform.yml`, `.advancedformstep.yml`, metadata files, `.yaml` too) | **Supported** (`id`/unprefixed keys, `content` object or JSON string, embedded `webFormSteps`, embedded metadata arrays, folder-linked metadata, separate metadata files) |
| Converter / exporter output | **Supported** — `exportToPowerPages(form, { schema: "classic" })` | **Supported** — `exportToPowerPages(form, { schema: "modern" })` |

The modern YAML format (unprefixed keys and `id`) is the layout used by the Git
integration and documented for `powerpagecomponent.content`; normal PAC downloads
of enhanced-data-model sites use classic `adx_*` keys. Both shapes are accepted
and exported so either workflow works. See
[Power Pages ALM](https://learn.microsoft.com/en-us/power-platform/alm/power-pages/portals-alm),
[Use Git integration with Power Pages](https://learn.microsoft.com/en-us/power-platform/alm/power-pages/power-pages-source-control),
the [`powerpagecomponent` reference](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/powerpagecomponent)
and [Migrate standard data model sites to the enhanced data model](https://learn.microsoft.com/en-us/power-pages/admin/migrate-enhanced-data-model).

### Where the information comes from

| Source | What it covers | Link |
| --- | --- | --- |
| Enhanced data model | Storage, `powerpagecomponent`, virtual tables, migration, component types | [learn.microsoft.com/power-pages/admin/enhanced-data-model](https://learn.microsoft.com/en-us/power-pages/admin/enhanced-data-model), [migrate](https://learn.microsoft.com/en-us/power-pages/admin/migrate-enhanced-data-model) |
| Power Platform CLI `pages` commands | `download`, `upload`, `--modelVersion 1/2`, `migrate-datamodel`, deployment profiles | [CLI reference](https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/pages), [Power Pages CLI support](https://learn.microsoft.com/en-us/power-pages/configure/power-platform-cli) |
| Dataverse entity references | Every classic/standard column and option-set value for forms and metadata (`mspp_entityform`, `mspp_entityformmetadata`, `mspp_webform`, `mspp_webformstep`, `mspp_webformmetadata`, `powerpagecomponent`) | [mspp_entityform](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/mspp_entityform), [mspp_entityformmetadata](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/mspp_entityformmetadata), [mspp_webform](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/mspp_webform), [mspp_webformstep](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/mspp_webformstep), [mspp_webformmetadata](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/mspp_webformmetadata), [powerpagecomponent](https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/powerpagecomponent) |
| Basic forms and metadata | Form creation, metadata types and capabilities | [Basic forms](https://learn.microsoft.com/en-us/power-pages/configure/basic-forms), [Configure basic form metadata](https://learn.microsoft.com/en-us/power-pages/configure/configure-basic-form-metadata), [Basic form subgrids](https://learn.microsoft.com/en-us/power-pages/configure/configure-basic-form-subgrid), [Add geolocation](https://learn.microsoft.com/en-us/power-pages/configure/add-geolocation) |
| Multistep forms and steps | Form properties, step types, condition steps, redirect steps, metadata, subgrids | [Multistep form properties](https://learn.microsoft.com/en-us/power-pages/configure/multistep-form-properties), [Multistep form steps](https://learn.microsoft.com/en-us/power-pages/configure/multistep-form-steps), [Load Form/Load Tab step](https://learn.microsoft.com/en-us/power-pages/configure/load-form-step), [Conditional step](https://learn.microsoft.com/en-us/power-pages/configure/add-conditional-step), [Redirect step](https://learn.microsoft.com/en-us/power-pages/configure/add-redirect-step), [Advanced form metadata](https://learn.microsoft.com/en-us/power-pages/configure/configure-multistep-form-metadata), [Multistep form subgrids](https://learn.microsoft.com/en-us/power-pages/configure/configure-multistep-form-subgrid) |
| Client JavaScript and APIs | `entityFormClientValidate`, custom JS on forms, `$pages` Client API | [Add custom JavaScript](https://learn.microsoft.com/en-us/power-pages/configure/add-custom-javascript), [Client API](https://learn.microsoft.com/en-us/power-pages/configure/client-api/), [Controls](https://learn.microsoft.com/en-us/power-pages/configure/client-api/control-methods) |
| Security, permissions and server logic | Table permissions, server logic, plug-ins | [Table permissions](https://learn.microsoft.com/en-us/power-pages/security/table-permissions), [Server logic](https://learn.microsoft.com/en-us/power-pages/configure/server-logic-overview), [Security FAQ](https://learn.microsoft.com/en-us/power-pages/security/faq) |
| PAC CLI schema and runtime evidence | Field names and download normalisation | [`portalSchema.ts`](https://github.com/microsoft/powerplatform-vscode/blob/9122deeff2e7e26eb2a4c4c26576290bcb2fc418/src/web/client/schema/portalSchema.ts), [`ActionsHubUtils.ts`](https://github.com/microsoft/powerplatform-vscode/blob/9122deeff2e7e26eb2a4c4c26576290bcb2fc418/src/client/power-pages/actions-hub/ActionsHubUtils.ts) |

### Files, records and relationship mapping

| Artifact | YAML file(s) | Record link | Converter handling |
| --- | --- | --- | --- |
| Basic Form | `basic-forms/<slug>/<name>.basicform.yml` | `adx_entityformid` / `id` | **Converted** → one section and form → confirmation flow. |
| Basic Form Metadata | `<name>.basicform.basicformmetadata.yml` (or `.basicformmetadata.yml`, or embedded `basicFormMetadata`/`metadata` array) | `adx_entityform` / `entityform` / `entityFormId` (folder fallback when absent) | **Converted** — attribute rows become fields; section/tab/subgrid/notes rows are preserved in metadata. |
| Advanced (multistep) Form | `advanced-forms/<slug>/<name>.advancedform.yml` | `adx_webformid` / `id`; `adx_startstep` points to the first step | **Converted** → stages + confirmation. Steps may be separate files or nested under `webFormSteps`/`content.webFormSteps`. |
| Advanced Form Step | `advanced-forms/<slug>/advanced-form-steps/<step>/<step>.advancedformstep.yml` | `adx_webformstepid` / `id`; `adx_webform` or folder | **Converted** → form stage (Load Form/Load Tab), condition stage, redirect stage or preserved action stage. |
| Advanced Form Metadata | `<step>.advancedformstep.advancedformmetadata.yml` (or `.advancedformmetadata.yml`, or embedded metadata arrays) | `adx_webformstep` / `webformstep` (folder fallback when absent) | **Converted** — attribute rows become fields; other rows preserved. |
| `entity-schema.json` companion | Optional JSON `{ entities: { logicalName: { attributes: … } } }` | Matched by target entity logical name (`adx_entityname` / `adx_targetentitylogicalname`) | **Converted** — supplies Dataverse types, choice options, min/max, max length and required flags when ALM metadata is absent or incomplete. |

YAML keys are matched case-insensitively with `adx_` prefixes stripped and
separators removed, so classic columns, raw `content` properties and Git-format
records all map to the same canonical fields (`entityname`, `formname`,
`targetentitylogicalname`, `nextstep`, `conditiondefaultnextstep`, …). Embedded
metadata inherits the parent step/form id. Optionset values may be numbers or
strings; step types accept numeric values (`100000000` Condition, `100000001`
Load Form, `100000002` Load Tab, `100000003` Redirect, `100000004` Load User
Control) and common string spellings (`condition`, `loadform`/`LoadForm`,
`loadtab`/`loadTab`, `redirect`, `loadusercontrol`).

### Basic Form — `adx_entityform` (component type 15)

**Boolean properties (all parsed and preserved; key ones mapped where noted):**
`adx_appendquerystring`, `adx_associatecurrentportaluser`,
`adx_attachfile`, `adx_attachfileallowmultiple`, `adx_attachfilerequired`,
`adx_attachfilerestrictaccept`, `adx_autogeneratesteps`,
`adx_captcharequired` (preserved in stage metadata), `adx_entitypermissionsenabled`,
`adx_forceallfieldsrequired`, `adx_geolocation_displaymap`,
`adx_geolocation_enabled`, `adx_hideformonsuccess`, `adx_populatereferenceentitylookupfield`,
`adx_portaluserlookupattributeisactivityparty`, `adx_recommendedfieldsrequired`,
`adx_recordsourceallowcreateonnull`, `adx_redirecturlappendentityidquerystring`,
`adx_referenceentityshowreadonlyform`, `adx_referencequerystringisprimarykey`,
`adx_renderwebresourcesinline`, `adx_setentityreference`,
`adx_showcaptchaforauthenticatedusers`, `adx_showownerfields`,
`adx_showunsupportedfields`, `adx_tooltipenabled`,
`adx_validationsummarylinksenabled`.

| Property group | Properties | Handling |
| --- | --- | --- |
| Identity and target | `adx_name`, `adx_entityname`, `adx_formname`, `adx_tabname`, `adx_primarykeyname`, `adx_recordnotfoundmessage` | **Converted** — target entity/form drive metadata and schema matching; labels become titles. |
| Mode and record source | `adx_mode` (`100000000` Insert, `100000001` Edit, `100000002` ReadOnly), `adx_entitysourcetype` (`756150001` Query String, `756150002` Current Portal User, `756150003` Record Associated to Current Portal User), `adx_recordsourceentitylogicalname`, `adx_recordsourcerelationshipname`, `adx_recordidquerystringparametername` | **Preserved in stage/metadata**; form runtime renders independent of Dataverse record state. |
| Validation | `adx_captcharequired`, `adx_showcaptchaforauthenticatedusers`, `adx_entitypermissionsenabled`, `adx_forceallfieldsrequired`, `adx_recommendedfieldsrequired`, `adx_validationgroup`, `adx_validationsummary*`, `adx_submitbuttonbusytext` | **Preserved**; CAPTCHA, permissions and server validation are host/platform concerns. Field-level validation comes from metadata. |
| Success behaviour | `adx_onsuccess` (`756150000` Display Success Message, `756150001` Redirect), `adx_hideformonsuccess`, `adx_successmessage`, `adx_redirecturl`, `adx_redirectwebpage`, `adx_redirecturlappendentityidquerystring`, `adx_redirecturlcustomquerystring`, `adx_redirecturlquerystringattribute`, `adx_redirecturlquerystringattributeparamname`, `adx_redirecturlquerystringname` | **Converted** — success message and redirect URL become confirmation actions and submission settings; query-string/webpage details are preserved alongside the URL or page id. |
| Buttons and instructions | `adx_submitbuttontext`, `adx_nextbuttontext`, `adx_nextbuttoncssclass`, `adx_previousbuttontext`, `adx_previousbuttoncssclass`, `adx_instructions`, `adx_attachfilelabel`, `adx_storageaccountname`, `adx_containername` | Submit label and instructions **converted**; navigation/attachment labels and storage settings **preserved**. |
| Attachments | `adx_attachfile`, `adx_attachfileallowmultiple`, `adx_attachfilerequired`, `adx_attachfileaccept`, `adx_attachfileacceptextensions`, `adx_attachfilerestrictaccept`, `adx_attachfilemaxsize`, `adx_maximumnooffiles`, `adx_attachfilesaveoption`, `adx_attachfilestoragelocation`, `adx_attachfile*message` | **Preserved**; Dataverse notes/portal comment attachments are host functionality. |
| Reference-table association | `adx_setentityreference`, `adx_referenceentitylogicalname`, `adx_referenceentityrelationshipname`, `adx_referencetargetlookupattributelogicalname`, `adx_referencerecordsourcerelationshipname`, `adx_referenceentitysourcetype`, `adx_referencequery*`, `adx_referencequerystring*`, `adx_referenceentityshowreadonlyform`, `adx_referenceentityreadonlyformname`, `adx_referenceentityprimarykeylogicalname` | **Preserved** in form extensions; not rendered. |
| Portal user association | `adx_associatecurrentportaluser`, `adx_targetentityportaluserlookupattribute`, `adx_portaluserlookupattributeisactivityparty` | **Preserved**. |
| Geolocation | `adx_geolocation_enabled`, `adx_geolocation_displaymap`, `adx_geolocation_maptype`, `adx_geolocation_*fieldname` | **Preserved**; map rendering requires Dataverse geolocation fields. |
| Custom JavaScript | `adx_registerstartupscript` (sidecar `*.basicform.custom_javascript.js`) | **Preserved only** in metadata; never executed. |
| Settings / notes JSON | `adx_settings` | **Preserved**. |

### Basic Form Metadata — `adx_entityformmetadata` (component type 16)

Metadata rows reference their form through `adx_entityform` (and optionally
`adx_entityformforcreate`). The `adx_type` option set selects what the row
configures:

| `adx_type` value | Type | Handling |
| --- | --- | --- |
| `100000000` | Attribute | **Converted** — becomes a field when it has `adx_attributelogicalname`. Label (localised), required flag/message, read-only, placeholder/description, prepopulation and validation are mapped. |
| `100000001` | Section | **Preserved** in metadata; fields are rendered from attribute rows only (section labels/order hints are not rendered as separate sections). |
| `100000002` | Tab | **Preserved** in metadata. |
| `100000003` | Subgrid | **Preserved** in metadata; embedded Dataverse subgrids are not rendered. |
| `100000005` | Notes | **Preserved** in metadata; notes/timeline configuration is not rendered. |
| `756150000` | Timeline | **Preserved** in metadata. |

| Metadata property group | Properties | Handling |
| --- | --- | --- |
| Identity and links | `adx_entityformmetadataid`, `adx_entityform`, `adx_entityformforcreate`, `adx_name`, `adx_type`, `adx_attributelogicalname` | **Converted** to field identity and links. |
| Required / read-only | `adx_fieldisrequired`, `adx_requiredfieldvalidationerrormessage`, `adx_fieldisreadonly`, `adx_showonform` (modern content) | **Converted**. |
| Label and description | `adx_label`, `adx_adddescription`, `adx_description`, `adx_descriptionposition` (`100000000` Above field, `100000001` Below field, `100000002` Above label), `adx_useattributedescriptionproperty` | Label and description **converted** to `label` and `hint` (entity-schema description used when `adx_useattributedescriptionproperty` is true). Position preserved. |
| Prepopulation and save | `adx_prepopulatetype` (`100000000` Value, `100000001` Today's Date, `100000002` Current Portal User), `adx_prepopulatevalue`, `adx_prepopulatefromattribute`, `adx_ignoredefaultvalue`, `adx_setvalueonsave`, `adx_onsavetype`, `adx_onsavevalue`, `adx_onsavefromattribute` | Value prepopulation **converted** to `defaultValue`; Today's Date preserved as metadata; other on-save/prepopulate-from behaviours **preserved only**. |
| Validation | `adx_validationregularexpression`, `adx_validationregularexpressionerrormessage`, `adx_validationerrormessage`, `adx_rangevalidationerrormessage`, `adx_maxlengthvalidationerrormessage`, `adx_minmultiplechoiceselectedcount` / `adx_maxmultiplechoiceselectedcount` (+ messages), `adx_constantsum*`, `adx_rankorder*`, `adx_geolocationvalidatorerrormessage` | Regex, required and range messages **converted** to field validation; max length and min/max choice counts come from the companion entity schema when present. Other validator types **preserved**. |
| Presentation | `adx_controlstyle` (radio list, horizontal list, dropdown lookup, code component, constant sum, rank order, multiple-choice matrix, multiple choice, stack rank), `adx_cssclass`, `adx_groupname`, `adx_randomizeoptionsetvalues`, `adx_subgrid_name`, `adx_subgrid_settings`, `adx_notes_settings`, `adx_timeline_settings`, `adx_sectionname`, `adx_tabname` | **Preserved** in field metadata. Control style is not used to alter the GDS renderer. |
| Legacy purchase metadata (advanced form metadata table) | `adx_purchase*` fields | **Preserved**; Portal e-commerce features are out of scope. |

### Entity schema companion (`entity-schema.json`)

ALM files reference a Dataverse form by name and do not contain the form's field
definitions. An optional companion JSON file supplies them:

```json
{ "entities": { "contact": { "attributes": {
  "firstname": { "type": "String", "displayName": "First name", "maxLength": 50 },
  "pqvd_service": { "type": "Picklist", "options": [{ "value": "bins", "label": "Bins" }], "required": true }
} } } }
```

**Converted** for attribute types (String/Text, Memo, Integer/BigInt/Decimal/Money/Double/Float,
DateTime, Date, Boolean, Picklist/OptionSet, MultiSelectPicklist, Lookup/Customer/Owner/Uniqueidentifier,
File/Image), choices, min/max, max length, display name/description and required
flag. When no schema exists, field types are inferred from attribute names
(email, phone, dates, long text, numbers, flags/IDs) and labels are prettified.

### Multistep form — `adx_webform` (component type 19)

| Property group | Properties | Handling |
| --- | --- | --- |
| Identity / flow | `adx_webformid`, `adx_name`, `adx_startstep` | **Converted** — start step determines the flow start; missing steps fall back to the first step with a warning. |
| Progress indicator | `adx_progressindicatorenabled`, `adx_progressindicatortype` (`756150000` Title, `756150001` Numeric step 1 of N, `756150002` Progress bar), `adx_progressindicatorposition` (`756150000` Top, `756150001` Bottom, `756150002` Left, `756150003` Right), `adx_progressindicatorprependstepnum`, `adx_progressindicatorignorelaststep` | **Preserved** in flow metadata; the GDS renderer shows its own step progress. |
| Session and records | `adx_authenticationrequired`, `adx_editexistingrecordpermitted`, `adx_multiplerecordsperuserpermitted`, `adx_startnewsessiononload`, `adx_savechangeswarningonclose`, `adx_provisionedlanguages` | **Preserved**. |
| Messages | `adx_editnotpermittedmessage`, `adx_editexpiredmessage`, `adx_savechangeswarningmessage`, `adx_editexpiredstatecode`, `adx_editexpiredstatuscode` | **Preserved**. |
| Custom JavaScript | `adx_registerstartupscript` (sidecar `*.custom_javascript.js`) | **Preserved only**; never executed. |

### Multistep form steps — `adx_webformstep` (component type 20)

| `adx_type` value | Step type | Handling |
| --- | --- | --- |
| `100000000` | Condition | **Converted** to a `condition` stage with true route (`adx_nextstep`) and default route (`adx_conditiondefaultnextstep`); `adx_condition` is translated to Crown Expression. The documented first-step restriction (first step cannot be a Condition) is left to validation/reporting. |
| `100000001` | Load Form | **Converted** to a `form` stage. Metadata attributes become fields. |
| `100000002` | Load Tab | **Converted** to a `form` stage (tab name preserved). |
| `100000003` | Redirect | **Converted** to a `redirect` stage with a redirect action; URL/webpage, append query string, custom query string, query-string attribute/parameter and query-string name properties are preserved in the action config. |
| `100000004` | Load User Control | **Preserved as an action stage** with a warning (documented as retired/not supported). |
| Unknown / missing | — | Missing `adx_type` is treated as a form step (older exports); unknown values become action stages with warnings and raw data preserved. |

| Property group | Properties | Handling |
| --- | --- | --- |
| Identity and links | `adx_webformstepid`, `adx_webform`, `adx_name`, `adx_nextstep`, `adx_previousstep`, `adx_conditiondefaultnextstep`, `adx_condition`, `adx_targetentitylogicalname`, `adx_formname`, `adx_tabname`, `adx_entitysourcestep`, `adx_referenceentitystep`, `adx_primarykeyattributelogicalname`, `adx_primarykeyquerystringparametername`, `adx_entitysourcetype`, `adx_autonumber*`, `adx_editexpiredstatusreason`, `adx_entitysourcetype` | Stage links and condition **converted**; entity-source/auto-number/reference properties **preserved**. |
| Mode and record source | `adx_mode`, `adx_entitypermissionsenabled`, `adx_editexistingrecordpermitted`, `adx_multiplerecordsperuserpermitted`, `adx_recordsourcerelationshipname`, `adx_referenceentitylogicalname`, `adx_referenceentity*`, `adx_associatecurrentportaluser`, `adx_loguser`, `adx_movepreviouspermitted`, `adx_populatereferenceentitylookupfield`, `adx_portaluserlookupattributeisactivityparty`, `adx_recommendedfieldsrequired`, `adx_forceallfieldsrequired`, `adx_referencequerystringisprimarykey` | **Preserved** in stage config/extensions (mode and move-previous are also copied into stage config). |
| Validation / captcha | `adx_captcharequired`, `adx_showcaptchaforauthenticatedusers`, `adx_validationgroup`, `adx_validationsummary*`, `adx_tooltipenabled` | **Preserved**. |
| Submission behaviour | `adx_successmessage`, `adx_hideformonsuccess`, `adx_redirecturl`, `adx_redirectwebpage`, `adx_redirecturl*` | Success message and redirect **converted** to actions on the form stage; redirect details preserved on redirect stages. |
| Attachments / storage | `adx_attachfile`, `adx_attachfileallowmultiple`, `adx_attachfilerequired`, `adx_attachfilerestrictaccept`, `adx_attachfilemaxsize`, `adx_maximumnooffiles`, `adx_attachfile*message`, `adx_attachfilestoragelocation`, `adx_storageaccountname`, `adx_containername` | **Preserved**. |
| Geolocation | `adx_geolocation_*` fields | **Preserved**. |
| Buttons, messages and scripts | `adx_instructions`, `adx_nextbutton*`, `adx_previousbutton*`, `adx_submitbutton*`, `adx_recordnotfoundmessage`, `adx_editexpiredmessage`, `adx_editnotpermittedmessage`, `adx_loadeventkeyname`, `adx_submiteventkeyname`, `adx_movepreviouseventkeyname`, `adx_savingeventkeyname`, `adx_savedeventkeyname`, `adx_registerstartupscript` (sidecar JS), `adx_settings`, `adx_postbackurl`, `adx_log*` | Instructions, success messages and button labels **converted/preserved**; event key names, postback URL and scripts **preserved only** (never executed). |

### Conditional step expressions

Official condition syntax compares columns of the current target record using
infix operators (there is no documented function-call syntax):

| Official operator | Meaning | Handling |
| --- | --- | --- |
| `=`, `==` | Equals | **Converted and runs** (`==`; `=` normalised). |
| `!=` | Not equals | **Converted and runs**. |
| `>`, `<`, `>=`, `<=` | Ordering comparisons | **Converted and runs**. |
| `&` (and `&&`, `and`) | And | **Converted and runs**. |
| `|` (and `||`, `or`) | Or | **Converted and runs**. |
| `!` (and `not`) | Not | **Converted and runs**. |
| `=*`, `==*`, `~=` | Like (wildcard `*`) | **Converted and runs** — rewritten to a case-insensitive anchored regular expression (`matches(text(field), '/^…$/i')`); `*` becomes `.*`. |
| `!=*` | Not like | **Converted and runs** — negated Like. |
| Parentheses and multiple expressions | Grouping | **Converted and runs**. |
| `null` / boolean literals, quoted strings, numbers | Values | **Converted and runs**. |
| `LIKE` with a non-literal right side, bare-text values without quotes, or unknown functions | — | **Preserved with a warning** — the route/condition is kept disabled. |
| Function-style `contains()`, `isnull()`, `isnotnull()` | Accepted by some older portal releases/exports, not in current Microsoft docs | **Converted and runs** for compatibility; not treated as documented syntax. |

Condition evaluation notes: the condition runs against the record resolved by
the preceding step's record source; query-string parameters are not variables
inside the condition expression. Use a Dataverse plug-in/synchronous workflow
or server logic to compute a flag column for complex rules, then branch on that
column. The standalone CrownForms runtime evaluates the translated expression
against form answers with the same field names.

### Advanced form metadata — `adx_webformmetadata` (component type 21)

| Aspect | Detail |
| --- | --- |
| IDs and links | `adx_webformmetadataid` (primary id), `adx_webformstep` (parent step), `adx_entityformforcreate`, `adx_entityformforcreateinwebformmetadata`. The converter also accepts `adx_entityformmetadataid` or `id` for modern records and folder-based association when the parent lookup is absent. |
| `adx_type` values | `100000000` Attribute, `100000001` Section, `100000002` Tab, `100000003` Purchase (legacy), `100000004` Subgrid, `100000005` Notes, `756150000` Timeline. Attribute rows **convert** to fields; all other types are **preserved** in metadata. |
| Properties | Same attribute/section/tab/subgrid/notes/timeline, validation, prepopulation, on-save, description, layout and purchase (`adx_purchase*`) properties as basic form metadata, with the same handling: label/required/read-only/description/regex/range/messages/prepopulate value and choices from the entity schema are converted; presentation, purchase and advanced settings are preserved. |

### Entity schema types usable in metadata

`String`/`Text`, `Memo`/`MultiLineText`, `Integer`, `BigInt`, `Decimal`, `Double`, `Money`, `Boolean`/`TwoState`,
`DateTime`, `Date`, `Picklist`/`OptionSet`, `MultiSelectPicklist`, `Lookup`/`Customer`/`Owner`/`Uniqueidentifier`/`EntityReference`,
`File`/`Image`. Multi-select picklists become `checkboxes`; single option sets
become selects with choice options; lookup types become lookup fields.

### Client JavaScript, client API, server logic and permissions

| Feature | Handling |
| --- | --- |
| Custom JavaScript on basic forms / steps (`adx_registerstartupscript`, modern `registerstartupscript`/content properties or `.custom_javascript.js` sidecars) | **Parsed with Acorn and mapped to `FormApi` script plans** in `form.metadata.scripts` (raw text preserved in `metadata.extensions.powerPages.rawScripts`); recognised calls run automatically on `ready`/`load`/`change`/`submit` triggers. Unmapped calls produce `powerpages-script-unmapped` warnings and are listed with jump links in the flow designer. |
| `entityFormClientValidate` / `webFormClientValidate` global validation hooks | **Mapped** to a validation plan (`trigger: "validate"`, usually `setError`/`clearError`) and run before Continue/Submit; unmapped JavaScript is preserved with warnings. |
| Modern `$pages` Client API (`onPagesClientApiReady`, form/tab/section/control methods, validators, Dataverse Web API helpers) | **Mapped subset** via AST plans (`$pages.onPagesClientApiReady`, `$pages.entityForm` get/set value, visibility, disabled/read-only, required level, notifications, hints, section visibility, save); Dataverse Web API helpers and other SDK calls stay unmapped/host concerns. |
| External navigation (`$pages.navigateToWebPage`, `Xrm.Navigation.openUrl`, `Xrm.Utility.openWebPage`) | Optional `powerPages.navigate` **provider call**; register a `powerPages` script provider on `FormRenderer`/`FormApi` to handle it. Without one the plan records an error and continues. |
| Dataverse plug-ins / synchronous workflows computing condition flags | **Out of scope** — host platform; the converter only translates the condition expression. |
| Power Pages server logic (`powerpagecomponent` type 35) | **Out of scope**. |
| Table permissions, web roles, column permissions, web/page access control | **Out of scope** — not read or exported; host must enforce access separately. |
| reCAPTCHA, geolocation maps, portal comments, attachments/notes storage, subgrids, timeline, forms authentication, resume/save sessions | **Preserved as metadata or out of scope**; not reproduced by the common renderer. |
| Liquid tags (`{% entityform %}`, `{% webform %}`), web templates, page content, web files, site settings, deployment profiles, solution packaging | **Out of scope** — only form metadata is converted. |

### Scripting with the JavaScript API

Power Pages customisations use `$pages`, `executionContext` / `formContext` and
client validation hooks. Their JavaScript is parsed with Acorn and mapped into
`ScriptPlan`s of [`FormApi`](form-format.md#javascript-api) calls (never run as
raw JavaScript); mapped plans built by the converter run automatically through
`FormRenderer` (`onReady`, `apiRef`, DOM `formApi` / `getFormApi()`). Every
unmapped function/statement is reported in the flow designer's implementation
warnings with a jump link to the affected stage or field.

| Power Pages client API / hook | Common-format equivalent |
| --- | --- |
| `$pages.onPagesClientApiReady(...)`, startup scripts | `onReady(api)` prop, `apiRef`, or `getFormApi()` after render; attach listeners with `api.on(...)` |
| `formContext.getAttribute(name).getValue()`, reading step/field values | `getFieldValue(fieldKey, instance?)`, `getFieldValues`, `getValues` / `getSectionValues` (calculated fields resolved) |
| `attribute.setValue(value)` + `fireOnChange()` | `setFieldValue(fieldKey, value, instance?)`, `setValues(patch)`; UI updates immediately and emits `change` / `fieldChange` / `stateChange` |
| `control.setVisible` / `setDisabled`, `attribute.setRequiredLevel`, `setNotification` / `clearNotification`, `setLabel`/`setDescription` hints | `showField` / `hideField` / `setFieldVisible`, `disableField` / `enableField` / `setFieldReadOnly`, `setFieldRequired`, `setError` / `clearError` / `clearErrors`, `setFieldHint`; `getFieldState` reads effective state |
| Tab/section visibility (`tab.setVisible`, section display) | `showSection` / `hideSection` / `setSectionVisible`, `isSectionVisible`, `getVisibleSections` |
| `entityFormClientValidate` / `webFormClientValidate` and field validators | `addValidator(fieldKey, id, validator, message?)`, `setError`, `validateField` / `validateSection` / `validate`; the `validation` event reports displayed errors |
| Multistep next/previous, wizard buttons and step conditions | Flow stages/routes; `next()`, `previous()`, `goToStage(stageId)`, `submit()`, `getFlowProgress()`, `getStage()`, `currentStageId`; `stageChange` / `phaseChange` events |
| `formContext.data.entity.save()` / `formContext.data.save()` / `$pages.entityForm.data.entity.save()` | **`submit()`** — the engine submission lifecycle (validation, submit events, payload/onSubmit); nothing is persisted until a host supplies `onSubmit`, but the logical operation is the same |
| `attribute.addOnChange(fn)` / `attribute.addOnSave(fn)` | Converted into additional `change` (field-scoped) or `submit` trigger plans for the callback body; `removeOnChange` is a mapped no-op |
| Success message/redirect, web API calls, plug-ins, Power Automate, server logic | Host responsibilities: `submit()` validates and invokes `onSubmit(payload)`; `submitted` / `getResult()` expose the returned reference/message/redirect. Unknown platform calls are either optional provider calls or unmapped warnings |
| `executionContext.getEventArgs()`, `preventDefault()` / `setSaveMode()` and global DOM helpers | Host-specific; implement pre-submit cancellation in `onSubmit` (throw or return an error) and use `api.on("submit", ...)` / `api.on("submitted", ...)` for lifecycle. These remain unmapped/implementation warnings where they have no common engine equivalent |

### Reverse export (common format → Power Pages)

| Supported | Notes |
| --- | --- |
| Basic forms, multistep forms, steps, metadata, conditions, redirects and `entity-schema.json` | Deterministic ids. `schema: "classic"` writes `adx_*` keys; `schema: "modern"` writes flat `id`/unprefixed keys. ZIP export is produced by `exportToPowerPagesZip`. Both shapes round-trip through the converter. |
| Form fields | Labels, types, required/required message, options, pattern/message, min/max, max length, default value and read-only become basic/advanced metadata rows; the schema lists all attributes. |
| Flow stages | Form stages with sections become steps; condition stages export `type: 100000000` with `adx_condition`, true `adx_nextstep` and default `adx_conditiondefaultnextstep`; redirect actions export as `type: 100000003` steps; messages become step/basic form success messages; the success message/redirect from the form's confirmation/submission settings populate basic form `adx_successmessage`/`adx_redirecturl`. |
| Limits | A Power Pages condition supports only one true/false branch: extra routes on one condition stage are truncated with a warning. Action-only stages have no step representation and are skipped with a warning. Nested groups/repeaters are omitted from Power Pages metadata with a warning. Subgrids/notes/tabs, web roles, table permissions, web templates, Liquid, client scripts and process integrations are not exported. Equivalence of classic vs modern export to Microsoft's Git integration layout has not been tested against a live Power Pages environment in this repository. |
