import type { Program } from "acorn";
import type { ConversionIssue } from "../../model/types";
import { toFieldIdentifier } from "../../model/types";
import {
  astSource,
  expressionFromNode,
  mapScriptToPlan,
  memberPropertyName,
  statementsFromNode,
  staticMemberPath,
  walkAst,
  type AstNode,
  type ScriptExpression,
  type ScriptMapperContext,
  type ScriptPlan,
  type ScriptStatement,
  type ScriptTrigger,
} from "../../script";
import {
  baseNameOf,
  folderOf,
  isRecord,
  localised,
  normaliseKey,
  normalisePath,
  type PowerPagesFileMap,
  type PowerPagesRecord,
} from "./model";

/**
 * Power Pages custom JavaScript import.
 *
 * Raw JavaScript from form/step records (`adx_registerstartupscript` and
 * modern `registerstartupscript`) and sidecar files is parsed with Acorn and
 * mapped onto `FormApi` calls. Source text is never executed by the converter;
 * only the resulting serializable `ScriptPlan` is stored on the form.
 */

export interface RawPowerPagesScript {
  scriptName: string;
  origin: "record" | "sidecar";
  property?: string;
  path: string;
  stageId?: string;
  trigger: ScriptTrigger;
  /** Original JavaScript text, preserved for traceability. */
  script: string;
}

export interface PowerPagesScriptCollection {
  plans: ScriptPlan[];
  issues: ConversionIssue[];
  rawScripts: RawPowerPagesScript[];
}

interface ScriptEntry {
  origin: "record" | "sidecar";
  scriptName: string;
  property?: string;
  path: string;
  stageId?: string;
  sectionId?: string;
  text: string;
  initialTrigger: ScriptTrigger;
}

interface ScriptOwner {
  record: PowerPagesRecord;
  path: string;
  stageId?: string;
  sectionId?: string;
}

export interface PowerPagesStepScriptSource {
  step: PowerPagesRecord;
  path: string;
  stageId?: string;
  stageName?: string;
}

export interface BuildBasicFormScriptsOptions {
  form: PowerPagesRecord;
  files: PowerPagesFileMap;
  sourcePath: string;
  stageId?: string;
  sectionId?: string;
  sectionIds?: string[];
}

export interface BuildAdvancedFormScriptsOptions {
  form: PowerPagesRecord;
  files: PowerPagesFileMap;
  sourcePath: string;
  steps: PowerPagesStepScriptSource[];
  sectionIds?: string[];
}

const RECORD_SCRIPT_PROPERTIES = new Set([
  "registerstartupscript",
  "customjavascript",
  "customjavascriptcode",
  "customjavascriptcontent",
  "clientjavascript",
]);

const VALIDATION_FUNCTION_NAMES = new Set(["entityFormClientValidate", "webFormClientValidate"]);

function stripSuffix(name: string, suffix: RegExp): string {
  return name.replace(suffix, "");
}

function slugLower(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "step"
  );
}

function scriptText(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return undefined;
    if ((trimmed.startsWith("[") || trimmed.startsWith("{")) && /"(?:LCID|lcid|Value|value)"/.test(trimmed)) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const localized = localised(parsed);
        if (localized !== undefined) return localized;
      } catch {
        // Not localised JSON: treat as raw script text.
      }
    }
    return value;
  }
  if (Array.isArray(value)) {
    const parts = value.map((item) => scriptText(item)).filter((item): item is string => Boolean(item));
    return parts.length ? parts.join("\n") : undefined;
  }
  if (isRecord(value)) {
    const direct = value.Value ?? value.value ?? value.Script ?? value.script ?? value.code;
    if (typeof direct === "string") return direct;
    return localised(value);
  }
  return undefined;
}

function isCustomJavascriptSidecar(path: string): boolean {
  const lower = normalisePath(path).toLowerCase();
  if (!lower.endsWith(".js")) return false;
  const name = baseNameOf(lower);
  return /custom[_-]?javascript/.test(name) || /registerstartupscript/.test(name);
}

function listSidecars(files: PowerPagesFileMap): Array<{ path: string; content: string }> {
  const sidecars: Array<{ path: string; content: string }> = [];
  for (const [rawPath, content] of Object.entries(files)) {
    const path = normalisePath(rawPath);
    if (!isCustomJavascriptSidecar(path)) continue;
    sidecars.push({ path, content });
  }
  sidecars.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return sidecars;
}

