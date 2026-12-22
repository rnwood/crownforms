import { describe, expect, it } from "vitest";
import { functionsFor } from "../src/expression-editor/dialects";
import { CROWN_FUNCTIONS, CROWN_FUNCTION_ARITY } from "../src/expression-editor/crown";

const LIST_FUNCTIONS: Array<[string, number, number]> = [
  ["filterBy", 2, 4],
  ["where", 2, 4],
  ["mapBy", 2, 2],
  ["pluck", 2, 2],
  ["sumWhere", 2, 5],
  ["countWhere", 2, 5],
  ["avgWhere", 2, 5],
  ["minWhere", 2, 5],
  ["maxWhere", 2, 5],
  ["sortBy", 1, 3],
  ["sort", 1, 3],
  ["distinctBy", 2, 2],
  ["unique", 1, 1],
  ["distinct", 1, 1],
  ["firstWhere", 2, 5],
  ["someBy", 2, 5],
  ["everyBy", 2, 5],
  ["noneBy", 2, 5],
  ["groupBy", 2, 2],
  ["slice", 2, 3],
  ["first", 1, 1],
  ["last", 1, 1],
  ["reverse", 1, 1],
  ["flatten", 1, 1],
  ["compact", 1, 1],
  ["removeEmpty", 1, 1],
  ["join", 1, 3],
  ["append", 2, 8],
  ["prepend", 2, 8],
  ["merge", 2, 8],
  ["range", 1, 3],
  ["indexOfValue", 2, 2],
  ["lastIndexOfValue", 2, 2],
];

describe("Crown list function completion", () => {
  it("lists every list helper with a signature, description and arity", () => {
    const crownNames = new Set(functionsFor("crown").map((fn) => fn.name));
    const declared = new Map(CROWN_FUNCTIONS.map((fn) => [fn.name, fn]));
    for (const [name, min, max] of LIST_FUNCTIONS) {
      expect(crownNames.has(name), `missing Crown completion function ${name}`).toBe(true);
      const definition = declared.get(name);
      expect(definition, `missing definition for ${name}`).toBeDefined();
      expect(definition!.signature, `missing signature for ${name}`).toContain(`${name}(`);
      expect(definition!.description.trim().length, `missing description for ${name}`).toBeGreaterThan(0);
      expect(CROWN_FUNCTION_ARITY[name], `missing Crown arity for ${name}`).toEqual({ min, max });
    }
  });

  it("documents the updated join signature", () => {
    const join = CROWN_FUNCTIONS.find((fn) => fn.name === "join");
    expect(join?.signature).toBe("join(list, separator?, dropBlanks?)");
  });

  it("keeps unique completion names and arity entries consistent", () => {
    const names = CROWN_FUNCTIONS.map((fn) => fn.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(CROWN_FUNCTION_ARITY[name], `missing arity for ${name}`).toBeDefined();
    }
  });
});
