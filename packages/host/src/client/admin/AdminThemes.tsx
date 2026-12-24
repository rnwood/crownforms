import { useState, type FormEvent } from "react";
import {
  Badge,
  Button,
  Field,
  Input,
  Switch,
  Text,
  Textarea,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowClockwiseRegular,
  CheckmarkRegular,
  CopyRegular,
  DeleteRegular,
  EditRegular,
  PaintBrushRegular,
} from "@fluentui/react-icons";
import {
  DEFAULT_GDS_THEME,
  normaliseTheme,
  themeCssVariables,
  type CrownFormsTheme,
  type ThemeColors,
  type ThemeText,
} from "@crownforms/core";
import type { AdminTheme } from "../../auth-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, Notice, PageHeader, Panel } from "../components";
import { Link, adminHref } from "../router";
import { AdminModal } from "./AdminModal";

const useStyles = makeStyles({
  stack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "14px",
  },
  themeList: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
    gap: "12px",
  },
  themeCard: {
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
    padding: "14px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  themeHeader: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
  },
  themeTitle: {
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase400,
  },
  muted: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    margin: 0,
  },
  swatch: {
    display: "flex",
    height: "34px",
    borderRadius: tokens.borderRadiusMedium,
    overflow: "hidden",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  swatchSegment: {
    flex: "1 1 0",
  },
  actions: {
    display: "flex",
    gap: "6px",
    flexWrap: "wrap",
    marginTop: "auto",
    paddingTop: "6px",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    rowGap: "14px",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
    gap: "12px 14px",
    alignItems: "start",
  },
  sectionTitle: {
    margin: 0,
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase400,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    paddingTop: "12px",
  },
  help: {
    margin: 0,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
  },
  code: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    backgroundColor: tokens.colorNeutralBackground3,
    padding: "1px 4px",
    borderRadius: tokens.borderRadiusSmall,
  },
  switches: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
    gap: "8px 14px",
  },
});

type ThemeDraft = {
  id?: string;
  name: string;
  description: string;
  colors: ThemeColors;
  typography: CrownFormsTheme["tokens"]["typography"];
  layout: CrownFormsTheme["tokens"]["layout"];
  appearance: CrownFormsTheme["tokens"]["appearance"];
  text: ThemeText;
  customCss: string;
};

function draftFromTheme(theme?: CrownFormsTheme): ThemeDraft {
  const base = normaliseTheme(theme ?? { ...DEFAULT_GDS_THEME, id: "new-theme", name: "New theme", description: "" });
  return {
    ...(theme && !theme.builtIn ? { id: theme.id } : {}),
    name: theme?.builtIn ? `${theme.name} (copy)` : base.name,
    description: base.description ?? "",
    colors: { ...base.tokens.colors },
    typography: { ...base.tokens.typography },
    layout: { ...base.tokens.layout },
    appearance: {
      ...base.tokens.appearance,
      logoUrl: base.tokens.appearance.logoUrl ?? "",
      logoAlt: base.tokens.appearance.logoAlt ?? "",
      faviconUrl: base.tokens.appearance.faviconUrl ?? "",
    },
    text: {
      ...base.text,
      ...(base.text.footerLinks ? { footerLinks: base.text.footerLinks } : {}),
    },
    customCss: base.customCss ?? "",
  };
}

function draftToTheme(draft: ThemeDraft): Record<string, unknown> {
  return {
    ...(draft.id ? { id: draft.id } : {}),
    name: draft.name,
    description: draft.description,
    tokens: {
      colors: draft.colors,
      typography: draft.typography,
      layout: draft.layout,
      appearance: {
        ...draft.appearance,
        ...(draft.appearance.logoUrl?.trim() ? { logoUrl: draft.appearance.logoUrl.trim() } : {}),
        ...(draft.appearance.logoAlt?.trim() ? { logoAlt: draft.appearance.logoAlt.trim() } : {}),
        ...(draft.appearance.faviconUrl?.trim() ? { faviconUrl: draft.appearance.faviconUrl.trim() } : {}),
      },
    },
    text: draft.text,
    ...(draft.customCss.trim() ? { customCss: draft.customCss } : {}),
  };
}

