import { describe, expect, it } from "vitest";
import { compileCrownFormula, convertToNeutral, walkNeutralFields, type NeutralField, type NeutralForm } from "../src";

function prop(name: string, value: unknown) {
  return { NAME: name, TYPE: typeof value === "boolean" ? "BOOLEAN" : typeof value === "number" ? "INTEGER" : "STRING", VALUE: value };
}

function gossField(id: string, name: string, typeName: string, properties: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) mapped[key] = prop(key, value);
  return { ID: id, NAME: name, TYPENAME: typeName, PROPERTIES: mapped, ...extra };
}

function gossXml(fields: unknown[], pageProperties: Record<string, unknown> = {}): string {
  const mappedPageProperties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(pageProperties)) mappedPageProperties[key] = prop(key, value);
  const document = {
    FORM: {
      ID: "f",
      NAME: "F",
      TITLE: "GOSS gap fixtures",
      PROPERTIES: {},
      PAGES: [
        {
          ID: "p1",
          NAME: "Page 1",
          PROPERTIES: mappedPageProperties,
          FIELDS: fields,
        },
      ],
    },
  };
  return `<icm version="1.0"><form id="f" name="F"><description></description><data><![CDATA[${JSON.stringify(document)}]]></data></form></icm>`;
}

function allFields(form: NeutralForm): NeutralField[] {
  const fields: NeutralField[] = [];
  for (const section of form.sections) walkNeutralFields(section.fields, (field) => fields.push(field));
  return fields;
}

function field(form: NeutralForm, key: string): NeutralField {
  const found = allFields(form).find((candidate) => candidate.key === key);
  if (!found) throw new Error(`Missing neutral field ${key}`);
  return found;
}

function unsupportedCodes(form: NeutralForm, issues: Array<{ code: string; path?: string }>, rawName: string): string[] {
  return issues
    .filter((issue) => issue.code === "goss-field-type-unsupported" && issue.path?.endsWith(`.${rawName}`))
    .map((issue) => issue.code)
    .concat(field(form, rawName).type === "unknown" ? ["unknown-field"] : []);
}

