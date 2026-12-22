import { parse, type Node, type Program } from "acorn";

export interface ScriptParseIssue {
  code: string;
  message: string;
  line?: number;
  column?: number;
}

export interface ParseScriptOptions {
  /** Parse as a classic script (default) or an ES module. */
  sourceType?: "script" | "module";
  /**
   * How to treat a bare snippet:
   * - `none` (default): parse as a complete program/script,
   * - `function`: allow `return` and await at top level (handler body/full function),
   * - `expression`: wrap in parentheses to parse a single expression.
   */
  wrap?: "none" | "function" | "expression";
}

export interface ParsedScript {
  source: string;
  program?: Program;
  /** True when a fallback wrapper was needed to parse a snippet. */
  wrapped?: "function" | "expression";
  issues: ScriptParseIssue[];
}

export type AstNode = Node & Record<string, unknown>;

function issueFromError(error: unknown, code = "parse-error"): ScriptParseIssue {
  if (error && typeof error === "object") {
    const candidate = error as { message?: unknown; loc?: { line?: number; column?: number } };
    return {
      code,
      message: typeof candidate.message === "string" ? candidate.message : String(error),
      line: candidate.loc?.line,
      column: candidate.loc?.column,
    };
  }
  return { code, message: String(error) };
}

function parseAcorn(source: string, sourceType: "script" | "module"): Program {
  return parse(source, {
    ecmaVersion: "latest",
    sourceType,
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
    allowImportExportEverywhere: sourceType === "module",
    allowHashBang: true,
    locations: true,
  }) as unknown as Program;
}

/**
 * Parse vendor JavaScript with Acorn (a real ECMAScript parser) into an AST.
 * Never evaluates or executes source text. Parsing failures are reported as
 * issues so callers can preserve the original script untouched.
 */
export function parseScript(source: string, options: ParseScriptOptions = {}): ParsedScript {
  const text = typeof source === "string" ? source : String(source ?? "");
  if (text.trim() === "") return { source: text, issues: [] };
  const sourceType = options.sourceType ?? "script";
  try {
    return { source: text, program: parseAcorn(text, sourceType), issues: [] };
  } catch (firstError) {
    if (options.wrap === "expression") {
      try {
        return { source: text, program: parseAcorn(`(${text})`, sourceType), wrapped: "expression", issues: [] };
      } catch {
        return { source: text, issues: [issueFromError(firstError)] };
      }
    }
    if (options.wrap === "function") {
      try {
        return {
          source: text,
          program: parseAcorn(`async function __snippet__() {\n${text}\n}`, sourceType),
          wrapped: "function",
          issues: [],
        };
      } catch {
        return { source: text, issues: [issueFromError(firstError)] };
      }
    }
    return { source: text, issues: [issueFromError(firstError)] };
  }
}

/** Depth-first walk over every AST node that has a string `type`. */
export function walkAst(node: unknown, visit: (node: AstNode, parent: AstNode | null) => void, parent: AstNode | null = null): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit, parent);
    return;
  }
  const candidate = node as Record<string, unknown>;
  if (typeof candidate.type !== "string") return;
  const current = candidate as AstNode;
  visit(current, parent);
  for (const [key, value] of Object.entries(candidate)) {
    if (key === "type" || key === "start" || key === "end" || key === "loc" || key === "range") continue;
    if (value && typeof value === "object") walkAst(value, visit, current);
  }
}

/** Source slice covered by an AST node (requires acorn start/end offsets). */
export function astSource(source: string, node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const candidate = node as { start?: unknown; end?: unknown };
  if (typeof candidate.start !== "number" || typeof candidate.end !== "number") return "";
  return source.slice(candidate.start, candidate.end);
}

export function nodeLoc(node: unknown): { line?: number; column?: number } {
  if (!node || typeof node !== "object") return {};
  const loc = (node as { loc?: { start?: { line?: number; column?: number } } }).loc;
  return { line: loc?.start?.line, column: loc?.start?.column };
}
