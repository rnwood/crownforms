import { caseStatusLabel } from "./cases";
import type {
  FormConfirmationAction,
  FormConfirmationPageTemplate,
  FormConfirmationSection,
  FormDefinition,
} from "./model/types";

export interface ConfirmationPageContext {
  reference?: string;
  /** Server/result message (shown after the template/form message when different). */
  message?: string;
  submittedAt?: string;
  caseReference?: string;
  caseStatus?: string;
  caseStatusUrl?: string;
  /** Submitted values available to `{{field:key}}` placeholders. */
  values?: Record<string, unknown>;
  /** Extra placeholder values. */
  extra?: Record<string, unknown>;
  /** Which message comes first when both the form and server provide one. Default "form". */
  messagePriority?: "form" | "context";
}

export interface ResolvedConfirmationAction {
  label: string;
  href?: string;
  action: "link" | "backToStart";
  appearance: "primary" | "secondary" | "link";
}

export interface ResolvedConfirmationSection {
  heading?: string;
  body?: string;
  items: string[];
}

export interface ResolvedConfirmationPage {
  title: string;
  referenceLabel: string;
  showReference: boolean;
  panelStyle: "confirmation" | "plain" | "none";
  reference?: string;
  /** Resolved messages in display order (deduplicated, non-empty). */
  messages: string[];
  body?: string;
  sections: ResolvedConfirmationSection[];
  nextSteps: string[];
  nextStepsHeading?: string;
  actions: ResolvedConfirmationAction[];
  showSubmittedAt: boolean;
  submittedAt?: string;
  submittedAtLabel?: string;
  showCaseDetails: boolean;
  caseReference?: string;
  caseStatus?: string;
  caseStatusLabel?: string;
  caseStatusUrl?: string;
  footer?: string;
  templateApplied: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function formatPlaceholderValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map((item) => formatPlaceholderValue(item)).filter(Boolean).join(", ");
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Read a confirmation page template from `submission.confirmationPage` or `metadata.extensions.confirmationPage`. */
export function getConfirmationPageTemplate(
  definition: FormDefinition | null | undefined,
): FormConfirmationPageTemplate | undefined {
  const raw =
    definition?.submission?.confirmationPage ??
    (definition?.metadata?.extensions ? definition.metadata.extensions.confirmationPage : undefined);
  if (!isRecord(raw)) return undefined;
  try {
    const cloned = JSON.parse(JSON.stringify(raw)) as unknown;
    return isRecord(cloned) ? (cloned as FormConfirmationPageTemplate) : undefined;
  } catch {
    return undefined;
  }
}

function interpolateConfirmationText(template: string, context: Record<string, string>): string {
  return template
    .replaceAll("#HIDDENUNQFORMREFNO#", context.reference ?? "")
    .replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, rawToken: string) => {
      const token = rawToken.trim();
      if (token === "0") return context.reference ?? "";
      if (token === "1") return context.formTitle ?? "";
      if (token === "5") return context.date ?? "";
      if (Object.prototype.hasOwnProperty.call(context, token)) return context[token] ?? "";
      if (Object.prototype.hasOwnProperty.call(context, token.toLowerCase())) return context[token.toLowerCase()] ?? "";
      return match;
    });
}

export function isSafeConfirmationHref(href: string | undefined): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  return /^(?:https?:\/\/|\/(?!\/)|#|mailto:[^\s]+)/i.test(trimmed);
}

/**
 * Resolve the confirmation page template with placeholders and default GDS copy.
 * Without a template this reproduces the default confirmation screen: title
 * "Application complete", "Your reference number", the form/server messages
 * and (when provided by the host) case reference/status link details.
 */
