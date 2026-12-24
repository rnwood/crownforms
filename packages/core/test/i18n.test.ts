import { describe, expect, it } from "vitest";
import {
  FormEngine,
  applyFormLocale,
  availableLocales,
  evaluateCrownFormula,
  formatDateInTimeZone,
  getZonedDateParts,
  isValidTimeZone,
  localeDirection,
  resolveLocale,
  timeZoneOffsetMinutes,
  toPublicFormDefinition,
  translateMessage,
  zonedDateTimeToUtc,
  type FormDefinition,
} from "../src";

function bilingualForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "bilingual",
    name: "bilingual",
    title: "Apply for a bin",
    description: "Request a new bin",
    i18n: { locale: "en", timeZone: "Europe/London", dateFormat: "dd/MM/yyyy", timeFormat: "HH:mm" },
    translations: {
      defaultLocale: "en",
      locales: {
        cy: {
          title: "Gwneud cais am fin",
          description: "Gofynnwch am fin newydd",
          sections: { details: { title: "Eich manylion" } },
          fields: {
            name: { label: "Eich enw", hint: "Enw llawn", placeholder: "Enw", requiredMessage: "Nodwch eich enw" },
            colour: {
              label: "Lliw'r bin",
              options: { green: "Gwyrdd", blue: "Glas" },
            },
          },
          messages: {
            "validation.required": "Nodwch {label}",
            "validation.email": "Nodwch gyfeiriad e-bost dilys",
          },
          submission: { message: "Diolch am eich cais" },
        },
        ar: {
          title: "طلب حاوية",
          fields: { name: { label: "اسمك" } },
        },
      },
    },
    sections: [
      {
        id: "details",
        title: "Your details",
        fields: [
          { key: "name", type: "text", label: "Your name", required: true },
          { key: "email", type: "email", label: "Email", required: true },
          {
            key: "colour",
            type: "radio",
            label: "Bin colour",
            required: true,
            options: [
              { label: "Green", value: "green" },
              { label: "Blue", value: "blue" },
            ],
          },
        ],
      },
    ],
    submission: { message: "Thank you for your application" },
  };
}

describe("translation packs and RTL", () => {
  it("translates titles, sections, fields, options, submission text and validation messages", () => {
    const form = bilingualForm();
    expect(availableLocales(form)).toEqual(["en", "cy", "ar"]);
    expect(resolveLocale("fr;q=0.5, cy-GB;q=0.9, en;q=0.8", ["en", "cy"])).toBe("cy");

    const welsh = applyFormLocale(form, "cy");
    expect(welsh.title).toBe("Gwneud cais am fin");
    expect(welsh.sections[0]?.title).toBe("Eich manylion");
    expect(welsh.sections[0]?.fields[0]).toMatchObject({ label: "Eich enw", hint: "Enw llawn", placeholder: "Enw" });
    expect(welsh.sections[0]?.fields[2]?.options?.map((option) => option.label)).toEqual(["Gwyrdd", "Glas"]);
    expect(welsh.submission?.message).toBe("Diolch am eich cais");
    expect(welsh.i18n).toMatchObject({ locale: "cy", timeZone: "Europe/London", dateFormat: "dd/MM/yyyy" });
    // Original definition is never mutated.
    expect(form.sections[0]?.title).toBe("Your details");

    // Base-language matching: cy-GB uses the "cy" pack.
    expect(applyFormLocale(form, "cy-GB").title).toBe("Gwneud cais am fin");

    const engine = new FormEngine(form, { locale: "cy" });
    expect(engine.title).toBe("Gwneud cais am fin");
    expect(engine.locale).toBe("cy");
    const errors = engine.validate();
    const nameError = errors.find((error) => error.fieldKey === "name");
    expect(nameError?.message).toBe("Nodwch eich enw");
    // Message-pack override with placeholder interpolation applies to format validation.
    engine.setValues({ email: "not-an-email", name: "Ada" });
    const emailError = engine.validate().find((error) => error.fieldKey === "email");
    expect(emailError?.message).toBe("Nodwch gyfeiriad e-bost dilys");

    // Messages map without a field override uses the generic key and {label}.
    const noFieldOverride = new FormEngine(
      {
        ...form,
        sections: [
          {
            id: "s",
            title: "S",
            fields: [{ key: "surname", type: "text", label: "Surname", required: true }],
          },
        ],
      },
      { locale: "cy" },
    );
    expect(noFieldOverride.validate().find((error) => error.fieldKey === "surname")?.message).toBe("Nodwch Surname");
    expect(translateMessage({ "validation.min": "Minimum {min}" }, "validation.min", "fallback", { min: 3 })).toBe(
      "Minimum 3",
    );
  });

  it("tracks RTL locales, preserves translations in public definitions and keeps English defaults", () => {
    expect(localeDirection("ar")).toBe("rtl");
    expect(localeDirection("he-IL")).toBe("rtl");
    expect(localeDirection("cy")).toBe("ltr");
    expect(localeDirection("en-GB")).toBe("ltr");

    const form = bilingualForm();
    const arabic = applyFormLocale(form, "ar");
    expect(arabic.title).toBe("طلب حاوية");
    expect(arabic.sections[0]?.title).toBe("Your details");
    expect(arabic.sections[0]?.fields[0]?.label).toBe("اسمك");

    const publicDefinition = toPublicFormDefinition(form);
    expect(publicDefinition.translations?.locales.cy?.title).toBe("Gwneud cais am fin");
    expect(publicDefinition.i18n).toEqual({ locale: "en", timeZone: "Europe/London", dateFormat: "dd/MM/yyyy", timeFormat: "HH:mm" });
    // English default title remains unchanged when no locale is chosen.
    expect(new FormEngine(form).title).toBe("Apply for a bin");
  });
});

