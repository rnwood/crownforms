import { NEUTRAL_FORMAT, NEUTRAL_VERSION, type NeutralForm } from "@crownforms/core";

const FLOW_DRAFTS_KEY = "crownforms.flow.drafts.v1";

export interface FlowDraftRecord {
  id: string;
  form: NeutralForm;
  savedAt: string;
}

export function readFlowDrafts(): Record<string, FlowDraftRecord> {
  try {
    const raw = window.localStorage.getItem(FLOW_DRAFTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, FlowDraftRecord>;
  } catch {
    return {};
  }
}

export function getFlowDraft(id: string): NeutralForm | null {
  const record = readFlowDrafts()[id];
  if (!record || !record.form || record.form.format !== NEUTRAL_FORMAT) return null;
  return structuredClone(record.form);
}

export function saveFlowDraft(id: string, form: NeutralForm): FlowDraftRecord {
  const drafts = readFlowDrafts();
  const record: FlowDraftRecord = { id, form: structuredClone(form), savedAt: new Date().toISOString() };
  drafts[id] = record;
  try {
    window.localStorage.setItem(FLOW_DRAFTS_KEY, JSON.stringify(drafts));
  } catch {
    // Storage may be unavailable or full; the in-memory draft still works.
  }
  return record;
}

export function newFlowDraftId(): string {
  return `flow-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** A neutral-native starter service used by the flow designer's "New flow" action. */
export function createBlankNeutralForm(): NeutralForm {
  return {
    format: NEUTRAL_FORMAT,
    version: NEUTRAL_VERSION,
    id: "new-service",
    name: "New service",
    title: "New service",
    description: "Describe your new service.",
    sections: [
      {
        id: "section_1",
        title: "Your details",
        fields: [
          {
            key: "full_name",
            type: "text",
            label: "Your name",
            required: true,
            requiredMessage: "Enter your name",
          },
        ],
      },
    ],
    submission: {
      continueLabel: "Submit",
      message: "Thank you for submitting {{1}}.",
    },
    flow: {
      id: "new-service-flow",
      name: "New service flow",
      start: "stage-section_1",
      stages: [
        {
          id: "stage-section_1",
          title: "Your details",
          type: "form",
          sectionId: "section_1",
          next: "confirmation",
          layout: { x: 80, y: 120 },
        },
        {
          id: "confirmation",
          title: "Confirmation",
          type: "confirmation",
          next: null,
          layout: { x: 380, y: 120 },
        },
      ],
      metadata: { sourceVendor: "crownforms" },
    },
    metadata: {
      source: { vendor: "crownforms", formName: "New service" },
      extensions: {},
    },
  };
}
