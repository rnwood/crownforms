export type SupportLevel = "supported" | "adapter-required" | "partial" | "out-of-scope";

export interface SupportEntry {
  id: string;
  name: string;
  level: SupportLevel;
  notes: string;
}

export interface SupportMatrix {
  fieldTypes: SupportEntry[];
  behaviours: SupportEntry[];
}

/**
 * Honest, evidence-oriented compatibility declaration. The corpus test asserts
 * that every field type observed in the public corpus is listed here.
 */
export const SUPPORT_MATRIX: SupportMatrix = {
  fieldTypes: [
    { id: "text", name: "Text", level: "supported", notes: "GDS input, lengths, regex masks, conditional required/read-only rules, prefix/suffix." },
    { id: "textarea", name: "Textarea", level: "supported", notes: "GDS textarea with character count, lengths and regex masks." },
    { id: "richText", name: "Rich text", level: "partial", notes: "Rendered and submitted through an accessible GDS textarea fallback. The proprietary WYSIWYG editor is not reproduced." },
    { id: "html", name: "HTML content", level: "supported", notes: "Sanitised and rendered inside GDS typography scope; scripts, iframes and event handlers are stripped." },
    { id: "staticText", name: "Static text", level: "supported", notes: "Sanitised GDS body text and conditional display." },
    { id: "radio", name: "Radio group", level: "supported", notes: "GDS radios, inline layout hint, conditional reveal for 'Other', conditional display." },
    { id: "checkbox", name: "Checkbox group / single checkbox", level: "supported", notes: "Single checkboxes, multi-select arrays, choice-count rules, conditional reveal for 'Other'." },
    { id: "select", name: "Select", level: "supported", notes: "GDS select with placeholder support, multi-select where configured, lookup-backed choices via adapter." },
    { id: "date", name: "Date", level: "supported", notes: "GDS date input (day/month/year), minimum/maximum date rules." },
    { id: "datetime", name: "Date and time", level: "supported", notes: "GDS date input plus GDS-styled time inputs, stored as ISO local date-time." },
    { id: "time", name: "Time", level: "supported", notes: "GDS-styled hour/minute (and optional seconds) inputs, stored as HH:mm or HH:mm:ss." },
    { id: "number", name: "Number", level: "supported", notes: "Text input with decimal inputmode, min/max, decimal places, prefix/suffix and currency formatting." },
    { id: "upload", name: "File upload", level: "adapter-required", notes: "GDS file upload with count, size and extension validation. Persistence and scanning need a host upload adapter." },
    { id: "subform", name: "Subform", level: "supported", notes: "Nested, recursively loaded subforms; single or repeatable; inline GDS fieldsets; min/max instances." },
    { id: "autoLookup", name: "Automatic lookup", level: "adapter-required", notes: "Triggers the host lookup adapter and surfaces loading/error states. No provider endpoint is assumed." },
    { id: "button", name: "Lookup / action button", level: "adapter-required", notes: "Rendered as a GDS secondary button; host supplies the action or lookup adapter." },
    { id: "line", name: "Divider", level: "supported", notes: "GDS section break." },
    { id: "mapSingle", name: "Single-point map", level: "partial", notes: "Renders an accessible GDS fallback and accepts a coordinate value. Map tiles, boundary layers and geocoding need a host map adapter." },
    { id: "mapMultiple", name: "Multi-point map", level: "partial", notes: "Renders an accessible GDS fallback and accepts coordinate values. Clustering, popups and map layers need a host map adapter." },
  ],
  behaviours: [
    { id: "expressions", name: "Service Designer expressions", level: "supported", notes: "Tokenizer, parser and evaluator for tokens, and/or/not, comparisons including is not, contains/icontains, matches, in/notin/instring/inarray, arithmetic including date subtraction, date-unit postfix expressions, date/time tokens and all 67 documented Service Designer functions. and/or share Service Designer precedence; invalid conditions emit diagnostics instead of silent fallbacks." },
    { id: "conditions", name: "Conditional visibility, required, read-only and validation", level: "supported", notes: "Evaluated reactively for fields and sections, including repeatable subform scopes and selectCondition-derived visibility." },
    { id: "defaults", name: "Default values and token substitution", level: "supported", notes: "Literal defaults, translated expression defaults/calculations recomputed when dependencies change, {today}/{now}, {querystring:...}, {#name} and host tokens; malformed vendor expressions degrade to literal text with diagnostics." },
    { id: "validation", name: "Client-side validation", level: "supported", notes: "Required, lengths, numeric/date bounds, regex masks, choice counts, file limits and custom validation expressions. Messages appear on touch or submit." },
    { id: "subforms", name: "Nested and repeatable subforms", level: "supported", notes: "Subforms are resolved from the definition tree; repeatable instances support add/remove and token addressing across rows." },
    { id: "summary", name: "Check-your-answers summary", level: "supported", notes: "Uses summaryField/showInSummary when present; falls back to all visible answerable fields." },
    { id: "lookups", name: "Provider lookups and integrations", level: "adapter-required", notes: "HTTP lookup and action adapters are supported. The original Granicus integration definitions and endpoints are not embedded in published definitions." },
    { id: "submission", name: "Submission transport", level: "adapter-required", notes: "The host receives a Service Designer-shaped submission envelope. No data is sent anywhere unless the host supplies a submit handler." },
    { id: "source-layout", name: "Source layout compatibility mode", level: "partial", notes: "Honours width hints, label position, source classes and single-page layout. The original CSS, popup dialogs and legacy JavaScript widgets are not loaded." },
    { id: "gds-chrome", name: "Full GOV.UK page chrome", level: "supported", notes: "GOV.UK header, service navigation, phase banner, main wrapper, footer, error summary, panel and canonical component markup using govuk-frontend 6.6.0." },
    { id: "accessibility", name: "WCAG 2.2 AA evidence", level: "supported", notes: "Automated axe checks on the public site, admin console, combined tree grid, designer preview and representative forms, keyboard/focus behaviour and automated accessibility assertions. Manual audit is still recommended before live use." },
    { id: "processes", name: "Multi-stage processes, save/resume, tasks and payments", level: "out-of-scope", notes: "The v1 engine renders a definition tree. The wider Granicus process/case/payment platform is intentionally out of scope." },
    { id: "auth", name: "Authentication and identity", level: "out-of-scope", notes: "No login, registration or pre-population from case records." },
    { id: "recaptcha", name: "reCAPTCHA", level: "out-of-scope", notes: "No Google reCAPTCHA integration; hosts can add their own bot protection around submission." },
    { id: "file-storage", name: "File storage and malware scanning", level: "out-of-scope", notes: "File objects stay in browser memory until a host submission handler persists them." },
  ],
};

export function supportForFieldType(type: string): SupportEntry {
  return (
    SUPPORT_MATRIX.fieldTypes.find((entry) => entry.id === type) ?? {
      id: type,
      name: type,
      level: "out-of-scope",
      notes: "Not observed in the public corpus and not implemented natively.",
    }
  );
}
