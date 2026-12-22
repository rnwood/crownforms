import { fieldDomId, type FormValidationError } from "@crownforms/core";

/**
 * Accessibility helpers shared by the common-format, authoritative and
 * Service Designer renderers.
 */

export interface AutocompleteSource {
  key?: string;
  label?: string;
  name?: string;
  type?: string;
  password?: boolean;
  explicit?: unknown;
}

function normaliseWords(value: string | undefined): string {
  if (!value) return "";
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .toLowerCase();
}

function validAutocompleteToken(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  // Autocomplete is either a single token or a space-separated list of tokens.
  if (!/^[A-Za-z]+(?:-[A-Za-z]+)*(?:\s+[A-Za-z]+(?:-[A-Za-z]+)*)*$/.test(trimmed)) return undefined;
  return trimmed.toLowerCase() === "off" || trimmed.toLowerCase() === "on" ? trimmed.toLowerCase() : trimmed;
}

/** Read an explicit autocomplete override from props/extensions at any supported nesting level. */
export function explicitAutocomplete(field: unknown, depth = 0): string | undefined {
  if (!field || typeof field !== "object" || depth > 4) return undefined;
  const record = field as Record<string, unknown>;
  for (const key of ["autocomplete", "autoComplete", "autocompleteAttribute", "autocomplete_attr"]) {
    const value = record[key];
    if (typeof value === "string") {
      const token = validAutocompleteToken(value);
      if (token) return token;
    }
  }
  for (const nestedKey of ["props", "extensions", "goss", "achieve", "autocompleteProps"]) {
    const nested = record[nestedKey];
    if (nested && typeof nested === "object") {
      const found = explicitAutocomplete(nested, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

function inferAutocompleteToken(source: AutocompleteSource): string | undefined {
  const keyText = normaliseWords(source.key);
  const nameText = normaliseWords(source.name);
  const labelText = normaliseWords(source.label);
  const text = [keyText, nameText, labelText].filter(Boolean).join(" ");
  if (!text) return undefined;

  const passwordish = /pass(word|wd|code)|pwd/.test(text);
  const isPassword = Boolean(source.password) || source.type === "password" || passwordish;

  if (/\b(one time|onetime|otp|verification code|security code|2fa|mfa|authenticator code)\b/.test(text)) {
    return "one-time-code";
  }
  if (isPassword) {
    if (/\b(current|old|existing|previous)\b/.test(text)) return "current-password";
    return "new-password";
  }
  if (/\b(user ?name|user ?id|login name|login id)\b/.test(text) || /\b(username|userid|loginname)\b/.test(keyText)) {
    return "username";
  }
  if (/\b(e ?mail|email address|emailaddress)\b/.test(text) || /email/.test(keyText)) {
    return "email";
  }
  if (/\b(phone|telephone|tel|mobile|cellphone|contact number)\b/.test(text) || /\b(phone|tel|mobile)\b/.test(keyText)) {
    return "tel";
  }
  if (/\b(date of birth|birth ?date|birthday|dob)\b/.test(text) || /\b(dob|birthdate|dateofbirth)\b/.test(keyText)) {
    return "bday";
  }
  if (/\b(post ?code|postal ?code|zip ?code|zipcode|zip)\b/.test(text) || /postcode/.test(keyText)) {
    return "postal-code";
  }
  if (
    /\b(address|addr)\s*(line)?\s*2\b/.test(text) ||
    /\b(second|2nd)\s+(address\s+)?line\b/.test(text) ||
    /\baddressline2\b/.test(keyText)
  ) {
    return "address-line2";
  }
  if (
    /\b(address|addr)\s*(line)?\s*1\b/.test(text) ||
    /\b(first|1st)\s+(address\s+)?line\b/.test(text) ||
    /\baddressline1\b/.test(keyText)
  ) {
    return "address-line1";
  }
  if (/\b(street address|full address|postal address|address)\b/.test(text)) {
    return "street-address";
  }
  if (/\bstreet\b/.test(labelText) || /\bstreet(line)?\b/.test(keyText)) {
    return "address-line1";
  }
  if (/\b(town|city|town or city)\b/.test(text) || /\b(town|city)\b/.test(keyText)) {
    return "address-level2";
  }
  if (/\b(county|state|province|region)\b/.test(text) || /\b(county|state|province|region)\b/.test(keyText)) {
    return "address-level1";
  }
  if (/\bcountry\b/.test(text) || /\bcountry\b/.test(keyText)) {
    return "country";
  }
  if (/\b(organi[sz]ation|company|employer|business name|organi[sz]ation name)\b/.test(text)) {
    return "organization";
  }
  if (/\b(first name|forename|given name|firstname)\b/.test(text) || /\b(firstname|givenname|forename)\b/.test(keyText)) {
    return "given-name";
  }
  if (/\b(last name|surname|family name|lastname)\b/.test(text) || /\b(lastname|familyname|surname)\b/.test(keyText)) {
    return "family-name";
  }
  if (/\b(full name|your name|name)\b/.test(text) || /\b(fullname|yourname|name)\b/.test(keyText)) {
    return "name";
  }
  if (/\b(website|web address|web address url|homepage|url)\b/.test(text) || /\b(website|url|homepage)\b/.test(keyText)) {
    return "url";
  }
  return undefined;
}

/**
 * Resolve the autocomplete attribute for a field.
 * Explicit overrides win (except "off"/"on" on identity/contact/address fields,
 * and password fields, which must use a password token rather than "off").
 */
export function resolveAutocomplete(source: AutocompleteSource): string | undefined {
  const inferred = inferAutocompleteToken(source);
  const explicitRaw = typeof source.explicit === "string" ? validAutocompleteToken(source.explicit) : undefined;
  const isPassword = Boolean(source.password) || source.type === "password" || /pass(word|wd|code)|pwd/.test(
    `${normaliseWords(source.key)} ${normaliseWords(source.name)} ${normaliseWords(source.label)}`,
  );
  if (isPassword) {
    // Password fields must never fall back to autocomplete="off" or "on".
    if (explicitRaw && explicitRaw !== "off" && explicitRaw !== "on") return explicitRaw;
    return inferred === "current-password" ? "current-password" : "new-password";
  }
  if (explicitRaw) {
    if ((explicitRaw === "off" || explicitRaw === "on") && inferred) return inferred;
    return explicitRaw;
  }
  return inferred;
}

/** Resolve a field-like object's autocomplete, reading explicit overrides defensively. */
export function fieldAutocomplete(
  field: unknown,
  source: Omit<AutocompleteSource, "explicit">,
): string | undefined {
  return resolveAutocomplete({ ...source, explicit: explicitAutocomplete(field) });
}

/**
 * Error summary links must target the rendered control. Repeater child controls
 * are scoped by their instance path (for example `items[0]` -> `-items-0`), so
 * prefer the instance-aware id when an error carries a path.
 */
export function errorTargetHref(error: Pick<FormValidationError, "fieldKey" | "path" | "targetId">): string {
  if (error.path) {
    const suffix = error.path.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (suffix) return `${fieldDomId(error.fieldKey)}-${suffix}`;
  }
  return error.targetId;
}