describe("GOSS converter gap coverage", () => {
  it("converts DATE and DATEINPUT into date/datetime fields with validation metadata", () => {
    const { form, issues } = convertToNeutral(
      gossXml([
        gossField("f1", "DOB", "DATE", {
          LABEL: "Date of birth",
          FORMAT: "dd/mm/yyyy",
          MINDATE: "1900-01-01",
          MAXDATE: "2020-12-31",
          RANGE: "past",
          VALIDDAYS: "Mon,Tue,Wed,Thu,Fri",
          DEFAULT: "01/01/2000",
          CHECKREQUIRED: true,
          ERRMSG: "Enter a valid date of birth",
          WIDTH: "10",
        }),
        gossField("f2", "APPT", "DATEINPUT", {
          LABEL: "Appointment",
          FORMAT: "dd/mm/yyyy HH:mm",
          AFTERDATE: "2026-01-01",
          BEFOREDATE: "2027-01-01",
        }),
      ]),
    );

    const dob = field(form, "DOB");
    expect(dob.type).toBe("date");
    expect(dob.defaultValue).toBe("01/01/2000");
    expect(dob.required).toBe(true);
    expect(dob.requiredMessage).toBe("Enter a valid date of birth");
    expect(dob.validation).toMatchObject({
      min: "1900-01-01",
      max: "2020-12-31",
      minMessage: "Enter a valid date of birth",
      maxMessage: "Enter a valid date of birth",
    });
    expect(dob.layout).toMatchObject({ width: "10" });
    expect(dob.extensions?.goss).toMatchObject({
      type: "DATE",
      format: "dd/mm/yyyy",
      minDate: "1900-01-01",
      maxDate: "2020-12-31",
      range: "past",
      validDays: "Mon,Tue,Wed,Thu,Fri",
    });
    expect((dob.extensions?.goss as Record<string, unknown>).properties).toBeDefined();

    const appt = field(form, "APPT");
    expect(appt.type).toBe("datetime");
    expect(appt.validation).toMatchObject({ min: "2026-01-01", max: "2027-01-01" });

    expect(unsupportedCodes(form, issues, "DOB")).toEqual([]);
    expect(unsupportedCodes(form, issues, "APPT")).toEqual([]);
  });

  it("converts NUMBER into a number field with min/max validation and prefix/suffix metadata", () => {
    const { form, issues } = convertToNeutral(
      gossXml([
        gossField("f1", "AMOUNT", "NUMBER", {
          LABEL: "Amount",
          NUMBERTYPE: "DECIMAL",
          MINVAL: 1,
          MAXVAL: 100,
          PREFIX: "£",
          SUFFIX: "GBP",
          DEFAULT: "12",
          REGEX: "^[0-9]+(\\.[0-9]{1,2})?$",
          MAXLENGTH: 8,
          ERRMSG: "Enter an amount between 1 and 100",
          WIDTH: "8",
        }),
      ]),
    );

    const amount = field(form, "AMOUNT");
    expect(amount.type).toBe("number");
    expect(amount.defaultValue).toBe(12);
    expect(amount.layout).toMatchObject({ width: "8" });
    expect(amount.validation).toMatchObject({
      min: 1,
      max: 100,
      minMessage: "Enter an amount between 1 and 100",
      maxMessage: "Enter an amount between 1 and 100",
      maxLength: 8,
      pattern: "^[0-9]+(\\.[0-9]{1,2})?$",
      patternMessage: "Enter an amount between 1 and 100",
    });
    expect(amount.extensions?.goss).toMatchObject({
      type: "NUMBER",
      prefix: "£",
      suffix: "GBP",
      numberType: "DECIMAL",
    });
    expect((amount.extensions?.goss as Record<string, unknown>).properties).toBeDefined();
    expect(unsupportedCodes(form, issues, "AMOUNT")).toEqual([]);
  });

  it("converts MULTISELECT into a multiple select with options and selection limits", () => {
    const options = JSON.stringify({
      fixed: [
        ["a", "Alpha"],
        ["b", "Beta"],
        ["c", "Gamma"],
      ],
    });
    const { form, issues } = convertToNeutral(
      gossXml([
        gossField("f1", "TOPICS", "MULTISELECT", {
          LABEL: "Topics",
          OPTIONS: options,
          MINREQUIRED: 1,
          MAXREQUIRED: 2,
          DEFAULT: "a,b",
          REQUIRED: true,
          ERRMSG: "Choose one or two topics",
        }),
      ]),
    );

    const topics = field(form, "TOPICS");
    expect(topics.type).toBe("select");
    expect(topics.multiple).toBe(true);
    expect(topics.required).toBe(true);
    expect(topics.options?.map((option) => [option.value, option.label])).toEqual([
      ["a", "Alpha"],
      ["b", "Beta"],
      ["c", "Gamma"],
    ]);
    expect(topics.defaultValue).toEqual(["a", "b"]);
    expect(topics.validation).toMatchObject({
      minSelected: 1,
      maxSelected: 2,
      minSelectedMessage: "Choose one or two topics",
      maxSelectedMessage: "Choose one or two topics",
    });
    expect(topics.extensions?.goss).toMatchObject({
      type: "MULTISELECT",
      rawOptions: options,
      valueFormat: "comma-separated-string",
      rawDefault: "a,b",
    });
    expect((topics.extensions?.goss as Record<string, unknown>).properties).toBeDefined();
    expect(unsupportedCodes(form, issues, "TOPICS")).toEqual([]);
  });

  it("converts accordion containers and option accordions without unsupported warnings", () => {
    const { form, issues } = convertToNeutral(
      gossXml([
        gossField(
          "f1",
          "MORE",
          "VERTACCORDION",
          { LABEL: "More details" },
          {
            ISCONTAINERFIELD: true,
            CONTAINEDFIELDS: [
              gossField("f2", "MORE_TEXT", "TEXT", { LABEL: "Extra detail" }),
              gossField("f3", "MORE_NUMBER", "NUMBER", { LABEL: "Count", MINVAL: 0 }),
            ],
          },
        ),
        gossField("f4", "CHECK_ACC", "CHECKGROUPACCORDION", {
          LABEL: "Choose extras",
          OPTIONS: JSON.stringify({ fixed: [["x", "Extra X"], ["y", "Extra Y"]] }),
          MINREQUIRED: 1,
        }),
        gossField("f5", "RADIO_ACC", "RADIOGROUPACCORDION", {
          LABEL: "Choose one",
          OPTIONS: JSON.stringify({ fixed: [["1", "One"], ["2", "Two"]] }),
        }),
      ]),
    );

    const more = field(form, "MORE");
    expect(more.type).toBe("group");
    expect(more.label).toBe("More details");
    expect(more.layout).toMatchObject({ displayStyle: "accordion" });
    expect(more.children?.map((child) => [child.key, child.type])).toEqual([
      ["MORE_TEXT", "text"],
      ["MORE_NUMBER", "number"],
    ]);
    expect(more.extensions?.goss).toMatchObject({ type: "VERTACCORDION" });
    expect((more.extensions?.goss as Record<string, unknown>).properties).toBeDefined();
    expect(field(form, "MORE_NUMBER").validation).toMatchObject({ min: 0 });

    const checkAcc = field(form, "CHECK_ACC");
    expect(checkAcc.type).toBe("checkboxes");
    expect(checkAcc.options?.map((option) => option.value)).toEqual(["x", "y"]);
    expect(checkAcc.validation).toMatchObject({ minSelected: 1 });
    expect(checkAcc.extensions?.goss).toMatchObject({ type: "CHECKGROUPACCORDION" });

    const radioAcc = field(form, "RADIO_ACC");
    expect(radioAcc.type).toBe("radio");
    expect(radioAcc.options?.map((option) => option.value)).toEqual(["1", "2"]);
    expect(radioAcc.extensions?.goss).toMatchObject({ type: "RADIOGROUPACCORDION" });

    expect(unsupportedCodes(form, issues, "MORE")).toEqual([]);
    expect(unsupportedCodes(form, issues, "CHECK_ACC")).toEqual([]);
    expect(unsupportedCodes(form, issues, "RADIO_ACC")).toEqual([]);
  });

  it("converts display, template, password, location, captcha and timer fields safely", () => {
    const { form, issues } = convertToNeutral(
      gossXml([
        gossField("f1", "NOTICE", "ALERTBOX", { LABEL: "Notice", TEXT: "Important information", ALLOWHTML: false }),
        gossField("f2", "NOTICE_HTML", "ALERTBOX", { LABEL: "Rich notice", HTML: "<strong>Important</strong>", ALLOWHTML: true }),
        gossField("f3", "TEMPLATE", "HTMLTEMPLATE", { HTML: "<p>{{FIELD:name}}</p>" }),
        gossField("f4", "SERVER_TEMPLATE", "HTMLSERVERTEMPLATE", { TEXT: "Server content" }),
        gossField("f5", "AJAX_TEMPLATE", "HTMLAJAXTEMPLATE", { HTML: "<div>Ajax</div>" }),
        gossField("f6", "PASSWORD", "PASSWORD", { LABEL: "Password", MAXLENGTH: 64 }),
        gossField("f7", "PASSWORD_NEW", "PASSWORDNOSTORE", { LABEL: "New password" }),
        gossField("f8", "PLACE", "LOCATION", { LABEL: "Where", DEFAULT: "51.5,-0.1" }),
        gossField("f9", "PLACE_PICKER", "LOCATIONPICKER", { LABEL: "Pick a place", VALUE: "52.1,1.2" }),
        gossField("f10", "PLACE_CLIENT", "CLIENTLOCATION", { LABEL: "Client location" }),
        gossField("f11", "CAPTCHA", "RECAPTCHA", { LABEL: "Verify", SITEKEY: "site-key" }),
        gossField("f12", "CAPTCHA2", "RECAPTCHAV2", { LABEL: "Verify v2" }),
        gossField("f13", "TIMER_FIELD", "TIMER", { LABEL: "Timer", SECONDS: 30 }),
        gossField("f14", "SIGNATURE_FIELD", "SIGNATURE", { LABEL: "Sign here" }),
      ]),
    );

    const notice = field(form, "NOTICE");
    expect(notice.type).toBe("static");
    expect(notice.content).toBe("Important information");
    expect((notice.extensions?.goss as Record<string, unknown>).properties).toBeDefined();
    expect(field(form, "NOTICE_HTML").type).toBe("html");

    for (const key of ["TEMPLATE", "SERVER_TEMPLATE", "AJAX_TEMPLATE"]) {
      const template = field(form, key);
      expect(template.type).toBe("static");
      expect(template.extensions?.goss).toMatchObject({ template: true });
      expect((template.extensions?.goss as Record<string, unknown>).properties).toBeDefined();
      expect(unsupportedCodes(form, issues, key)).toEqual([]);
    }
    expect(field(form, "TEMPLATE").content).toBe("<p>{{FIELD:name}}</p>");

    const password = field(form, "PASSWORD");
    expect(password.type).toBe("text");
    expect(password.layout).toMatchObject({ displayStyle: "password" });
    expect(password.validation).toMatchObject({ maxLength: 64 });
    expect(password.extensions?.goss).toMatchObject({
      type: "PASSWORD",
      inputType: "password",
      autocomplete: "current-password",
      storePassword: true,
    });
    const newPassword = field(form, "PASSWORD_NEW");
    expect(newPassword.type).toBe("text");
    expect(newPassword.extensions?.goss).toMatchObject({
      type: "PASSWORDNOSTORE",
      autocomplete: "new-password",
      storePassword: false,
    });

    for (const [key, expectedType, defaultValue] of [
      ["PLACE", "LOCATION", "51.5,-0.1"],
      ["PLACE_PICKER", "LOCATIONPICKER", "52.1,1.2"],
      ["PLACE_CLIENT", "CLIENTLOCATION", undefined],
    ] as const) {
      const location = field(form, key);
      expect(location.type).toBe("map");
      expect(location.extensions?.goss).toMatchObject({ type: expectedType, valueFormat: "lat,long" });
      expect((location.extensions?.goss as Record<string, unknown>).properties).toBeDefined();
      if (defaultValue !== undefined) expect(location.defaultValue).toBe(defaultValue);
      expect(unsupportedCodes(form, issues, key)).toEqual([]);
    }

    const captcha = field(form, "CAPTCHA");
    expect(captcha.type).toBe("static");
    expect(captcha.extensions?.goss).toMatchObject({ captcha: "recaptcha", siteKey: "site-key" });
    const captcha2 = field(form, "CAPTCHA2");
    expect(captcha2.type).toBe("static");
    expect(captcha2.extensions?.goss).toMatchObject({ captcha: "recaptcha-v2" });

    // TIMER is skipped rather than becoming an unknown field, but its raw definition is kept in metadata.
    expect(allFields(form).some((candidate) => candidate.key === "TIMER_FIELD")).toBe(false);
    const gossMeta = form.metadata?.extensions?.goss as { actions?: { skipped?: Array<{ type?: string }> } } | undefined;
    expect(gossMeta?.actions?.skipped?.some((entry) => entry.type === "TIMER")).toBe(true);
    // Neutral has no signature field type, so SIGNATURE remains explicitly preserved as unknown.
    expect(field(form, "SIGNATURE_FIELD").type).toBe("unknown");

    expect(unsupportedCodes(form, issues, "NOTICE")).toEqual([]);
    expect(unsupportedCodes(form, issues, "NOTICE_HTML")).toEqual([]);
    expect(unsupportedCodes(form, issues, "PASSWORD")).toEqual([]);
    expect(unsupportedCodes(form, issues, "PASSWORD_NEW")).toEqual([]);
    expect(unsupportedCodes(form, issues, "CAPTCHA")).toEqual([]);
    expect(unsupportedCodes(form, issues, "CAPTCHA2")).toEqual([]);
  });

  it("translates showFieldRequired/hideFieldRequired and disableField/enableField handler helpers", () => {
    const handler = `function init() {
      if (helper.queryFieldValue("TRIGGER") == "yes") {
        helper.showFieldRequired("TARGET");
        helper.disableField("TARGET");
      } else {
        helper.hideFieldRequired("TARGET");
        helper.enableField("TARGET");
      }
    }`;
    const { form, issues } = convertToNeutral(
      gossXml(
        [
          gossField("f1", "TRIGGER", "SELECT", {
            LABEL: "Trigger",
            OPTIONS: JSON.stringify({ fixed: [["yes", "Yes"], ["no", "No"]] }),
          }),
          gossField("f2", "TARGET", "TEXT", { LABEL: "Target", ERRMSG: "Target is required" }),
        ],
        { PAGEINITHANDLER: handler },
      ),
    );

    expect(issues.some((issue) => issue.code.startsWith("goss-handler"))).toBe(false);
    const target = field(form, "TARGET");
    expect(target.requiredWhen).toBe("TRIGGER == 'yes'");
    expect(target.readOnlyWhen).toBe("TRIGGER == 'yes'");
    expect(target.requiredMessage).toBe("Target is required");
    for (const source of [target.requiredWhen, target.readOnlyWhen]) {
      expect(source).toBeDefined();
      expect(compileCrownFormula(source!).error).toBeUndefined();
    }
  });
});
