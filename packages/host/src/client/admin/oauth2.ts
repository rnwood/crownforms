export interface OAuth2RedirectNotice {
  intent: "success" | "error";
  message: string;
}

const AUTHORIZATION_CODE_GRANTS = new Set([
  "authorization_code",
  "authorization-code",
  "authorizationcode",
  "auth_code",
  "auth-code",
  "code",
]);

/**
 * Return the OAuth2 authorization-code auth profile from a resource config,
 * when present, so admin lists can offer a Connect OAuth2 action.
 */
export function oauth2AuthorizationCodeAuth(config: unknown): Record<string, unknown> | undefined {
  if (!config || typeof config !== "object" || Array.isArray(config)) return undefined;
  const rawAuth = (config as Record<string, unknown>).auth;
  if (!rawAuth || typeof rawAuth !== "object" || Array.isArray(rawAuth)) return undefined;
  const auth = rawAuth as Record<string, unknown>;
  const type = typeof auth.type === "string" ? auth.type.trim().toLowerCase() : "";
  const grantType = typeof auth.grantType === "string" ? auth.grantType.trim().toLowerCase() : "client_credentials";
  const isOAuth2Type =
    type === "oauth2" ||
    type === "oauth2-client-credentials" ||
    type === "client_credentials" ||
    type === "client-credentials" ||
    type === "oauth2-authorization-code" ||
    type === "authorization_code" ||
    type === "authorization-code";
  if (!isOAuth2Type || !AUTHORIZATION_CODE_GRANTS.has(grantType)) return undefined;
  return auth;
}

/** Read and clear an OAuth2 callback result notice from the current admin URL. */
export function consumeOAuth2RedirectNotice(): OAuth2RedirectNotice | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  const status = url.searchParams.get("oauth2");
  if (!status) return null;
  const message = url.searchParams.get("message") ?? "";
  url.searchParams.delete("oauth2");
  url.searchParams.delete("message");
  url.searchParams.delete("resourceType");
  url.searchParams.delete("resourceId");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  if (status === "connected") {
    return {
      intent: "success",
      message: "OAuth2 connection authorized. Tokens are stored on the host and never returned by the admin API.",
    };
  }
  return {
    intent: "error",
    message: message || "OAuth2 authorization failed.",
  };
}
