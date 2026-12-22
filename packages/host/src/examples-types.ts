export interface CorpusForm {
  slug: string;
  formName: string;
  stageName: string | null;
  processName: string | null;
  sourceUrl: string;
  retrievedAt: string;
  sha256: string;
  bytes: number;
  rootSections: number;
  models: number;
  subforms: number;
  sections: number;
  fields: number;
  fieldTypes: Record<string, number>;
}

export interface CorpusManifest {
  schemaVersion: number;
  generatedAt: string;
  totals: {
    rootForms: number;
    subforms: number;
    models: number;
    sections: number;
    fields: number;
    byFieldType: Record<string, number>;
  };
  forms: CorpusForm[];
}

export interface FormCorpusEntry {
  id: string;
  vendor: "achieveforms" | "goss" | "jadu" | "powerpages" | "crownforms";
  kind: string;
  name: string;
  title: string;
  raw: string;
  form: string;
  rawSha256: string;
  formSha256: string;
  sections: number;
  fields: number;
  inputFields: number;
  fieldsByType: Record<string, number>;
  formulas: number;
  formulaErrors: string[];
  issueCounts: Record<string, number>;
  issues: Array<{ severity: string; code: string; message: string; path?: string }>;
}

export interface FormCorpusManifest {
  schemaVersion: number;
  format: string;
  version: string;
  generatedAt: string;
  totals: {
    forms: number;
    byVendor: Record<string, number>;
    sections: number;
    fields: number;
    inputFields: number;
    formulas: number;
    stages: number;
    actions: number;
    formulaErrors: number;
    issues: number;
  };
  entries: FormCorpusEntry[];
}
