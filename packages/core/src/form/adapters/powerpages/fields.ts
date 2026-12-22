import type { ConversionIssue, FormChoice, FormField, FormFieldType, FormValidation } from "../../model/types";
import { toFieldIdentifier, uniqueFieldIdentifier } from "../../model/types";
import {
  asBoolean,
  asString,
  isAttributeMetadataRow,
  localised,
  type PowerPagesRecord,
  type PowerPagesSchema,
  type PowerPagesSchemaAttribute,
} from "./model";

const ATTRIBUTE_LABELS: Record<string, string> = {
  firstname: "First name",
  lastname: "Last name",
  fullname: "Full name",
  emailaddress1: "Email address",
  emailaddress2: "Email address 2",
  emailaddress3: "Email address 3",
  telephone1: "Telephone",
  telephone2: "Telephone 2",
  telephone3: "Telephone 3",
  mobilephone: "Mobile phone",
  address1_line1: "Address line 1",
  address1_line2: "Address line 2",
  address1_city: "Town or city",
  address1_stateorprovince: "County or state",
  address1_postalcode: "Postcode",
  address1_country: "Country",
  birthdate: "Date of birth",
  description: "Description",
  title: "Title",
  subject: "Subject",
  ticketnumber: "Ticket number",
  incidentid: "Case",
  customerid: "Customer",
  parentcustomerid: "Company or organisation",
  prioritycode: "Priority",
  caseorigincode: "Case origin",
  statecode: "Status",
  statuscode: "Status reason",
  createdon: "Created on",
  modifiedon: "Modified on",
  ownerid: "Owner",
  productid: "Product",
  quantity: "Quantity",
  priceperunit: "Price per unit",
  totalamount: "Total amount",
};