const COLOR_FIELDS: Array<{ key: keyof ThemeColors; label: string }> = [
  { key: "brand", label: "Brand / accent" },
  { key: "brandDark", label: "Brand dark" },
  { key: "text", label: "Body text" },
  { key: "mutedText", label: "Muted text" },
  { key: "background", label: "Page background" },
  { key: "surface", label: "Surface / subtle" },
  { key: "border", label: "Border" },
  { key: "link", label: "Link" },
  { key: "linkHover", label: "Link hover" },
  { key: "focus", label: "Focus highlight" },
  { key: "focusText", label: "Focus text" },
  { key: "error", label: "Error" },
  { key: "success", label: "Success / confirmation" },
  { key: "headerBackground", label: "Header background" },
  { key: "headerText", label: "Header text" },
  { key: "footerBackground", label: "Footer background" },
  { key: "footerText", label: "Footer text" },
  { key: "buttonBackground", label: "Button background" },
  { key: "buttonText", label: "Button text" },
  { key: "buttonShadow", label: "Button shadow" },
  { key: "inputBackground", label: "Input background" },
  { key: "inputBorder", label: "Input border" },
];

function ThemeStyle({ theme }: { theme: CrownFormsTheme }) {
  const styles = useStyles();
  const variables = themeCssVariables(normaliseTheme(theme));
  return (
    <div className={`cf-theme ${styles.swatch}`} style={variables as React.CSSProperties} aria-hidden="true">
      <span className={styles.swatchSegment} style={{ backgroundColor: variables["--cf-color-header-background"] }} />
      <span className={styles.swatchSegment} style={{ backgroundColor: variables["--cf-color-brand"] }} />
      <span className={styles.swatchSegment} style={{ backgroundColor: variables["--cf-color-button-background"] }} />
      <span
        className={styles.swatchSegment}
        style={{ backgroundColor: variables["--cf-color-background"], borderLeft: `1px solid ${variables["--cf-color-border"]}` }}
      />
    </div>
  );
}

