import { useMemo, useState, type FormEvent, type MouseEvent } from "react";
import { GovUkPage } from "@crownforms/renderer";
import { VENDOR_LABELS, hostLabel, loadRemoteForm, manifest, formManifest, formSlug, type CorpusForm, type FormCorpusEntry, type RemoteFormResult } from "./corpus";

const GITHUB_BASE = "https://github.com/rnwood/crownforms/blob/master";

interface LandingPageProps {
  onOpenForm: (slug: string) => void;
  onOpenDesigner: (slug: string) => void;
  onOpenFlow: (formId: string) => void;
  onOpenRemote: (result: RemoteFormResult, sourceUrl: string) => void;
}

type ViewLinkHandler = (slug: string, view?: "preview" | "designer") => void;

function openWithSpa(event: MouseEvent<HTMLAnchorElement>, action: () => void): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  action();
}

function formatNumber(value: number): string {
  return value.toLocaleString("en-GB");
}

function FormRow({ form, onOpen, onInspect, onFlow }: { form: CorpusForm; onOpen: () => void; onInspect: () => void; onFlow: () => void }) {
  const types = Object.entries(form.fieldTypes).sort((a, b) => b[1] - a[1]);
  const shown = types.slice(0, 3);
  return (
    <tr className="govuk-table__row">
      <th scope="row" className="govuk-table__header">
        <a
          className="govuk-link"
          href={`?form=${encodeURIComponent(form.slug)}`}
          onClick={(event) => openWithSpa(event, onOpen)}
        >
          {form.formName}
        </a>
        <span className="cf-corpus-meta cf-corpus-meta--block">
          {form.processName && form.processName !== form.formName ? form.processName : form.stageName || "Public form"}
        </span>
        <span className="cf-corpus-meta cf-corpus-meta--block">Sample ID: {form.slug}</span>
      </th>
      <td className="govuk-table__cell">
        <a className="govuk-link" href={form.sourceUrl} rel="noreferrer noopener" target="_blank">
          {hostLabel(form.sourceUrl)}
          <span className="govuk-visually-hidden"> (opens in a new tab)</span>
        </a>
        <span className="cf-corpus-meta cf-corpus-meta--block">Retrieved {form.retrievedAt.slice(0, 10)}</span>
      </td>
      <td className="govuk-table__cell">
        <span className="cf-corpus-meta cf-corpus-meta--block">
          {formatNumber(form.fields)} fields · {form.subforms} subforms
        </span>
        <span className="cf-tag-list" aria-label="Field types in this form">
          {shown.map(([type, count]) => (
            <strong key={type} className="govuk-tag govuk-tag--grey cf-type-tag">
              {type} {count}
            </strong>
          ))}
          {types.length > shown.length ? (
            <strong className="govuk-tag govuk-tag--grey cf-type-tag">+{types.length - shown.length} more</strong>
          ) : null}
        </span>
      </td>
      <td className="govuk-table__cell cf-action-cell">
        <a
          className="govuk-link"
          href={`?form=${encodeURIComponent(form.slug)}`}
          onClick={(event) => openWithSpa(event, onOpen)}
        >
          Open<span className="govuk-visually-hidden"> {form.formName}</span>
        </a>
        <a
          className="govuk-link"
          href={`?form=${encodeURIComponent(form.slug)}&view=designer`}
          onClick={(event) => openWithSpa(event, onInspect)}
        >
          Inspect<span className="govuk-visually-hidden"> {form.formName} in the designer</span>
        </a>
        <a
          className="govuk-link"
          href={`?form=${encodeURIComponent(`form:${form.slug}`)}&view=flow`}
          onClick={(event) => openWithSpa(event, onFlow)}
        >
          Flow designer<span className="govuk-visually-hidden"> for {form.formName}</span>
        </a>
      </td>
    </tr>
  );
}

