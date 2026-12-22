import { describe, expect, it } from "vitest";
import { evaluateCrownFormula, isCrownBuiltinFunction } from "../src";

function evaluate(source: string, variables: Record<string, unknown> = {}): unknown {
  return evaluateCrownFormula(source, { resolve: (name) => variables[name] });
}

const rows = [
  { id: 1, name: "Alice", status: "open", amount: 10, meta: { code: "A1" }, due: "2026-01-10" },
  { id: 2, name: "bob", status: "closed", amount: 25, meta: { code: "B2" }, due: "2025-12-31" },
  { id: 3, name: "Carol", status: "open", amount: 5, meta: { code: "A2" }, due: "2026-02-01" },
  { id: 4, name: "dave", status: "", amount: 20, meta: {}, due: "2026-01-05" },
];

const ids = (items: unknown): number[] => (items as Array<{ id: number }>).map((item) => item.id);

describe("Crown list functions - filterBy / where", () => {
  it("filters row objects by equality and nested dot paths", () => {
    expect(ids(evaluate("filterBy(rows, 'status', 'open')", { rows }))).toEqual([1, 3]);
    expect(ids(evaluate("where(rows, 'status', 'open')", { rows }))).toEqual([1, 3]);
    expect(ids(evaluate("filterBy(rows, 'meta.code', 'B2')", { rows }))).toEqual([2]);
    expect(ids(evaluate("filterBy(rows, 'status', '==', 'open')", { rows }))).toEqual([1, 3]);
    expect(ids(evaluate("filterBy(rows, 'status', '=', 'open')", { rows }))).toEqual([1, 3]);
    expect(ids(evaluate("filterBy(rows, 'status', '!=', 'open')", { rows }))).toEqual([2, 4]);
  });

  it("supports relational, text, regex, membership and emptiness operators", () => {
    expect(ids(evaluate("filterBy(rows, 'amount', '>', 10)", { rows }))).toEqual([2, 4]);
    expect(ids(evaluate("filterBy(rows, 'amount', '>=', 20)", { rows }))).toEqual([2, 4]);
    expect(ids(evaluate("filterBy(rows, 'amount', '<', 20)", { rows }))).toEqual([1, 3]);
    expect(ids(evaluate("filterBy(rows, 'amount', '<=', 10)", { rows }))).toEqual([1, 3]);
    expect(ids(evaluate("filterBy(rows, 'name', 'contains', 'o')", { rows }))).toEqual([2, 3]);
    expect(ids(evaluate("filterBy(rows, 'name', 'icontains', 'A')", { rows }))).toEqual([1, 3, 4]);
    expect(ids(evaluate("filterBy(rows, 'meta.code', 'matches', '^A[0-9]+$')", { rows }))).toEqual([1, 3]);
    expect(ids(evaluate("filterBy(rows, 'status', 'in', ['open', 'closed'])", { rows }))).toEqual([1, 2, 3]);
    expect(ids(evaluate("filterBy(rows, 'status', 'notin', ['open', 'closed'])", { rows }))).toEqual([4]);
    expect(ids(evaluate("filterBy(rows, 'status', 'empty')", { rows }))).toEqual([4]);
    expect(ids(evaluate("filterBy(rows, 'status', 'notEmpty')", { rows }))).toEqual([1, 2, 3]);
    expect(ids(evaluate("filterBy(rows, 'meta.missing', 'empty')", { rows }))).toEqual([1, 2, 3, 4]);
    expect(ids(evaluate("filterBy(rows, 'meta.missing', 'notEmpty')", { rows }))).toEqual([]);
  });

  it("works on scalar lists and supports scalar equality shorthand", () => {
    expect(evaluate("filterBy([1, 2, 3, 4], '>', 2)")).toEqual([3, 4]);
    expect(evaluate("filterBy([1, 2, 3], '>=', 2)")).toEqual([2, 3]);
    expect(evaluate("filterBy([1, 2, 3], '<', 3)")).toEqual([1, 2]);
    expect(evaluate("filterBy([1, 2, 3], '<=', 2)")).toEqual([1, 2]);
    expect(evaluate("filterBy(['Open', 'open', 'OPEN'], '==', 'open')")).toEqual(["open"]);
    expect(evaluate("filterBy(['Open', 'open', 'OPEN'], '!=', 'open')")).toEqual(["Open", "OPEN"]);
    expect(evaluate("filterBy(['foo', 'bar', 'foobar'], 'contains', 'foo')")).toEqual(["foo", "foobar"]);
    expect(evaluate("filterBy(['foo', 'bar', 'FOOBAR'], 'icontains', 'foo')")).toEqual(["foo", "FOOBAR"]);
    expect(evaluate("filterBy(['a', 'b', 'c'], 'in', ['a', 'c'])")).toEqual(["a", "c"]);
    expect(evaluate("filterBy(['a', 'b', 'c'], 'notin', ['a', 'c'])")).toEqual(["b"]);
    expect(evaluate("filterBy(['a', '', 'b'], 'empty')")).toEqual([""]);
    expect(evaluate("filterBy(['a', '', 'b'], 'notEmpty')")).toEqual(["a", "b"]);
    expect(evaluate("filterBy([1, 2, 2, 3], 2)")).toEqual([2, 2]);
  });

  it("returns an empty list with no matches and does not mutate the input", () => {
    const input = [1, 2, 3];
    expect(evaluate("filterBy(items, '>', 10)", { items: input })).toEqual([]);
    expect(evaluate("filterBy(items, '>', 1)", { items: input })).toEqual([2, 3]);
    expect(input).toEqual([1, 2, 3]);
  });
});

