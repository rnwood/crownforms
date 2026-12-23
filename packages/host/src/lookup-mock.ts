import { fakerEN_GB as faker } from "@faker-js/faker";
import type { MockLookupDraft, MockPropertyType } from "./lookup-usage";

function seedNumber(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function titleCase(value: string): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function codePrefix(propertyName: string): string {
  const letters = propertyName.replace(/[^a-z0-9]/gi, "").toUpperCase();
  if (!letters) return "MOCK";
  if (letters === "VALUE") return "OPT";
  return letters.slice(0, 3);
}

function generateMockValue(
  propertyName: string,
  type: MockPropertyType,
  rowIndex: number,
  seed: string,
): unknown {
  faker.seed(seedNumber(`${seed}:${rowIndex}:${propertyName}:${type}`));
  switch (type) {
    case "name":
      return faker.person.fullName();
    case "organisation":
      return faker.company.name();
    case "code":
      return `${codePrefix(propertyName)}-${String(rowIndex + 1).padStart(3, "0")}`;
    case "email":
      return faker.internet.email().toLowerCase();
    case "phone":
      return faker.phone.number();
    case "address":
      return faker.location.streetAddress();
    case "town":
      return faker.location.city();
    case "postcode":
      return faker.location.zipCode();
    case "date":
      return faker.date.between({ from: "2026-01-01T00:00:00.000Z", to: "2027-12-31T00:00:00.000Z" }).toISOString().slice(0, 10);
    case "number":
      return faker.number.int({ min: 10, max: 999 });
    case "boolean":
      return faker.datatype.boolean();
    case "url":
      return faker.internet.url();
    case "sentence":
      return `${titleCase(faker.lorem.sentence())}`;
    case "text":
    default:
      return titleCase(faker.word.words(2));
  }
}

/**
 * Generate deterministic mock rows from property names/types using Faker.
 * The seed keeps previews stable while properties, types, or row count change.
 */
export function generateMockRows(
  properties: Array<{ name: string; type: MockPropertyType }>,
  count = 5,
  seed = "crownforms-mock",
): Array<Record<string, unknown>> {
  const cleaned = properties
    .map((property) => ({ name: property.name.trim(), type: property.type }))
    .filter((property) => property.name);
  if (cleaned.length === 0) return [];
  const rowCount = Math.max(1, Math.min(50, Math.floor(count) || 5));
  const rows: Array<Record<string, unknown>> = [];
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const row: Record<string, unknown> = {};
    for (const property of cleaned) {
      row[property.name] = generateMockValue(property.name, property.type, rowIndex, seed);
    }
    rows.push(row);
  }
  return rows;
}

export function validateMockLookupDraft(draft: MockLookupDraft): string | undefined {
  if (!draft.name.trim()) return "Enter a name for the generated data source.";
  if (!draft.id.trim()) return "Enter a data source ID for the generated data source.";
  const propertyNames = draft.properties.map((property) => property.name.trim()).filter(Boolean);
  if (propertyNames.length === 0) return `Add at least one mock property for ${draft.source}.`;
  if (new Set(propertyNames.map((name) => name.toLowerCase())).size !== propertyNames.length) {
    return `Mock property names must be unique for ${draft.source}.`;
  }
  if (!propertyNames.some((name) => name.toLowerCase() === "label") && !propertyNames.some((name) => name.toLowerCase() === "value")) {
    return `Include a "label" or "value" property for ${draft.source}.`;
  }
  return undefined;
}

export interface MockStaticSourceInput {
  id: string;
  name: string;
  description: string;
  type: "static";
  enabled: true;
  aliases: string[];
  config: { rows: Array<Record<string, unknown>> };
}

export function buildMockStaticSource(draft: MockLookupDraft): MockStaticSourceInput {
  const error = validateMockLookupDraft(draft);
  if (error) throw new Error(error);
  const properties = draft.properties
    .map((property) => ({ name: property.name.trim(), type: property.type }))
    .filter((property) => property.name);
  return {
    id: draft.id.trim(),
    name: draft.name.trim(),
    description: draft.description.trim(),
    type: "static",
    enabled: true,
    aliases: [...new Set(draft.aliases.map((alias) => alias.trim()).filter(Boolean))],
    config: {
      rows: generateMockRows(properties, draft.rowCount, draft.source || draft.id),
    },
  };
}