function sidecarMatchesBasicForm(sidecarPath: string, formPath: string): boolean {
  if (folderOf(sidecarPath) !== folderOf(formPath)) return false;
  const name = baseNameOf(sidecarPath).toLowerCase();
  const base = stripSuffix(baseNameOf(formPath).toLowerCase(), /\.basicform\.ya?ml$/);
  if (name.startsWith(`${base}.`)) return true;
  if (name.includes(".basicform.")) return false;
  const folderSlug = folderOf(formPath).split("/").pop()?.toLowerCase() ?? "";
  if (folderSlug && name.startsWith(`${folderSlug}.`)) return true;
  // Generic *.custom_javascript.js sidecar placed in the form's folder.
  return true;
}

function stepNameCandidates(step: PowerPagesStepScriptSource): string[] {
  const candidates = new Set<string>();
  if (/\.advancedformstep\.ya?ml$/i.test(step.path)) {
    candidates.add(stripSuffix(baseNameOf(step.path).toLowerCase(), /\.advancedformstep\.ya?ml$/));
  }
  if (step.stageName) {
    const slug = slugLower(step.stageName);
    candidates.add(slug);
    candidates.add(toFieldIdentifier(step.stageName).toLowerCase());
  }
  if (step.stageId) candidates.add(step.stageId.toLowerCase());
  return [...candidates];
}

function sidecarMatchesAdvancedForm(
  sidecarPath: string,
  formPath: string,
  steps: PowerPagesStepScriptSource[],
): boolean {
  if (folderOf(sidecarPath) !== folderOf(formPath)) return false;
  const name = baseNameOf(sidecarPath).toLowerCase();
  const base = stripSuffix(baseNameOf(formPath).toLowerCase(), /\.advancedform\.ya?ml$/);
  if (name.startsWith(`${base}.`)) return true;
  if (name.includes(".advancedform.")) return false;
  if (name.includes(".advancedformstep.")) return false;
  for (const step of steps) {
    if (stepNameCandidates(step).some((candidate) => candidate && name.startsWith(`${candidate}.`))) return false;
  }
  // Generic *.custom_javascript.js sidecar in the advanced form folder.
  return true;
}

function sidecarMatchesStep(
  sidecarPath: string,
  step: PowerPagesStepScriptSource,
  formPath: string,
): boolean {
  const name = baseNameOf(sidecarPath).toLowerCase();
  if (stepNameCandidates(step).some((candidate) => candidate && name.startsWith(`${candidate}.`))) return true;
  const stepFolder = folderOf(step.path);
  const formFolder = folderOf(formPath);
  if (stepFolder !== formFolder && folderOf(sidecarPath) === stepFolder) return true;
  return false;
}

function recordScriptEntries(owner: ScriptOwner): ScriptEntry[] {
  const entries: ScriptEntry[] = [];
  for (const key of Object.keys(owner.record).sort()) {
    const normalized = normaliseKey(key);
    if (!RECORD_SCRIPT_PROPERTIES.has(normalized)) continue;
    const text = scriptText(owner.record[key]);
    if (!text || text.trim() === "") continue;
    entries.push({
      origin: "record",
      scriptName: key,
      property: key,
      path: owner.path,
      ...(owner.stageId ? { stageId: owner.stageId } : {}),
      ...(owner.sectionId ? { sectionId: owner.sectionId } : {}),
      text,
      initialTrigger: "load",
    });
  }
  return entries;
}

function sidecarEntry(sidecar: { path: string; content: string }, owner: ScriptOwner): ScriptEntry {
  return {
    origin: "sidecar",
    scriptName: sidecar.path,
    path: sidecar.path,
    ...(owner.stageId ? { stageId: owner.stageId } : {}),
    ...(owner.sectionId ? { sectionId: owner.sectionId } : {}),
    text: sidecar.content,
    initialTrigger: "load",
  };
}

type Handle =
  | { kind: "attribute"; fieldKey: string }
  | { kind: "control"; fieldKey: string }
  | { kind: "tab"; target: string }
  | { kind: "section"; target: string };

function createSectionResolver(sectionIds: string[]): (raw: string) => string {
  const exact = new Set(sectionIds);
  const lower = new Map(sectionIds.map((id) => [id.toLowerCase(), id]));
  return (raw: string): string => {
    const value = String(raw ?? "");
    if (exact.has(value)) return value;
    const direct = lower.get(value.toLowerCase());
    if (direct) return direct;
    const identifier = toFieldIdentifier(value, value || "section");
    const matched = lower.get(identifier.toLowerCase());
    return matched ?? identifier;
  };
}

function literal(value: string | number | boolean | null): ScriptExpression {
  return { kind: "literal", value };
}

function call(method: string, args: ScriptExpression[]): ScriptExpression {
  return { kind: "call", method, args };
}

