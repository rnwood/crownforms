import type { AchieveField, AchieveForm, FormTree } from "./types";

export interface PublicFormMetadata {
  itemName?: string;
  filename?: string;
  formId?: string;
  formName?: string;
  processId?: string;
  processName?: string;
  processUri?: string;
  stageId?: string;
  stageName?: string;
  lastModified?: string;
  submissionApi?: string;
  type?: string;
  subType?: string;
  [key: string]: string | undefined;
}

export interface PublicFormProvenance {
  sourceUrl: string;
  resolvedUrl: string;
  apiOrigin: string;
  product: string;
  retrievedAt: string;
  formUri: string;
  metadata: PublicFormMetadata;
}

export interface ResolvedPublicForm extends FormTree {
  provenance: PublicFormProvenance;
  warnings: string[];
  /** Base64-encoded definitions keyed by AF-Form id (for fidelity/origin checks). */
  rawSubformCount: number;
}

export interface ResolveOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
  userAgent?: string;
}

interface SessionState {
  cookies: Map<string, string>;
  origin: string;
  product: string;
  sid: string;
  formUri: string;
  page: string;
  pageUrl: string;
}

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (compatible; CrownFormsPublicResolver/2.0; +https://github.com/rnwood/crownforms)";

class HttpSession {
  readonly cookies = new Map<string, string>();
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly userAgent: string;

  constructor(options: ResolveOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 25_000;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  }

  private cookieHeader(): Record<string, string> {
    if (this.cookies.size === 0) return {};
    return { cookie: [...this.cookies].map(([key, value]) => `${key}=${value}`).join("; ") };
  }

  private absorbCookies(response: Response): void {
    const headers = response.headers as Headers & { getSetCookie?: () => string[] };
    const list = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
    for (const cookie of list) {
      const [pair] = cookie.split(";");
      if (!pair) continue;
      const index = pair.indexOf("=");
      if (index <= 0) continue;
      this.cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
    const single = response.headers.get("set-cookie");
    if (list.length === 0 && single) {
      const [pair] = single.split(";");
      if (pair) {
        const index = pair.indexOf("=");
        if (index > 0) this.cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
      }
    }
  }

  async fetch(url: string, accept = "text/html,application/json;q=0.9,*/*;q=0.8"): Promise<{ response: Response; text: string }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        redirect: "follow",
        signal: controller.signal,
        headers: {
          "user-agent": this.userAgent,
          accept,
          ...this.cookieHeader(),
        },
      });
      this.absorbCookies(response);
      return { response, text: await response.text() };
    } finally {
      clearTimeout(timeout);
    }
  }
}

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&#38;": "&",
  "&#x26;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
};

export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(?:amp|#38|#x26|quot|#39|#x27);/gi, (entity) => HTML_ENTITIES[entity.toLowerCase()] ?? entity);
}

function safeDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Extract public Service Designer links from an arbitrary HTML page. */
export function discoverFormUrls(html: string, baseUrl?: string): string[] {
  const text = decodeHtmlEntities(html);
  const urls = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s"'<>\\]+?AchieveForms[^\s"'<>\\]*/gi)) {
    const raw = match[0].replace(/[),.;]+$/g, "");
    if (raw.includes("form_uri=") || raw.includes("process_uri=")) urls.add(raw);
  }
  // XML/JSON feeds and embeds often contain a URI-encoded form URL instead.
  for (const match of text.matchAll(/(https?%3A%2F%2F[^\s"'<>\\]+?definition\.json[^\s"'<>\\]*)/gi)) {
    const decoded = safeDecodeUriComponent(match[1]!);
    if (decoded.includes("AchieveForms") && decoded.includes("form_uri=")) urls.add(decoded);
  }
  if (baseUrl) {
    for (const match of text.matchAll(/["'(]((?:\/|\.\.\/)[^\s"'<>\\]*AchieveForms[^\s"'<>\\]*)/gi)) {
      try {
        urls.add(new URL(decodeHtmlEntities(match[1]!), baseUrl).href);
      } catch {
        // ignore malformed relative links
      }
    }
  }
  return [...urls];
}

/** Parse `FS.FormDefinition = {...};FS.dbID` from a public Service Designer host page. */
export function extractEmbeddedDefinition(html: string): Record<string, { data?: Record<string, unknown> }> | null {
  const marker = "FS.FormDefinition = ";
  const start = html.indexOf(marker);
  if (start < 0) return null;
  const jsonStart = start + marker.length;
  const candidates = [";FS.dbID", ";</script>", "\n"];
  let jsonEnd = -1;
  for (const terminator of candidates) {
    const index = html.indexOf(terminator, jsonStart);
    if (index >= 0 && (jsonEnd < 0 || index < jsonEnd)) jsonEnd = index;
  }
  if (jsonEnd < 0) return null;
  try {
    const parsed = JSON.parse(html.slice(jsonStart, jsonEnd)) as unknown;
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, { data?: Record<string, unknown> }>;
    }
  } catch {
    // Some hosts emit multiple spaces or an assignment without semicolon.
    const nextScript = html.indexOf("</script>", jsonStart);
    if (nextScript > jsonStart) {
      const slice = html.slice(jsonStart, nextScript).trim().replace(/;?FS\.dbID[\s\S]*$/, "").trim();
      try {
        return JSON.parse(slice) as Record<string, { data?: Record<string, unknown> }>;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function metadataToObject(metadata: unknown): PublicFormMetadata {
  if (!metadata) return {};
  if (Array.isArray(metadata)) {
    const output: PublicFormMetadata = {};
    for (const entry of metadata) {
      if (entry && typeof entry === "object") {
        const name = (entry as { Name?: unknown }).Name;
        const value = (entry as { Value?: unknown }).Value;
        if (typeof name === "string") {
          output[kebabToCamel(name)] = value === null || value === undefined ? "" : String(value);
          output[name] = value === null || value === undefined ? "" : String(value);
        }
      }
    }
    return output;
  }
  if (typeof metadata === "object") return metadata as PublicFormMetadata;
  return {};
}

function kebabToCamel(value: string): string {
  return value.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

function findPageTitle(html: string): string | undefined {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? decodeHtmlEntities(match[1]!.replace(/\s+/g, " ").trim()) : undefined;
}

async function resolveDocument(session: HttpSession, origin: string, product: string, sid: string, uri: string): Promise<{ definition: AchieveForm; metadata: PublicFormMetadata }> {
  const url = `${origin}/api/get-document/json?uri=${encodeURIComponent(uri)}&app_name=${encodeURIComponent(`AF-Renderer::${product}`)}&sid=${encodeURIComponent(sid)}`;
  const { response, text } = await session.fetch(url, "application/json");
  if (!response.ok) {
    throw new Error(`Definition API returned HTTP ${response.status} for ${uri}`);
  }
  let document: { data?: { content?: unknown }; content?: unknown };
  try {
    document = JSON.parse(text) as typeof document;
  } catch {
    throw new Error(`Definition API did not return JSON for ${uri}`);
  }
  const data = document.data ?? document;
  const encoded = data.content;
  if (typeof encoded !== "string") throw new Error(`Definition API response for ${uri} did not contain content`);
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const trimmed = decoded.trimStart();
  if (trimmed.startsWith("<?xml") || trimmed.startsWith("<Error")) {
    const message = /<Message>([\s\S]*?)<\/Message>/i.exec(decoded)?.[1] ?? decoded.slice(0, 200);
    throw new Error(`Definition API returned an XML error for ${uri}: ${message.replace(/\s+/g, " ")}`);
  }
  let definition: AchieveForm;
  try {
    definition = JSON.parse(decoded) as AchieveForm;
  } catch (error) {
    throw new Error(`Definition for ${uri} was not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  // Top-level get-document responses carry metadata alongside content. Some
  // hosts embed metadata on the document instead.
  const metadata = metadataToObject((data as { metadata?: unknown }).metadata ?? (definition as { metadata?: unknown }).metadata);
  return { definition, metadata };
}

function subformIdsIn(definition: AchieveForm): string[] {
  const ids = new Set<string>();
  const walk = (sections: AchieveForm["sections"]): void => {
    for (const section of sections ?? []) {
      for (const field of section.fields ?? []) {
        if (field.type !== "subform") continue;
        const id = (field.props.formId || "").trim();
        if (id) ids.add(id);
      }
    }
  };
  walk(definition.sections);
  return [...ids];
}

async function createSession(sourceUrl: string, session: HttpSession): Promise<SessionState> {
  const attempts: string[] = [sourceUrl];
  const separator = sourceUrl.includes("?") ? "&" : "?";
  if (!/[?&]noLoginPrompt=/.test(sourceUrl)) attempts.push(`${sourceUrl}${separator}noLoginPrompt=1`);
  if (!/[?&]mode=/.test(sourceUrl)) attempts.push(`${sourceUrl}${separator}mode=fill&noLoginPrompt=1`);

  let lastError = "No Service Designer definition found in the public page.";
  for (const attempt of attempts) {
    let result: { response: Response; text: string };
    try {
      result = await session.fetch(attempt);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      continue;
    }
    if (!result.response.ok) {
      lastError = `Page returned HTTP ${result.response.status}`;
      continue;
    }
    const embedded = extractEmbeddedDefinition(result.text);
    if (!embedded) {
      lastError = "The page did not include an embedded FS.FormDefinition. A login or consent page may be required.";
      continue;
    }
    const entry = Object.values(embedded).find((candidate) => candidate?.data?.form_uri);
    const data = entry?.data;
    if (!data) {
      lastError = "FS.FormDefinition was present, but did not contain a form_uri.";
      continue;
    }
    const finalUrl = result.response.url || attempt;
    const origin = new URL(finalUrl).origin;
    const pageSession = data.session as { "auth-session"?: string } | undefined;
    const sid = pageSession?.["auth-session"] ?? "";
    return {
      cookies: session.cookies,
      origin,
      product: typeof data.product === "string" ? data.product : "Self",
      sid,
      formUri: String(data.form_uri),
      page: result.text,
      pageUrl: finalUrl,
    };
  }
  throw new Error(lastError);
}

/**
 * Resolve a public Service Designer page URL into a complete definition tree.
 * Only GET requests are made; no form is filled in or submitted.
 */
export async function resolvePublicForm(sourceUrl: string, options: ResolveOptions = {}): Promise<ResolvedPublicForm> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(sourceUrl);
  } catch {
    throw new Error("Enter a full http(s) URL for a public Service Designer page.");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("Only http and https URLs can be resolved.");
  }
  const session = new HttpSession(options);
  const state = await createSession(sourceUrl, session);
  const rootResult = await resolveDocument(session, state.origin, state.product, state.sid, state.formUri);
  const subforms: Record<string, AchieveForm> = {};
  const warnings: string[] = [];
  const visited = new Set<string>();
  const queue = subformIdsIn(rootResult.definition);
  let rawSubformCount = 0;
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    try {
      const resolved = await resolveDocument(session, state.origin, state.product, state.sid, `sandbox://${id}`);
      subforms[id] = resolved.definition;
      rawSubformCount += 1;
      for (const childId of subformIdsIn(resolved.definition)) {
        if (!visited.has(childId)) queue.push(childId);
      }
    } catch (error) {
      warnings.push(`Could not resolve subform ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const metadata = rootResult.metadata;
  metadata.formName = metadata.formName || rootResult.definition.formName;
  metadata.formId = metadata.formId || (rootResult.definition.props?.id ?? "");
  const now = options.now?.() ?? new Date();
  return {
    root: rootResult.definition,
    subforms,
    warnings,
    rawSubformCount,
    provenance: {
      sourceUrl,
      resolvedUrl: state.pageUrl,
      apiOrigin: state.origin,
      product: state.product,
      retrievedAt: now.toISOString(),
      formUri: state.formUri,
      metadata,
    },
  };
}

/** Utility used by tests/scripts: list subform references in any definition. */
export function listSubformReferences(definition: AchieveForm): Array<{ formId: string; label: string; dataName: string }> {
  const output: Array<{ formId: string; label: string; dataName: string }> = [];
  const walk = (sections: AchieveForm["sections"]): void => {
    for (const section of sections ?? []) {
      for (const field of section.fields ?? []) {
        if (field.type !== "subform") continue;
        output.push({
          formId: (field.props.formId || "").trim(),
          label: String(field.props.label ?? ""),
          dataName: String(field.props.dataName ?? ""),
        });
      }
    }
  };
  walk(definition.sections);
  return output;
}

export type { AchieveField, AchieveForm };