describe("Crown list functions - projections and aggregates", () => {
  it("projects fields with mapBy and pluck", () => {
    expect(evaluate("mapBy(rows, 'name')", { rows })).toEqual(["Alice", "bob", "Carol", "dave"]);
    expect(evaluate("pluck(rows, 'meta.code')", { rows })).toEqual(["A1", "B2", "A2", undefined]);
    expect(evaluate("mapBy([1, 2], 'x')")).toEqual([1, 2]);
  });

  it("applies predicates in sumWhere / avgWhere / minWhere / maxWhere / countWhere", () => {
    expect(evaluate("sumWhere(rows, 'amount', '>', 10)", { rows })).toBe(45);
    expect(evaluate("sumWhere(rows, 'amount', '>=', 20)", { rows })).toBe(45);
    expect(evaluate("avgWhere(rows, 'amount', '>=', 20)", { rows })).toBe(22.5);
    expect(evaluate("minWhere(rows, 'amount', '>=', 20)", { rows })).toBe(20);
    expect(evaluate("maxWhere(rows, 'amount', '>=', 20)", { rows })).toBe(25);
    expect(evaluate("countWhere(rows, 'status', 'open')", { rows })).toBe(2);
    expect(evaluate("countWhere(rows, 'status', 'empty')", { rows })).toBe(1);
    expect(evaluate("countWhere(rows, 'amount', '>', 10)", { rows })).toBe(2);
  });

  it("supports scalar aggregates and returns 0 when nothing matches", () => {
    expect(evaluate("sumWhere([1, 2, 3, 4], '>', 2)")).toBe(7);
    expect(evaluate("avgWhere([1, 2, 3, 4], '>', 2)")).toBe(3.5);
    expect(evaluate("minWhere([1, 2, 3, 4], '>', 2)")).toBe(3);
    expect(evaluate("maxWhere([1, 2, 3, 4], '>', 2)")).toBe(4);
    expect(evaluate("countWhere([1, 2, 3, 4], '>', 2)")).toBe(2);
    expect(evaluate("sumWhere(rows, 'amount', '>', 100)", { rows })).toBe(0);
    expect(evaluate("avgWhere(rows, 'amount', '>', 100)", { rows })).toBe(0);
    expect(evaluate("minWhere(rows, 'amount', '>', 100)", { rows })).toBe(0);
    expect(evaluate("maxWhere(rows, 'amount', '>', 100)", { rows })).toBe(0);
    expect(evaluate("countWhere(rows, 'amount', '>', 100)", { rows })).toBe(0);
    expect(evaluate("avgWhere(rows, 'status', 'notEmpty')", { rows })).toBe(0);
  });
});

