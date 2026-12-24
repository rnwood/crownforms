import type { ConversionResult, FormChoice, FormDefinition, FormField, FormSection } from "../../model/types";
import {
  baseField,
  bool,
  createImporterContext,
  finalizeImportedForm,
  finiteNumber,
  importerIssue,
  makeBaseForm,
  makeFieldKey,
  makeSection,
  safeSlug,
  text,
  type ImporterContext,
} from "./common";
import {
  parseXmlDocument,
  xmlAttr,
  xmlChildElements,
  xmlChildren,
  xmlFindAll,
  xmlFindFirst,
  xmlRawText,
  xmlText,
  type XmlNode,
} from "./xml";

const ORBEON_GENERIC_CONTAINERS = new Set([
  "view",
  "body",
  "grid",
  "c",
  "tr",
  "td",
  "th",
  "table",
  "tbody",
  "thead",
  "tfoot",
  "div",
  "span",
  "p",
  "panel",
  "columns",
  "column",
  "horizontal",
  "vertical",
]);

function rawLocalName(node: XmlNode): string {
  const name = node.name;
  const colon = name.indexOf(":");
  return colon >= 0 ? name.slice(colon + 1) : name;
}

function isElement(node: XmlNode | string): node is XmlNode {
  return typeof node !== "string";
}

/** Detects Orbeon Forms XForms XHTML/XML exports (Form Builder/Form Runner). */
export function looksLikeOrbeonForms(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith("<")) return false;
  const hasOrbeonNamespace = /orbeon\.org\/oxf\/xml\/(?:form-runner|form-builder|xforms)/i.test(trimmed);
  const hasOrbeonIds = /id=["']fr-form-(?:instance|resources|metadata|model|binds)["']/i.test(trimmed);
  const hasFrElements = /<fr:(?:view|body|section|grid|yesno-input|tinymce|explanation|repeat|datatable)\b/i.test(trimmed);
  if (hasOrbeonNamespace || hasOrbeonIds || hasFrElements) return true;
  // Older/simplified Orbeon exports may only use xh:html + xf:model + fr-* ids.
  return /<xh:html\b/i.test(trimmed) && /<xf:model\b/i.test(trimmed) && /fr-form/i.test(trimmed);
}

interface OrbeonResourceEntry {
  label: string;
  hint: string;
  help: string;
  alert: string;
  text: string;
  items: FormChoice[];
  raw: XmlNode;
}

interface OrbeonResource {
  lang: string;
  entries: Map<string, OrbeonResourceEntry>;
  raw: XmlNode;
}

interface OrbeonBind {
  id: string;
  name: string;
  ref: string;
  attrs: Record<string, string>;
  node: XmlNode;
}

function orbeonResourceLanguage(node: XmlNode): string {
  return (xmlAttr(node, "xml:lang", "lang") || "").trim().toLowerCase();
}

function parseOrbeonResources(model: XmlNode | undefined): {
  byLanguage: OrbeonResource[];
  languages: string[];
} {
  const instance = xmlFindAll(model, "instance").find((node) => xmlAttr(node, "id") === "fr-form-resources");
  const resourcesNode = xmlFindFirst(instance, "resources");
  const byLanguage: OrbeonResource[] = [];
  for (const resourceNode of xmlChildren(resourcesNode, "resource")) {
    const entries = new Map<string, OrbeonResourceEntry>();
    for (const entryNode of xmlChildElements(resourceNode)) {
      if (entryNode.local === "detail") continue;
      const key = rawLocalName(entryNode);
      const childText = (local: string): string => xmlText(xmlChildren(entryNode, local)[0]);
      const items: FormChoice[] = [];
      for (const itemNode of xmlChildren(entryNode, "item")) {
        const label = xmlText(xmlChildren(itemNode, "label")[0]) || xmlText(xmlChildren(itemNode, "text")[0]);
        const value = xmlText(xmlChildren(itemNode, "value")[0]) || label;
        if (!label && !value) continue;
        items.push({ label: label || value, value: value || label });
      }
      entries.set(key.toLowerCase(), {
        label: childText("label"),
        hint: childText("hint"),
        help: childText("help"),
        alert: childText("alert"),
        text: childText("text"),
        items,
        raw: entryNode,
      });
    }
    byLanguage.push({
      lang: orbeonResourceLanguage(resourceNode),
      entries,
      raw: resourceNode,
    });
  }
  return {
    byLanguage,
    languages: [...new Set(byLanguage.map((resource) => resource.lang).filter(Boolean))],
  };
}

function parseOrbeonMetadata(model: XmlNode | undefined): Record<string, unknown> {
  const instance = xmlFindAll(model, "instance").find((node) => xmlAttr(node, "id") === "fr-form-metadata");
  const metadataNode = xmlFindFirst(instance, "metadata");
  if (!metadataNode) return {};
  const metadata: Record<string, unknown> = {};
  for (const child of xmlChildElements(metadataNode)) {
    const key = rawLocalName(child);
    const value = xmlText(child);
    if (value !== "") metadata[key] = value;
    else if (xmlChildElements(child).length === 0) metadata[key] = "";
  }
  return metadata;
}

function parseOrbeonInstanceDefaults(model: XmlNode | undefined): Record<string, unknown> {
  const instance = xmlFindAll(model, "instance").find((node) => xmlAttr(node, "id") === "fr-form-instance");
  const formNode = xmlChildElements(instance)[0];
  if (!formNode) return {};
  const values: Record<string, unknown> = {};
  const visit = (node: XmlNode): void => {
    const children = xmlChildElements(node);
    if (children.length === 0) {
      const value = xmlText(node);
      if (value === "") return;
      const key = rawLocalName(node);
      if (values[key] === undefined) values[key] = value;
      else if (Array.isArray(values[key])) (values[key] as unknown[]).push(value);
      else values[key] = [values[key], value];
      return;
    }
    for (const child of children) visit(child);
  };
  for (const child of xmlChildElements(formNode)) visit(child);
  return values;
}

