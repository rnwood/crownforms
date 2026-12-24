/**
 * Localisation, translation packs, RTL metadata and IANA time zone helpers.
 *
 * Translations live in the `crownforms/form` definition itself so imported,
 * exported and host-published forms stay self-describing. The English/GDS
 * defaults remain unchanged when no translation is selected.
 */
import type { FormChoice, FormDefinition, FormField, FormSection, FormStage } from "./model/types";

export interface FormFieldTranslation {
  label?: string;
  hint?: string;
  placeholder?: string;
  requiredMessage?: string;
  content?: string;
  description?: string;
  otherLabel?: string;
  selectLabel?: string;
  /** Option labels keyed by option value. */
  options?: Record<string, string>;
  /** Repeater/matrix child labels keyed by child key or row value. */
  children?: Record<string, { label?: string; hint?: string; placeholder?: string }>;
}

export interface FormSectionTranslation {
  title?: string;
  description?: string;
}

export interface FormStageTranslation {
  title?: string;
  description?: string;
}

export interface FormLocaleTranslation {
  title?: string;
  description?: string;
  /** Explicit text direction for this locale; defaults to localeDirection(locale). */
  direction?: "ltr" | "rtl";
  fields?: Record<string, FormFieldTranslation>;
  sections?: Record<string, FormSectionTranslation>;
  stages?: Record<string, FormStageTranslation>;
  /** Message overrides keyed by validation message key (for example "validation.email"). */
  messages?: Record<string, string>;
  submission?: {
    message?: string;
  };
}

export interface FormTranslations {
  defaultLocale?: string;
  locales: Record<string, FormLocaleTranslation>;
}

export interface FormI18nOptions {
  /** Default UI/validation locale (BCP 47 tag such as "en", "cy", "ar"). */
  locale?: string;
  /** IANA time zone used for date/time display and zone-aware formula helpers (default UTC). */
  timeZone?: string;
  /** Optional display hints such as "dd/MM/yyyy" or "HH:mm". */
  dateFormat?: string;
  timeFormat?: string;
}

const RTL_LANGUAGES = new Set([
  "ar",
  "arc",
  "ckb",
  "dv",
  "fa",
  "ha",
  "he",
  "iw",
  "khw",
  "ks",
  "ku",
  "ps",
  "sd",
  "ug",
  "ur",
  "yi",
]);