describe("Crown list functions - sorting, deduplication and grouping", () => {
  it("sorts rows numerically, by date and case-insensitively by text with stable ties", () => {
    expect(ids(evaluate("sortBy(rows, 'amount')", { rows }))).toEqual([3, 1, 4, 2]);
    expect(ids(evaluate("sortBy(rows, 'amount', 'desc')", { rows }))).toEqual([2, 4, 1, 3]);
    expect(ids(evaluate("sort(rows, 'amount', 'descending')", { rows }))).toEqual([2, 4, 1, 3]);
    expect(ids(evaluate("sortBy(rows, 'due')", { rows }))).toEqual([2, 4, 1, 3]);
    expect(evaluate("sortBy(['banana', 'Apple', 'cherry'])")).toEqual(["Apple", "banana", "cherry"]);
    expect(evaluate("sortBy(['10', '2', '1'])")).toEqual(["1", "2", "10"]);
    expect(
      evaluate("sortBy(items, 'k')", {
        items: [
          { k: 1, n: "a" },
          { k: 1, n: "b" },
          { k: 0, n: "c" },
        ],
      }),
    ).toEqual([
      { k: 0, n: "c" },
      { k: 1, n: "a" },
      { k: 1, n: "b" },
    ]);
    expect(
      evaluate("sortBy(items, 'k', 'desc')", {
        items: [
          { k: 1, n: "a" },
          { k: 1, n: "b" },
          { k: 0, n: "c" },
        ],
      }),
    ).toEqual([
      { k: 1, n: "a" },
      { k: 1, n: "b" },
      { k: 0, n: "c" },
    ]);
  });

  it("sorts scalar lists and accepts direction as the second argument", () => {
    expect(evaluate("sortBy([3, 1, 2])")).toEqual([1, 2, 3]);
    expect(evaluate("sortBy([3, 1, 2], 'desc')")).toEqual([3, 2, 1]);
    expect(evaluate("sortBy([3, 1, 2], null, 'ascending')")).toEqual([1, 2, 3]);
    expect(evaluate("sort([3, 1, 2], 'DESC')")).toEqual([3, 2, 1]);
    const input = [3, 1, 2];
    expect(evaluate("sortBy(items, 'desc')", { items: input })).toEqual([3, 2, 1]);
    expect(input).toEqual([3, 1, 2]);
  });

  it("deduplicates rows by field and scalar lists by text key", () => {
    expect(ids(evaluate("distinctBy(rows, 'status')", { rows }))).toEqual([1, 2, 4]);
    expect(
      evaluate("distinctBy(items, 'meta.code')", {
        items: [
          { id: 1, meta: { code: "x" } },
          { id: 2, meta: { code: "x" } },
          { id: 3, meta: { code: "y" } },
        ],
      }),
    ).toEqual([
      { id: 1, meta: { code: "x" } },
      { id: 3, meta: { code: "y" } },
    ]);
    expect(evaluate("unique([1, 2, 2, '2', 3])")).toEqual([1, 2, 3]);
    expect(evaluate("distinct(['a', 'b', 'a'])")).toEqual(["a", "b"]);
    expect(evaluate("unique([2, '2', 1])")).toEqual([2, 1]);
  });

  it("groups rows by text key in insertion order", () => {
    const grouped = evaluate("groupBy(rows, 'status')", { rows }) as Record<string, unknown[]>;
    expect(Object.keys(grouped)).toEqual(["open", "closed", ""]);
    expect(ids(grouped.open)).toEqual([1, 3]);
    expect(ids(grouped.closed)).toEqual([2]);
    expect(ids(grouped[""])).toEqual([4]);
    expect(evaluate("groupBy(items, 'k')", { items: [{ k: 1 }, { k: "1" }, { k: 2 }] })).toEqual({
      "1": [{ k: 1 }, { k: "1" }],
      "2": [{ k: 2 }],
    });
  });
});

