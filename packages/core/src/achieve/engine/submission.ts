import type { EngineHost, SubmitHandler } from "./host";
import { formatTime, isoDateFromDate } from "./model";
import type {
  SubmissionPayload,
  SubmissionResult,
  SubmissionState,
  ValidationError,
} from "./types";
import type { ValueMap } from "../types";

export function buildTokens(host: EngineHost): Record<string, unknown> {
  const tokens = host.tokens();
  for (const descriptor of host.rootFields) {
    if (descriptor.field.type === "subform") continue;
    tokens[descriptor.dataName] = host.values[descriptor.dataName] ?? "";
  }
  for (const [key, value] of Object.entries(host.values)) {
    if (!key.includes("/") && !key.includes("#")) tokens[key] = value;
  }
  return tokens;
}

export function buildSubmissionPayload(host: EngineHost): SubmissionPayload {
  const formValues: ValueMap = {};
  for (const [key, value] of Object.entries(host.values)) {
    formValues[key] = Array.isArray(value) ? [...value] : value;
  }
  return {
    submission: {
      formId: host.tree.root.props?.id,
      formName: host.tree.root.formName,
      formDefinition: host.tree.root,
      formValues,
      tokens: host.buildTokens(),
      created: `${isoDateFromDate(host.now)} ${formatTime(host.now)}`,
      product: "CrownForms",
      mode: host.mode,
    },
  };
}

export function setSubmissionState(host: EngineHost, state: SubmissionState): void {
  host.submissionOverride = state;
  // Rebuild while preserving the override.
  host.rebuild(false);
}

export function clearSubmissionState(host: EngineHost): void {
  host.submissionOverride = { status: "idle" };
  host.rebuild(false);
}

export async function submit(
  host: EngineHost,
  handler: SubmitHandler,
): Promise<{ ok: boolean; errors?: ValidationError[]; result?: SubmissionResult; error?: string }> {
  const errors = host.validateAll();
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  host.submissionOverride = null;
  host.setSubmissionState({ status: "submitting" });
  try {
    const payload = host.buildSubmissionPayload();
    const result = (await handler({
      values: host.allValues(),
      tokens: host.buildTokens(),
      payload,
      snapshot: host.snapshot,
    })) ?? {};
    host.setSubmissionState({ status: "success", result });
    return { ok: true, result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    host.setSubmissionState({ status: "error", error: message });
    return { ok: false, error: message };
  }
}
