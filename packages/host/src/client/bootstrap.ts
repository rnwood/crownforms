export interface BootstrapForm {
  id: string;
  title: string;
  description?: string;
  version: string;
}

export interface BootstrapConfig {
  basePath: string;
  forms: BootstrapForm[];
  formId?: string;
}

export function readBootstrap(): BootstrapConfig {
  const element = document.getElementById("crownforms-bootstrap");
  if (!element?.textContent) return { basePath: "", forms: [] };
  try {
    const parsed = JSON.parse(element.textContent) as Partial<BootstrapConfig>;
    return {
      basePath: typeof parsed.basePath === "string" ? parsed.basePath : "",
      forms: Array.isArray(parsed.forms) ? parsed.forms : [],
      ...(typeof parsed.formId === "string" ? { formId: parsed.formId } : {}),
    };
  } catch {
    return { basePath: "", forms: [] };
  }
}
