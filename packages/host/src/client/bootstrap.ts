import type { PublicAuthInfo } from "../auth-types";

export interface BootstrapForm {
  id: string;
  title: string;
  description?: string;
  version: string;
  anonymousCompletable?: boolean;
}

export interface BootstrapConfig {
  basePath: string;
  forms: BootstrapForm[];
  formId?: string;
  embed?: boolean;
  page?: "login";
  requireLogin?: boolean;
  auth?: PublicAuthInfo;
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
      ...(parsed.embed === true ? { embed: true } : {}),
      ...(parsed.page === "login" ? { page: "login" as const } : {}),
      ...(parsed.requireLogin === true ? { requireLogin: true } : {}),
      ...(parsed.auth && typeof parsed.auth === "object" ? { auth: parsed.auth } : {}),
    };
  } catch {
    return { basePath: "", forms: [] };
  }
}
