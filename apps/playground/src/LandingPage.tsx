import { useMemo, useState, type FormEvent, type MouseEvent } from "react";
import { GovUkPage } from "@crownforms/renderer";
import { VENDOR_LABELS, hostLabel, loadRemoteForm, manifest, neutralManifest, neutralSlug, type CorpusForm, type NeutralCorpusEntry, type RemoteFormResult } from "./corpus";

const GITHUB_BASE = "https://github.com/rnwood/crownforms/blob/master";

interface LandingPageProps {
  onOpenForm: (slug: string) => void;
  onOpenDesigner: (slug: string) => void;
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

function FormRow({ form, onOpen, onInspect }: { form: CorpusForm; onOpen: () => void; onInspect: () => void }) {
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
        <span className="cf-corpus-meta cf-corpus-meta--block">Corpus ID: {form.slug}</span>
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
      </td>
    </tr>
  );
}

export function LandingPage({ onOpenForm, onOpenDesigner, onOpenRemote }: LandingPageProps) {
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
  const vendorEntries = useMemo<NeutralCorpusEntry[]>(
    () => neutralManifest.entries.filter((entry) => entry.vendor !== "achieveforms"),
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
        { text: "Corpus provenance", href: `${GITHUB_BASE}/corpus/README.md` },
      ]}
      footerMetaText="CrownForms is a GDS-first forms engine with a neutral model and AchieveForms, GOSS and Jadu adapters."
    >
      <div className="govuk-grid-row">
        <div className="govuk-grid-column-two-thirds">
          <span className="govuk-caption-xl">Neutral forms platform with GDS rendering</span>
          <h1 className="govuk-heading-xl">CrownForms playground</h1>
          <p className="govuk-body-l">
            A forms runtime that converts real public AchieveForms, GOSS iCM and Jadu XFP definitions into a neutral
            format and renders them with the UK Government Design System. GDS is the default; an opt-in compatibility
            layout honours AchieveForms layout hints.
          </p>
          <p className="govuk-body">
            Pick a real public form below to open the GDS preview, or choose <strong>Inspect</strong> to explore an
            AchieveForms definition in the designer. GOSS and Jadu fixtures open in the neutral renderer under{" "}
            <a className="govuk-link" href="#neutral-imports">vendor imports</a>. Nothing is submitted to the original
            service: answers stay in this browser and the mock submit handler returns a local reference.
          </p>
        </div>
        <div className="govuk-grid-column-one-third">
          <div className="govuk-inset-text">
            <h2 className="govuk-heading-s">Built for migration evidence</h2>
            <p className="govuk-body-s">
              Every form in this corpus is checked for expression compilation, complete subform resolution,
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

      <div className="cf-stat-grid" aria-label="Public corpus at a glance">
        <div className="cf-stat">
          <span className="cf-stat__number">{formatNumber(manifest.totals.rootForms)}</span>
          <span className="cf-stat__label">public root forms</span>
        </div>
        <div className="cf-stat">
          <span className="cf-stat__number">{formatNumber(manifest.totals.subforms)}</span>
          <span className="cf-stat__label">referenced subforms resolved</span>
        </div>
        <div className="cf-stat">
          <span className="cf-stat__number">{formatNumber(manifest.totals.fields)}</span>
          <span className="cf-stat__label">fields across root forms and subforms</span>
        </div>
        <div className="cf-stat">
          <span className="cf-stat__number">{typeCount}</span>
          <span className="cf-stat__label">distinct field types</span>
        </div>
        <div className="cf-stat">
          <span className="cf-stat__number">1,033</span>
          <span className="cf-stat__label">conditional expressions compiled</span>
        </div>
      </div>

      <div className="govuk-grid-row">
        <div className="govuk-grid-column-two-thirds">
          <h2 className="govuk-heading-l">Choose a public form</h2>
          <div className="govuk-form-group">
            <label className="govuk-label" htmlFor="corpus-filter">
              Filter forms
            </label>
            <div id="corpus-filter-hint" className="govuk-hint">
              Search by form name, council, service or corpus ID.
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
              <caption className="govuk-visually-hidden">Public AchieveForms definitions in the compatibility corpus</caption>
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
              Retrieval runs through the playground’s server-side middleware. On a static-only host, use the bundled
              corpus or import a saved definition through the engine API.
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

      <section id="neutral-imports" className="govuk-!-margin-top-8" aria-labelledby="neutral-imports-heading">
        <div className="govuk-grid-row">
          <div className="govuk-grid-column-full">
            <span className="govuk-caption-l">Converted on load/import</span>
            <h2 className="govuk-heading-l" id="neutral-imports-heading">
              GOSS and Jadu imports through the neutral model
            </h2>
            <p className="govuk-body">
              Vendor definitions stay in their source format in the corpus and are converted on load into{" "}
              <code>crownforms/neutral v{neutralManifest.version}</code> with Crown Expression formulas. The same
              adapters convert all {manifest.totals.rootForms} public AchieveForms trees; the neutral snapshots,
              conversion warnings and formula checks are published in the{" "}
              <a className="govuk-link" href={`${GITHUB_BASE}/corpus/neutral/manifest.json`}>
                neutral corpus manifest
              </a>
              .
            </p>
            <div className="cf-table-scroll">
              <table className="govuk-table cf-neutral-table">
                <caption className="govuk-visually-hidden">
                  GOSS and Jadu definitions converted to the neutral CrownForms model
                </caption>
                <thead className="govuk-table__head">
                  <tr className="govuk-table__row">
                    <th scope="col" className="govuk-table__header">
                      Form fixture
                    </th>
                    <th scope="col" className="govuk-table__header">
                      Vendor format
                    </th>
                    <th scope="col" className="govuk-table__header">
                      Neutral conversion
                    </th>
                    <th scope="col" className="govuk-table__header">
                      <span className="govuk-visually-hidden">Action</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="govuk-table__body">
                  {vendorEntries.map((entry) => {
                    const slug = neutralSlug(entry.id);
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
                            {entry.kind === "vendor-fixture" ? "Public export" : "Generated package"}
                          </span>
                        </td>
                        <td className="govuk-table__cell">
                          <span className="cf-corpus-meta cf-corpus-meta--block">
                            {entry.sections} sections · {entry.fields} fields · {entry.formulas} neutral formulas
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
                            Open neutral preview<span className="govuk-visually-hidden"> {entry.title}</span>
                          </a>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="govuk-body-s cf-corpus-meta">
              Neutral corpus totals: {neutralManifest.totals.forms} converted forms ({neutralManifest.totals.byVendor.achieveforms} AchieveForms,{" "}
              {neutralManifest.totals.byVendor.goss} GOSS, {neutralManifest.totals.byVendor.jadu} Jadu) · {formatNumber(neutralManifest.totals.fields)} fields ·{" "}
              {formatNumber(neutralManifest.totals.formulas)} formulas · {neutralManifest.totals.formulaErrors} formula compilation errors. See{" "}
              <a className="govuk-link" href={`${GITHUB_BASE}/docs/neutral.md`}>
                the neutral format and adapters notes
              </a>
              .
            </p>
          </div>
        </div>
      </section>
    </GovUkPage>
  );
}