function unwrapNode(node: unknown): AstNode | undefined {
  if (!node || typeof node !== "object") return undefined;
  let current = node as AstNode;
  while (current.type === "ChainExpression" || current.type === "ParenthesizedExpression") {
    const next = current.expression;
    if (!next || typeof next !== "object") return undefined;
    current = next as AstNode;
  }
  return current;
}

function literalNameArg(node: unknown): string | undefined {
  const arg = unwrapNode(node);
  if (!arg) return undefined;
  if (arg.type === "Literal") {
    const value = arg.value;
    if (typeof value === "string" || typeof value === "number") return String(value);
    return undefined;
  }
  if (arg.type === "TemplateLiteral") {
    const expressions = Array.isArray(arg.expressions) ? arg.expressions : [];
    const quasis = Array.isArray(arg.quasis) ? (arg.quasis as Array<{ value?: { cooked?: unknown } }>) : [];
    if (expressions.length === 0 && quasis.length === 1) {
      const cooked = quasis[0]?.value?.cooked;
      if (typeof cooked === "string") return cooked;
    }
  }
  return undefined;
}

function collectUnmapped(value: unknown, output: string[]): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectUnmapped(item, output);
    return;
  }
  const record = value as Record<string, unknown>;
  if (record.kind === "unmapped" && typeof record.source === "string") {
    const snippetText = record.source.trim();
    if (snippetText && !output.includes(snippetText)) output.push(snippetText);
    return;
  }
  for (const [key, child] of Object.entries(record)) {
    if (key === "source" || key === "reason") continue;
    if (child && typeof child === "object") collectUnmapped(child, output);
  }
}

interface ExtraScriptPlan {
  property: string;
  trigger: ScriptTrigger;
  fieldKey?: string;
  statements: ScriptStatement[];
  unmapped: string[];
}

interface MapperState {
  readyDetected: boolean;
  transformProgram: (program: Program, context: ScriptMapperContext) => void;
  mapCallExpression: (node: AstNode, context: ScriptMapperContext) => ScriptExpression | undefined;
  mapStatement: (node: AstNode, context: ScriptMapperContext) => ScriptStatement | ScriptStatement[] | undefined;
  extraPlans: ExtraScriptPlan[];
}