export function resolveConfirmationPage(
  definition: FormDefinition | null | undefined,
  context: ConfirmationPageContext = {},
): ResolvedConfirmationPage {
  const template = getConfirmationPageTemplate(definition);
  const formTitle = definition?.title ?? definition?.name ?? "";
  const reference = context.reference?.trim() || undefined;
  const submittedAt = context.submittedAt?.trim() || undefined;
  const date = submittedAt ? submittedAt.slice(0, 10) : "";
  const values = context.values ?? {};
  const vars: Record<string, string> = {
    reference: reference ?? "",
    formTitle,
    formtitle: formTitle,
    servicename: formTitle,
    serviceName: formTitle,
    submittedAt: submittedAt ?? "",
    submittedat: submittedAt ?? "",
    date,
    year: submittedAt ? submittedAt.slice(0, 4) : "",
    caseReference: context.caseReference ?? "",
    casereference: context.caseReference ?? "",
    caseStatus: context.caseStatus ?? "",
    casestatus: context.caseStatus ?? "",
    caseStatusUrl: context.caseStatusUrl ?? "",
    casestatusurl: context.caseStatusUrl ?? "",
  };
  for (const [key, value] of Object.entries(context.extra ?? {})) {
    if (/^[a-zA-Z0-9_.-]+$/.test(key)) vars[key] = formatPlaceholderValue(value);
  }
  const render = (source: string | undefined): string | undefined => {
    if (source === undefined || source === null) return undefined;
    const rendered = interpolateConfirmationText(String(source), vars).replace(
      /\{\{\s*(?:field:|fields\.)([^{}]+?)\s*\}\}/g,
      (match, rawKey: string) => {
        const key = rawKey.trim();
        const foundKey = Object.keys(values).find((candidate) => candidate.toLowerCase() === key.toLowerCase());
        if (foundKey === undefined) return match;
        return formatPlaceholderValue(values[foundKey]);
      },
    );
    return rendered;
  };

  const templateMessage = template?.message !== undefined ? render(template.message)?.trim() || undefined : undefined;
  const formMessage = definition?.submission?.message ? render(definition.submission.message)?.trim() || undefined : undefined;
  const contextMessage = context.message ? render(context.message)?.trim() || undefined : undefined;
  const messageAfterTemplate = context.messagePriority === "context" ? [contextMessage, formMessage] : [formMessage, contextMessage];
  const orderedMessages = templateMessage ? [templateMessage, ...messageAfterTemplate] : messageAfterTemplate;
  const messages: string[] = [];
  for (const message of orderedMessages) {
    if (message && !messages.includes(message)) messages.push(message);
  }

  const title = render(template?.title)?.trim() || "Application complete";
  const referenceLabel = render(template?.referenceLabel)?.trim() || "Your reference number";
  const panelStyle: ResolvedConfirmationPage["panelStyle"] =
    template?.panelStyle === "plain" || template?.panelStyle === "none" ? template.panelStyle : "confirmation";
  const body = render(template?.body)?.trim() || undefined;

  const sections: ResolvedConfirmationSection[] = [];
  if (Array.isArray(template?.sections)) {
    for (const rawSection of template.sections.slice(0, 20)) {
      if (!isRecord(rawSection)) continue;
      const section = rawSection as FormConfirmationSection;
      const heading = render(section.heading)?.trim() || undefined;
      const sectionBody = render(section.content)?.trim() || undefined;
      const items = Array.isArray(section.items)
        ? section.items
            .map((item) => render(item)?.trim() ?? "")
            .filter((item) => item !== "")
            .slice(0, 50)
        : [];
      if (heading || sectionBody || items.length > 0) {
        sections.push({
          ...(heading ? { heading } : {}),
          ...(sectionBody ? { body: sectionBody } : {}),
          items,
        });
      }
    }
  }

  const nextSteps = Array.isArray(template?.nextSteps)
    ? template.nextSteps
        .map((item) => render(item)?.trim() ?? "")
        .filter((item) => item !== "")
        .slice(0, 30)
    : [];
  const nextStepsHeading =
    nextSteps.length > 0 ? render(template?.nextStepsHeading)?.trim() || "What happens next" : undefined;

  const actions: ResolvedConfirmationAction[] = [];
  if (Array.isArray(template?.actions)) {
    for (const rawAction of template.actions.slice(0, 12)) {
      if (!isRecord(rawAction)) continue;
      const action = rawAction as FormConfirmationAction;
      const label = render(action.label)?.trim() ?? "";
      if (!label) continue;
      const kind = action.action === "backToStart" ? "backToStart" : "link";
      const href = render(action.href)?.trim() || undefined;
      if (kind === "link" && !isSafeConfirmationHref(href)) continue;
      const appearance: ResolvedConfirmationAction["appearance"] =
        action.appearance === "primary" || action.appearance === "secondary" ? action.appearance : "link";
      actions.push({
        label,
        ...(href ? { href } : {}),
        action: kind,
        appearance,
      });
    }
  }

  const caseReference = context.caseReference?.trim() || undefined;
  const caseStatus = context.caseStatus?.trim() || undefined;
  const caseStatusUrl =
    context.caseStatusUrl && /^(?:\/|https?:\/\/)/.test(context.caseStatusUrl) ? context.caseStatusUrl : undefined;
  const showCaseDetails = template?.showCaseDetails !== false;
  const footer = render(template?.footer)?.trim() || undefined;
  const showSubmittedAt = template?.showSubmittedAt === true;
  const submittedAtLabel = render(template?.submittedAtLabel)?.trim() || "Submitted";

  return {
    title,
    referenceLabel,
    showReference: template?.showReference !== false,
    panelStyle,
    ...(reference ? { reference } : {}),
    messages,
    ...(body ? { body } : {}),
    sections,
    nextSteps,
    ...(nextStepsHeading ? { nextStepsHeading } : {}),
    actions,
    showSubmittedAt,
    ...(submittedAt ? { submittedAt } : {}),
    submittedAtLabel,
    showCaseDetails,
    ...(caseReference ? { caseReference } : {}),
    ...(caseStatus ? { caseStatus, caseStatusLabel: caseStatusLabel(caseStatus) } : {}),
    ...(caseStatusUrl ? { caseStatusUrl } : {}),
    ...(footer ? { footer } : {}),
    templateApplied: Boolean(template),
  };
}
