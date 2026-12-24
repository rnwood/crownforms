import type { ResolvedTheme } from "@crownforms/core";
import type { PublicAuthInfo } from "../auth-types";

export interface BootstrapForm {
  id: string;
  title: string;
  description?: string;
  version: string;
  anonymousCompletable?: boolean;
}

export interface BootstrapCaptcha {
  provider: string;
  siteKey: string;
  required: boolean;
  protect: Array<"session" | "submit">;
  tokenHeader: string;
  scriptUrl?: string;
  expectedAction?: string;
}

export interface BootstrapConfig {
  basePath: string;
  forms: BootstrapForm[];
  formId?: string;
  embed?: boolean;
  page?: "login" | "case-status";
  requireLogin?: boolean;
  auth?: PublicAuthInfo;
  uploads?: { enabled: boolean; maxBytes?: number; allowedTypes?: string[] };
  captcha?: BootstrapCaptcha;
  payments?: { enabled: boolean };
  theme?: ResolvedTheme;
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
      ...(parsed.page === "login"
        ? { page: "login" as const }
        : parsed.page === "case-status"
          ? { page: "case-status" as const }
          : {}),
      ...(parsed.requireLogin === true ? { requireLogin: true } : {}),
      ...(parsed.auth && typeof parsed.auth === "object" ? { auth: parsed.auth } : {}),
      ...(parsed.theme && typeof parsed.theme === "object" && !Array.isArray(parsed.theme)
        ? { theme: parsed.theme as ResolvedTheme }
        : {}),
      ...(parsed.uploads && typeof parsed.uploads === "object"
        ? {
            uploads: {
              enabled: (parsed.uploads as { enabled?: unknown }).enabled === true,
              ...(typeof (parsed.uploads as { maxBytes?: unknown }).maxBytes === "number"
                ? { maxBytes: (parsed.uploads as { maxBytes: number }).maxBytes }
                : {}),
              ...(Array.isArray((parsed.uploads as { allowedTypes?: unknown }).allowedTypes)
                ? {
                    allowedTypes: ((parsed.uploads as { allowedTypes: unknown[] }).allowedTypes as unknown[]).filter(
                      (item): item is string => typeof item === "string",
                    ),
                  }
                : {}),
            },
          }
        : {}),
      ...(parsed.payments && typeof parsed.payments === "object" && (parsed.payments as { enabled?: unknown }).enabled === true
        ? { payments: { enabled: true } }
        : {}),
      ...(parsed.captcha && typeof parsed.captcha === "object" && typeof (parsed.captcha as { provider?: unknown }).provider === "string" && typeof (parsed.captcha as { siteKey?: unknown }).siteKey === "string"
        ? {
            captcha: {
              provider: (parsed.captcha as { provider: string }).provider,
              siteKey: (parsed.captcha as { siteKey: string }).siteKey,
              required: (parsed.captcha as { required?: unknown }).required !== false,
              protect: Array.isArray((parsed.captcha as { protect?: unknown }).protect)
                ? ((parsed.captcha as { protect: unknown[] }).protect as unknown[]).filter(
                    (item): item is "session" | "submit" => item === "session" || item === "submit",
                  )
                : ["session"],
              tokenHeader:
                typeof (parsed.captcha as { tokenHeader?: unknown }).tokenHeader === "string"
                  ? (parsed.captcha as { tokenHeader: string }).tokenHeader
                  : "x-crownforms-captcha",
              ...(typeof (parsed.captcha as { scriptUrl?: unknown }).scriptUrl === "string"
                ? { scriptUrl: (parsed.captcha as { scriptUrl: string }).scriptUrl }
                : {}),
              ...(typeof (parsed.captcha as { expectedAction?: unknown }).expectedAction === "string"
                ? { expectedAction: (parsed.captcha as { expectedAction: string }).expectedAction }
                : {}),
            },
          }
        : {}),
    };
  } catch {
    return { basePath: "", forms: [] };
  }
}