function createMapperState(resolveSectionKey: (raw: string) => string): MapperState {
  const rootAliases = new Set<string>();
  const aliases = new Map<string, Handle>();
  const state: MapperState = {
    readyDetected: false,
    extraPlans: [],
    transformProgram: (program) => {
      // Form context callback/function parameters with conventional names.
      walkAst(program, (node) => {
        if (
          node.type === "FunctionDeclaration" ||
          node.type === "FunctionExpression" ||
          node.type === "ArrowFunctionExpression"
        ) {
          const params = Array.isArray(node.params) ? (node.params as AstNode[]) : [];
          for (const param of params) {
            if (param.type !== "Identifier") continue;
            const name = String(param.name);
            if (/form|entity|ctx|page/i.test(name)) rootAliases.add(name);
          }
        }
      });
      scanAliases(program);
    },
    mapCallExpression: (node, context) => {
      const expression = unwrapNode(node);
      if (!expression || expression.type !== "CallExpression") return undefined;
      const callee = unwrapNode(expression.callee);
      if (!callee || callee.type !== "MemberExpression") return undefined;
      const property = memberPropertyName(callee);
      if (!property) return undefined;
      const rawArgs = Array.isArray(expression.arguments) ? (expression.arguments as AstNode[]) : [];
      const args = rawArgs.map((arg) => expressionFromNode(arg, context));
      const receiver = unwrapNode(callee.object);
      if (!receiver) return undefined;
      const handle = resolveHandle(receiver);
      if (handle) {
        const mapped = mapHandleMethod(handle, property, args);
        if (mapped) return mapped;
      }
      // Recognised handle-returning calls (getAttribute/getControl/tabs.get/...)
      // used as expressions (for example local aliases) resolve to null; the
      // alias table already maps the variable to its handle.
      if (resolveHandle(expression)) return literal(null);
      // Exotic host-side SDK operations are exposed as opt-in provider calls
      // rather than vendor methods on FormApi. Without a registered provider
      // the executor reports an error and the rest of the plan still runs.
      // Power Pages save is the engine submission operation. Nothing is
      // persisted until a host supplies onSubmit, but the form lifecycle
      // (validation, submit events, payload) is the same engine concept.
      const fullPath = staticMemberPath(callee);
      const joined = fullPath ? fullPath.join(".") : "";
      const saveTarget =
        joined.endsWith("formContext.data.entity.save") ||
        joined.endsWith("$pages.entityForm.data.entity.save") ||
        joined.endsWith("formContext.data.save") ||
        joined.endsWith("$pages.entityForm.data.save");
      if (property === "save" && saveTarget) {
        return call("submit", []);
      }
      // External URL navigation has no synchronous form-engine equivalent;
      // expose it as an opt-in host provider instead of inventing a vendor
      // method on FormApi.
      if (
        joined.endsWith("Xrm.Navigation.openUrl") ||
        joined.endsWith("Xrm.Utility.openWebPage") ||
        joined.endsWith("$pages.navigateToWebPage")
      ) {
        return { kind: "providerCall", namespace: "powerPages", method: "navigate", args };
      }
      return undefined;
    },
    mapStatement: (node, context) => {
      if (node.type === "VariableDeclaration") {
        const declarations = Array.isArray(node.declarations) ? (node.declarations as AstNode[]) : [];
        if (declarations.length === 0) return undefined;
        const mapped: ScriptStatement[] = [];
        for (const declaration of declarations) {
          if (declaration.type !== "VariableDeclarator") return undefined;
          const id = unwrapNode(declaration.id);
          const init = unwrapNode(declaration.init);
          if (!id || id.type !== "Identifier" || !init) return undefined;
          const name = String(id.name);
          context.locals.add(name);
          if (isRootExpression(init) || resolveHandle(init)) {
            // Form-context and handle aliases are tracked separately; do not
            // report their initializer as unmapped JavaScript.
            mapped.push({ kind: "setLocal", name, value: literal(null), source: astSource(context.source, node) });
          } else {
            mapped.push({ kind: "setLocal", name, value: expressionFromNode(init, context), source: astSource(context.source, node) });
          }
        }
        return mapped;
      }
      if (node.type !== "ExpressionStatement") return undefined;
      const expression = unwrapNode(node.expression);
      if (!expression) return undefined;
      if (expression.type === "AssignmentExpression" && expression.operator === "=") {
        const left = unwrapNode(expression.left);
        const right = unwrapNode(expression.right);
        if (left?.type === "Identifier" && right && (isRootExpression(right) || resolveHandle(right))) {
          const name = String(left.name);
          context.locals.add(name);
          return [{ kind: "setLocal", name, value: literal(null), source: astSource(context.source, node) }];
        }
        return undefined;
      }
      if (expression.type !== "CallExpression") return undefined;
      const callee = unwrapNode(expression.callee);
      if (!callee) return undefined;
      const property = callee.type === "MemberExpression" ? memberPropertyName(callee) : undefined;
      const name = callee.type === "Identifier" ? String(callee.name) : undefined;
      if (property !== "onPagesClientApiReady" && name !== "onPagesClientApiReady") {
        // Power Pages event registrations map onto form-engine triggers:
        // attribute.addOnChange(cb) -> change plan for that field;
        // formContext.data.entity.addOnSave(cb) -> submit plan.
        if (
          property === "removeOnChange" ||
          property === "removeOnSave" ||
          property === "removeOnPostSave"
        ) {
          // Removal cannot be modelled statically; mapped as a no-op.
          return [];
        }
        if (property === "addOnChange" || property === "addOnSave" || property === "addOnPostSave") {
          const calleeMember = callee as AstNode;
          const receiver = unwrapNode(calleeMember.object);
          if (!receiver) return undefined;
          let trigger: ScriptTrigger = "change";
          let fieldKey: string | undefined;
          if (property === "addOnChange") {
            const handle = resolveHandle(receiver);
            if (handle?.kind !== "attribute") return undefined;
            fieldKey = handle.fieldKey;
          } else {
            const receiverPath = staticMemberPath(receiver);
            const joined = receiverPath ? receiverPath.join(".") : "";
            if (!/(?:^|\.)(?:data\.entity|data)$/.test(joined)) return undefined;
            trigger = "submit";
          }
          const rawArgs = Array.isArray(expression.arguments) ? (expression.arguments as AstNode[]) : [];
          const callback = unwrapNode(rawArgs[0]);
          if (!callback) return undefined;
          registerEventCallback(callback, trigger, fieldKey, property, context);
          // The registration itself has no engine call; the callback becomes its own plan.
          return [];
        }
        return undefined;
      }
      state.readyDetected = true;
      const rawArgs = Array.isArray(expression.arguments) ? (expression.arguments as AstNode[]) : [];
      return mapReadyCallback(rawArgs[0], context);
    },
  };

  function registerEventCallback(
    callback: AstNode,
    trigger: ScriptTrigger,
    fieldKey: string | undefined,
    property: string,
    context: ScriptMapperContext,
  ): void {
    const unmapped: string[] = [];
    const childContext: ScriptMapperContext = {
      ...context,
      locals: new Set(context.locals),
      unmapped: (snippetText) => {
        if (!unmapped.includes(snippetText)) unmapped.push(snippetText);
      },
    };
    let statements: ScriptStatement[] = [];
    if (callback.type === "Identifier") {
      const fnName = String(callback.name);
      if (context.knownFunctions.has(fnName)) {
        statements = [{ kind: "functionCall", name: fnName, args: [], source: astSource(context.source, callback) }];
      } else {
        const text = astSource(context.source, callback) || fnName;
        unmapped.push(text);
        statements = [{ kind: "unmapped", source: text, reason: "event handler function is not declared" }];
      }
    } else if (callback.type === "FunctionExpression" || callback.type === "ArrowFunctionExpression") {
      const params = Array.isArray(callback.params) ? (callback.params as AstNode[]) : [];
      for (const param of params) {
        if (param.type === "Identifier") {
          const name = String(param.name);
          childContext.locals.add(name);
          if (/form|entity|ctx|page/i.test(name)) rootAliases.add(name);
        }
      }
      const body = unwrapNode(callback.body);
      if (body?.type === "BlockStatement") {
        scanAliases(body);
        const bodyStatements = Array.isArray(body.body) ? (body.body as AstNode[]) : [];
        statements = bodyStatements.flatMap((statement) => statementsFromNode(statement, childContext));
      } else if (body) {
        const value = expressionFromNode(body, childContext);
        if (value.kind === "call" || value.kind === "providerCall" || value.kind === "functionCall") {
          statements = [
            value.kind === "providerCall"
              ? { kind: "provider", namespace: value.namespace, method: value.method, args: value.args, source: astSource(context.source, body) }
              : { ...value, args: value.args, source: astSource(context.source, body) } as ScriptStatement,
          ];
        } else {
          const text = astSource(context.source, body) || "<event handler expression>";
          unmapped.push(text);
          statements = [{ kind: "unmapped", source: text, reason: "event handler expression is not mapped" }];
        }
      }
    } else {
      const text = astSource(context.source, callback) || "<event handler>";
      unmapped.push(text);
      statements = [{ kind: "unmapped", source: text, reason: "unsupported event handler callback" }];
    }
    const found: string[] = [];
    collectUnmapped(statements, found);
    for (const snippetText of found) if (!unmapped.includes(snippetText)) unmapped.push(snippetText);
    state.extraPlans.push({ property, trigger, ...(fieldKey ? { fieldKey } : {}), statements, unmapped });
  }

  function scanAliases(root: AstNode | Program): void {
    const recordAlias = (identifier: unknown, initializer: unknown): void => {
      const id = unwrapNode(identifier);
      const init = unwrapNode(initializer);
      if (!id || id.type !== "Identifier" || !init) return;
      const name = String(id.name);
      if (isRootExpression(init)) {
        rootAliases.add(name);
        aliases.delete(name);
        return;
      }
      const handle = resolveHandle(init);
      if (handle) {
        aliases.set(name, handle);
        return;
      }
      aliases.delete(name);
    };
    walkAst(root, (node) => {
      if (node.type === "VariableDeclarator") recordAlias(node.id, node.init);
      else if (node.type === "AssignmentExpression" && node.operator === "=") recordAlias(node.left, node.right);
    });
  }

  function isRootExpression(node: unknown): boolean {
    const current = unwrapNode(node);
    if (!current) return false;
    if (current.type === "Identifier") {
      const name = String(current.name);
      return rootAliases.has(name) || /^(formContext|entityForm|pageContext)$/i.test(name);
    }
    const path = staticMemberPath(current);
    if (path) {
      const joined = path.join(".");
      if (joined === "Xrm.Page" || joined === "window.Xrm.Page" || joined === "$pages.entityForm" || joined === "$pages.formContext") {
        return true;
      }
      if (path.length >= 2 && path[0] === "$pages" && path[1] === "entityForm") return true;
      if (path.length >= 3 && path[0] === "window" && path[1] === "Xrm" && path[2] === "Page") return true;
    }
    if (current.type === "CallExpression") {
      const callee = unwrapNode(current.callee);
      const calleePath = callee ? staticMemberPath(callee) : null;
      if (calleePath && calleePath[calleePath.length - 1] === "getFormContext") return true;
    }
    return false;
  }

  function isRootUiExpression(node: unknown): boolean {
    const current = unwrapNode(node);
    if (!current) return false;
    if (isRootExpression(current)) return true;
    if (current.type === "MemberExpression") {
      const property = memberPropertyName(current);
      if ((property === "ui" || property === "formContext") && isRootExpression(current.object)) return true;
    }
    return false;
  }

  function resolveHandle(node: unknown): Handle | undefined {
    const current = unwrapNode(node);
    if (!current) return undefined;
    if (current.type === "Identifier") {
      return aliases.get(String(current.name));
    }
    if (current.type !== "CallExpression") return undefined;
    const callee = unwrapNode(current.callee);
    if (!callee || callee.type !== "MemberExpression") return undefined;
    const property = memberPropertyName(callee);
    if (!property) return undefined;
    const receiver = unwrapNode(callee.object);
    if (!receiver) return undefined;
    const rawArgs = Array.isArray(current.arguments) ? (current.arguments as AstNode[]) : [];

    if (property === "getAttribute") {
      if (isRootExpression(receiver)) {
        const fieldKey = literalNameArg(rawArgs[0]);
        return fieldKey ? { kind: "attribute", fieldKey } : undefined;
      }
      const receiverHandle = resolveHandle(receiver);
      if (receiverHandle?.kind === "control") return { kind: "attribute", fieldKey: receiverHandle.fieldKey };
      return undefined;
    }
    if (property === "getControl") {
      if (!isRootExpression(receiver)) return undefined;
      const fieldKey = literalNameArg(rawArgs[0]);
      return fieldKey ? { kind: "control", fieldKey } : undefined;
    }
    if (property !== "get" || receiver.type !== "MemberExpression") return undefined;
    const collection = memberPropertyName(receiver);
    if (!collection) return undefined;
    const owner = receiver.object as AstNode;
    if (collection === "attributes" && (isRootExpression(owner) || isRootUiExpression(owner))) {
      const fieldKey = literalNameArg(rawArgs[0]);
      return fieldKey ? { kind: "attribute", fieldKey } : undefined;
    }
    if (collection === "tabs" && isRootUiExpression(owner)) {
      const target = literalNameArg(rawArgs[0]);
      return target ? { kind: "tab", target } : undefined;
    }
    if (collection === "controls") {
      if (isRootExpression(owner) || isRootUiExpression(owner)) {
        const fieldKey = literalNameArg(rawArgs[0]);
        return fieldKey ? { kind: "control", fieldKey } : undefined;
      }
      const ownerHandle = resolveHandle(owner);
      if (ownerHandle?.kind === "attribute") return { kind: "control", fieldKey: ownerHandle.fieldKey };
      return undefined;
    }
    if (collection === "sections") {
      if (isRootExpression(owner) || isRootUiExpression(owner)) {
        const target = literalNameArg(rawArgs[0]);
        return target ? { kind: "section", target } : undefined;
      }
      const ownerHandle = resolveHandle(owner);
      if (ownerHandle?.kind === "tab") {
        const target = literalNameArg(rawArgs[0]) ?? ownerHandle.target;
        return target ? { kind: "section", target } : undefined;
      }
    }
    return undefined;
  }

  function requiredLevelExpression(value: ScriptExpression | undefined): ScriptExpression | undefined {
    if (!value) return undefined;
    if (value.kind === "literal") {
      if (typeof value.value !== "string") return undefined;
      const level = value.value.toLowerCase();
      if (level === "none") return literal(false);
      if (level === "required" || level === "recommended") return literal(true);
      return undefined;
    }
    // Dynamic required level: anything other than "none" is treated as required.
    return { kind: "binary", operator: "!==", left: value, right: literal("none") };
  }

  function mapHandleMethod(handle: Handle, property: string, args: ScriptExpression[]): ScriptExpression | undefined {
    if (handle.kind === "attribute") {
      const field = literal(handle.fieldKey);
      switch (property) {
        case "getValue":
          return call("getFieldValue", [field]);
        case "setValue":
          return call("setFieldValue", [field, args[0] ?? literal(null)]);
        case "setRequiredLevel": {
          const level = requiredLevelExpression(args[0]);
          return level ? call("setFieldRequired", [field, level]) : undefined;
        }
        case "setNotification":
          return call("setError", [field, args[0] ?? literal("")]);
        case "clearNotification":
          return call("clearError", [field]);
        case "setDescription":
        case "setHint":
          return call("setFieldHint", [field, args[0] ?? literal("")]);
        default:
          return undefined;
      }
    }
    if (handle.kind === "control") {
      const field = literal(handle.fieldKey);
      switch (property) {
        case "setVisible":
          return call("setFieldVisible", [field, args[0] ?? literal(true)]);
        case "setDisabled":
          return call("setFieldReadOnly", [field, args[0] ?? literal(true)]);
        case "setNotification":
          return call("setError", [field, args[0] ?? literal("")]);
        case "clearNotification":
          return call("clearError", [field]);
        case "getVisible":
          return call("isFieldVisible", [field]);
        case "getDisabled":
          return call("isFieldReadOnly", [field]);
        case "setDescription":
        case "setHint":
          return call("setFieldHint", [field, args[0] ?? literal("")]);
        default:
          return undefined;
      }
    }
    const section = literal(resolveSectionKey(handle.target));
    switch (property) {
      case "setVisible":
        return call("setSectionVisible", [section, args[0] ?? literal(true)]);
      case "getVisible":
        return call("isSectionVisible", [section]);
      default:
        return undefined;
    }
  }

  function mapReadyCallback(rawCallback: AstNode | undefined, context: ScriptMapperContext): ScriptStatement[] {
    const callback = unwrapNode(rawCallback);
    if (!callback) {
      const text = "<empty ready callback>";
      context.unmapped?.(text, undefined, "onPagesClientApiReady has no callback");
      return [{ kind: "unmapped", source: text, reason: "onPagesClientApiReady has no callback" }];
    }
    if (callback.type === "Identifier") {
      const name = String(callback.name);
      if (context.knownFunctions.has(name)) {
        return [{ kind: "functionCall", name, args: [], source: astSource(context.source, callback) }];
      }
      const text = astSource(context.source, callback) || name;
      context.unmapped?.(text, callback, "ready callback function is not declared");
      return [{ kind: "unmapped", source: text, reason: "ready callback function is not declared" }];
    }
    if (callback.type !== "FunctionExpression" && callback.type !== "ArrowFunctionExpression") {
      const text = astSource(context.source, callback) || "<ready callback>";
      context.unmapped?.(text, callback, "ready callback is not a function");
      return [{ kind: "unmapped", source: text, reason: "ready callback is not a function" }];
    }
    const params = Array.isArray(callback.params) ? (callback.params as AstNode[]) : [];
    const childLocals = new Set(context.locals);
    for (const param of params) {
      if (param.type !== "Identifier") continue;
      const name = String(param.name);
      childLocals.add(name);
      if (/form|entity|ctx|page/i.test(name)) rootAliases.add(name);
    }
    const childContext: ScriptMapperContext = { ...context, locals: childLocals };
    const body = unwrapNode(callback.body);
    if (!body) return [];
    if (body.type === "BlockStatement") {
      // Pick up handle aliases that depend on callback parameters.
      scanAliases(body);
      const statements = Array.isArray(body.body) ? (body.body as AstNode[]) : [];
      return statements.flatMap((statement) => statementsFromNode(statement, childContext));
    }
    const value = expressionFromNode(body, childContext);
    const source = astSource(context.source, body);
    if (value.kind === "call") return [{ kind: "call", method: value.method, args: value.args, source }];
    if (value.kind === "functionCall") return [{ kind: "functionCall", name: value.name, args: value.args, source }];
    const text = source || "<ready callback expression>";
    context.unmapped?.(text, body, "ready callback expression is not mapped");
    return [{ kind: "unmapped", source: text, reason: "ready callback expression is not mapped" }];
  }

  return state;
}