describe("Crown list functions - firstWhere, someBy, everyBy, noneBy", () => {
  it("finds elements and evaluates predicates", () => {
    expect(evaluate("firstWhere(rows, 'status', 'open')", { rows })).toEqual(rows[0]);
    expect(evaluate("firstWhere(rows, 'meta.code', 'B2')", { rows })).toEqual(rows[1]);
    expect(evaluate("firstWhere(rows, 'status', 'empty')", { rows })).toEqual(rows[3]);
    expect(evaluate("firstWhere(rows, 'amount', '>', 100)", { rows })).toBeNull();
    expect(evaluate("firstWhere([1, 5, 10], '>', 5)")).toBe(10);
    expect(evaluate("firstWhere([1, 2], '>', 5)")).toBeNull();
  });

  it("evaluates boolean quantifiers, including empty-list rules", () => {
    expect(evaluate("someBy(rows, 'status', 'open')", { rows })).toBe(true);
    expect(evaluate("someBy(rows, 'amount', '>', 100)", { rows })).toBe(false);
    expect(evaluate("everyBy(rows, 'id', '>', 0)", { rows })).toBe(true);
    expect(evaluate("everyBy(rows, 'status', 'notEmpty')", { rows })).toBe(false);
    expect(evaluate("noneBy(rows, 'amount', '<', 0)", { rows })).toBe(true);
    expect(evaluate("noneBy(rows, 'status', 'open')", { rows })).toBe(false);
    expect(evaluate("someBy([], '>', 0)")).toBe(false);
    expect(evaluate("everyBy([], '>', 0)")).toBe(true);
    expect(evaluate("noneBy([], '>', 0)")).toBe(true);
  });
});

