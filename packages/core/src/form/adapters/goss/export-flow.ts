import type { ConversionIssue, FormAction, FormDefinition } from "../../model/types";
import { toFieldIdentifier } from "../../model/types";
import {
  property,
  type GossFieldOut,
  type GossPropertiesOut,
} from "./export-model";

/* -------------------------------------------------------------------------- */
/* Flow actions                                                               */
/* -------------------------------------------------------------------------- */

function stringConfig(config: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = config[key];
    if (typeof value === "string" && value !== "") return value;
    if (typeof value === "number") return String(value);
    if (Array.isArray(value)) {
      const joined = value.filter((entry) => typeof entry === "string" && entry !== "").join("; ");
      if (joined) return joined;
    }
  }
  return undefined;
}

export interface ActionCollection {
  fields: GossFieldOut[];
  messages: Set<string>;
  recipients: Set<string>;
  senders: Set<string>;
}

export function collectFlowActions(
  form: FormDefinition,
  issues: ConversionIssue[],
  context: { keyToName: Map<string, string>; usedNames: Set<string> },
): ActionCollection {
  const collection: ActionCollection = { fields: [], messages: new Set(), recipients: new Set(), senders: new Set() };
  const usedActionNames = new Set<string>(context.usedNames);
  const usedActionIds = new Set<string>();
  let actionIndex = 0;

  const nextActionName = (preferred: string, fallback: string): string => {
    const base = toFieldIdentifier(preferred, fallback);
    let candidate = base;
    let suffix = 2;
    while (usedActionNames.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    usedActionNames.add(candidate);
    context.usedNames.add(candidate);
    return candidate;
  };
  const nextActionId = (name: string): string => {
    const base = `FIELD_${toFieldIdentifier(name, "action")}`;
    let candidate = base;
    let suffix = 2;
    while (usedActionIds.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    usedActionIds.add(candidate);
    return candidate;
  };
  const pushAction = (typename: string, name: string, props: GossPropertiesOut): void => {
    collection.fields.push({
      ID: nextActionId(name),
      NAME: name,
      TYPENAME: typename,
      ISCONTAINERFIELD: false,
      CONTAINERFIELD: "",
      CONTAINEDFIELDS: [],
      PROPERTIES: props,
    });
  };

  const emitMessage = (message: string, preferredName: string): void => {
    const name = nextActionName(preferredName, `ACTION_MESSAGE_${actionIndex + 1}`);
    pushAction("ACTIONMESSAGE", name, { MESSAGE: property("MESSAGE", message, "LongString") });
    collection.messages.add(message);
    actionIndex += 1;
  };

  const emitEmail = (config: Record<string, unknown>, preferredName: string): void => {
    const to = stringConfig(config, ["to", "recipients", "emailRecipients", "template-to"]);
    const from = stringConfig(config, ["from", "replyTo", "template-from"]);
    const cc = stringConfig(config, ["cc"]);
    const bcc = stringConfig(config, ["bcc"]);
    const subject = stringConfig(config, ["subject", "template-subject"]);
    const body = stringConfig(config, ["body", "message", "content", "text"]);
    const props: GossPropertiesOut = {};
    if (to !== undefined) props["TO"] = property("TO", to);
    if (from !== undefined) props["FROM"] = property("FROM", from);
    if (cc !== undefined) props["CC"] = property("CC", cc);
    if (bcc !== undefined) props["BCC"] = property("BCC", bcc);
    if (subject !== undefined) props["SUBJECT"] = property("SUBJECT", subject);
    if (body !== undefined) props["BODY"] = property("BODY", body, "LongString");
    const name = nextActionName(preferredName, `ACTION_EMAIL_${actionIndex + 1}`);
    pushAction("ACTIONEMAIL", name, props);
    if (to) {
      for (const address of to.split(/[;,]/).map((entry) => entry.trim()).filter(Boolean)) collection.recipients.add(address);
    }
    if (from) collection.senders.add(from);
    actionIndex += 1;
  };

  const actions: Array<{ action: FormAction; path: string }> = [];
  for (const stage of form.flow?.stages ?? []) {
    for (const action of stage.actions ?? []) actions.push({ action, path: `flow.stages.${stage.id}.actions.${action.id ?? action.type}` });
  }
  for (const { action, path } of actions) {
    const config = action.config ?? {};
    if (action.when) {
      issues.push({
        severity: "warning",
        code: "goss-export-action-condition-unsupported",
        message: `Condition on action "${action.title ?? action.id ?? action.type}" is not representable in GOSS and was dropped.`,
        path,
      });
    }
    const type = String(action.type ?? "").toLowerCase();
    if (type === "message") {
      const message = stringConfig(config, ["message", "text", "content"]) ?? action.title ?? "Thank you";
      emitMessage(message, `ACTION_MESSAGE_${actionIndex + 1}`);
    } else if (type === "email") {
      emitEmail(config, `ACTION_EMAIL_${actionIndex + 1}`);
    } else if (type === "database") {
      const className = stringConfig(config, ["properties", "class", "className", "name"]) ?? "";
      const preferred = stringConfig(config, ["name"]) ?? `ACTION_DATABASE_${actionIndex + 1}`;
      const name = nextActionName(preferred, `ACTION_DATABASE_${actionIndex + 1}`);
      const props: GossPropertiesOut = {};
      if (className) props["CLASS"] = property("CLASS", className);
      pushAction("ACTIONDATABASE", name, props);
      actionIndex += 1;
    } else if (type === "custom") {
      const rawType = typeof config.rawType === "string" && /^ACTION[A-Za-z0-9_]+$/i.test(config.rawType) ? config.rawType.toUpperCase() : "ACTIONCUSTOM";
      const preferred = stringConfig(config, ["name"]) ?? `ACTION_CUSTOM_${actionIndex + 1}`;
      const name = nextActionName(preferred, `ACTION_CUSTOM_${actionIndex + 1}`);
      const className = stringConfig(config, ["properties", "class", "className"]) ?? "";
      const props: GossPropertiesOut = {};
      if (className) props["CLASS"] = property("CLASS", className);
      pushAction(rawType, name, props);
      actionIndex += 1;
    } else if (type === "redirect") {
      const url = stringConfig(config, ["url", "href", "target"]) ?? "";
      const preferred = stringConfig(config, ["name"]) ?? `ACTION_REDIRECT_${actionIndex + 1}`;
      const name = nextActionName(preferred, `ACTION_REDIRECT_${actionIndex + 1}`);
      const props: GossPropertiesOut = {};
      if (url) props["CLASS"] = property("CLASS", url);
      pushAction("ACTIONREDIRECT", name, props);
      issues.push({
        severity: "warning",
        code: "goss-export-action-type-approximated",
        message: `Redirect action "${action.title ?? url}" is not a native GOSS action type and will be recovered as a custom action.`,
        path,
      });
      actionIndex += 1;
    } else {
      const preferred = stringConfig(config, ["name"]) ?? `ACTION_${toFieldIdentifier(type || "custom", "action").toUpperCase()}_${actionIndex + 1}`;
      const name = nextActionName(preferred, `ACTION_CUSTOM_${actionIndex + 1}`);
      const className = stringConfig(config, ["properties", "class", "className", "url", "endpoint", "name"]) ?? "";
      const props: GossPropertiesOut = {};
      if (className) props["CLASS"] = property("CLASS", className);
      const rawType = `ACTION${toFieldIdentifier(type || "custom", "custom").toUpperCase()}`;
      pushAction(rawType, name, props);
      issues.push({
        severity: "warning",
        code: "goss-export-action-type-approximated",
        message: `Action type "${action.type}" is not a native GOSS action type and will be recovered as a custom action.`,
        path,
      });
      actionIndex += 1;
    }
  }

  // Submission-level settings that are not already represented by flow actions.
  const submission = form.submission;
  if (submission?.message && !collection.messages.has(submission.message)) {
    emitMessage(submission.message, "ACTION_MESSAGE_SUBMISSION");
  }
  if (submission?.emailRecipients?.length) {
    const missing = submission.emailRecipients.filter((address) => !collection.recipients.has(address));
    const needsFrom = Boolean(submission.replyTo && !collection.senders.has(submission.replyTo));
    if (missing.length > 0 || needsFrom) {
      const config: Record<string, unknown> = {};
      if (missing.length > 0) config.to = missing.join("; ");
      else if (submission.emailRecipients[0]) config.to = submission.emailRecipients[0];
      if (needsFrom && submission.replyTo) config.from = submission.replyTo;
      emitEmail(config, "ACTION_EMAIL_SUBMISSION");
    }
  }
  if (submission?.redirectUrl) {
    const preferred = "ACTION_REDIRECT_SUBMISSION";
    const name = nextActionName(preferred, preferred);
    pushAction("ACTIONREDIRECT", name, { CLASS: property("CLASS", submission.redirectUrl) });
    issues.push({
      severity: "warning",
      code: "goss-export-action-type-approximated",
      message: "Submission redirect URL is not a native GOSS action and will be recovered as a custom action.",
      path: "submission.redirectUrl",
    });
  }
  if (submission?.api) {
    issues.push({
      severity: "warning",
      code: "goss-export-submission-api-unsupported",
      message: "Submission API endpoint is not representable in GOSS and was dropped.",
      path: "submission.api",
    });
  }
  return collection;
}