describe("IANA time zones and date/time helpers", () => {
  it("validates zones and formats instants across DST boundaries deterministically", () => {
    expect(isValidTimeZone("Europe/London")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);

    // UK DST starts 2026-03-29 01:00 UTC and ends 2026-10-25 01:00 UTC.
    expect(formatDateInTimeZone("2026-03-29T00:30:00Z", "Europe/London", "yyyy-MM-dd HH:mm")).toBe("2026-03-29 00:30");
    expect(formatDateInTimeZone("2026-03-29T01:30:00Z", "Europe/London", "yyyy-MM-dd HH:mm")).toBe("2026-03-29 02:30");
    expect(formatDateInTimeZone("2026-10-25T00:30:00Z", "Europe/London", "yyyy-MM-dd HH:mm")).toBe("2026-10-25 01:30");
    expect(formatDateInTimeZone("2026-10-25T01:30:00Z", "Europe/London", "yyyy-MM-dd HH:mm")).toBe("2026-10-25 01:30");
    expect(formatDateInTimeZone("2026-07-01T12:00:00Z", "America/New_York", "yyyy-MM-dd hh:mm a")).toBe("2026-07-01 08:00 am");
    expect(formatDateInTimeZone("2026-01-15T12:00:00Z", "Asia/Kolkata", "EEEE dd MMMM yyyy HH:mm")).toBe("Thursday 15 January 2026 17:30");
    expect(timeZoneOffsetMinutes("2026-01-15T12:00:00Z", "Europe/London")).toBe(0);
    expect(timeZoneOffsetMinutes("2026-07-15T12:00:00Z", "Europe/London")).toBe(60);
    expect(timeZoneOffsetMinutes("2026-07-15T12:00:00Z", "America/New_York")).toBe(-240);
    expect(timeZoneOffsetMinutes("2026-07-15T12:00:00Z", "Asia/Kolkata")).toBe(330);

    const parts = getZonedDateParts("2026-03-29T01:30:00Z", "Europe/London");
    expect(parts).toMatchObject({ year: 2026, month: 3, day: 29, hour: 2, minute: 30 });
    expect(parts?.weekdayName).toBe("Sunday");

    expect(zonedDateTimeToUtc({ year: 2026, month: 7, day: 1, hour: 9, minute: 0 }, "Europe/London")?.toISOString()).toBe(
      "2026-07-01T08:00:00.000Z",
    );
    expect(zonedDateTimeToUtc({ year: 2026, month: 1, day: 15, hour: 9, minute: 0 }, "Europe/London")?.toISOString()).toBe(
      "2026-01-15T09:00:00.000Z",
    );
    expect(zonedDateTimeToUtc({ year: 2026, month: 3, day: 29, hour: 1, minute: 30 }, "Europe/London")).toBeNull();
    expect(zonedDateTimeToUtc({ year: 2026, month: 1, day: 1 }, "Invalid/Zone")).toBeNull();
  });

  it("exposes time-zone-aware formula helpers and uses the engine default zone", () => {
    const context = { resolve: () => undefined, timeZone: "Europe/London", now: new Date("2026-07-15T12:00:00Z") };
    expect(evaluateCrownFormula("formatDateInZone('2026-03-29T01:30:00Z', 'Europe/London', 'yyyy-MM-dd HH:mm')", context)).toBe(
      "2026-03-29 02:30",
    );
    expect(evaluateCrownFormula("formatTimeInZone('2026-07-15T12:00:00Z')", context)).toBe("13:00");
    expect(evaluateCrownFormula("timeZoneOffset('2026-07-15T12:00:00Z')", context)).toBe(60);
    expect(evaluateCrownFormula("timeZoneOffset('2026-07-15T12:00:00Z', 'Asia/Kolkata')", context)).toBe(330);

    const form: FormDefinition = {
      ...bilingualForm(),
      sections: [
        {
          id: "s",
          title: "S",
          fields: [
            {
              key: "local",
              type: "calculated",
              label: "Local time",
              formula: "formatDateInZone('2026-03-29T01:30:00Z', '', 'yyyy-MM-dd HH:mm')",
            },
          ],
        },
      ],
    };
    const engine = new FormEngine(form, { now: "2026-03-29T01:30:00Z", timeZone: "Europe/London" });
    expect(engine.timeZone).toBe("Europe/London");
    expect(engine.getSummary().find((row) => row.key === "local")?.value).toBe("2026-03-29 02:30");
    const fallback = new FormEngine(form, { timeZone: "Bad/Zone" });
    expect(fallback.timeZone).toBe("UTC");
  });
});