describe("Crown list functions - list utilities", () => {
  it("slices with normalised negative and out-of-range indices", () => {
    expect(evaluate("slice([1, 2, 3, 4], 1)")).toEqual([2, 3, 4]);
    expect(evaluate("slice([1, 2, 3, 4], 1, 2)")).toEqual([2, 3]);
    expect(evaluate("slice([1, 2, 3, 4], -2)")).toEqual([3, 4]);
    expect(evaluate("slice([1, 2, 3, 4], -10, 2)")).toEqual([1, 2]);
    expect(evaluate("slice([1, 2, 3, 4], 10)")).toEqual([]);
    expect(evaluate("slice([1, 2, 3, 4], 1, 0)")).toEqual([]);
    expect(evaluate("slice([1, 2, 3, 4], -1, 5)")).toEqual([4]);
    const input = [1, 2, 3];
    expect(evaluate("slice(items, 1)", { items: input })).toEqual([2, 3]);
    expect(input).toEqual([1, 2, 3]);
  });

  it("provides first, last, reverse, flatten, compact and removeEmpty", () => {
    expect(evaluate("first([1, 2])")).toBe(1);
    expect(evaluate("last([1, 2])")).toBe(2);
    expect(evaluate("first([])")).toBeNull();
    expect(evaluate("last([])")).toBeNull();
    expect(evaluate("reverse([1, 2, 3])")).toEqual([3, 2, 1]);
    expect(evaluate("flatten([1, [2, [3, 4]], 5])")).toEqual([1, 2, 3, 4, 5]);
    expect(evaluate("flatten([])")).toEqual([]);
    expect(evaluate("compact([0, 1, '', null, false, 'x'])")).toEqual([0, 1, false, "x"]);
    expect(evaluate("removeEmpty([0, 1, '', null, false, 'x'])")).toEqual([0, 1, false, "x"]);
    const input = [1, 2, 3];
    expect(evaluate("reverse(items)", { items: input })).toEqual([3, 2, 1]);
    expect(input).toEqual([1, 2, 3]);
  });

  it("extends join with optional blank dropping and keeps old behaviour", () => {
    expect(evaluate("join(['a', 'b', 'c'])")).toBe("a, b, c");
    expect(evaluate("join([1, 2], '-')")).toBe("1-2");
    expect(evaluate("join([1, null, 2])")).toBe("1, , 2");
    expect(evaluate("join(['a', '', 'b'], '-')")).toBe("a--b");
    expect(evaluate("join(['a', '', 'b'], '-', true)")).toBe("a-b");
    expect(evaluate("join(['a', null, 'b'], '-', true)")).toBe("a-b");
    expect(evaluate("join([[1, 2], 3], '|')")).toBe("1, 2|3");
  });

  it("appends, prepends and merges without mutating inputs", () => {
    expect(evaluate("append([1, 2], 3, 4)")).toEqual([1, 2, 3, 4]);
    expect(evaluate("append([], 1)")).toEqual([1]);
    expect(evaluate("prepend([2, 3], 0, 1)")).toEqual([0, 1, 2, 3]);
    expect(evaluate("merge([1, 2], [3], 4)")).toEqual([1, 2, 3, 4]);
    expect(evaluate("merge('a', ['b', 'c'])")).toEqual(["a", "b", "c"]);
    const input = [1, 2];
    expect(evaluate("append(items, 3)", { items: input })).toEqual([1, 2, 3]);
    expect(evaluate("prepend(items, 0)", { items: input })).toEqual([0, 1, 2]);
    expect(input).toEqual([1, 2]);
  });

  it("builds ranges with guards for zero steps and size limits", () => {
    expect(evaluate("range(4)")).toEqual([0, 1, 2, 3]);
    expect(evaluate("range(2, 5)")).toEqual([2, 3, 4]);
    expect(evaluate("range(5, 0, -1)")).toEqual([5, 4, 3, 2, 1]);
    expect(evaluate("range(1, 6, 2)")).toEqual([1, 3, 5]);
    expect(evaluate("range(0, 5, 0)")).toEqual([]);
    expect(evaluate("range(5, 0, 1)")).toEqual([]);
    expect(evaluate("range(0, 5, -1)")).toEqual([]);
    expect(evaluate("range(0, 100000)")).toHaveLength(10000);
    expect(evaluate("range(0, 3, 0.5)")).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
  });

  it("finds value indices using typed equality", () => {
    expect(evaluate("indexOfValue([1, 2, 3, 2], 2)")).toBe(1);
    expect(evaluate("lastIndexOfValue([1, 2, 3, 2], 2)")).toBe(3);
    expect(evaluate("indexOfValue(['1', 2], 1)")).toBe(-1);
    expect(evaluate("lastIndexOfValue([1, 2], 9)")).toBe(-1);
    expect(evaluate("indexOfValue([], 1)")).toBe(-1);
  });

  it("registers every new list function as a Crown builtin", () => {
    for (const name of [
      "filterBy",
      "where",
      "mapBy",
      "pluck",
      "sumWhere",
      "countWhere",
      "avgWhere",
      "minWhere",
      "maxWhere",
      "sortBy",
      "sort",
      "distinctBy",
      "unique",
      "distinct",
      "firstWhere",
      "someBy",
      "everyBy",
      "noneBy",
      "groupBy",
      "slice",
      "first",
      "last",
      "reverse",
      "flatten",
      "compact",
      "removeEmpty",
      "append",
      "prepend",
      "merge",
      "range",
      "indexOfValue",
      "lastIndexOfValue",
    ]) {
      expect(isCrownBuiltinFunction(name), name).toBe(true);
    }
  });
});
