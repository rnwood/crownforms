import type { AchieveField, AchieveForm, AchieveSection, FormTree } from "@crownforms/core";

export interface StoredDraft {
  id: string;
  name: string;
  sourceSlug?: string;
  createdAt: string;
  updatedAt: string;
  tree: FormTree;
}

const STORAGE_KEY = "crownforms.designer.drafts.v1";

function canUseStorage(): boolean {
  try {
    return typeof window !== "undefined" && !!window.localStorage;
  } catch {
    return false;
  }
}

export function newAchieveId(prefix: "AF-Form" | "AF-Section" | "AF-Field" | "AF-Category"): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}-${random}`;
}

export function loadDrafts(): StoredDraft[] {
  if (!canUseStorage()) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredDraft[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((draft) => draft && typeof draft.id === "string" && draft.tree?.root && draft.tree?.subforms)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  } catch {
    return [];
  }
}

function writeDrafts(drafts: StoredDraft[]): void {
  if (!canUseStorage()) return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
}

export function saveDraft(draft: StoredDraft): void {
  const drafts = loadDrafts().filter((candidate) => candidate.id !== draft.id);
  drafts.unshift(draft);
  writeDrafts(drafts);
}

export function deleteDraft(id: string): void {
  writeDrafts(loadDrafts().filter((draft) => draft.id !== id));
}

export function getDraft(id: string): StoredDraft | null {
  return loadDrafts().find((draft) => draft.id === id) ?? null;
}

export function parseDraftSlug(slug: string): string | null {
  return slug.startsWith("draft:") ? slug.slice("draft:".length) : null;
}

export function draftSlug(id: string): string {
  return `draft:${id}`;
}

export function newSection(name = "Section 1"): AchieveSection {
  return {
    name,
    id: newAchieveId("AF-Section"),
    url: `${name.replace(/\s+/g, "-")}.html`,
    props: {
      hideCancel: true,
      conditionInputs: "",
      displayCondition: "",
      validationInputs: "",
      validation: "",
      validationMessage: "This section is invalid",
      validationLookup: {
        enableLookup: false,
        lookupID: "",
        lookupName: "",
        lookupValidation: "",
        lookupOperator: "",
      },
    },
    fields: [],
  };
}

export function newTextField(label = "Your name", dataName = "yourName", index = 0): AchieveField {
  return {
    id: newAchieveId("AF-Field"),
    type: "text",
    props: {
      label,
      dataName: `${dataName}${index > 0 ? index + 1 : ""}`,
      displayName: true,
      labelPosition: "alignAbove",
      helpText: "",
      hidden: false,
      readOnly: false,
      mandatory: false,
      mandatoryMessage: "This field is required",
      summaryField: true,
      defaultValue: "",
      defaultType: "specific",
      displayCondition: "",
      mandatoryCondition: "",
      readonlyCondition: "",
      validationCondition: "",
      outerClass: "",
      labelClass: "",
      inputClass: "",
    },
  };
}

/** Build a minimal, valid Service Designer definition for a new form/service. */
export function createBlankTree(name: string, description = ""): FormTree {
  const id = newAchieveId("AF-Form");
  const category = newAchieveId("AF-Category");
  const root: AchieveForm = {
    formName: name,
    formDescription: description,
    props: {
      id,
      category,
      saveSubmissionData: true,
      usePHPIntegrations: true,
      serverSideLookupValidation: false,
      tags: "",
      navigateAwayWarning: "Are you sure you want to navigate away? All progress in this form will be lost.",
      navigateAwayWarn: true,
      validateOnInit: false,
      stopOnFailure: false,
      stickyError: false,
      showFormReference: true,
      mustBeValid: false,
      hideHeader: false,
      isSubform: false,
      integrations: [],
      notes: false,
      submission: {
        message: "<p>Thank you for submitting {form_name}.</p><p>Your reference number is {summary_ref}.</p>",
        api: "/form/submit/",
        download: "Download PDF",
        continue: "Continue",
        showDownload: false,
        showMessage: true,
        serverSubmit: false,
        redirect: null,
        condition: "1=1",
      },
      save: {
        lim: "",
        displayCondition: "",
        conditionInputs: "",
        redirect: null,
        allow: false,
        mail: false,
        disableSaveNotify: false,
      },
      hideSaveUrl: false,
    },
    sections: [{ ...newSection("Section 1"), fields: [newTextField("Your name", "yourName")] }],
  };
  return { root, subforms: {} };
}

export function cloneTree(tree: FormTree): FormTree {
  return JSON.parse(JSON.stringify(tree)) as FormTree;
}
