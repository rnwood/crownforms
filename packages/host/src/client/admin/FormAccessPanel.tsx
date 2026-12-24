import { useEffect, useState, type FormEvent } from "react";
import {
  Badge,
  Button,
  Checkbox,
  Field,
  Select,
  Subtitle2,
  Text,
  Textarea,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkRegular } from "@fluentui/react-icons";
import type { AccessMeta, AdminFormAccessSettings, PermissionGrant } from "../../auth-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, LoadingPanel, Notice } from "../components";
import { Link, adminHref } from "../router";
import { AccessGrants } from "./AccessGrants";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    rowGap: "16px",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
    gap: "16px",
    alignItems: "start",
  },
  checkboxBlock: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
    paddingTop: "8px",
  },
  hint: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    marginLeft: "32px",
  },
  grants: {
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    paddingTop: "16px",
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
  },
  muted: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    margin: 0,
  },
  inheritedGroup: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  inheritedHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: "4px 12px",
  },
  inheritedLink: {
    color: tokens.colorBrandForegroundLink,
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
    textDecoration: "none",
    ":hover": { textDecoration: "underline" },
  },
  inheritedList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  inheritedItem: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "6px",
    fontSize: tokens.fontSizeBase300,
  },
  inheritedGrantee: {
    fontWeight: tokens.fontWeightMedium,
  },
});

