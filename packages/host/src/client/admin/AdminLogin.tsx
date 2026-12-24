import { useState, type FormEvent } from "react";
import {
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Text,
  Title2,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ArrowLeftRegular, KeyRegular } from "@fluentui/react-icons";
import type { AdminSessionInfo } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { signInWithPasskey } from "../passkey-login";
import { adminHref } from "../router";

const useStyles = makeStyles({
  shell: {
    minHeight: "100vh",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "32px 16px",
    boxSizing: "border-box",
    backgroundColor: tokens.colorNeutralBackground3,
    backgroundImage: `radial-gradient(circle at 20% 10%, ${tokens.colorBrandBackground2} 0, transparent 42%), radial-gradient(circle at 85% 90%, ${tokens.colorNeutralBackground4} 0, transparent 45%)`,
  },
  card: {
    width: "100%",
    maxWidth: "460px",
    padding: "28px 30px 24px",
    boxSizing: "border-box",
    borderRadius: tokens.borderRadiusXLarge,
    boxShadow: tokens.shadow16,
    backgroundColor: tokens.colorNeutralBackground1,
    rowGap: "14px",
  },
  logo: {
    display: "block",
    height: "34px",
    width: "auto",
    marginBottom: "2px",
  },
  header: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  title: {
    margin: 0,
    fontSize: tokens.fontSizeBase600,
    lineHeight: tokens.lineHeightBase600,
    fontWeight: tokens.fontWeightSemibold,
  },
  subtitle: {
    margin: 0,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase400,
  },
  providers: {
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
  },
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    paddingTop: "12px",
    marginTop: "4px",
  },
  fullButton: {
    width: "100%",
  },
});

export function AdminLogin({
  basePath,
  sessionInfo,
  onAuthenticated,
}: {
  basePath: string;
  sessionInfo: AdminSessionInfo;
  onAuthenticated: (session: AdminSessionInfo) => void;
}) {
  const styles = useStyles();
  const providers = sessionInfo.providers ?? [];
  const externalProviders = providers.filter((provider) => provider.type !== "fake");
  const [displayName, setDisplayName] = useState("Admin User");
  const [globalAdmin, setGlobalAdmin] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const returnTo = adminHref(basePath, "/");

  const handlePasskeySignIn = async (): Promise<void> => {
    if (passkeyBusy || submitting) return;
    setPasskeyBusy(true);
    setError(null);
    try {
      await signInWithPasskey(basePath);
      const info = await adminApi<AdminSessionInfo>(basePath, "/session");
      onAuthenticated(info);
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const info = await adminApi<AdminSessionInfo>(basePath, "/login", {
        method: "POST",
        json: { displayName, globalAdmin },
      });
      onAuthenticated(info);
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={styles.shell}>
      <Card className={styles.card} appearance="outline">
        <img src={`${basePath}/assets/crownforms-logo.png`} alt="CrownForms" className={styles.logo} />
        <div className={styles.header}>
          <Title2 as="h1" className={styles.title}>
            Sign in
          </Title2>
          <Text className={styles.subtitle}>Admin console · use an identity provider or the fake development login.</Text>
        </div>

        {error ? (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        ) : null}

        {sessionInfo.passkeyLogin ? (
          <div className={styles.providers}>
            <Button
              type="button"
              appearance="secondary"
              icon={<KeyRegular />}
              className={styles.fullButton}
              disabled={passkeyBusy || submitting}
              onClick={() => void handlePasskeySignIn()}
            >
              {passkeyBusy ? "Waiting for passkey." : "Sign in with a passkey"}
            </Button>
          </div>
        ) : null}

        {externalProviders.length > 0 ? (
          <div className={styles.providers}>
            {externalProviders.map((provider) => (
              <Button
                key={provider.id}
                as="a"
                href={`${basePath}/auth/login/${encodeURIComponent(provider.id)}?returnTo=${encodeURIComponent(returnTo)}`}
                appearance="secondary"
                icon={<KeyRegular />}
                className={styles.fullButton}
              >
                Continue with {provider.label}
              </Button>
            ))}
          </div>
        ) : null}

        {sessionInfo.fakeLogin ? (
          <>
            <MessageBar intent="warning" layout="multiline">
              <MessageBarBody>
                <MessageBarTitle>Fake development login</MessageBarTitle>
                No password is required. Choose whether this fake user joins the built-in Global Admin team for testing;
                replace the fake provider with real external identity providers before production.
              </MessageBarBody>
            </MessageBar>
            <form className={styles.form} onSubmit={(event) => void handleSubmit(event)}>
              <Field label="Display name" hint="Shown in the admin header and used for this fake session only.">
                <Input
                  type="text"
                  value={displayName}
                  maxLength={80}
                  autoComplete="name"
                  required
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </Field>
              <Field>
                <Checkbox
                  id="admin-fake-global-admin"
                  checked={globalAdmin}
                  onChange={(event) => setGlobalAdmin(event.currentTarget.checked)}
                  label="Sign in as a member of Global Admin (implicitly all permissions)"
                />
              </Field>
              <Button
                type="submit"
                appearance="primary"
                disabled={submitting || displayName.trim() === ""}
                className={styles.fullButton}
              >
                {submitting ? "Signing in…" : "Sign in"}
              </Button>
            </form>
          </>
        ) : providers.length > 0 ? (
          <Text className={styles.subtitle}>
            The fake development login is disabled. Continue with one of the identity providers above.
          </Text>
        ) : (
          <MessageBar intent="warning" layout="multiline">
            <MessageBarBody>
              <MessageBarTitle>No identity providers enabled</MessageBarTitle>
              Ask an administrator to configure a provider or enable the fake development login.
            </MessageBarBody>
          </MessageBar>
        )}

        <div className={styles.footer}>
          <Button as="a" href={`${basePath}/`} appearance="subtle" size="small" icon={<ArrowLeftRegular />}>
            Back to public forms
          </Button>
          <Text size={200} className={styles.subtitle}>
            {sessionInfo.fakeLogin ? "Development placeholder" : "Identity provider sign-in"}
          </Text>
        </div>
      </Card>
    </div>
  );
}
