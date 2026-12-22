import { useEffect, useState } from "react";
import {
  Button,
  Tab,
  TabList,
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { OpenRegular } from "@fluentui/react-icons";
import { CopyButton } from "../components";
import { AdminModal } from "./AdminModal";

type EmbedMode = "iframe" | "component";

const useStyles = makeStyles({
  content: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
  },
  lead: {
    margin: 0,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase400,
  },
  snippet: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    rowGap: "8px",
  },
  code: {
    boxSizing: "border-box",
    width: "100%",
    margin: 0,
    padding: "12px 14px",
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    overflowX: "auto",
    whiteSpace: "pre",
  },
  notes: {
    margin: 0,
    paddingLeft: "18px",
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
  },
  footer: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "8px",
  },
  footerSpacer: {
    marginRight: "auto",
  },
});

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function embedSnippets(basePath: string, form: { id: string; title: string }) {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const embedBase = `${origin}${basePath}`;
  const embedUrl = `${embedBase}/embed/forms/${encodeURIComponent(form.id)}`;
  const embedPath = `${basePath}/embed/forms/${encodeURIComponent(form.id)}`;
  const scriptUrl = `${embedBase}/embed/crownforms-form.js`;
  const title = escapeAttribute(form.title || form.id);
  const formId = escapeAttribute(form.id);
  const iframeSnippet = [
    `<iframe`,
    `  src="${embedUrl}"`,
    `  title="${title}"`,
    `  style="width: 100%; border: 0; min-height: 600px"`,
    `  loading="lazy"`,
    `></iframe>`,
  ].join("\n");
  const componentSnippet = [
    `<script src="${scriptUrl}" defer></script>`,
    `<crownforms-form form-id="${formId}" title="${title}"></crownforms-form>`,
  ].join("\n");
  return { embedUrl, embedPath, scriptUrl, iframeSnippet, componentSnippet };
}

export function FormEmbedInstructions({
  basePath,
  form,
  showLinks = true,
}: {
  basePath: string;
  form: { id: string; title: string };
  showLinks?: boolean;
}) {
  const styles = useStyles();
  const [mode, setMode] = useState<EmbedMode>("iframe");

  useEffect(() => {
    setMode("iframe");
  }, [form.id]);

  const { embedUrl, scriptUrl, iframeSnippet, componentSnippet } = embedSnippets(basePath, form);

  return (
    <div className={styles.content}>
      <TabList
        size="small"
        selectedValue={mode}
        onTabSelect={(_event, data) => setMode(data.value === "component" ? "component" : "iframe")}
        aria-label="Embed method"
      >
        <Tab value="iframe">Iframe embed</Tab>
        <Tab value="component">Web component</Tab>
      </TabList>
      {mode === "iframe" ? (
        <div role="tabpanel" aria-label="Iframe embed" className={styles.content}>
          <Text className={styles.lead}>
            Paste this HTML where the form should appear. The iframe loads a chrome-free form page from this host,
            including its GOV.UK styles and server-backed behaviour.
          </Text>
          <div className={styles.snippet}>
            <pre className={`${styles.code} cf-embed-snippet__code`} tabIndex={0} aria-label="Iframe embed HTML snippet">
              <code>{iframeSnippet}</code>
            </pre>
            <CopyButton value={iframeSnippet} label="Copy snippet" />
          </div>
          <ul className={styles.notes}>
            <li>
              The iframe has a fixed <code>min-height</code>; adjust it or override the height with your own CSS.
            </li>
            <li>
              For automatic height, use the web component or listen for <code>crownforms:embed:resize</code> messages
              from the iframe (each message contains <code>height</code> in pixels).
            </li>
            <li>Sessions and submissions stay in this host's SQLite database through the embed API.</li>
          </ul>
        </div>
      ) : (
        <div role="tabpanel" aria-label="Web component" className={styles.content}>
          <Text className={styles.lead}>
            Load the embed script once, then place the custom element in your page. It creates a responsive iframe and
            resizes it automatically as the form content changes.
          </Text>
          <div className={styles.snippet}>
            <pre className={`${styles.code} cf-embed-snippet__code`} tabIndex={0} aria-label="Web component embed snippet">
              <code>{componentSnippet}</code>
            </pre>
            <CopyButton value={componentSnippet} label="Copy snippet" />
          </div>
          <ul className={styles.notes}>
            <li>
              <code>form-id</code> is required. <code>title</code> sets the accessible name of the inner iframe.
            </li>
            <li>
              Optional attributes: <code>height</code> (initial height in pixels, default 480), <code>base-url</code>{" "}
              (override this host&apos;s base URL if the script is proxied), and <code>src</code> (use a full custom embed
              URL instead of <code>form-id</code>).
            </li>
            <li>
              The element fires a <code>crownforms-resize</code> event with the current height.
            </li>
          </ul>
        </div>
      )}
      {showLinks ? (
        <div className={styles.footer}>
          <Button
            as="a"
            href={embedUrl}
            target="_blank"
            rel="noreferrer"
            appearance="secondary"
            icon={<OpenRegular />}
          >
            Open embed page
          </Button>
          <Button as="a" href={scriptUrl} target="_blank" rel="noreferrer" appearance="subtle" icon={<OpenRegular />}>
            View embed script
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function FormEmbedDialog({
  basePath,
  form,
  open,
  onClose,
}: {
  basePath: string;
  form: { id: string; title: string };
  open: boolean;
  onClose: () => void;
}) {
  const styles = useStyles();
  const { embedUrl, scriptUrl } = embedSnippets(basePath, form);

  return (
    <AdminModal
      open={open}
      title={`Embed “${form.title || form.id}”`}
      subtitle={`Embed this published form in another website. Both methods load the server-authoritative form from this host.`}
      onClose={onClose}
      footer={
        <div className={styles.footer}>
          <Button
            as="a"
            href={embedUrl}
            target="_blank"
            rel="noreferrer"
            appearance="secondary"
            icon={<OpenRegular />}
            className={styles.footerSpacer}
          >
            Open embed page
          </Button>
          <Button as="a" href={scriptUrl} target="_blank" rel="noreferrer" appearance="subtle" icon={<OpenRegular />}>
            View embed script
          </Button>
          <Button appearance="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <FormEmbedInstructions basePath={basePath} form={form} showLinks={false} />
    </AdminModal>
  );
}