/** Return the BCP 47 language subtag (lower-cased) for a locale tag. */
export function baseLanguage(locale: string | undefined): string {
  return String(locale ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
}

export function localeDirection(locale: string | undefined): "ltr" | "rtl" {
  return RTL_LANGUAGES.has(baseLanguage(locale)) ? "rtl" : "ltr";
}

export function isValidTimeZone(timeZone: string | undefined): boolean {
  if (!timeZone || typeof timeZone !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

/** Resolve the best supported locale from an Accept-Language header. */
export function resolveLocale(
  acceptLanguage: string | null | undefined,
  supported: string[],
  fallback = "en",
): string {
  if (!acceptLanguage) return fallback;
  const supportedByBase = new Map<string, string>();
  for (const locale of supported) {
    supportedByBase.set(locale.toLowerCase(), locale);
    const base = baseLanguage(locale);
    if (base && !supportedByBase.has(base)) supportedByBase.set(base, locale);
  }
  const ranked = acceptLanguage
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const qualityParam = params.find((param) => param.trim().startsWith("q="));
      const quality = qualityParam ? Number(qualityParam.trim().slice(2)) : 1;
      return { tag: (tag ?? "").trim().toLowerCase(), quality: Number.isFinite(quality) ? quality : 0 };
    })
    .filter((entry) => entry.tag && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality);
  for (const entry of ranked) {
    if (entry.tag === "*") continue;
    const exact = supportedByBase.get(entry.tag);
    if (exact) return exact;
    const base = supportedByBase.get(baseLanguage(entry.tag));
    if (base) return base;
  }
  return fallback;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function findTranslation(translations: FormTranslations, locale: string): FormLocaleTranslation | undefined {
  const wanted = locale.trim().toLowerCase();
  if (!wanted) return undefined;
  for (const [key, value] of Object.entries(translations.locales)) {
    if (key.toLowerCase() === wanted) return value;
  }
  const base = baseLanguage(wanted);
  if (!base) return undefined;
  for (const [key, value] of Object.entries(translations.locales)) {
    if (baseLanguage(key) === base) return value;
  }
  return undefined;
}

function translateFieldOptions(options: FormChoice[] | undefined, labels: Record<string, string> | undefined): void {
  if (!options || !labels) return;
  for (const option of options) {
    const translated = labels[option.value];
    if (typeof translated === "string" && translated !== "") option.label = translated;
  }
}

function translateField(
  field: FormField,
  fieldTranslations: Record<string, FormFieldTranslation> | undefined,
): void {
  if (!fieldTranslations) return;
  const translation = fieldTranslations[field.key];
  if (translation) {
    if (typeof translation.label === "string") field.label = translation.label;
    if (typeof translation.hint === "string") field.hint = translation.hint;
    if (typeof translation.placeholder === "string") field.placeholder = translation.placeholder;
    if (typeof translation.requiredMessage === "string") field.requiredMessage = translation.requiredMessage;
    if (typeof translation.content === "string") field.content = translation.content;
    if (typeof translation.description === "string") field.description = translation.description;
    if (typeof translation.otherLabel === "string") field.otherLabel = translation.otherLabel;
    if (typeof translation.selectLabel === "string") field.selectLabel = translation.selectLabel;
    translateFieldOptions(field.options, translation.options);
    if (field.matrix && translation.options) {
      translateFieldOptions(field.matrix.columns, translation.options);
      translateFieldOptions(field.matrix.rows, translation.options);
    }
    if (field.rating && translation.options) {
      // Rating labels are positional; key by index as string.
      field.rating = {
        ...field.rating,
        ...(field.rating.labels
          ? { labels: field.rating.labels.map((label, index) => translation.options?.[String(index)] ?? label) }
          : {}),
      };
    }
  }
  if (field.children) {
    for (const child of field.children) translateField(child, fieldTranslations);
    if (translation?.children) {
      for (const child of field.children) {
        const nested = translation.children[child.key];
        if (!nested) continue;
        if (typeof nested.label === "string") child.label = nested.label;
        if (typeof nested.hint === "string") child.hint = nested.hint;
        if (typeof nested.placeholder === "string") child.placeholder = nested.placeholder;
      }
    }
  }
}

export interface ApplyLocaleOptions {
  /** Fallback locale when the requested one has no translation. */
  fallbackLocale?: string;
}

/**
 * Return a translated clone of a form definition for `locale`. Field keys,
 * expressions and validation behaviour are never changed. When the locale has
 * no matching pack, the form is returned as a clone with the locale metadata
 * still recorded so RTL/timezone display hints apply.
 */
export function applyFormLocale(
  definition: FormDefinition,
  locale: string,
  options: ApplyLocaleOptions = {},
): FormDefinition {
  const next = cloneJson(definition);
  const translations = next.translations;
  const pack = translations
    ? findTranslation(translations, locale) ?? (options.fallbackLocale ? findTranslation(translations, options.fallbackLocale) : undefined)
    : undefined;
  if (pack) {
    if (typeof pack.title === "string") next.title = pack.title;
    if (typeof pack.description === "string") next.description = pack.description;
    for (const section of next.sections) {
      const sectionTranslation = pack.sections?.[section.id];
      if (sectionTranslation) {
        if (typeof sectionTranslation.title === "string") section.title = sectionTranslation.title;
        if (typeof sectionTranslation.description === "string") section.description = sectionTranslation.description;
      }
      for (const field of section.fields) translateField(field, pack.fields);
    }
    if (next.flow?.stages) {
      for (const stage of next.flow.stages) {
        const stageTranslation = pack.stages?.[stage.id];
        if (stageTranslation) {
          if (typeof stageTranslation.title === "string") stage.title = stageTranslation.title;
        }
      }
    }
    if (next.submission && pack.submission?.message !== undefined) {
      next.submission = { ...next.submission, message: pack.submission.message };
    }
    if (pack.messages) {
      next.metadata = {
        ...(next.metadata ?? {}),
        messages: { ...(pack.messages as Record<string, unknown>) },
      };
    }
  }
  next.i18n = {
    ...(next.i18n ?? {}),
    locale,
    ...(next.i18n?.timeZone
      ? { timeZone: next.i18n.timeZone }
      : next.metadata?.timeZone && typeof next.metadata.timeZone === "string"
        ? { timeZone: next.metadata.timeZone }
        : {}),
  };
  return next;
}

/** Available locales for a form, always including the default. */
export function availableLocales(definition: FormDefinition): string[] {
  const locales = new Set<string>();
  const translations = definition.translations;
  if (translations) {
    if (translations.defaultLocale) locales.add(translations.defaultLocale);
    for (const locale of Object.keys(translations.locales)) locales.add(locale);
  }
  if (definition.i18n?.locale) locales.add(definition.i18n.locale);
  if (locales.size === 0) locales.add("en");
  return [...locales];
}

export interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: string;
  monthName: string;
  weekdayName: string;
  timeZoneName: string;
}

/** Break a date into wall-clock parts in an IANA time zone (default UTC). */
export function getZonedDateParts(
  value: Date | string | number,
  timeZone = "UTC",
  locale = "en-GB",
): ZonedDateParts | null {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  const formatter = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  });
  const parts = formatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? "";
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  const hourRaw = Number(get("hour"));
  const hour = Number.isFinite(hourRaw) ? (hourRaw === 24 ? 0 : hourRaw) : 0;
  const minute = Number(get("minute")) || 0;
  const second = Number(get("second")) || 0;
  // Obtain month/weekday names in a separate formatter (numeric part above uses 2-digit month).
  const names = new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: "long", month: "long" }).formatToParts(date);
  const weekdayName = names.find((part) => part.type === "weekday")?.value ?? "";
  const monthName = names.find((part) => part.type === "month")?.value ?? "";
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday: weekdayName,
    monthName,
    weekdayName,
    timeZoneName: get("timeZoneName"),
  };
}