function prettifyAttribute(logicalName: string): string {
  const lower = logicalName.toLowerCase();
  if (ATTRIBUTE_LABELS[lower]) return ATTRIBUTE_LABELS[lower]!;
  let name = lower.replace(/^[a-z0-9]{2,6}_/, "");
  if (ATTRIBUTE_LABELS[name]) return ATTRIBUTE_LABELS[name]!;
  name = name.replace(/_/g, " ").replace(/([a-z])([0-9]+)$/, "$1 $2").trim();
  if (!name) return logicalName;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function inferFieldType(
  logicalName: string,
  schemaAttribute?: PowerPagesSchemaAttribute,
): { type: FormFieldType; options?: FormChoice[]; multiple?: boolean } {
  const schemaType = schemaAttribute?.type?.toLowerCase();
  if (schemaType) {
    if (schemaAttribute?.options?.length && /multi/.test(schemaType)) return { type: "checkboxes", options: schemaAttribute.options };
    if (schemaAttribute?.options?.length) return { type: "select", options: schemaAttribute.options };
    if (["string", "text"].includes(schemaType)) return { type: "text" };
    if (["memo", "multilinetext", "textarea"].includes(schemaType)) return { type: "textarea" };
    if (["integer", "bigint", "decimal", "double", "money", "number", "float"].includes(schemaType)) return { type: "number" };
    if (["datetime", "dateandtime", "timestamp"].includes(schemaType)) return { type: "datetime" };
    if (["date", "dateonly"].includes(schemaType)) return { type: "date" };
    if (["boolean", "bool", "twostate"].includes(schemaType)) return { type: "checkbox" };
    if (["picklist", "optionset", "state", "status"].includes(schemaType)) return { type: "select", options: schemaAttribute?.options };
    if (["multiselectpicklist", "multiselect"].includes(schemaType)) return { type: "checkboxes", options: schemaAttribute?.options, multiple: true };
    if (["lookup", "customer", "owner", "uniqueidentifier", "entityreference"].includes(schemaType)) return { type: "lookup" };
    if (["file", "image"].includes(schemaType)) return { type: "file" };
  }
  const lower = logicalName.toLowerCase();
  if (/(email|mail)/.test(lower)) return { type: "text" };
  if (/(phone|telephone|mobile)/.test(lower)) return { type: "text" };
  if (/(description|memo|notes?|comments?|body|message|details|reason|summary|instructions)/.test(lower)) return { type: "textarea" };
  if (/(datetime|timestamp)/.test(lower)) return { type: "datetime" };
  if (/(date|birth|dob|deadline)/.test(lower)) return { type: "date" };
  if (/^(is|has|agree|consent|optin)|(flag|consent|agree)$/.test(lower)) return { type: "checkbox" };
  if (/(lookup|contactid|accountid|customerid|parentid|ownerid|productid|incidentid)$/.test(lower) || (/id$/.test(lower) && !/(valid|paid|guide)/.test(lower))) {
    return { type: "lookup" };
  }
  if (/(amount|price|cost|fee|total|quantity|qty|count|number|age|score|rating|budget)/.test(lower)) return { type: "number" };
  return { type: "text" };
}

export function metadataRowsFor(
  rows: PowerPagesRecord[],
  key: "adx_entityform" | "adx_webformstep" | "adx_entityformforcreate",
  id: string,
): PowerPagesRecord[] {
  const matches = rows.filter((row) => asString(row[key]) === id);
  if (key === "adx_entityform") {
    const createMatches = rows.filter((row) => asString(row.adx_entityformforcreate) === id && !matches.includes(row));
    return [...matches, ...createMatches];
  }
  return matches;
}

export function buildFieldsFromMetadata(
  rows: PowerPagesRecord[],
  entityLogicalName: string | undefined,
  schema: PowerPagesSchema | undefined,
  issues: ConversionIssue[],
  path: string,
): FormField[] {
  const entitySchema = entityLogicalName ? schema?.entities[entityLogicalName.toLowerCase()] : undefined;
  const attributeRows = rows.filter(isAttributeMetadataRow);
  const usedKeys = new Set<string>();
  const fields: FormField[] = [];

  const buildField = (logicalName: string, row: PowerPagesRecord | undefined): FormField => {
    const schemaAttribute = entitySchema?.attributes[toFieldIdentifier(logicalName)];
    const inferred = inferFieldType(logicalName, schemaAttribute);
    const key = uniqueFieldIdentifier(logicalName, usedKeys, "field");
    const label =
      localised(row?.adx_label) ??
      schemaAttribute?.displayName ??
      prettifyAttribute(logicalName);
    const converted: FormField = { key, type: inferred.type, label };
    if (inferred.options?.length) converted.options = inferred.options;
    if (inferred.multiple) converted.multiple = true;
    const required = asBoolean(row?.adx_fieldisrequired) === true || schemaAttribute?.required === true;
    if (required) {
      converted.required = true;
      const requiredMessage = localised(row?.adx_requiredfieldvalidationerrormessage);
      if (requiredMessage) converted.requiredMessage = requiredMessage;
    }
    if (asBoolean(row?.adx_fieldisreadonly) === true) converted.readOnly = true;
    if (asBoolean(row?.adx_showonform) === false) converted.hidden = true;

    const description = localised(row?.adx_description) ?? (asBoolean(row?.adx_useattributedescriptionproperty) ? schemaAttribute?.description : undefined);
    if (description && description.trim() !== "") converted.hint = description;

    const prepopulateValue = row?.adx_prepopulatevalue;
    if (prepopulateValue !== undefined && prepopulateValue !== null && prepopulateValue !== "") {
      converted.defaultValue = prepopulateValue;
    } else if (Number(row?.adx_prepopulatetype) === 100000001) {
      converted.extensions = {
        ...(converted.extensions ?? {}),
        powerPages: { ...((converted.extensions?.powerPages as PowerPagesRecord | undefined) ?? {}), prepopulate: "today" },
      };
    }
    if (asBoolean(row?.adx_ignoredefaultvalue) === true) {
      converted.extensions = {
        ...(converted.extensions ?? {}),
        powerPages: { ...((converted.extensions?.powerPages as PowerPagesRecord | undefined) ?? {}), ignoreDefaultValue: true },
      };
    }

    const validation: FormValidation = {};
    const pattern = asString(row?.adx_validationregularexpression);
    if (pattern) {
      validation.pattern = pattern;
      const message = localised(row?.adx_validationregularexpressionerrormessage);
      if (message) validation.patternMessage = message;
    } else if (/(email|mail)/.test(logicalName.toLowerCase())) {
      validation.pattern = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";
      validation.patternMessage = "Enter a valid email address";
    }
    const regexMessage = localised(row?.adx_validationerrormessage);
    if (regexMessage && validation.pattern) validation.patternMessage = validation.patternMessage ?? regexMessage;
    if (schemaAttribute?.maxLength !== undefined) {
      validation.maxLength = schemaAttribute.maxLength;
      const maxMsg = localised(row?.adx_maxlengthvalidationerrormessage);
      if (maxMsg) validation.maxLengthMessage = maxMsg;
    }
    if (inferred.type === "number") {
      if (schemaAttribute?.min !== undefined && schemaAttribute.min !== "") {
        validation.min = schemaAttribute.min;
        const minMsg = localised(row?.adx_rangevalidationerrormessage);
        if (minMsg) validation.minMessage = minMsg;
      }
      if (schemaAttribute?.max !== undefined && schemaAttribute.max !== "") {
        validation.max = schemaAttribute.max;
        const maxMsg = localised(row?.adx_rangevalidationerrormessage);
        if (maxMsg) validation.maxMessage = maxMsg;
      }
    }
    if (Object.keys(validation).length) converted.validation = validation;

    const rangeMessage = localised(row?.adx_rangevalidationerrormessage);
    const onSave = {
      setOnSave: asBoolean(row?.adx_setvalueonsave),
      onSaveType: row?.adx_onsavetype,
      onSaveValue: row?.adx_onsavevalue,
      onSaveFromAttribute: row?.adx_onsavefromattribute,
      prepopulateFromAttribute: row?.adx_prepopulatefromattribute,
      prepopulateType: row?.adx_prepopulatetype,
      controlStyle: row?.adx_controlstyle,
      cssClass: row?.adx_cssclass,
      ...(rangeMessage ? { rangeValidationMessage: rangeMessage } : {}),
    };
    converted.extensions = {
      ...(converted.extensions ?? {}),
      powerPages: {
        ...((converted.extensions?.powerPages as PowerPagesRecord | undefined) ?? {}),
        attribute: logicalName,
        ...Object.fromEntries(Object.entries(onSave).filter(([, value]) => value !== undefined && value !== null && value !== "")),
      },
    };
    return converted;
  };

  if (attributeRows.length > 0) {
    for (const [index, row] of attributeRows.entries()) {
      const logicalName = asString(row.adx_attributelogicalname);
      if (!logicalName) {
        issues.push({
          severity: "warning",
          code: "powerpages-metadata-missing-attribute",
          message: `Form metadata row ${index + 1} has no attribute logical name.`,
          path,
        });
        continue;
      }
      fields.push(buildField(logicalName, row));
    }
  } else if (entitySchema) {
    for (const logicalName of Object.keys(entitySchema.attributes)) {
      fields.push(buildField(logicalName, undefined));
    }
    if (fields.length > 0) {
      issues.push({
        severity: "warning",
        code: "powerpages-fields-from-schema",
        message: `No ${path} metadata files were supplied for ${entityLogicalName ?? "the target entity"}; fields were inferred from the companion entity schema.`,
        path,
      });
    }
  }
  return fields;
}