export function FormAccessPanel({
  basePath,
  formId,
  settings,
  grants,
  onChanged,
}: {
  basePath: string;
  formId: string;
  settings: AdminFormAccessSettings;
  grants: PermissionGrant[];
  onChanged: () => void;
}) {
  const styles = useStyles();
  const meta = useLoader(() => adminApi<AccessMeta>(basePath, "/access/meta"), [basePath]);
  const inheritedLoader = useLoader(
    () =>
      Promise.all([
        adminApi<{ grants: PermissionGrant[] }>(basePath, "/permissions?scopeType=global&scopeId=global"),
        settings.containerId
          ? adminApi<{ grants: PermissionGrant[] }>(
              basePath,
              `/permissions?scopeType=container&scopeId=${encodeURIComponent(settings.containerId)}`,
            )
          : Promise.resolve({ grants: [] as PermissionGrant[] }),
      ]).then(([global, container]) => ({ global: global.grants, container: container.grants })),
    [basePath, settings.containerId],
  );
  const [containerId, setContainerId] = useState(settings.containerId ?? "");
  const [themeId, setThemeId] = useState(settings.themeId ?? "");
  const [themePlaceholdersText, setThemePlaceholdersText] = useState(() =>
    JSON.stringify(settings.themePlaceholders ?? {}, null, 2),
  );
  const [captchaMode, setCaptchaMode] = useState<"inherit" | "on" | "off">(settings.captcha?.mode ?? "inherit");
  const [captchaSession, setCaptchaSession] = useState(
    settings.captcha?.mode === "on" ? settings.captcha.protect.includes("session") : true,
  );
  const [captchaSubmit, setCaptchaSubmit] = useState(
    settings.captcha?.mode === "on" ? settings.captcha.protect.includes("submit") : false,
  );
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setContainerId(settings.containerId ?? "");
  }, [settings.containerId]);
  useEffect(() => {
    setThemeId(settings.themeId ?? "");
  }, [settings.themeId]);
  useEffect(() => {
    setThemePlaceholdersText(JSON.stringify(settings.themePlaceholders ?? {}, null, 2));
  }, [settings.themePlaceholders]);
  useEffect(() => {
    setCaptchaMode(settings.captcha?.mode ?? "inherit");
    if (settings.captcha?.mode === "on") {
      setCaptchaSession(settings.captcha.protect.includes("session"));
      setCaptchaSubmit(settings.captcha.protect.includes("submit"));
    } else {
      setCaptchaSession(true);
      setCaptchaSubmit(false);
    }
  }, [settings.captcha]);

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      let themePlaceholders: Record<string, string> = {};
      const raw = themePlaceholdersText.trim();
      if (raw !== "") {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          throw new Error("Theme placeholders must be valid JSON, for example {\"organisationName\": \"Example Council\"}.");
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Theme placeholders must be a JSON object of placeholder names to text values.");
        }
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value !== "string") throw new Error(`Theme placeholder "${key}" must be a string.`);
          themePlaceholders[key] = value;
        }
      }
      let captcha: { mode: "inherit" | "on" | "off"; protect?: Array<"session" | "submit"> } = { mode: captchaMode };
      if (captchaMode === "on") {
        const protect: Array<"session" | "submit"> = [];
        if (captchaSession) protect.push("session");
        if (captchaSubmit) protect.push("submit");
        if (protect.length === 0) {
          throw new Error("Select at least one action to protect with CAPTCHA, or choose a different CAPTCHA mode.");
        }
        captcha = { mode: "on", protect };
      }
      await adminApi(basePath, `/forms/${encodeURIComponent(formId)}/access`, {
        method: "PATCH",
        json: {
          containerId: containerId || null,
          themeId: themeId || null,
          themePlaceholders,
          captcha,
        },
      });
      setNotice("Access, CAPTCHA and theme settings saved.");
      onChanged();
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  if (meta.loading && !meta.data) return <LoadingPanel label="Loading access settings…" />;
  if (meta.error) return <ErrorPanel message={meta.error} onRetry={meta.reload} />;
  if (!meta.data) return null;

  const formScopedPermissions = new Set(
    meta.data.permissions
      .filter((permission) => permission.scopes.includes("form"))
      .map((permission) => permission.id),
  );
  const inheritedGlobal = (inheritedLoader.data?.global ?? []).filter((grant) =>
    formScopedPermissions.has(grant.permission),
  );
  const inheritedContainer = (inheritedLoader.data?.container ?? []).filter((grant) =>
    formScopedPermissions.has(grant.permission),
  );
  const containerName = settings.containerId
    ? (meta.data.containers.find((container) => container.id === settings.containerId)?.name ?? settings.containerId)
    : null;
  const selectedContainer = containerId ? meta.data.containers.find((container) => container.id === containerId) : undefined;
  const captchaDefaults = meta.data.captcha;
  const captchaHint = !captchaDefaults?.available
    ? "Host CAPTCHA is not configured, so services can only use the host default or turn CAPTCHA off."
    : captchaDefaults.required
      ? `Host default enforces CAPTCHA (${captchaDefaults.provider ?? "host provider"}) for ${captchaDefaults.protect.join(" and ") || "session"}.`
      : `Host CAPTCHA (${captchaDefaults.provider ?? "host provider"}) is configured but optional by default. Choose "Require CAPTCHA for this service" to enforce it here.`;
  const inheritedThemeName = (() => {
    if (themeId) {
      const selected = meta.data.themes.find((theme) => theme.id === themeId);
      return selected ? `This service uses its own theme: ${selected.name}.` : "This service has its own theme.";
    }
    if (selectedContainer?.themeId) {
      const groupTheme = meta.data.themes.find((theme) => theme.id === selectedContainer.themeId);
      return `Inheriting the group theme${groupTheme ? ` "${groupTheme.name}"` : ""} from ${selectedContainer.name}.`;
    }
    return "Inheriting the default GDS theme.";
  })();
  const renderInheritedGrant = (grant: PermissionGrant) => (
    <li key={grant.id} className={styles.inheritedItem}>
      <Badge appearance="tint" color="informative" size="small">
        {grant.subjectType}
      </Badge>
      <span className={styles.inheritedGrantee}>{grant.subjectLabel ?? grant.subjectId}</span>
      <code>{grant.permission}</code>
    </li>
  );

  return (
    <div className={styles.root}>
      {error ? (
        <Notice intent="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      ) : null}
      {notice ? (
        <Notice intent="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Notice>
      ) : null}
      <form className={styles.form} onSubmit={(event) => void save(event)}>
        <div className={styles.grid}>
          <Field label="Container">
            <Select
              aria-label="Container"
              value={containerId}
              onChange={(event) => setContainerId(event.currentTarget.value)}
            >
              <option value="">No container</option>
              {meta.data.containers.map((container) => (
                <option key={container.id} value={container.id}>
                  {container.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Theme" hint={inheritedThemeName}>
            <Select
              aria-label="Theme"
              value={themeId}
              onChange={(event) => setThemeId(event.currentTarget.value)}
            >
              <option value="">Inherit from group / default (GDS)</option>
              {meta.data.themes.map((theme) => (
                <option key={theme.id} value={theme.id}>
                  {theme.name}
                  {theme.builtIn ? " (default)" : ""}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field
          label="Theme placeholders (JSON)"
          hint={'Values for {{placeholders}} in this service\'s theme, e.g. {"organisationName": "Example Council", "directorate": "Housing"}. Service values override group values.'}
        >
          <Textarea
            aria-label="Theme placeholders (JSON)"
            rows={3}
            value={themePlaceholdersText}
            onChange={(event) => setThemePlaceholdersText(event.currentTarget.value)}
          />
        </Field>
        <div className={styles.grid}>
          <Field label="CAPTCHA protection" hint={captchaHint}>
            <Select
              aria-label="CAPTCHA protection"
              value={captchaMode}
              onChange={(event) =>
                setCaptchaMode(event.currentTarget.value === "on" ? "on" : event.currentTarget.value === "off" ? "off" : "inherit")
              }
            >
              <option value="inherit">Use host default</option>
              <option value="on" disabled={!captchaDefaults?.available}>
                Require CAPTCHA for this service
              </option>
              <option value="off">Turn off CAPTCHA for this service</option>
            </Select>
          </Field>
        </div>
        {captchaMode === "on" ? (
          <div className={styles.checkboxBlock}>
            <Text weight="semibold">Require CAPTCHA when</Text>
            <Checkbox
              checked={captchaSession}
              onChange={(event) => setCaptchaSession(event.currentTarget.checked)}
              label="Starting a form (creating a session)"
            />
            <Checkbox
              checked={captchaSubmit}
              onChange={(event) => setCaptchaSubmit(event.currentTarget.checked)}
              label="Submitting final answers"
            />
            <Text className={styles.hint}>
              The host CAPTCHA provider, site key and verification secret are shared across services.
            </Text>
          </div>
        ) : null}
        <div>
          <Button type="submit" appearance="primary" icon={<CheckmarkRegular />} disabled={saving}>
            {saving ? "Saving…" : "Save access settings"}
          </Button>
        </div>
      </form>

      <div className={styles.grants}>
        <Subtitle2>Inherited permissions</Subtitle2>
        {inheritedLoader.loading && !inheritedLoader.data ? <LoadingPanel label="Loading inherited permissions…" /> : null}
        {inheritedLoader.error ? <ErrorPanel message={inheritedLoader.error} onRetry={inheritedLoader.reload} /> : null}
        {inheritedLoader.data ? (
          inheritedGlobal.length === 0 && inheritedContainer.length === 0 ? (
            <p className={styles.muted}>No inherited permissions apply to this form.</p>
          ) : (
            <>
              {inheritedGlobal.length > 0 ? (
                <div className={styles.inheritedGroup}>
                  <div className={styles.inheritedHeader}>
                    <Text weight="semibold">Top level</Text>
                    <Link className={styles.inheritedLink} href={adminHref(basePath, "/access")}>
                      Edit top-level permissions
                    </Link>
                  </div>
                  <ul className={styles.inheritedList} aria-label="Top-level inherited permissions">
                    {inheritedGlobal.map(renderInheritedGrant)}
                  </ul>
                </div>
              ) : null}
              {inheritedContainer.length > 0 && settings.containerId ? (
                <div className={styles.inheritedGroup}>
                  <div className={styles.inheritedHeader}>
                    <Text weight="semibold">Container{containerName ? `: ${containerName}` : ""}</Text>
                    <Link
                      className={styles.inheritedLink}
                      href={adminHref(
                        basePath,
                        `/forms?containerPermissions=${encodeURIComponent(settings.containerId)}`,
                      )}
                    >
                      Edit container permissions
                    </Link>
                  </div>
                  <ul className={styles.inheritedList} aria-label="Container inherited permissions">
                    {inheritedContainer.map(renderInheritedGrant)}
                  </ul>
                </div>
              ) : null}
            </>
          )
        ) : null}
      </div>

      <div className={styles.grants}>
        <Subtitle2>Per-form permissions</Subtitle2>
        <p className={styles.muted}>
          Grants here apply only to this form. They are additive with top-level grants (on the Permissions page) and grants
          on this form&apos;s container.
        </p>
        <AccessGrants
          basePath={basePath}
          scopeType="form"
          scopeId={formId}
          grants={grants}
          meta={meta.data}
          onChanged={onChanged}
        />
      </div>
    </div>
  );
}