function pad(value: number, length = 2): string {
  return String(Math.abs(value)).padStart(length, "0");
}

/** Format a date using a simple token pattern in an IANA time zone. */
export function formatDateInTimeZone(
  value: Date | string | number,
  timeZone = "UTC",
  pattern = "yyyy-MM-dd",
  locale = "en-GB",
): string {
  const parts = getZonedDateParts(value, timeZone, locale);
  if (!parts) return "";
  const hour12 = parts.hour % 12 === 0 ? 12 : parts.hour % 12;
  const replacements: Record<string, string> = {
    yyyy: pad(parts.year, 4),
    yy: pad(parts.year % 100),
    MMMM: parts.monthName,
    MMM: parts.monthName.slice(0, 3),
    MM: pad(parts.month),
    M: String(parts.month),
    dd: pad(parts.day),
    d: String(parts.day),
    EEEE: parts.weekdayName,
    EEE: parts.weekdayName.slice(0, 3),
    HH: pad(parts.hour),
    H: String(parts.hour),
    hh: pad(hour12),
    h: String(hour12),
    mm: pad(parts.minute),
    m: String(parts.minute),
    ss: pad(parts.second),
    s: String(parts.second),
    a: parts.hour < 12 ? "am" : "pm",
    zzz: parts.timeZoneName,
  };
  // Longest tokens first so "yyyy" isn't consumed by "yy".
  return pattern.replace(/yyyy|yy|MMMM|MMM|MM|M|dd|d|EEEE|EEE|HH|H|hh|h|mm|m|ss|s|a|zzz/g, (token) => replacements[token] ?? token);
}

/**
 * Convert a wall-clock date/time in a time zone to the UTC instant. Returns
 * null for invalid input or unknown zones. Handles DST transitions by using
 * the two-pass offset correction.
 */
export function zonedDateTimeToUtc(
  parts: { year: number; month: number; day: number; hour?: number; minute?: number; second?: number },
  timeZone = "UTC",
): Date | null {
  if (!isValidTimeZone(timeZone)) return null;
  const desiredUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
  );
  if (!Number.isFinite(desiredUtc)) return null;
  let guess = desiredUtc;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const zoned = getZonedDateParts(new Date(guess), timeZone, "en-GB");
    if (!zoned) return null;
    const asUtc = Date.UTC(
      zoned.year,
      zoned.month - 1,
      zoned.day,
      zoned.hour,
      zoned.minute,
      zoned.second,
    );
    const diff = desiredUtc - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  // Reject wall-clock times that do not exist in the zone (spring-forward DST gaps).
  const candidate = getZonedDateParts(new Date(guess), timeZone, "en-GB");
  if (!candidate) return null;
  if (
    candidate.year !== parts.year ||
    candidate.month !== parts.month ||
    candidate.day !== parts.day ||
    candidate.hour !== (parts.hour ?? 0) ||
    candidate.minute !== (parts.minute ?? 0) ||
    candidate.second !== (parts.second ?? 0)
  ) {
    return null;
  }
  return new Date(guess);
}

/** Compute the UTC offset (in minutes, positive east of UTC) for an instant in a zone. */
export function timeZoneOffsetMinutes(value: Date | string | number, timeZone = "UTC"): number {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime()) || !isValidTimeZone(timeZone)) return 0;
  const zoned = getZonedDateParts(date, timeZone, "en-GB");
  if (!zoned) return 0;
  const asUtc = Date.UTC(zoned.year, zoned.month - 1, zoned.day, zoned.hour, zoned.minute, zoned.second);
  return Math.round((asUtc - date.getTime()) / 60_000);
}

/** Look up a translated validation message in a form/metadata message map. */
export function translateMessage(
  messages: Record<string, unknown> | undefined,
  key: string,
  fallback: string,
  params?: Record<string, string | number>,
): string {
  const raw = messages?.[key];
  let result = typeof raw === "string" && raw.trim() !== "" ? raw : fallback;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      result = result.replaceAll(`{${name}}`, String(value)).replaceAll(`{{${name}}}`, String(value));
    }
  }
  return result;
}

export type { FormSection, FormStage };