function parseOrbeonBinds(model: XmlNode | undefined): {
  byId: Map<string, OrbeonBind>;
  bySource: Map<string, OrbeonBind>;
  ordered: OrbeonBind[];
} {
  const byId = new Map<string, OrbeonBind>();
  const bySource = new Map<string, OrbeonBind>();
  const ordered: OrbeonBind[] = [];
  const bindNodes = xmlFindAll(model, "bind");
  for (const node of bindNodes) {
    const id = xmlAttr(node, "id");
    const ref = xmlAttr(node, "ref");
    if (id === "fr-form-binds") continue;
    if (!id && !xmlAttr(node, "name") && !ref) continue;
    // Root-style bind referencing the whole instance without a name/ref field.
    if (!xmlAttr(node, "name") && /^instance\(/i.test(ref.trim()) && !id) continue;
    const name = xmlAttr(node, "name");
    const refLast = ref
      .trim()
      .split("/")
      .filter(Boolean)
      .pop()
      ?.replace(/\[.*\]$/, "") ?? "";
    const derived = id.replace(/-bind$/i, "");
    const sourceKey = name || refLast || derived;
    if (!sourceKey) continue;
    const bind: OrbeonBind = {
      id,
      name: sourceKey,
      ref: refLast || sourceKey,
      attrs: { ...node.attrs },
      node,
    };
    ordered.push(bind);
    if (id) byId.set(id, bind);
    bySource.set(sourceKey.toLowerCase(), bind);
    bySource.set(bind.ref.toLowerCase(), bind);
    if (derived) bySource.set(derived.toLowerCase(), bind);
    if (id) bySource.set(id.toLowerCase(), bind);
  }
  return { byId, bySource, ordered };
}

/** Translate the Orbeon/XPath condition subset used by binds into Crown Expression. */
function translateOrbeonXPath(
  expression: string,
  context: { keyBySource: Map<string, string>; currentFieldKey?: string },
): string | undefined {
  const source = expression.trim();
  if (!source) return undefined;
  // Reject constructs outside the conservative translation subset up front.
  if (/\[|instance\s*\(|\/\/|::|\bfor\s+\$|\bif\s*\(|\bexists\s*\([^)]*\)\/|\$form-resources/i.test(source)) {
    // instance('...')/ paths are not needed for simple conditions; preserve for review.
    if (!/\b(?:string|number|true|false|not|contains|starts-with|ends-with|string-length|matches|empty|exists|normalize-space|lower-case|upper-case|abs|round|floor|ceiling)\s*\(/i.test(source)) {
      return undefined;
    }
    if (/\[|instance\s*\(|\/\/|::/i.test(source)) return undefined;
  }
  const keyBySource = context.keyBySource;
  let index = 0;
  let output = "";
  const skipSpace = (): void => {
    while (index < source.length && /\s/.test(source[index]!)) index += 1;
  };
  const readWhile = (regex: RegExp): string => {
    const start = index;
    while (index < source.length && regex.test(source[index]!)) index += 1;
    return source.slice(start, index);
  };
  while (index < source.length) {
    skipSpace();
    if (index >= source.length) break;
    const char = source[index]!;
    if (char === "'" || char === '"') {
      const quote = char;
      index += 1;
      let value = "";
      while (index < source.length) {
        if (source[index] === quote) {
          if (source[index + 1] === quote) {
            value += quote;
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        value += source[index];
        index += 1;
      }
      output += `${output && !/[\s(,+\-*/%<>=!]$/.test(output) ? " " : ""}${JSON.stringify(value)}`;
      continue;
    }
    if (char === "$") {
      index += 1;
      const name = readWhile(/[A-Za-z0-9_.:-]/);
      const key = keyBySource.get(name) ?? keyBySource.get(name.toLowerCase());
      if (!key) return undefined;
      output += `${output && !/[\s(,+\-*/%<>=!]$/.test(output) ? " " : ""}${key}`;
      continue;
    }
    if (char === "." && !/[0-9]/.test(source[index + 1] ?? "")) {
      if (source[index + 1] === "/" || source[index + 1] === ".") return undefined;
      index += 1;
      if (!context.currentFieldKey) return undefined;
      output += `${output && !/[\s(,+\-*/%<>=!]$/.test(output) ? " " : ""}${context.currentFieldKey}`;
      continue;
    }
    if (/[0-9]/.test(char)) {
      const number = readWhile(/[0-9.]/);
      output += `${output && /[A-Za-z0-9_)\]]$/.test(output) ? " " : ""}${number}`;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const word = readWhile(/[A-Za-z0-9_.-]/);
      const lower = word.toLowerCase();
      skipSpace();
      const isCall = source[index] === "(";
      if (!isCall) {
        if (lower === "and" || lower === "or") {
          output += `${output ? " " : ""}${lower} `;
          continue;
        }
        if (lower === "div") {
          output += " / ";
          continue;
        }
        if (lower === "mod") {
          output += " % ";
          continue;
        }
        const operatorMap: Record<string, string> = {
          eq: "==",
          ne: "!=",
          lt: "<",
          le: "<=",
          gt: ">",
          ge: ">=",
        };
        if (operatorMap[lower]) {
          output += ` ${operatorMap[lower]} `;
          continue;
        }
        return undefined;
      }
      if (lower === "true" || lower === "false") {
        if (source.slice(index).startsWith("()")) {
          index += 2;
          output += `${output && /[A-Za-z0-9_)\]]$/.test(output) ? " " : ""}${lower}`;
          continue;
        }
      }
      const functionMap: Record<string, string> = {
        not: "not",
        contains: "contains",
        "starts-with": "startsWith",
        "ends-with": "endsWith",
        string: "string",
        number: "number",
        "string-length": "length",
        matches: "matches",
        empty: "empty",
        exists: "notEmpty",
        "normalize-space": "trim",
        "lower-case": "lower",
        "upper-case": "upper",
        abs: "abs",
        round: "round",
        floor: "floor",
        ceiling: "ceil",
      };
      const mapped = functionMap[lower];
      if (!mapped) return undefined;
      output += `${output && /[A-Za-z0-9_)\]]$/.test(output) ? " " : ""}${mapped}`;
      continue;
    }
    if (char === "<" && source[index + 1] === "=") {
      output += " <= ";
      index += 2;
      continue;
    }
    if (char === ">" && source[index + 1] === "=") {
      output += " >= ";
      index += 2;
      continue;
    }
    if (char === "!" && source[index + 1] === "=") {
      output += " != ";
      index += 2;
      continue;
    }
    if (char === "<" && source[index + 1] === ">") {
      output += " != ";
      index += 2;
      continue;
    }
    if (char === "=") {
      output += " == ";
      index += 1;
      continue;
    }
    if ("()+-*/%,".includes(char)) {
      output += char === "," ? ", " : char;
      index += 1;
      continue;
    }
    if (char === "<" || char === ">") {
      output += ` ${char} `;
      index += 1;
      continue;
    }
    return undefined;
  }
  const result = output.replace(/\s+/g, " ").trim();
  return result || undefined;
}

function xpathIsTrue(expression: string | undefined): boolean | undefined {
  if (expression === undefined) return undefined;
  const normalized = expression.trim().toLowerCase();
  if (["true()", "true", "1"].includes(normalized)) return true;
  if (["false()", "false", "0", ""].includes(normalized)) return false;
  return undefined;
}

function orbeonBindType(bind: OrbeonBind | undefined): string {
  const raw = xmlAttr(bind?.node, "type").trim().toLowerCase();
  const colon = raw.indexOf(":");
  return colon >= 0 ? raw.slice(colon + 1) : raw;
}

function mapOrbeonBindType(type: string): FormField["type"] {
  switch (type) {
    case "integer":
    case "int":
    case "long":
    case "short":
    case "byte":
    case "nonnegativeinteger":
    case "positiveinteger":
    case "negativeinteger":
    case "nonpositiveinteger":
    case "decimal":
    case "double":
    case "float":
    case "number":
      return "number";
    case "boolean":
      return "checkbox";
    case "date":
      return "date";
    case "datetime":
      return "datetime";
    case "time":
      return "time";
    case "anyuri":
    case "uri":
    case "url":
      return "url";
    case "email":
      return "email";
    case "phone":
    case "tel":
      return "phone";
    case "password":
      return "password";
    case "base64binary":
    case "binary":
    case "file":
      return "file";
    case "string":
    case "":
      return "text";
    default:
      return "text";
  }
}

function orbeonControlType(control: XmlNode, bind: OrbeonBind | undefined): FormField["type"] | "yesno" {
  const local = control.local;
  const appearance = xmlAttr(control, "appearance").toLowerCase();
  const bindType = mapOrbeonBindType(orbeonBindType(bind));
  if (appearance.includes("hidden")) return "hidden";
  switch (local) {
    case "input":
      if (appearance.includes("email")) return "email";
      if (appearance.includes("phone") || appearance.includes("tel")) return "phone";
      if (appearance.includes("url")) return "url";
      if (appearance.includes("password")) return "password";
      return bindType;
    case "textarea":
      return "textarea";
    case "tinymce":
    case "rich-text":
    case "richtext":
    case "text-editor":
      return "richText";
    case "yesno-input":
      return "yesno";
    case "select1":
      return appearance.includes("dropdown") || appearance.includes("minimal") || appearance.includes("autocomplete")
        ? "select"
        : "radio";
    case "select":
      return "checkboxes";
    case "upload":
      return appearance.includes("image") ? "image" : "file";
    case "explanation":
      return "html";
    case "output":
      return "output" as FormField["type"];
    default:
      return "unknown";
  }
}

function orbeonChoicesFromControl(control: XmlNode): FormChoice[] {
  const choices: FormChoice[] = [];
  for (const itemNode of [...xmlChildren(control, "item"), ...xmlFindAll(control, "item")]) {
    const label = xmlText(xmlChildren(itemNode, "label")[0]) || xmlText(xmlChildren(itemNode, "text")[0]);
    const value = xmlText(xmlChildren(itemNode, "value")[0]) || label;
    if (!label && !value) continue;
    if (choices.some((choice) => choice.value === (value || label))) continue;
    choices.push({ label: label || value, value: value || label });
  }
  return choices;
}

interface OrbeonConversionState {
  ctx: ImporterContext;
  resources: Map<string, OrbeonResourceEntry>;
  bindsById: Map<string, OrbeonBind>;
  bindsBySource: Map<string, OrbeonBind>;
  instanceDefaults: Record<string, unknown>;
  usedKeys: Set<string>;
  keyBySource: Map<string, string>;
  boundIdsVisited: Set<string>;
  boundSourcesVisited: Set<string>;
  bindRawById: Map<string, OrbeonBind>;
}

function resolveOrbeonBind(control: XmlNode, state: OrbeonConversionState): OrbeonBind | undefined {
  const bindRef = xmlAttr(control, "bind");
  if (bindRef) {
    const byId = state.bindsById.get(bindRef);
    if (byId) return byId;
    const bySource = state.bindsBySource.get(bindRef.toLowerCase());
    if (bySource) return bySource;
  }
  const ref = xmlAttr(control, "ref").trim();
  const refLast = ref.split("/").filter(Boolean).pop()?.replace(/\[.*\]$/, "") ?? "";
  if (refLast) {
    const bySource = state.bindsBySource.get(refLast.toLowerCase());
    if (bySource) return bySource;
  }
  const id = xmlAttr(control, "id");
  const derived = id.replace(/-control$/i, "");
  if (derived) {
    const byId = state.bindsById.get(`${derived}-bind`);
    if (byId) return byId;
    const bySource = state.bindsBySource.get(derived.toLowerCase());
    if (bySource) return bySource;
  }
  return undefined;
}

function markBindVisited(bind: OrbeonBind | undefined, state: OrbeonConversionState): void {
  if (!bind) return;
  if (bind.id) state.boundIdsVisited.add(bind.id);
  state.boundSourcesVisited.add(bind.name.toLowerCase());
  state.boundSourcesVisited.add(bind.ref.toLowerCase());
}

function orbeonResourceFor(
  sourceKey: string,
  bind: OrbeonBind | undefined,
  state: OrbeonConversionState,
): OrbeonResourceEntry | undefined {
  const candidates = [bind?.name, bind?.ref, sourceKey, xmlAttr(bind?.node, "name")]
    .map((value) => text(value).toLowerCase())
    .filter(Boolean);
  for (const candidate of candidates) {
    const entry = state.resources.get(candidate);
    if (entry) return entry;
  }
  return undefined;
}

function orbeonBodyLabel(node: XmlNode, local: "label" | "hint" | "help"): string {
  const child = xmlChildren(node, local)[0];
  if (!child) return "";
  const ref = xmlAttr(child, "ref");
  if (ref) return "";
  return xmlText(child);
}

function orbeonApplyBindSemantics(
  field: FormField,
  bind: OrbeonBind | undefined,
  resource: OrbeonResourceEntry | undefined,
  state: OrbeonConversionState,
  path: string,
): void {
  if (!bind) return;
  const { ctx } = state;
  const attrs = bind.attrs;
  const readXpath = (name: string): string => xmlAttr(bind.node, name);

  // Defaults from the main instance, keyed by the raw bind/source name.
  const defaultKey = bind.name;
  if (state.instanceDefaults[defaultKey] !== undefined) {
    const defaultValue = state.instanceDefaults[defaultKey];
    if (field.type === "checkbox" && typeof defaultValue === "string") field.defaultValue = bool(defaultValue);
    else if (Array.isArray(defaultValue)) field.defaultValue = defaultValue;
    else field.defaultValue = defaultValue;
  }
  if (text(readXpath("format"))) {
    if (field.type === "date" || field.type === "datetime") field.dateFormat = text(readXpath("format"));
    if (field.type === "time") field.timeFormat = text(readXpath("format"));
  }

  const requiredRaw = readXpath("required");
  const requiredLiteral = xpathIsTrue(requiredRaw);
  if (requiredLiteral === true) field.required = true;
  else if (requiredRaw && requiredLiteral === undefined) {
    const translated = translateOrbeonXPath(requiredRaw, {
      keyBySource: state.keyBySource,
      currentFieldKey: field.key,
    });
    if (translated) field.requiredWhen = translated;
  }
  if (resource?.alert && !field.requiredMessage) field.requiredMessage = resource.alert;

  const readonlyRaw = readXpath("readonly");
  const readonlyLiteral = xpathIsTrue(readonlyRaw);
  if (readonlyLiteral === true) field.readOnly = true;
  else if (readonlyRaw && readonlyLiteral === undefined) {
    const translated = translateOrbeonXPath(readonlyRaw, {
      keyBySource: state.keyBySource,
      currentFieldKey: field.key,
    });
    if (translated) field.readOnlyWhen = translated;
  }

  const relevantRaw = readXpath("relevant");
  if (relevantRaw) {
    const translated = translateOrbeonXPath(relevantRaw, {
      keyBySource: state.keyBySource,
      currentFieldKey: field.key,
    });
    if (translated) field.visibleWhen = translated;
  }

  const constraintRaw = readXpath("constraint");
  if (constraintRaw) {
    const translated = translateOrbeonXPath(constraintRaw, {
      keyBySource: state.keyBySource,
      currentFieldKey: field.key,
    });
    if (translated) {
      field.validation = {
        ...(field.validation ?? {}),
        custom: translated,
        ...(resource?.alert ? { customMessage: resource.alert } : {}),
      };
    }
  }

  const calculate = readXpath("calculate");
  if (calculate) {
    const translated = translateOrbeonXPath(calculate, {
      keyBySource: state.keyBySource,
      currentFieldKey: field.key,
    });
    if (translated && ["number", "text", "date", "datetime", "hidden"].includes(field.type)) {
      field.formula = translated;
      field.type = "calculated";
      field.readOnly = true;
    } else {
      field.readOnly = true;
    }
  }

  field.extensions = {
    ...(field.extensions ?? {}),
    orbeonForms: {
      ...(isRecord(field.extensions?.orbeonForms) ? field.extensions.orbeonForms : {}),
      bindId: bind.id,
      bindName: bind.name,
      bindRef: bind.ref,
      bindAttrs: attrs,
      ...(calculate ? { calculate } : {}),
      ...(relevantRaw ? { relevant: relevantRaw } : {}),
      ...(constraintRaw ? { constraint: constraintRaw } : {}),
      ...(readonlyRaw ? { readonly: readonlyRaw } : {}),
      ...(requiredRaw ? { required: requiredRaw } : {}),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function convertOrbeonControl(
  control: XmlNode,
  state: OrbeonConversionState,
  path: string,
): FormField | null {
  const { ctx } = state;
  const bind = resolveOrbeonBind(control, state);
  const controlId = xmlAttr(control, "id");
  const derivedSource = controlId.replace(/-control$/i, "");
  const sourceKey = bind?.name || derivedSource || control.local;
  const resource = orbeonResourceFor(sourceKey, bind, state);
  markBindVisited(bind, state);
  const resourceKey = sourceKey;
  const key = makeFieldKey(sourceKey, state.usedKeys, "field");
  // Register every bind/source alias to the final field key for conditional expressions.
  const aliases = [sourceKey, bind?.name, bind?.ref, bind?.id, bind?.id?.replace(/-bind$/i, ""), derivedSource].filter(
    (value): value is string => typeof value === "string" && value !== "",
  );
  for (const alias of aliases) state.keyBySource.set(alias.toLowerCase(), key);
  const label =
    resource?.label ||
    orbeonBodyLabel(control, "label") ||
    bind?.name ||
    derivedSource ||
    "Field";
  const hint = resource?.hint || resource?.help || orbeonBodyLabel(control, "hint") || orbeonBodyLabel(control, "help");

  const mapped = orbeonControlType(control, bind);
  if (mapped === "unknown" && control.local !== "trigger") {
    const field = baseField(key, "unknown", label, {
      extensions: {
        orbeonForms: {
          control: control.local,
          controlId,
          controlAttrs: control.attrs,
          bindId: bind?.id,
          bindName: bind?.name,
          resourceKey,
        },
      },
    });
    if (hint) field.hint = hint;
    importerIssue(
      ctx,
      "orbeonforms-control-unsupported",
      `Orbeon control <${control.name}> ("${label}") is not supported natively and was preserved as an unknown field.`,
      path,
    );
    if (bind) orbeonApplyBindSemantics(field, bind, resource, state, path);
    return field;
  }

  if (mapped === "html") {
    const content =
      [resource?.label, resource?.hint, resource?.text].filter(Boolean).join("<br>") ||
      xmlText(control) ||
      label;
    const field = baseField(key, "html", "", { content });
    field.label = "";
    field.extensions = {
      orbeonForms: {
        control: control.local,
        controlId,
        controlAttrs: control.attrs,
        bindId: bind?.id,
        bindName: bind?.name,
        resourceKey,
        raw: { children: control.children, attrs: control.attrs, name: control.name },
      },
    };
    return field;
  }

  if ((mapped as string) === "output") {
    const field = baseField(key, "text", label, {
      readOnly: true,
      extensions: {
        orbeonForms: {
          control: control.local,
          controlId,
          controlAttrs: control.attrs,
          bindId: bind?.id,
          bindName: bind?.name,
          resourceKey,
          output: true,
        },
      },
    });
    if (hint) field.hint = hint;
    importerIssue(
      ctx,
      "orbeonforms-output-preserved",
      `Orbeon output control "${label}" was preserved as a read-only field.`,
      path,
    );
    if (bind) orbeonApplyBindSemantics(field, bind, resource, state, path);
    return field;
  }

  let type = mapped as FormField["type"];
  let multiple = false;
  let options: FormChoice[] = [];
  if (mapped === "yesno") {
    options = [
      { label: "Yes", value: "true" },
      { label: "No", value: "false" },
    ];
    const appearance = xmlAttr(control, "appearance").toLowerCase();
    type = appearance.includes("dropdown") || appearance.includes("minimal") ? "select" : appearance.includes("checkbox") ? "checkbox" : "radio";
  } else if (type === "select" || type === "radio" || type === "checkboxes") {
    options = resource?.items ?? [];
    if (options.length === 0) options = orbeonChoicesFromControl(control);
    if (options.length === 0 && xmlFindFirst(control, "itemset")) {
      importerIssue(
        ctx,
        "orbeonforms-dynamic-options-preserved",
        `Orbeon control "${label}" uses a dynamic itemset; options were not statically resolvable and the control was preserved.`,
        path,
      );
    }
    if (type === "checkboxes") multiple = true;
    if (type === "radio") multiple = false;
  }
  if (type === "file" || type === "image") {
    const appearance = xmlAttr(control, "appearance").toLowerCase();
    if (appearance.includes("multiple")) multiple = true;
  }

  const field = baseField(key, type, label, {
    ...(hint ? { hint } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(multiple ? { multiple: true } : {}),
    extensions: {
      orbeonForms: {
        control: control.local,
        controlId,
        controlAttrs: control.attrs,
        bindId: bind?.id,
        bindName: bind?.name,
        bindRef: bind?.ref,
        resourceKey,
        ...(resource ? { resourceRaw: resource.raw } : {}),
      },
    },
  });
  if (type === "richText") field.richText = { editor: "plain" };
  if (type === "image") field.image = { multiple };
  if (type === "file" && multiple) field.multiple = true;
  if (bind) orbeonApplyBindSemantics(field, bind, resource, state, path);
  // Bind constraints/choices may add validation after base field creation.
  if (type === "checkbox" && typeof field.defaultValue === "string") field.defaultValue = bool(field.defaultValue);
  return field;
}

interface OrbeonTraverseResult {
  fields: FormField[];
  sections: FormSection[];
}

function convertOrbeonContainer(
  container: XmlNode,
  state: OrbeonConversionState,
  path: string,
  mode: "top" | "nested",
): OrbeonTraverseResult {
  const result: OrbeonTraverseResult = { fields: [], sections: [] };
  const appendField = (field: FormField | null): void => {
    if (field) result.fields.push(field);
  };
  const visit = (node: XmlNode, currentPath: string, topLevel: boolean): void => {
    const local = node.local;
    if (local === "label" || local === "hint" || local === "help" || local === "alert" || local === "itemset" || local === "item") {
      return;
    }
    if (local === "trigger") {
      importerIssue(
        state.ctx,
        "orbeonforms-trigger-skipped",
        `Orbeon trigger ${xmlAttr(node, "id") ? `"${xmlAttr(node, "id")}"` : ""} was skipped; use CrownForms submission/actions for buttons.`.replace("  ", " "),
        currentPath,
      );
      return;
    }
    if (local === "section") {
      const bind = resolveOrbeonBind(node, state);
      markBindVisited(bind, state);
      const sectionSource = bind?.name || xmlAttr(node, "bind").replace(/-bind$/i, "") || xmlAttr(node, "id").replace(/-section$/i, "") || `section-${result.sections.length + 1}`;
      const resource = orbeonResourceFor(sectionSource, bind, state);
      const title =
        resource?.label ||
        orbeonBodyLabel(node, "label") ||
        xmlAttr(node, "bind") ||
        "Section";
      if (topLevel && mode === "top") {
        const section: FormSection = makeSection(`section-${safeSlug(sectionSource)}`, title, [], {
          ...(resource?.help || resource?.hint ? { description: resource.help || resource.hint } : {}),
        });
        // Reserve the section in the ordered result, then collect its fields.
        result.sections.push(section);
        const childResult = convertOrbeonContainer(node, state, currentPath, "nested");
        section.fields.push(...childResult.fields);
        return;
      }
      // Nested section -> group field.
      const key = makeFieldKey(sectionSource, state.usedKeys, "section");
      state.keyBySource.set(sectionSource.toLowerCase(), key);
      if (bind?.id) state.keyBySource.set(bind.id.toLowerCase(), key);
      const unusedResource = resource; // resource data is preserved on the field.
      const childResult = convertOrbeonContainer(node, state, currentPath, "nested");
      const field = baseField(key, "group", title, {
        ...(unusedResource?.help || unusedResource?.hint ? { hint: unusedResource.help || unusedResource.hint } : {}),
        ...(childResult.fields.length > 0 ? { children: childResult.fields } : {}),
        extensions: {
          orbeonForms: {
            control: "section",
            controlId: xmlAttr(node, "id"),
            controlAttrs: node.attrs,
            bindId: bind?.id,
            bindName: bind?.name,
          },
        },
      });
      appendField(field);
      return;
    }
    if (local === "repeat" || local === "datatable") {
      const bind = resolveOrbeonBind(node, state);
      markBindVisited(bind, state);
      const source = bind?.name || xmlAttr(node, "bind").replace(/-bind$/i, "") || xmlAttr(node, "id").replace(/-(?:repeat|control)$/i, "") || "repeat";
      const resource = orbeonResourceFor(source, bind, state);
      const key = makeFieldKey(source, state.usedKeys, "repeater");
      state.keyBySource.set(source.toLowerCase(), key);
      const childResult = convertOrbeonContainer(node, state, currentPath, "nested");
      const isTable = local === "datatable";
      const field = baseField(key, "repeater", resource?.label || orbeonBodyLabel(node, "label") || source, {
        ...(resource?.hint || resource?.help ? { hint: resource.hint || resource.help } : {}),
        ...(childResult.fields.length > 0 ? { children: childResult.fields } : {}),
        extensions: {
          orbeonForms: {
            control: local,
            controlId: xmlAttr(node, "id"),
            controlAttrs: node.attrs,
            bindId: bind?.id,
            bindName: bind?.name,
          },
        },
      });
      if (isTable) {
        importerIssue(
          state.ctx,
          "orbeonforms-datatable-approximated",
          `Orbeon datatable "${field.label}" was mapped to a repeater; row/column presentation metadata was preserved.`,
          currentPath,
        );
      }
      appendField(field);
      return;
    }
    if (local === "group") {
      const bind = resolveOrbeonBind(node, state);
      markBindVisited(bind, state);
      const source = bind?.name || xmlAttr(node, "id").replace(/-group$/i, "") || `group-${state.usedKeys.size + 1}`;
      const resource = orbeonResourceFor(source, bind, state);
      const key = makeFieldKey(source, state.usedKeys, "group");
      state.keyBySource.set(source.toLowerCase(), key);
      const childResult = convertOrbeonContainer(node, state, currentPath, "nested");
      const field = baseField(key, "group", resource?.label || orbeonBodyLabel(node, "label") || source, {
        ...(resource?.hint || resource?.help ? { hint: resource.hint || resource.help } : {}),
        ...(childResult.fields.length > 0 ? { children: childResult.fields } : {}),
        extensions: {
          orbeonForms: {
            control: "group",
            controlId: xmlAttr(node, "id"),
            controlAttrs: node.attrs,
            bindId: bind?.id,
            bindName: bind?.name,
          },
        },
      });
      if (bind) orbeonApplyBindSemantics(field, bind, resource, state, currentPath);
      appendField(field);
      return;
    }
    if (ORBEON_GENERIC_CONTAINERS.has(local)) {
      for (const child of xmlChildElements(node)) visit(child, `${currentPath}.${rawLocalName(child)}`, topLevel);
      return;
    }
    if (local === "input" || local === "textarea" || local === "tinymce" || local === "rich-text" || local === "richtext" || local === "text-editor" || local === "yesno-input" || local === "select1" || local === "select" || local === "upload" || local === "explanation" || local === "output") {
      appendField(convertOrbeonControl(node, state, currentPath));
      return;
    }
    // Unknown element: preserve as an unknown field when it looks like a control (has a bind/id), otherwise traverse children.
    const hasControlMarkers = xmlAttr(node, "bind") !== "" || xmlAttr(node, "id") !== "";
    const isForeign = node.name.includes(":") && !["xh", "xf", "fr"].includes(node.name.split(":")[0]!.toLowerCase());
    if (hasControlMarkers && (isForeign || node.name.toLowerCase().startsWith("fr:") || node.name.toLowerCase().startsWith("xf:"))) {
      appendField(convertOrbeonControl(node, state, currentPath));
      return;
    }
    for (const child of xmlChildElements(node)) visit(child, `${currentPath}.${rawLocalName(child)}`, topLevel);
  };
  for (const child of xmlChildElements(container)) visit(child, `${path}.${rawLocalName(child)}`, mode === "top");
  return result;
}

function finalizeOrbeonExpressions(fields: FormField[], state: OrbeonConversionState): void {
  const attrOf = (attrs: Record<string, unknown>, name: string): string => {
    if (typeof attrs[name] === "string") return attrs[name] as string;
    const found = Object.entries(attrs).find(([key]) => key.toLowerCase() === name.toLowerCase());
    return typeof found?.[1] === "string" ? (found[1] as string) : "";
  };
  for (const field of fields) {
    const extension = isRecord(field.extensions?.orbeonForms) ? field.extensions.orbeonForms : undefined;
    if (extension && extension.bindOnly !== true) {
      const attrs = isRecord(extension.bindAttrs) ? extension.bindAttrs : {};
      const path = `fields.${field.key}`;
      const relevantRaw = attrOf(attrs, "relevant");
      if (relevantRaw && !field.visibleWhen) {
        const translated = translateOrbeonXPath(relevantRaw, { keyBySource: state.keyBySource, currentFieldKey: field.key });
        if (translated) field.visibleWhen = translated;
        else {
          importerIssue(
            state.ctx,
            "orbeonforms-relevant-preserved",
            `Orbeon relevant condition on "${field.label}" was preserved in extensions; recreate it with a Crown visibleWhen condition.`,
            `${path}.relevant`,
          );
        }
      }
      const requiredRaw = attrOf(attrs, "required");
      if (requiredRaw && !field.required && !field.requiredWhen && xpathIsTrue(requiredRaw) === undefined) {
        const translated = translateOrbeonXPath(requiredRaw, { keyBySource: state.keyBySource, currentFieldKey: field.key });
        if (translated) field.requiredWhen = translated;
        else {
          importerIssue(
            state.ctx,
            "orbeonforms-expression-preserved",
            `Orbeon required expression on "${field.label}" was preserved in extensions; recreate it with a Crown condition.`,
            `${path}.required`,
          );
        }
      }
      const readonlyRaw = attrOf(attrs, "readonly");
      if (readonlyRaw && !field.readOnly && !field.readOnlyWhen && xpathIsTrue(readonlyRaw) === undefined) {
        const translated = translateOrbeonXPath(readonlyRaw, { keyBySource: state.keyBySource, currentFieldKey: field.key });
        if (translated) field.readOnlyWhen = translated;
        else {
          importerIssue(
            state.ctx,
            "orbeonforms-expression-preserved",
            `Orbeon readonly expression on "${field.label}" was preserved in extensions; recreate it with a Crown condition.`,
            `${path}.readonly`,
          );
        }
      }
      const constraintRaw = attrOf(attrs, "constraint");
      if (constraintRaw && !field.validation?.custom) {
        const translated = translateOrbeonXPath(constraintRaw, { keyBySource: state.keyBySource, currentFieldKey: field.key });
        if (translated) {
          field.validation = {
            ...(field.validation ?? {}),
            custom: translated,
            ...(field.requiredMessage ? { customMessage: field.requiredMessage } : {}),
          };
        } else {
          importerIssue(
            state.ctx,
            "orbeonforms-expression-preserved",
            `Orbeon constraint expression on "${field.label}" was preserved in extensions; recreate it with Crown validation.`,
            `${path}.constraint`,
          );
        }
      }
      const calculateRaw = attrOf(attrs, "calculate");
      if (calculateRaw && field.type !== "calculated" && !field.formula) {
        const translated = translateOrbeonXPath(calculateRaw, { keyBySource: state.keyBySource, currentFieldKey: field.key });
        if (translated && ["number", "text", "date", "datetime", "hidden"].includes(field.type)) {
          field.formula = translated;
          field.type = "calculated";
          field.readOnly = true;
        } else {
          field.readOnly = true;
          importerIssue(
            state.ctx,
            "orbeonforms-calculation-preserved",
            `Orbeon calculate expression on "${field.label}" was preserved in extensions; recreate it with a Crown Expression.`,
            `${path}.calculate`,
          );
        }
      }
    }
    if (field.children?.length) finalizeOrbeonExpressions(field.children, state);
  }
}

/**
 * Convert an Orbeon Forms XForms XHTML/XML export. Reads Form Builder model
 * metadata/resources/binds/main instance and Form Runner body controls,
 * translations for common XForms expressions to Crown conditions, and
 * preserves the original XML and unsupported constructs with warnings.
 */
export function convertOrbeonForms(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("orbeonforms", options);
  if (typeof input !== "string") throw new Error("Orbeon Forms input must be an XHTML/XForms XML string.");
  const xml = input.trim();
  if (!xml.startsWith("<")) throw new Error("Orbeon Forms input must be XML.");
  let document: XmlNode;
  try {
    document = parseXmlDocument(xml);
  } catch (error) {
    throw new Error(`Could not parse Orbeon Forms XML: ${error instanceof Error ? error.message : String(error)}`);
  }
  const rootElement = xmlChildElements(document)[0];
  if (!rootElement) throw new Error("Orbeon Forms XML is empty.");
  const head = xmlChildElements(rootElement, "head")[0] ?? xmlFindFirst(rootElement, "head");
  const model = xmlFindFirst(head ?? rootElement, "model") ?? xmlFindFirst(rootElement, "model");
  if (!model) throw new Error("Orbeon Forms XML is missing an XForms model.");
  const body = xmlChildElements(rootElement, "body")[0] ?? xmlFindFirst(rootElement, "body");
  if (!body) throw new Error("Orbeon Forms XML is missing a body.");

  const metadata = parseOrbeonMetadata(model);
  const resources = parseOrbeonResources(model);
  const binds = parseOrbeonBinds(model);
  const instanceDefaults = parseOrbeonInstanceDefaults(model);
  const metadataLanguage =
    [...xmlFindAll(model, "title")].map((node) => orbeonResourceLanguage(node)).find(Boolean) ??
    "";
  const resourceLanguage =
    (metadataLanguage && resources.byLanguage.find((resource) => resource.lang === metadataLanguage)) ||
    resources.byLanguage.find((resource) => resource.lang.startsWith("en")) ||
    resources.byLanguage[0];
  const resourceEntries = resourceLanguage?.entries ?? new Map<string, OrbeonResourceEntry>();

  const formName = text(metadata["form-name"]) || text(metadata["formName"]);
  const title =
    text(metadata.title) ||
    xmlText(xmlChildren(head, "title")[0]) ||
    formName ||
    "Imported Orbeon Forms form";
  const description = text(metadata.description);
  const idSource = formName || title;
  const id = safeSlug(`orbeonforms-${idSource}`, "orbeonforms-form");

  if (resources.languages.length > 1) {
    importerIssue(
      ctx,
      "orbeonforms-translations-preserved",
      `Orbeon form contains ${resources.languages.length} resource languages (${resources.languages.join(", ")}); labels from "${resourceLanguage?.lang || "default"}" were used and all translations were preserved in extensions.`,
      "fr-form-resources",
    );
  }

  const state: OrbeonConversionState = {
    ctx,
    resources: resourceEntries,
    bindsById: binds.byId,
    bindsBySource: binds.bySource,
    instanceDefaults,
    usedKeys: new Set<string>(),
    keyBySource: new Map<string, string>(),
    boundIdsVisited: new Set<string>(),
    boundSourcesVisited: new Set<string>(),
    bindRawById: new Map(),
  };

  // Pre-populate resource keys for section binds so nested controls can look them up later.
  const converted = convertOrbeonContainer(body, state, "body", "top");
  const sections: FormSection[] = converted.sections;
  if (converted.fields.length > 0 || sections.length === 0) {
    let defaultSection = sections.find((section) => section.id === "form");
    if (!defaultSection) {
      defaultSection = makeSection("form", "Form", []);
      sections.unshift(defaultSection);
    }
    defaultSection.fields.push(...converted.fields);
  }

  // Bind-only data (for example calculated totals or hidden fields not rendered in the body).
  const bindOnlyFields: FormField[] = [];
  for (const bind of binds.ordered) {
    const alreadyVisited =
      (bind.id && state.boundIdsVisited.has(bind.id)) ||
      state.boundSourcesVisited.has(bind.name.toLowerCase()) ||
      state.boundSourcesVisited.has(bind.ref.toLowerCase());
    if (alreadyVisited) continue;
    // Skip binds that are clearly structural sections/ repeats with no data field (not in body).
    const sourceName = bind.name;
    if (/^(?:section|grid|repeat|datatable)[-_]/i.test(sourceName)) continue;
    const resource = orbeonResourceFor(sourceName, bind, state);
    const key = makeFieldKey(sourceName, state.usedKeys, "field");
    for (const alias of [sourceName, bind.ref, bind.id, bind.id.replace(/-bind$/i, "")].filter(Boolean)) {
      state.keyBySource.set(alias.toLowerCase(), key);
    }
    const label = resource?.label || sourceName;
    const calculate = xmlAttr(bind.node, "calculate");
    let field: FormField;
    if (calculate) {
      const translated = translateOrbeonXPath(calculate, { keyBySource: state.keyBySource, currentFieldKey: key });
      if (translated) {
        field = baseField(key, "calculated", label, { formula: translated, readOnly: true });
      } else {
        const mappedType = mapOrbeonBindType(orbeonBindType(bind));
        field = baseField(key, mappedType === "text" ? "hidden" : mappedType, label, { readOnly: true });
        importerIssue(
          ctx,
          "orbeonforms-calculation-preserved",
          `Orbeon calculated bind "${label}" has no body control and its expression was preserved in extensions; recreate it with a Crown Expression.`,
          `bind.${bind.id || sourceName}`,
        );
      }
    } else {
      const mappedType = mapOrbeonBindType(orbeonBindType(bind));
      field = baseField(key, mappedType === "text" ? "hidden" : mappedType, label, {});
      importerIssue(
        ctx,
        "orbeonforms-bind-only-preserved",
        `Orbeon bind "${sourceName}" has no body control and was preserved as a hidden/stored field.`,
        `bind.${bind.id || sourceName}`,
      );
    }
    if (resource?.hint || resource?.help) field.hint = resource.hint || resource.help;
    field.extensions = {
      ...(field.extensions ?? {}),
      orbeonForms: {
        bindId: bind.id,
        bindName: bind.name,
        bindRef: bind.ref,
        bindAttrs: bind.attrs,
        bindOnly: true,
        ...(calculate ? { calculate } : {}),
      },
    };
    if (state.instanceDefaults[bind.name] !== undefined) field.defaultValue = state.instanceDefaults[bind.name];
    bindOnlyFields.push(field);
  }
  if (bindOnlyFields.length > 0) {
    const target = sections[sections.length - 1] ?? sections[0]!;
    target.fields.push(...bindOnlyFields);
  }
  finalizeOrbeonExpressions(
    sections.flatMap((section) => section.fields),
    state,
  );

  const form = makeBaseForm({
    id,
    name: title,
    title,
    ...(description ? { description } : {}),
    sections,
  });
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      orbeonForms: {
        formName: formName || undefined,
        applicationName: text(metadata["application-name"]) || undefined,
        language: resourceLanguage?.lang || undefined,
        languages: resources.languages,
        metadata,
        resources: resources.byLanguage.map((resource) => ({ lang: resource.lang, raw: resource.raw })),
        binds: binds.ordered.map((bind) => ({ id: bind.id, name: bind.name, ref: bind.ref, attrs: bind.attrs })),
        instanceDefaults,
        ...(metadata["wizard"] !== undefined ? { wizard: metadata["wizard"] } : {}),
        ...(metadata["wizard-mode"] !== undefined ? { wizardMode: metadata["wizard-mode"] } : {}),
        source: xml,
      },
    },
  };

  return finalizeImportedForm(ctx, form, {
    sourceId: idSource,
    sourceName: title,
    extensionKey: "orbeonForms",
  });
}