function buildScriptCollection(entries: ScriptEntry[], sectionIds: string[]): PowerPagesScriptCollection {
  const plans: ScriptPlan[] = [];
  const issues: ConversionIssue[] = [];
  const rawScripts: RawPowerPagesScript[] = [];
  const resolveSectionKey = createSectionResolver(sectionIds);
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.text.trim() === "") continue;
    const dedupeKey = `${entry.origin}:${entry.path}:${entry.property ?? ""}:${entry.stageId ?? ""}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const mapper = createMapperState(resolveSectionKey);
    const { plan } = mapScriptToPlan(entry.text, {
      vendor: "powerpages",
      scriptName: entry.scriptName,
      ...(entry.sectionId ? { sectionId: entry.sectionId } : {}),
      ...(entry.stageId ? { stageId: entry.stageId } : {}),
      path: entry.path,
      trigger: entry.initialTrigger,
      autoRun: true,
      transformProgram: mapper.transformProgram,
      mapCallExpression: mapper.mapCallExpression,
      mapStatement: mapper.mapStatement,
    });
    plan.autoRun = true;
    if (mapper.readyDetected) {
      plan.trigger = "ready";
    } else if (plan.functions?.some((fn) => VALIDATION_FUNCTION_NAMES.has(fn.name))) {
      plan.trigger = "validate";
    } else {
      plan.trigger = entry.initialTrigger;
    }
    const foundUnmapped: string[] = [];
    collectUnmapped(plan.statements, foundUnmapped);
    if (plan.functions) collectUnmapped(plan.functions, foundUnmapped);
    for (const snippetText of foundUnmapped) {
      if (!plan.unmapped.includes(snippetText)) plan.unmapped.push(snippetText);
    }
    plans.push(plan);
    for (const extra of mapper.extraPlans) {
      const extraPlan: ScriptPlan = {
        language: "crownforms/form-script/1",
        source: {
          vendor: "powerpages",
          scriptName: `${entry.scriptName}#${extra.property}${extra.fieldKey ? `(${extra.fieldKey})` : ""}`,
          ...(extra.fieldKey ? { fieldKey: extra.fieldKey } : {}),
          ...(entry.sectionId ? { sectionId: entry.sectionId } : {}),
          ...(entry.stageId ? { stageId: entry.stageId } : {}),
          path: entry.path,
        },
        trigger: extra.trigger,
        autoRun: true,
        statements: extra.statements,
        ...(plan.functions ? { functions: plan.functions } : {}),
        unmapped: [...extra.unmapped],
        issues: [],
      };
      plans.push(extraPlan);
      if (extraPlan.unmapped.length > 0) {
        const preview = extraPlan.unmapped[0]!.replace(/\s+/g, " ").trim().slice(0, 100);
        issues.push({
          severity: "warning",
          code: "powerpages-script-unmapped",
          message: `Power Pages script "${extraPlan.source.scriptName}"${entry.path ? ` (${entry.path})` : ""} has ${extraPlan.unmapped.length} unmapped statement(s) or call(s); first: ${preview}`,
          path: entry.path,
        });
      }
    }
    rawScripts.push({
      scriptName: entry.scriptName,
      origin: entry.origin,
      ...(entry.property ? { property: entry.property } : {}),
      path: entry.path,
      ...(entry.stageId ? { stageId: entry.stageId } : {}),
      trigger: plan.trigger ?? entry.initialTrigger,
      script: entry.text,
    });
    const label = plan.source.scriptName ?? entry.path;
    const location = entry.path ? ` (${entry.path})` : "";
    for (const scriptIssue of plan.issues) {
      const where =
        scriptIssue.line !== undefined
          ? ` at line ${scriptIssue.line}${scriptIssue.column !== undefined ? `, column ${scriptIssue.column}` : ""}`
          : "";
      issues.push({
        severity: "warning",
        code: "powerpages-script-parse-error",
        message: `Could not parse Power Pages script "${label}"${location}: ${scriptIssue.message}${where}`,
        path: entry.path,
      });
    }
    if (plan.unmapped.length > 0) {
      const preview = plan.unmapped[0]!.replace(/\s+/g, " ").trim().slice(0, 100);
      issues.push({
        severity: "warning",
        code: "powerpages-script-unmapped",
        message: `Power Pages script "${label}"${location} has ${plan.unmapped.length} unmapped statement(s) or call(s); first: ${preview}`,
        path: entry.path,
      });
    }
  }
  return { plans, issues, rawScripts };
}

