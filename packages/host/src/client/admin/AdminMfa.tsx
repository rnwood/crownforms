import { useState, type FormEvent } from "react";
import {
  Button,
  Field,
  Input,
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import {
  ArrowClockwiseRegular,
  ArrowDownloadRegular,
  AddRegular,
  DeleteRegular,
  KeyRegular,
  ShieldRegular,
} from "@fluentui/react-icons";
import { QRCodeSVG } from "qrcode.react";
import type { AdminMfaStatus } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, KeyValue, LoadingPanel, Notice, PageHeader, Panel } from "../components";

interface Enrollment {
  secret: string;
  otpauthUrl: string;
  recoveryCodes: string[];
}

const useStyles = makeStyles({
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
    gap: "16px",
    alignItems: "start",
  },
  stack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
  },
  body: {
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase400,
    margin: 0,
  },
  hint: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    margin: 0,
  },
  secret: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase300,
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    padding: "8px 10px",
    overflowWrap: "anywhere",
    letterSpacing: "0.05em",
  },
  qrRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: "18px",
    alignItems: "flex-start",
  },
  qr: {
    padding: "12px",
    backgroundColor: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
  },
  codes: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
    gap: "6px 14px",
    margin: 0,
    paddingLeft: "18px",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase300,
  },
  passkeys: {
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  passkeyItem: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "8px",
    padding: "8px 10px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
  },
  inlineForm: {
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
    alignItems: "flex-end",
  },
});