export function AdminThemes({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader(
    () => adminApi<{ themes: AdminTheme[] }>(basePath, "/themes"),
    [basePath],
  );
  const [editing, setEditing] = useState<AdminTheme | "new" | null>(null);
  const [draft, setDraft] = useState<ThemeDraft>(() => draftFromTheme());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const openNew = (source = DEFAULT_GDS_THEME): void => {
    setDraft(draftFromTheme(source));
    setFormError(null);
    setEditing("new");
  };
  const openEdit = (theme: AdminTheme): void => {
    setDraft(draftFromTheme(theme));
    setFormError(null);
    setEditing(theme);
  };

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!editing || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const isNew = editing === "new";
      const path = isNew ? "/themes" : `/themes/${encodeURIComponent(editing.id)}`;
      const response = await adminApi<{ theme: AdminTheme }>(basePath, path, {
        method: isNew ? "POST" : "PATCH",
        json: draftToTheme(draft),
      });
      setNotice(isNew ? `Theme "${response.theme.name}" created.` : `Theme "${response.theme.name}" saved.`);
      setEditing(null);
      reload();
    } catch (reason: unknown) {
      setFormError(getErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (theme: AdminTheme): Promise<void> => {
    if (!window.confirm(`Delete theme "${theme.name}"? Services and groups using it will fall back to the default GDS theme.`)) return;
    setActionError(null);
    try {
      await adminApi(basePath, `/themes/${encodeURIComponent(theme.id)}`, { method: "DELETE" });
      setNotice(`Theme "${theme.name}" deleted.`);
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const setColor = (key: keyof ThemeColors, value: string): void =>
    setDraft((current) => ({ ...current, colors: { ...current.colors, [key]: value } }));
  const setText = <K extends keyof ThemeText>(key: K, value: ThemeText[K]): void =>
    setDraft((current) => ({ ...current, text: { ...current.text, [key]: value } }));
  const setAppearance = <K extends keyof ThemeDraft["appearance"]>(key: K, value: ThemeDraft["appearance"][K]): void =>
    setDraft((current) => ({ ...current, appearance: { ...current.appearance, [key]: value } }));

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Themes"
        description="Flexible presentation profiles for services and groups. GDS remains the default; assign a theme to a group (container) for inheritance or to an individual service to override it."
        actions={
          <Button appearance="primary" icon={<AddRegular />} onClick={() => openNew()}>
            New theme
          </Button>
        }
      />
      {actionError ? (
        <Notice intent="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </Notice>
      ) : null}
      {notice ? (
        <Notice intent="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Notice>
      ) : null}

      <Panel
        title="Theme library"
        description="Built-in GDS theme cannot be edited or deleted; clone it to create a custom theme. Assign themes in a service's Access & settings tab or when editing a group/container."
      >
        <div className={styles.stack}>
          <p className={styles.help}>
            Text fields support placeholders such as <code className={styles.code}>{"{{serviceName}}"}</code>,{" "}
            <code className={styles.code}>{"{{formTitle}}"}</code>, <code className={styles.code}>{"{{groupName}}"}</code>,{" "}
            <code className={styles.code}>{"{{organisationName}}"}</code>, <code className={styles.code}>{"{{phase}}"}</code>{" "}
            and <code className={styles.code}>{"{{year}}"}</code>. Per-group and per-service placeholder values can override
            or add values when the theme is assigned.
          </p>
          {loading && !data ? <LoadingPanel label="Loading themes." /> : null}
          {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
          {data && data.themes.length === 0 ? <EmptyState title="No themes found" /> : null}
          {data ? (
            <div className={styles.themeList}>
              {data.themes.map((theme) => (
                <div key={theme.id} className={styles.themeCard}>
                  <div className={styles.themeHeader}>
                    <span className={styles.themeTitle}>{theme.name}</span>
                    {theme.builtIn ? (
                      <Badge appearance="tint" color="brand" size="small">
                        built-in default
                      </Badge>
                    ) : null}
                    {theme.usage.forms + theme.usage.groups > 0 ? (
                      <Badge appearance="outline" color="informative" size="small">
                        {theme.usage.forms} service{theme.usage.forms === 1 ? "" : "s"} · {theme.usage.groups} group
                        {theme.usage.groups === 1 ? "" : "s"}
                      </Badge>
                    ) : null}
                  </div>
                  <ThemeStyle theme={theme} />
                  <p className={styles.muted}>{theme.description || "No description."}</p>
                  <div className={styles.actions}>
                    {theme.builtIn ? (
                      <Button size="small" appearance="secondary" icon={<CopyRegular />} onClick={() => openNew(theme)}>
                        Clone as custom theme
                      </Button>
                    ) : (
                      <>
                        <Button size="small" appearance="secondary" icon={<EditRegular />} onClick={() => openEdit(theme)}>
                          Edit
                        </Button>
                        <Button size="small" appearance="secondary" icon={<CopyRegular />} onClick={() => openNew(theme)}>
                          Clone
                        </Button>
                        <Button size="small" appearance="secondary" icon={<DeleteRegular />} onClick={() => void remove(theme)}>
                          Delete
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          <p className={styles.help}>
            <Link href={adminHref(basePath, "/forms")}>Open Services &amp; flows</Link> to assign a theme where a service or
            group is edited.
          </p>
        </div>
      </Panel>

      <AdminModal
        open={editing !== null}
        title={editing === "new" ? "New theme" : `Edit ${draft.name || "theme"}`}
        subtitle="All values are validated and merged onto the default GDS theme. Empty fields keep GDS defaults."
        onClose={() => {
          if (!saving) setEditing(null);
        }}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setEditing(null)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" form="theme-editor-form" appearance="primary" icon={<CheckmarkRegular />} disabled={saving}>
              {saving ? "Saving." : "Save theme"}
            </Button>
          </>
        }
      >
        <form id="theme-editor-form" className={styles.form} onSubmit={(event) => void save(event)}>
          {formError ? (
            <Notice intent="error" onDismiss={() => setFormError(null)}>
              {formError}
            </Notice>
          ) : null}
          <div className={styles.grid}>
            <Field label="Name" required>
              <Input
                value={draft.name}
                onChange={(event) => setDraft((current) => ({ ...current, name: event.currentTarget.value }))}
                required
              />
            </Field>
            <Field label="Description">
              <Input
                value={draft.description}
                onChange={(event) => setDraft((current) => ({ ...current, description: event.currentTarget.value }))}
              />
            </Field>
          </div>

          <h3 className={styles.sectionTitle}>Titles and placeholders</h3>
          <p className={styles.help}>
            Use placeholders in any text field: <code className={styles.code}>{"{{serviceName}}"}</code>,{" "}
            <code className={styles.code}>{"{{formTitle}}"}</code>, <code className={styles.code}>{"{{formName}}"}</code>,{" "}
            <code className={styles.code}>{"{{groupName}}"}</code>, <code className={styles.code}>{"{{organisationName}}"}</code>,{" "}
            <code className={styles.code}>{"{{phase}}"}</code>, <code className={styles.code}>{"{{year}}"}</code>. Assignment
            placeholders can supply any name (for example <code className={styles.code}>{"{{directorate}}"}</code>).
          </p>
          <div className={styles.grid}>
            <Field label="Service / product title template" hint="e.g. {{serviceName}} or Apply for {{serviceName}}">
              <Input value={draft.text.serviceName ?? ""} onChange={(event) => setText("serviceName", event.currentTarget.value)} />
            </Field>
            <Field label="Product name" hint="e.g. {{organisationName}}">
              <Input value={draft.text.productName ?? ""} onChange={(event) => setText("productName", event.currentTarget.value)} />
            </Field>
            <Field label="Organisation name">
              <Input
                value={draft.text.organisationName ?? ""}
                onChange={(event) => setText("organisationName", event.currentTarget.value)}
              />
            </Field>
            <Field label="Document title template" hint="e.g. {{serviceName}} - {{organisationName}}">
              <Input value={draft.text.titleTemplate ?? ""} onChange={(event) => setText("titleTemplate", event.currentTarget.value)} />
            </Field>
            <Field label="Phase tag" hint="alpha, beta, private beta or empty">
              <Input value={draft.text.phase ?? ""} onChange={(event) => setText("phase", event.currentTarget.value)} />
            </Field>
            <Field label="Phase banner text">
              <Input value={draft.text.phaseText ?? ""} onChange={(event) => setText("phaseText", event.currentTarget.value)} />
            </Field>
            <Field label="Service URL">
              <Input value={draft.text.serviceUrl ?? ""} onChange={(event) => setText("serviceUrl", event.currentTarget.value)} />
            </Field>
            <Field label="Homepage URL">
              <Input value={draft.text.homepageUrl ?? ""} onChange={(event) => setText("homepageUrl", event.currentTarget.value)} />
            </Field>
            <Field label="Skip link text">
              <Input value={draft.text.skipLinkText ?? ""} onChange={(event) => setText("skipLinkText", event.currentTarget.value)} />
            </Field>
            <Field label="Footer text / organisation line">
              <Input value={draft.text.footerText ?? ""} onChange={(event) => setText("footerText", event.currentTarget.value)} />
            </Field>
            <Field label="Footer copyright">
              <Input
                value={draft.text.footerCopyright ?? ""}
                onChange={(event) => setText("footerCopyright", event.currentTarget.value)}
              />
            </Field>
            <Field label="Content licence">
              <Input
                value={draft.text.contentLicence ?? ""}
                onChange={(event) => setText("contentLicence", event.currentTarget.value)}
              />
            </Field>
          </div>

          <h3 className={styles.sectionTitle}>Branding and layout</h3>
          <div className={styles.grid}>
            <Field label="Logo URL" hint="https://, root-relative path, or small embedded image data URL">
              <Input value={draft.appearance.logoUrl ?? ""} onChange={(event) => setAppearance("logoUrl", event.currentTarget.value)} />
            </Field>
            <Field label="Logo alt text">
              <Input value={draft.appearance.logoAlt ?? ""} onChange={(event) => setAppearance("logoAlt", event.currentTarget.value)} />
            </Field>
            <Field label="Favicon URL">
              <Input
                value={draft.appearance.faviconUrl ?? ""}
                onChange={(event) => setAppearance("faviconUrl", event.currentTarget.value)}
              />
            </Field>
            <Field label="Header style">
              <select
                className="cf-admin-select"
                value={draft.appearance.headerStyle}
                onChange={(event) =>
                  setAppearance("headerStyle", event.currentTarget.value as ThemeDraft["appearance"]["headerStyle"])
                }
              >
                <option value="gds">GDS dark header (default)</option>
                <option value="plain">Plain light header</option>
                <option value="hidden">No header</option>
              </select>
            </Field>
            <Field
              label="Renderer style"
              hint="GDS is the default. White label renders the optional non-GDS shell and token-driven controls."
            >
              <select
                className="cf-admin-select"
                value={draft.appearance.rendererStyle ?? "gds"}
                onChange={(event) =>
                  setAppearance(
                    "rendererStyle",
                    event.currentTarget.value as NonNullable<ThemeDraft["appearance"]["rendererStyle"]>,
                  )
                }
              >
                <option value="gds">GOV.UK Design System (default)</option>
                <option value="white-label">White label / non-GDS</option>
              </select>
            </Field>
            <Field label="Font family">
              <Input
                value={draft.typography.fontFamily}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, typography: { ...current.typography, fontFamily: event.currentTarget.value } }))
                }
              />
            </Field>
            <Field label="Heading font family">
              <Input
                value={draft.typography.headingFontFamily}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    typography: { ...current.typography, headingFontFamily: event.currentTarget.value },
                  }))
                }
              />
            </Field>
            <Field label="Base font size">
              <Input
                value={draft.typography.baseFontSize}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, typography: { ...current.typography, baseFontSize: event.currentTarget.value } }))
                }
              />
            </Field>
            <Field label="Content max width">
              <Input
                value={draft.layout.contentMaxWidth}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, layout: { ...current.layout, contentMaxWidth: event.currentTarget.value } }))
                }
              />
            </Field>
            <Field label="Corner radius">
              <Input
                value={draft.layout.borderRadius}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, layout: { ...current.layout, borderRadius: event.currentTarget.value } }))
                }
              />
            </Field>
            <Field label="Button radius">
              <Input
                value={draft.layout.buttonRadius}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, layout: { ...current.layout, buttonRadius: event.currentTarget.value } }))
                }
              />
            </Field>
          </div>
          <div className={styles.switches}>
            <Switch
              label="Show phase banner"
              checked={draft.appearance.showPhaseBanner}
              onChange={(_event, data) => setAppearance("showPhaseBanner", data.checked)}
            />
            <Switch
              label="Show service navigation"
              checked={draft.appearance.showServiceNavigation}
              onChange={(_event, data) => setAppearance("showServiceNavigation", data.checked)}
            />
            <Switch
              label="Show footer"
              checked={draft.appearance.showFooter}
              onChange={(_event, data) => setAppearance("showFooter", data.checked)}
            />
            <Switch
              label="Show skip link"
              checked={draft.appearance.showSkipLink}
              onChange={(_event, data) => setAppearance("showSkipLink", data.checked)}
            />
          </div>

          <h3 className={styles.sectionTitle}>Colours</h3>
          <div className={styles.grid}>
            {COLOR_FIELDS.map((entry) => (
              <Field key={entry.key} label={entry.label}>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <input
                    type="color"
                    aria-label={`${entry.label} picker`}
                    value={/^#[0-9a-f]{6}$/i.test(draft.colors[entry.key]) ? draft.colors[entry.key] : "#000000"}
                    onChange={(event) => setColor(entry.key, event.currentTarget.value)}
                    style={{ width: 36, height: 32, padding: 0, border: "1px solid #ccc", background: "none" }}
                  />
                  <Input
                    aria-label={entry.label}
                    value={draft.colors[entry.key]}
                    onChange={(event) => setColor(entry.key, event.currentTarget.value)}
                  />
                </div>
              </Field>
            ))}
          </div>

          <h3 className={styles.sectionTitle}>Custom CSS</h3>
          <Field label="Custom CSS (optional)" hint="Sanitised: @import, </style> and script URLs are removed. Prefer theme variables for maintainability.">
            <Textarea
              rows={4}
              value={draft.customCss}
              onChange={(event) => setDraft((current) => ({ ...current, customCss: event.currentTarget.value }))}
            />
          </Field>
          <Text className={styles.help}>
            <PaintBrushRegular /> Theme changes apply to public form pages and embedded forms immediately after saving. GDS remains
            the default for any service or group without an assigned theme.
          </Text>
        </form>
      </AdminModal>
    </div>
  );
}