/** Extract and map custom JavaScript belonging to a basic form and its sidecars. */
export function buildBasicFormScripts(options: BuildBasicFormScriptsOptions): PowerPagesScriptCollection {
  const owner: ScriptOwner = {
    record: options.form,
    path: options.sourcePath,
    ...(options.stageId ? { stageId: options.stageId } : {}),
    ...(options.sectionId ? { sectionId: options.sectionId } : {}),
  };
  const entries: ScriptEntry[] = [...recordScriptEntries(owner)];
  for (const sidecar of listSidecars(options.files)) {
    if (!sidecarMatchesBasicForm(sidecar.path, options.sourcePath)) continue;
    entries.push(sidecarEntry(sidecar, owner));
  }
  return buildScriptCollection(entries, options.sectionIds ?? []);
}

/** Extract and map custom JavaScript belonging to a multistep form, its steps and sidecars. */
export function buildAdvancedFormScripts(options: BuildAdvancedFormScriptsOptions): PowerPagesScriptCollection {
  const formOwner: ScriptOwner = { record: options.form, path: options.sourcePath };
  const entries: ScriptEntry[] = [...recordScriptEntries(formOwner)];
  const sidecars = listSidecars(options.files);
  for (const sidecar of sidecars) {
    if (!sidecarMatchesAdvancedForm(sidecar.path, options.sourcePath, options.steps)) continue;
    entries.push(sidecarEntry(sidecar, formOwner));
  }
  for (const stepSource of options.steps) {
    const owner: ScriptOwner = {
      record: stepSource.step,
      path: stepSource.path,
      ...(stepSource.stageId ? { stageId: stepSource.stageId } : {}),
    };
    entries.push(...recordScriptEntries(owner));
    for (const sidecar of sidecars) {
      if (!sidecarMatchesStep(sidecar.path, stepSource, options.sourcePath)) continue;
      entries.push(sidecarEntry(sidecar, owner));
    }
  }
  return buildScriptCollection(entries, options.sectionIds ?? []);
}