export function AdminMfa({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader(
    () => adminApi<AdminMfaStatus>(basePath, "/mfa/status"),
    [basePath],
  );
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [confirmCode, setConfirmCode] = useState("");
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [disableCode, setDisableCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [passkeyName, setPasskeyName] = useState("");
  const [newRecoveryCodes, setNewRecoveryCodes] = useState<string[] | null>(null);

  const reloadStatus = (): void => {
    reload();
  };

  const runAction = async (key: string, action: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(key);
    setNotice(null);
    setActionError(null);
    try {
      await action();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setBusy(null);
    }
  };

  const startEnrollment = (): Promise<void> =>
    runAction("enroll", async () => {
      const result = await adminApi<Enrollment>(basePath, "/mfa/enroll", { method: "POST", json: {} });
      setEnrollment(result);
      setConfirmCode("");
      setConfirmError(null);
      setNotice("Scan the QR code or enter the secret in your authenticator app, then confirm with a code.");
      reloadStatus();
    });

  const confirmEnrollment = (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return Promise.resolve();
    const code = confirmCode.trim();
    if (!code) {
      setConfirmError("Enter the 6-digit code from your authenticator app.");
      return Promise.resolve();
    }
    setBusy("confirm");
    setConfirmError(null);
    setActionError(null);
    return adminApi<{ ok: boolean; enabled: boolean; verified: boolean }>(basePath, "/mfa/confirm", {
      method: "POST",
      json: { code },
    })
      .then(() => {
        setEnrollment(null);
        setConfirmCode("");
        setNotice("Multi-factor authentication is enabled and this session is verified.");
        reloadStatus();
      })
      .catch((reason: unknown) => {
        setConfirmError(getErrorMessage(reason));
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const verifyStepUp = (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return Promise.resolve();
    const code = verifyCode.trim();
    if (!code) {
      setVerifyError("Enter an authenticator or recovery code.");
      return Promise.resolve();
    }
    setBusy("verify");
    setVerifyError(null);
    return adminApi<{ ok: boolean; method: string }>(basePath, "/mfa/verify", {
      method: "POST",
      json: { code },
    })
      .then((result) => {
        setVerifyCode("");
        setNotice(result.method === "recovery" ? "MFA verified with a recovery code." : "MFA verified for this session.");
        reloadStatus();
      })
      .catch((reason: unknown) => {
        setVerifyError(getErrorMessage(reason));
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const revokeStepUp = (): Promise<void> =>
    runAction("revoke", async () => {
      await adminApi(basePath, "/mfa/revoke", { method: "POST", json: {} });
      setNotice("Step-up verification was revoked. Verify again before sensitive actions.");
      reloadStatus();
    });

  const disableMfa = (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return Promise.resolve();
    setBusy("disable");
    return adminApi(basePath, "/mfa/disable", {
      method: "POST",
      json: disableCode.trim() ? { code: disableCode.trim() } : {},
    })
      .then(() => {
        setDisableCode("");
        setEnrollment(null);
        setNewRecoveryCodes(null);
        setNotice("Multi-factor authentication was disabled.");
        reloadStatus();
      })
      .catch((reason: unknown) => {
        setActionError(getErrorMessage(reason));
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const downloadCodes = (codes: string[]): void => {
    const content = [
      "CrownForms MFA recovery codes",
      "Each code can be used once. Store them somewhere safe and offline.",
      "",
      ...codes,
      "",
      `Generated: ${new Date().toISOString()}`,
    ].join("\r\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "crownforms-recovery-codes.txt";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const downloadRecoveryCodes = (): void => {
    if (enrollment) downloadCodes(enrollment.recoveryCodes);
  };

  const registerPasskey = (): Promise<void> =>
    runAction("passkey-add", async () => {
      setNewRecoveryCodes(null);
      if (!browserSupportsWebAuthn()) {
        throw new Error("This browser does not support passkeys (WebAuthn). Use a modern browser over HTTPS or localhost.");
      }
      const { options } = await adminApi<{ options: PublicKeyCredentialCreationOptionsJSON }>(
        basePath,
        "/mfa/passkeys/registration/options",
        { method: "POST", json: {} },
      );
      let response;
      try {
        response = await startRegistration({ optionsJSON: options });
      } catch (reason: unknown) {
        throw new Error(
          reason instanceof Error && reason.name === "NotAllowedError"
            ? "Passkey creation was cancelled or timed out."
            : getErrorMessage(reason),
        );
      }
      const result = await adminApi<{ ok: boolean; verified?: boolean }>(basePath, "/mfa/passkeys/registration/verify", {
        method: "POST",
        json: { response, ...(passkeyName.trim() ? { name: passkeyName.trim() } : {}) },
      });
      setPasskeyName("");
      setNotice(
        result.verified
          ? "Passkey added and this session is verified."
          : "Passkey added. It can now be used to verify this account.",
      );
      reloadStatus();
    });

  const verifyWithPasskey = (): Promise<void> =>
    runAction("passkey-verify", async () => {
      setNewRecoveryCodes(null);
      if (!browserSupportsWebAuthn()) {
        throw new Error("This browser does not support passkeys (WebAuthn).");
      }
      const { options } = await adminApi<{ options: PublicKeyCredentialRequestOptionsJSON }>(
        basePath,
        "/mfa/passkeys/verify/options",
        { method: "POST", json: {} },
      );
      let response;
      try {
        response = await startAuthentication({ optionsJSON: options });
      } catch (reason: unknown) {
        throw new Error(
          reason instanceof Error && reason.name === "NotAllowedError"
            ? "Passkey verification was cancelled or timed out."
            : getErrorMessage(reason),
        );
      }
      await adminApi(basePath, "/mfa/passkeys/verify", { method: "POST", json: { response } });
      setNotice("MFA verified with a passkey for this session.");
      reloadStatus();
    });

  const removePasskey = (id: string, name: string): Promise<void> =>
    runAction(`passkey-remove-${id}`, async () => {
      if (!window.confirm(`Remove the passkey "${name}"?`)) return;
      await adminApi(basePath, `/mfa/passkeys/${encodeURIComponent(id)}`, { method: "DELETE" });
      setNotice(`Passkey "${name}" was removed.`);
      reloadStatus();
    });

  const regenerateRecoveryCodes = (): Promise<void> =>
    runAction("recovery-regenerate", async () => {
      const result = await adminApi<{ ok: boolean; recoveryCodes: string[] }>(
        basePath,
        "/mfa/recovery-codes/regenerate",
        { method: "POST", json: {} },
      );
      setNewRecoveryCodes(result.recoveryCodes);
      setNotice("New recovery codes were generated. Previous recovery codes no longer work.");
      reloadStatus();
    });

  const policyText = (status: AdminMfaStatus): string => {
    if (!status.available) return "MFA is not enabled on this host.";
    if (!status.required) return "MFA is optional for this account (not required by host policy).";
    const parts: string[] = [];
    if (status.policy?.requiredForGlobalAdmin) parts.push("global administrators");
    if (status.policy?.requiredForPermissions?.length) {
      parts.push(`permissions: ${status.policy.requiredForPermissions.join(", ")}`);
    }
    return `MFA step-up is required for ${parts.join(" and ") || "configured actions"}.`;
  };

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="MFA & security"
        description="Set up an authenticator app and passkeys for multi-factor authentication and verify sensitive admin actions."
        actions={
          <Button icon={<ArrowClockwiseRegular />} onClick={reloadStatus} disabled={loading}>
            Refresh
          </Button>
        }
      />
      {notice ? (
        <Notice intent="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Notice>
      ) : null}
      {actionError ? (
        <Notice intent="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </Notice>
      ) : null}
      {error ? <ErrorPanel message={error} onRetry={reloadStatus} /> : null}
      {loading && !data ? <LoadingPanel label="Loading MFA status." /> : null}

      {data ? (
        <div className={styles.grid}>
          <Panel title="MFA status" description="Your current factor and this session's verification state.">
            <dl className={styles.stack} style={{ margin: 0 }}>
              <KeyValue label="Available">{data.available ? "Yes" : "No"}</KeyValue>
              <KeyValue label="MFA enabled">{data.enabled ? "Yes" : "No"}</KeyValue>
              <KeyValue label="Session verified">{data.verified ? "Yes" : "No"}</KeyValue>
              <KeyValue label="Required for your account">{data.required ? "Yes" : "No"}</KeyValue>
              <KeyValue label="Passkeys">{data.passkeyCount ?? data.passkeys?.length ?? 0}</KeyValue>
              {data.available ? (
                <KeyValue label="Unused recovery codes">{data.recoveryCodesRemaining ?? 0}</KeyValue>
              ) : null}
            </dl>
            <Text className={styles.body}>{policyText(data)}</Text>
            {data.lockedUntil ? (
              <Notice intent="warning">
                Too many failed attempts. Try again after {new Date(data.lockedUntil).toLocaleString()}.
              </Notice>
            ) : null}
            {!data.available ? (
              <Notice intent="info">
                Configure <code>mfa</code> (for example <code>--mfa-require-global-admin</code>) on the host to enable TOTP MFA.
              </Notice>
            ) : null}
          </Panel>

          {data.available && !data.totpConfirmed && !enrollment ? (
            <Panel
              title={data.enabled ? "Add an authenticator app" : "Enable MFA"}
              description="Use a TOTP authenticator app (for example Microsoft Authenticator, Google Authenticator or 1Password) or add a passkey below."
            >              <Text className={styles.body}>
                {data.totpEnrolled
                  ? "You have a pending authenticator enrolment that has not been confirmed. Starting again replaces the pending secret and recovery codes."
                  : data.enabled
                    ? "You have passkeys registered. Add an authenticator app and recovery codes as an additional way to verify."
                    : "MFA is not enabled for your account yet. Generate an authenticator secret and recovery codes, confirm with a code, or register a passkey below."}
              </Text>
              <Button
                appearance="primary"
                icon={<ShieldRegular />}
                onClick={() => void startEnrollment()}
                disabled={busy !== null}
              >
                {busy === "enroll" ? "Generating." : data.totpEnrolled ? "Restart authenticator setup" : "Set up authenticator app"}
              </Button>
            </Panel>
          ) : null}

          {data.available && enrollment ? (
            <Panel
              title="Set up authenticator"
              description="Scan the QR code with your authenticator app or enter the secret key manually."
            >
              <div className={styles.qrRow}>
                <div className={styles.qr} role="img" aria-label="QR code to add this account to your authenticator app">
                  <QRCodeSVG value={enrollment.otpauthUrl} size={180} marginSize={2} />
                </div>
                <div className={styles.stack} style={{ flex: "1 1 240px" }}>
                  <Text className={styles.body}>If you cannot scan the code, enter this setup key:</Text>
                  <code className={styles.secret} data-testid="mfa-secret">{enrollment.secret}</code>
                  <details>
                    <summary className="govuk-link">Show otpauth link</summary>
                    <code className={styles.secret}>{enrollment.otpauthUrl}</code>
                  </details>
                </div>
              </div>
              <div className={styles.stack}>
                <Text className={styles.body}>
                  Save these single-use recovery codes now. They are shown only once and can be used if you lose access to
                  your authenticator app.
                </Text>
                <ul className={styles.codes} aria-label="Recovery codes">
                  {enrollment.recoveryCodes.map((code) => (
                    <li key={code}>{code}</li>
                  ))}
                </ul>
                <div>
                  <Button
                    appearance="secondary"
                    icon={<ArrowDownloadRegular />}
                    onClick={downloadRecoveryCodes}
                  >
                    Download recovery codes
                  </Button>
                </div>
              </div>
              <form onSubmit={(event) => void confirmEnrollment(event)} noValidate>
                <div className={styles.inlineForm}>
                  <Field
                    label="Enter the 6-digit code from your authenticator app"
                    validationMessage={confirmError ?? undefined}
                    validationState={confirmError ? "error" : "none"}
                  >
                    <Input
                      value={confirmCode}
                      onChange={(_event, input) => setConfirmCode(input.value)}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      placeholder="123456"
                      maxLength={8}
                      aria-label="Authenticator confirmation code"
                    />
                  </Field>
                  <Button
                    appearance="primary"
                    type="submit"
                    icon={<KeyRegular />}
                    disabled={busy !== null}
                  >
                    {busy === "confirm" ? "Confirming." : "Confirm and enable MFA"}
                  </Button>
                </div>
              </form>
            </Panel>
          ) : null}

          {data.available ? (
            <Panel
              title="Passkeys"
              description="Register a passkey (platform authenticator, security key or phone) as an alternative second factor. Passkey data never leaves the authenticator."
            >
              {(data.passkeys ?? []).length === 0 ? (
                <Text className={styles.body}>No passkeys are registered for your account yet.</Text>
              ) : (
                <ul className={styles.passkeys} aria-label="Registered passkeys">
                  {(data.passkeys ?? []).map((passkey) => (
                    <li key={passkey.id} className={styles.passkeyItem}>
                      <div>
                        <Text weight="semibold">{passkey.name}</Text>
                        <div className={styles.hint}>
                          {passkey.deviceType === "multiDevice" ? "Synced passkey" : "Single-device passkey"}
                          {passkey.backedUp ? " · backed up" : ""} · added {new Date(passkey.createdAt).toLocaleDateString()}
                          {passkey.lastUsedAt ? ` · last used ${new Date(passkey.lastUsedAt).toLocaleDateString()}` : ""}
                        </div>
                      </div>
                      <Button
                        appearance="secondary"
                        icon={<DeleteRegular />}
                        disabled={busy !== null || !data.verified}
                        onClick={() => void removePasskey(passkey.id, passkey.name)}
                      >
                        {busy === `passkey-remove-${passkey.id}` ? "Removing." : "Remove"}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className={styles.inlineForm}>
                <Field label="Passkey name (optional)">
                  <Input
                    value={passkeyName}
                    placeholder="e.g. Work laptop"
                    maxLength={80}
                    onChange={(_event, input) => setPasskeyName(input.value)}
                  />
                </Field>
                <Button
                  appearance="secondary"
                  icon={<AddRegular />}
                  onClick={() => void registerPasskey()}
                  disabled={busy !== null || ((data.passkeyCount ?? 0) > 0 && !data.verified)}
                >
                  {busy === "passkey-add" ? "Waiting for authenticator." : "Add passkey"}
                </Button>
                {!data.verified && (data.passkeyCount ?? 0) > 0 ? (
                  <Button
                    appearance="primary"
                    icon={<KeyRegular />}
                    onClick={() => void verifyWithPasskey()}
                    disabled={busy !== null}
                  >
                    {busy === "passkey-verify" ? "Waiting for passkey." : "Verify with passkey"}
                  </Button>
                ) : null}
              </div>
              <Text className={styles.hint}>
                {data.verified
                  ? "Your session is verified, so you can add or remove passkeys."
                  : (data.passkeyCount ?? 0) > 0
                    ? "Verify this session (with a passkey or your authenticator) before adding or removing passkeys."
                    : "Registering your first passkey also verifies this session."}
              </Text>
            </Panel>
          ) : null}

          {data.available && data.enabled ? (
            <Panel
              title="Verify this session"
              description="Step up verification lasts until the configured expiry (default 8 hours) or until you revoke it."
            >
              {data.verified ? (
                <>
                  <Notice intent="success">This session is verified for MFA-protected actions.</Notice>
                  <Button
                    appearance="secondary"
                    onClick={() => void revokeStepUp()}
                    disabled={busy !== null}
                  >
                    {busy === "revoke" ? "Revoking." : "Revoke step-up"}
                  </Button>
                </>
              ) : (
                <>
                  <form onSubmit={(event) => void verifyStepUp(event)} noValidate>
                    <div className={styles.inlineForm}>
                      <Field
                        label="Authentication or recovery code"
                        validationMessage={verifyError ?? undefined}
                        validationState={verifyError ? "error" : "none"}
                      >
                        <Input
                          value={verifyCode}
                          onChange={(_event, input) => setVerifyCode(input.value)}
                          autoComplete="one-time-code"
                          placeholder="123456 or XXXX-XXXXX"
                          aria-label="Authentication or recovery code"
                        />
                      </Field>
                      <Button
                        appearance="primary"
                        type="submit"
                        icon={<KeyRegular />}
                        disabled={busy !== null || !(data.totpConfirmed ?? data.confirmed)}
                      >
                        {busy === "verify" ? "Verifying." : "Verify session"}
                      </Button>
                    </div>
                    {!(data.totpConfirmed ?? false) ? (
                      <Text className={styles.hint}>
                        No authenticator app is set up for this account. Use a passkey below, or set up an authenticator app
                        and recovery codes first.
                      </Text>
                    ) : null}
                  </form>
                  {(data.passkeyCount ?? 0) > 0 ? (
                    <div style={{ marginTop: 10 }}>
                      <Button
                        appearance="primary"
                        icon={<KeyRegular />}
                        onClick={() => void verifyWithPasskey()}
                        disabled={busy !== null}
                      >
                        {busy === "passkey-verify" ? "Waiting for passkey." : "Verify with passkey"}
                      </Button>
                    </div>
                  ) : null}
                </>
              )}
            </Panel>
          ) : null}

          {data.available && data.totpConfirmed ? (
            <Panel
              title="Recovery codes"
              description="Recovery codes let you verify if you lose access to your authenticator. Each code works once."
            >
              <Text className={styles.body}>
                {data.recoveryCodesRemaining ?? 0} unused recovery code{data.recoveryCodesRemaining === 1 ? "" : "s"} remaining.
                Regenerating replaces every existing recovery code.
              </Text>
              {!data.verified ? (
                <Text className={styles.hint}>Verify this session before regenerating recovery codes.</Text>
              ) : null}
              {newRecoveryCodes ? (
                <div className={styles.stack}>
                  <Notice intent="success">
                    Save these new recovery codes now. They are shown only once.
                  </Notice>
                  <ul className={styles.codes} aria-label="New recovery codes">
                    {newRecoveryCodes.map((code) => (
                      <li key={code}>{code}</li>
                    ))}
                  </ul>
                  <div>
                    <Button
                      appearance="secondary"
                      icon={<ArrowDownloadRegular />}
                      onClick={() => downloadCodes(newRecoveryCodes)}
                    >
                      Download recovery codes
                    </Button>
                  </div>
                </div>
              ) : null}
              <div>
                <Button
                  appearance="secondary"
                  icon={<ArrowClockwiseRegular />}
                  onClick={() => void regenerateRecoveryCodes()}
                  disabled={busy !== null || !data.verified}
                >
                  {busy === "recovery-regenerate" ? "Regenerating." : "Regenerate recovery codes"}
                </Button>
              </div>
            </Panel>
          ) : null}

          {data.available && data.enabled ? (
            <Panel title="Disable MFA" description="Remove the authenticator factor, recovery codes and all registered passkeys.">
              <Text className={styles.body}>
                Enter a current authenticator or recovery code (or verify this session first) to disable MFA. This takes
                effect immediately for future protected actions.
              </Text>
              <form onSubmit={(event) => void disableMfa(event)} noValidate>
                <div className={styles.inlineForm}>
                  <Field label="Code to disable MFA">
                    <Input
                      value={disableCode}
                      onChange={(_event, input) => setDisableCode(input.value)}
                      autoComplete="one-time-code"
                      placeholder="Authenticator or recovery code"
                      aria-label="Code to disable MFA"
                    />
                  </Field>
                  <Button
                    appearance="secondary"
                    type="submit"
                    disabled={busy !== null}
                  >
                    {busy === "disable" ? "Disabling." : "Disable MFA"}
                  </Button>
                </div>
              </form>
            </Panel>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