export function LandingPage({ onOpenForm, onOpenDesigner, onOpenFlow, onOpenRemote }: LandingPageProps) {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const forms = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return manifest.forms;
    return manifest.forms.filter((form) =>
      [form.formName, form.processName ?? "", form.stageName ?? "", form.slug, hostLabel(form.sourceUrl)]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }, [filter]);

  const typeCount = Object.keys(manifest.totals.byFieldType).length;
  const vendorEntries = useMemo<FormCorpusEntry[]>(
    () => formManifest.entries.filter((entry) => entry.vendor !== "achieveforms"),
    [],
  );

  const handleRemoteSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      setError("Enter the URL of a public AchieveForms page.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await loadRemoteForm(trimmed);
      onOpenRemote(result, trimmed);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  };

  return (
    <GovUkPage
      serviceName="CrownForms playground"
      homepageUrl="https://www.gov.uk/"
      phase="alpha"
      phaseText="This is a new service – your feedback will help us to improve it."
      width="wide"
      footerMetaLinks={[
        { text: "Architecture", href: `${GITHUB_BASE}/docs/architecture.md` },
        { text: "Compatibility matrix", href: `${GITHUB_BASE}/docs/compatibility.md` },
        { text: "Sample library provenance", href: `${GITHUB_BASE}/corpus/README.md` },
      ]}
      footerMetaText="CrownForms is a GDS-first forms engine that runs a common form format and imports AchieveForms, GOSS, Jadu and Power Pages definitions."
    >
      <div className="govuk-grid-row">
        <div className="govuk-grid-column-two-thirds">
          <span className="govuk-caption-xl">Unified forms platform with GDS rendering</span>
          <h1 className="govuk-heading-xl">CrownForms playground</h1>
          <p className="govuk-body-l">
            A forms runtime that converts public AchieveForms, GOSS iCM, Jadu XFP and Power Pages definitions into one
            common CrownForms format and renders them with the UK Government Design System. GDS is the default; an
            opt-in compatibility layout honours AchieveForms layout hints.
          </p>
          <p className="govuk-body">
            Pick a real public form below to open the GDS preview, or choose <strong>Inspect</strong> to explore an
            AchieveForms definition in the designer. GOSS, Jadu and Power Pages samples open in the common renderer
            under <a className="govuk-link" href="#platform-imports">imports from other platforms</a>. Nothing is
            submitted to the original service: answers stay in this browser and the mock submit handler returns a
            local reference.
          </p>
        </div>
        <div className="govuk-grid-column-one-third">
          <div className="govuk-inset-text">
            <h2 className="govuk-heading-s">Built for migration evidence</h2>
            <p className="govuk-body-s">
              Every form in this sample library is checked for expression compilation, complete subform resolution,
              instantiation, validation and representative answers.
            </p>
            <p className="govuk-body-s govuk-!-margin-bottom-0">
              <a className="govuk-link" href={`${GITHUB_BASE}/docs/compatibility.md`}>
                Read the compatibility matrix
              </a>
            </p>
          </div>
        </div>
      </div>

      <div className="cf-stat-grid" aria-label="Sample library at a glance">
        <div className="cf-stat">
          <span className="cf-stat__number">{formatNumber(manifest.totals.rootForms)}</span>
          <span className="cf-stat__label">public forms</span>
        </div>
        <div className="cf-stat">
          <span className="cf-stat__number">{formatNumber(manifest.totals.subforms)}</span>
          <span className="cf-stat__label">referenced subforms resolved</span>
        </div>
        <div className="cf-stat">
          <span className="cf-stat__number">{formatNumber(manifest.totals.fields)}</span>
          <span className="cf-stat__label">fields across forms and subforms</span>
        </div>
        <div className="cf-stat">
          <span className="cf-stat__number">{typeCount}</span>
          <span className="cf-stat__label">distinct field types</span>
        </div>
        <div className="cf-stat">
          <span className="cf-stat__number">{formatNumber(formManifest.totals.formulas)}</span>
          <span className="cf-stat__label">Crown Expression formulas compiled</span>
        </div>
      </div>

      <div className="govuk-grid-row">
        <div className="govuk-grid-column-two-thirds">
          <h2 className="govuk-heading-l">Choose a form</h2>
          <div className="govuk-form-group">
            <label className="govuk-label" htmlFor="corpus-filter">
              Filter forms
            </label>
            <div id="corpus-filter-hint" className="govuk-hint">
              Search by form name, council, service or sample ID.
            </div>
            <input
              className="govuk-input"
              id="corpus-filter"
              name="corpus-filter"
              type="search"
              value={filter}
              aria-describedby="corpus-filter-hint"
              onChange={(event) => setFilter(event.currentTarget.value)}
            />
          </div>
          <p className="govuk-body-s cf-corpus-meta" role="status" aria-live="polite">
            Showing {forms.length} of {manifest.forms.length} forms
          </p>
          <div className="cf-table-scroll">
            <table className="govuk-table cf-corpus-table">
              <caption className="govuk-visually-hidden">Public AchieveForms definitions in the sample library</caption>
              <thead className="govuk-table__head">
                <tr className="govuk-table__row">
                  <th scope="col" className="govuk-table__header">
                    Form
                  </th>
                  <th scope="col" className="govuk-table__header">
                    Source
                  </th>
                  <th scope="col" className="govuk-table__header">
                    Size and types
                  </th>
                  <th scope="col" className="govuk-table__header">
                    <span className="govuk-visually-hidden">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody className="govuk-table__body">
                {forms.map((form) => (
                  <FormRow
                    key={form.slug}
                    form={form}
                    onOpen={() => onOpenForm(form.slug)}
                    onInspect={() => onOpenDesigner(form.slug)}
                    onFlow={() => onOpenFlow(form.slug)}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {forms.length === 0 ? (
            <p className="govuk-body">No forms match “{filter}”. Clear the filter to see all {manifest.forms.length} forms.</p>
          ) : null}
        </div>

        <div className="govuk-grid-column-one-third">
          <div className="cf-side-panel">
            <h2 className="govuk-heading-m">Load a live public form</h2>
            <p className="govuk-body">
              Paste the page URL of a publicly accessible AchieveForms form. The playground fetches its public
              definition, resolves referenced subforms and renders it without modifying anything.
            </p>
            <form onSubmit={handleRemoteSubmit} noValidate>
              <div className={`govuk-form-group${error ? " govuk-form-group--error" : ""}`}>
                <label className="govuk-label" htmlFor="public-url">
                  Public AchieveForms page URL
                </label>
                <div id="public-url-hint" className="govuk-hint">
                  The full page URL containing <code>form_uri=</code>. Login-only forms cannot be retrieved.
                </div>
                <p className="govuk-body-s cf-corpus-meta" id="public-url-example">
                  For example, a council page ending in <code>/en/AchieveForms/?form_uri=sandbox-publish://…/definition.json</code>.
                </p>
                {error ? (
                  <p className="govuk-error-message" id="public-url-error" role="alert">
                    <span className="govuk-visually-hidden">Error:</span> {error}
                  </p>
                ) : null}
                <input
                  className={`govuk-input${error ? " govuk-input--error" : ""}`}
                  id="public-url"
                  name="public-url"
                  type="url"
                  inputMode="url"
                  autoComplete="url"
                  placeholder="https://…/en/AchieveForms/?form_uri=…"
                  value={url}
                  aria-describedby={`public-url-hint public-url-example${error ? " public-url-error" : ""}`}
                  aria-invalid={error ? true : undefined}
                  onChange={(event) => setUrl(event.currentTarget.value)}
                />
              </div>
              <button
                type="submit"
                className="govuk-button govuk-button--secondary"
                data-module="govuk-button"
                disabled={loading}
                aria-disabled={loading ? true : undefined}
              >
                {loading ? "Retrieving form…" : "Load public form"}
              </button>
            </form>
            <p className="govuk-body-s">
              Retrieval runs through the playground's server-side middleware. On a static-only host, use the bundled
              sample library or import a saved definition through the engine API.
            </p>
          </div>

          <hr className="govuk-section-break govuk-section-break--l govuk-section-break--visible" />
          <h2 className="govuk-heading-m">Two ways to render</h2>
          <dl className="govuk-summary-list govuk-summary-list--no-border">
            <div className="govuk-summary-list__row">
              <dt className="govuk-summary-list__key">GDS default</dt>
              <dd className="govuk-summary-list__value">
                One thing per page, GDS date inputs, error summary, check your answers and confirmation panel.
              </dd>
            </div>
            <div className="govuk-summary-list__row">
              <dt className="govuk-summary-list__key">Compatibility</dt>
              <dd className="govuk-summary-list__value">
                All sections on one page with source label positions, width hints and class hooks honoured. Logic and
                validation are unchanged.
              </dd>
            </div>
          </dl>
          <p className="govuk-body-s">
            Read more in the{" "}
            <a className="govuk-link" href={`${GITHUB_BASE}/docs/architecture.md`}>
              architecture notes
            </a>{" "}
            and{" "}
            <a className="govuk-link" href={`${GITHUB_BASE}/docs/compatibility.md`}>
              compatibility matrix
            </a>
            .
          </p>
        </div>
      </div>

      <section id="platform-imports" className="govuk-!-margin-top-8" aria-labelledby="platform-imports-heading">
        <div className="govuk-grid-row">
          <div className="govuk-grid-column-full">
            <span className="govuk-caption-l">Converted on load</span>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
              <h2 className="govuk-heading-l" id="platform-imports-heading" style={{ marginBottom: 12 }}>
                GOSS, Jadu and Power Pages imports in the common format
              </h2>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <a
                  className="govuk-button govuk-button--secondary govuk-!-margin-bottom-2"
                  href="?form=server-demo"
                  onClick={(event) => openWithSpa(event, () => onOpenForm("server-demo"))}
                >
                  Authoritative backend demo
                </a>
                <a
                  className="govuk-button govuk-button--secondary govuk-!-margin-bottom-2"
                  href={`?form=${encodeURIComponent("form:new")}&view=flow`}
                  onClick={(event) => openWithSpa(event, () => onOpenFlow("new"))}
                >
                  New service flow (React Flow)
                </a>
              </div>
            </div>
            <p className="govuk-body">
              Source definitions stay in their original format and are converted in the browser into CrownForms format
              (<code>crownforms/form v{formManifest.version}</code>) with Crown Expression logic and multi-stage flows
              (forms, conditions, redirects and actions). Converters cover all {manifest.totals.rootForms} public AchieveForms trees,
              GOSS iCM exports, Jadu XFP packages (including real Jadu Library forms) and Power Pages ALM YAML for both the
              classic and enhanced data model layouts, simple and multistep. Converted examples, warnings and formula checks
              are listed in the{" "}
              <a className="govuk-link" href={`${GITHUB_BASE}/corpus/converted/manifest.json`}>
                converted forms manifest
              </a>
              .
            </p>
            <div className="cf-table-scroll">
              <table className="govuk-table cf-form-table">
                <caption className="govuk-visually-hidden">
                  GOSS, Jadu and Power Pages definitions converted to the CrownForms format
                </caption>
                <thead className="govuk-table__head">
                  <tr className="govuk-table__row">
                    <th scope="col" className="govuk-table__header">
                      Sample form
                    </th>
                    <th scope="col" className="govuk-table__header">
                      Source platform
                    </th>
                    <th scope="col" className="govuk-table__header">
                      Converted form
                    </th>
                    <th scope="col" className="govuk-table__header">
                      <span className="govuk-visually-hidden">Action</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="govuk-table__body">
                  {vendorEntries.map((entry) => {
                    const slug = formSlug(entry.id);
                    const flowSlug = `form:${entry.id}`;
                    const issues = entry.issues.length;
                    return (
                      <tr className="govuk-table__row" key={entry.id}>
                        <th scope="row" className="govuk-table__header">
                          <a
                            className="govuk-link"
                            href={`?form=${encodeURIComponent(slug)}`}
                            onClick={(event) => openWithSpa(event, () => onOpenForm(slug))}
                          >
                            {entry.title}
                          </a>
                          <span className="cf-corpus-meta cf-corpus-meta--block">
                            {entry.id} · {entry.raw}
                          </span>
                        </th>
                        <td className="govuk-table__cell">
                          <strong className="govuk-tag govuk-tag--blue cf-type-tag">{VENDOR_LABELS[entry.vendor] ?? entry.vendor}</strong>
                          <span className="cf-corpus-meta cf-corpus-meta--block">
                            {entry.kind === "vendor-fixture"
                              ? "Public export"
                              : entry.kind === "generated-vendor-fixture"
                                ? "Generated package"
                                : entry.kind === "library-export"
                                  ? "Jadu Library export (CC BY-SA 4.0)"
                                  : entry.kind === "synthetic-metadata-fixture"
                                    ? "Authored metadata example"
                                    : "Authored example"}
                          </span>
                        </td>
                        <td className="govuk-table__cell">
                          <span className="cf-corpus-meta cf-corpus-meta--block">
                            {entry.sections} sections · {entry.fields} fields · {entry.formulas} Crown Expression formulas
                          </span>
                          <span className="cf-corpus-meta cf-corpus-meta--block">
                            {issues === 0
                              ? "No conversion warnings"
                              : `${issues} conversion warning${issues === 1 ? "" : "s"} (${Object.entries(entry.issueCounts)
                                  .map(([code, count]) => `${code} ×${count}`)
                                  .join(", ")})`}
                          </span>
                        </td>
                        <td className="govuk-table__cell cf-action-cell">
                          <a
                            className="govuk-link"
                            href={`?form=${encodeURIComponent(slug)}`}
                            onClick={(event) => openWithSpa(event, () => onOpenForm(slug))}
                          >
                            Open converted form<span className="govuk-visually-hidden"> {entry.title}</span>
                          </a>
                          <a
                            className="govuk-link"
                            href={`?form=${encodeURIComponent(flowSlug)}&view=flow`}
                            onClick={(event) => openWithSpa(event, () => onOpenFlow(entry.id))}
                          >
                            Open flow designer<span className="govuk-visually-hidden"> for {entry.title}</span>
                          </a>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="govuk-body-s cf-corpus-meta">
              Converted totals: {formManifest.totals.forms} forms ({Object.entries(formManifest.totals.byVendor)
                .map(([vendor, count]) => `${count} ${VENDOR_LABELS[vendor] ?? vendor}`)
                .join(", ")}) · {formatNumber(formManifest.totals.fields)} fields ·{" "}
              {formatNumber(formManifest.totals.formulas)} formulas · {formManifest.totals.formulaErrors} formula compilation errors ·{" "}
              {formManifest.totals.stages} flow stages · {formManifest.totals.actions} actions. See{" "}
              <a className="govuk-link" href={`${GITHUB_BASE}/docs/form-format.md`}>
                the format, flow and adapter notes
              </a>
              .
            </p>
          </div>
        </div>
      </section>
    </GovUkPage>
  );
}
