import { compileCrownFormula, isCrownBuiltinFunction } from "../../expression/formula";
import type {
  ConversionResult,
  FormChoice,
  FormDefinition,
  FormField,
  FormSection,
} from "../../model/types";
import {
  baseField,
  createImporterContext,
  finalizeImportedForm,
  finiteNumber,
  importerIssue,
  isRecord,
  makeBaseForm,
  makeFieldKey,
  makeSection,
  safeSlug,
  text,
  type ImporterContext,
} from "./common";
import {
  decodeXmlEntities,
  parseXmlDocument,
  xmlChildElements,
  xmlChildren,
  xmlFindFirst,
  xmlRawText,
  type XmlNode,
} from "./xml";

function plainText(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return decodeXmlEntities(
    String(value)
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function rowsFromTable(doc: XmlNode, tableName: string): Array<Record<string, string>> {
  const table = xmlFindFirst(doc, tableName);
  if (!table) return [];
  const rowsNode = xmlFindFirst(table, "rows") ?? table;
  return xmlChildren(rowsNode, "row").map((row) => {
    const record: Record<string, string> = {};
    for (const cell of xmlChildElements(row)) {
      record[cell.local] = xmlRawText(cell);
    }
    return record;
  });
}

function pickLanguage(
  rows: Array<Record<string, string>>,
  language: string,
  key = "language",
): Array<Record<string, string>> {
  const matching = rows.filter((row) => {
    const value = text(row[key]);
    return !value || value === language;
  });
  return matching.length > 0 ? matching : rows;
}

function byOrder<T extends Record<string, string>>(rows: T[], key: string, fallbackKey = "question_order"): T[] {
  return rows
    .map((row, index) => ({ row, index, order: finiteNumber(row[key] ?? row[fallbackKey]) }))
    .sort((a, b) => {
      if (a.order !== undefined && b.order !== undefined && a.order !== b.order) return a.order - b.order;
      if (a.order !== undefined && b.order === undefined) return -1;
      if (a.order === undefined && b.order !== undefined) return 1;
      return a.index - b.index;
    })
    .map((item) => item.row);
}

export function looksLikeLimeSurvey(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith("<")) return false;
  return (
    /<LimeSurveyDocType>\s*Survey\s*<\/LimeSurveyDocType>/i.test(trimmed) ||
    (/<surveys_languagesettings[\s>]/i.test(trimmed) &&
      /<questions[\s>]/i.test(trimmed) &&
      /<surveyls_title[\s>]/i.test(trimmed))
  );
}

function choiceValue(value: string, fallback: string): string {
  return value.trim() || fallback;
}

function isConstantTrue(expression: string): boolean {
  return /^\(*\s*1(?:\.0+)?\s*\)*$/.test(expression.trim());
}

/**
 * Translate the common LimeSurvey relevance/condition expression subset
 * (`Q1 == 'Y'`, `Q1.NAOK != ''`, `!is_empty(Q1)`, `and`/`or`, comparisons)
 * into the Crown Expression language. Returns undefined when the expression
 * uses features that cannot be represented safely.
 */
export function translateLimeSurveyExpression(
  raw: string,
  questionKeys: Map<string, string>,
): string | undefined {
  let source = raw.trim();
  if (!source || isConstantTrue(source)) return undefined;
  source = source.replace(/\.NAOK\b/gi, "");
  let invalid = false;

  const resolve = (name: string): string | undefined => questionKeys.get(name) ?? questionKeys.get(name.toLowerCase());
  source = source.replace(
    /(!\s*)?(?:is_empty|isempty)\s*\(\s*([A-Za-z_][\w]*)\s*\)/gi,
    (_match, negated: string | undefined, name: string) => {
      const key = resolve(name);
      if (!key) {
        invalid = true;
        return _match;
      }
      return `${negated ? "notEmpty" : "empty"}(${key})`;
    },
  );
  if (invalid) return undefined;

  const keywords = new Set(["and", "or", "not", "true", "false", "div", "mod", "xor"]);
  let output = "";
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "'" || char === '"') {
      const quote = char;
      let end = index + 1;
      let value = "";
      while (end < source.length) {
        const current = source[end]!;
        if (current === "\\" && end + 1 < source.length) {
          value += source[end + 1]!;
          end += 2;
          continue;
        }
        if (current === quote) break;
        value += current;
        end += 1;
      }
      output += `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
      index = end + 1;
      continue;
    }
    if (source.startsWith("&&", index)) {
      output += " and ";
      index += 2;
      continue;
    }
    if (source.startsWith("||", index)) {
      output += " or ";
      index += 2;
      continue;
    }
    if (
      source.startsWith("==", index) ||
      source.startsWith("!=", index) ||
      source.startsWith(">=", index) ||
      source.startsWith("<=", index)
    ) {
      output += source.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (char === "=" && source[index + 1] !== "=") {
      output += "==";
      index += 1;
      continue;
    }
    if (char === "<" || char === ">") {
      output += char;
      index += 1;
      continue;
    }
    const identMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index));
    if (identMatch) {
      const identifier = identMatch[0];
      let after = index + identifier.length;
      while (after < source.length && /\s/.test(source[after]!)) after += 1;
      const isCall = source[after] === "(";
      const lower = identifier.toLowerCase();
      if (!isCall) {
        if (keywords.has(lower)) {
          output += lower;
          index += identifier.length;
          continue;
        }
        const key = resolve(identifier);
        if (!key) return undefined;
        output += key;
        index += identifier.length;
        continue;
      }
      output += identifier;
      index += identifier.length;
      continue;
    }
    output += char;
    index += 1;
  }
  const expression = output.replace(/\s+/g, " ").trim();
  if (!expression) return undefined;
  const compiled = compileCrownFormula(expression);
  if (compiled.error) return undefined;
  for (const fn of compiled.functions) {
    if (!isCrownBuiltinFunction(fn)) return undefined;
  }
  return expression;
}

export function convertLimeSurvey(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("limesurvey", options);
  if (typeof input !== "string") {
    throw new Error("LimeSurvey imports must be a .lss XML survey structure document.");
  }
  const doc = parseXmlDocument(input);
  if (!xmlFindFirst(doc, "surveys") || !xmlFindFirst(doc, "questions")) {
    throw new Error("LimeSurvey .lss document must contain surveys and questions tables.");
  }

  const surveys = rowsFromTable(doc, "surveys");
  const surveyRow = surveys[0] ?? {};
  const languageRows = rowsFromTable(doc, "surveys_languagesettings");
  const languagesNode = xmlFindFirst(doc, "languages");
  const languages = (languagesNode ? xmlChildElements(languagesNode).map((node) => text(xmlRawText(node))) : []).filter(Boolean);
  const languageSettings =
    languageRows.find((row) => text(row.surveyls_language) === text(surveyRow.lang)) ?? languageRows[0] ?? {};
  const selectedLanguage = text(surveyRow.lang) || text(languageSettings.surveyls_language) || languages[0] || "en";
  const sid = text(surveyRow.sid) || "limesurvey-survey";
  const title =
    plainText(languageSettings.surveyls_title) ||
    plainText(languageSettings.surveyls_name) ||
    `Imported LimeSurvey survey ${sid}`;
  const description = plainText(languageSettings.surveyls_description);
  if (!languageRows.length && !plainText(languageSettings.surveyls_title)) {
    importerIssue(
      ctx,
      "limesurvey-language-settings-missing",
      "LimeSurvey export did not contain a surveys_languagesettings title; the survey id was used as its title.",
      "surveys_languagesettings",
    );
  }

  if (languages.length > 1) {
    importerIssue(
      ctx,
      "limesurvey-multi-language-preserved",
      `LimeSurvey survey defines ${languages.length} languages; "${selectedLanguage}" was imported and other translations are preserved in extensions.`,
      "languages",
    );
  }
  const welcome = plainText(languageSettings.surveyls_welcome);
  const endText = plainText(languageSettings.surveyls_endtext);
  if (welcome || endText) {
    importerIssue(
      ctx,
      "limesurvey-texts-preserved",
      "LimeSurvey welcome/end texts were preserved in extensions; configure CrownForms start/confirmation content separately.",
      "surveys_languagesettings",
    );
  }

  const allQuestionRows = pickLanguage(rowsFromTable(doc, "questions"), selectedLanguage);
  const parentQuestions = allQuestionRows.filter((row) => {
    const parent = text(row.parent_qid);
    return !parent || parent === "0";
  });
  const childQuestionRows = [
    ...allQuestionRows.filter((row) => {
      const parent = text(row.parent_qid);
      return parent && parent !== "0";
    }),
    ...pickLanguage(rowsFromTable(doc, "subquestions"), selectedLanguage).filter((row) => {
      const parent = text(row.parent_qid);
      return parent && parent !== "0";
    }),
  ];
  const answerRows = pickLanguage(rowsFromTable(doc, "answers"), selectedLanguage);
  const attributeRows = rowsFromTable(doc, "question_attributes");
  const conditionRows = rowsFromTable(doc, "conditions");
  const assessmentRows = rowsFromTable(doc, "assessments");
  const groupRows = pickLanguage(rowsFromTable(doc, "groups"), selectedLanguage);

  const questionKeys = new Map<string, string>();
  const qidToKey = new Map<string, string>();
  const usedKeys = new Set<string>();
  const sortedParents = byOrder(parentQuestions, "question_order");
  for (const [index, question] of sortedParents.entries()) {
    const qid = text(question.qid);
    const sourceTitle = text(question.title);
    const key = makeFieldKey(sourceTitle || `q${qid || index + 1}`, usedKeys, `q${index + 1}`);
    if (sourceTitle) {
      questionKeys.set(sourceTitle, key);
      if (!questionKeys.has(sourceTitle.toLowerCase())) questionKeys.set(sourceTitle.toLowerCase(), key);
    }
    if (qid) qidToKey.set(qid, key);
  }

  const answersByQid = new Map<string, FormChoice[]>();
  for (const row of byOrder(answerRows, "sortorder")) {
    const qid = text(row.qid);
    if (!qid) continue;
    const label = plainText(row.answer) || text(row.code) || `Option ${(answersByQid.get(qid)?.length ?? 0) + 1}`;
    const value = choiceValue(text(row.code), label);
    const assessment = finiteNumber(row.assessment_value);
    const choice: FormChoice = {
      label,
      value,
      ...(assessment !== undefined && assessment !== 0 ? { fields: { assessmentValue: assessment } } : {}),
    };
    const list = answersByQid.get(qid) ?? [];
    list.push(choice);
    answersByQid.set(qid, list);
  }

  const subquestionsByParent = new Map<string, FormChoice[]>();
  const seenSubIds = new Set<string>();
  for (const row of byOrder(childQuestionRows, "question_order")) {
    const parent = text(row.parent_qid);
    const rowId = text(row.qid);
    if (!parent || (rowId && seenSubIds.has(rowId))) continue;
    if (rowId) seenSubIds.add(rowId);
    const value = text(row.title) || `row_${(subquestionsByParent.get(parent)?.length ?? 0) + 1}`;
    const label = plainText(row.question) || value;
    const list = subquestionsByParent.get(parent) ?? [];
    list.push({ label, value });
    subquestionsByParent.set(parent, list);
  }

  const attributesByQid = new Map<string, Record<string, string>>();
  for (const row of attributeRows) {
    const qid = text(row.qid);
    const attribute = text(row.attribute);
    if (!qid || !attribute) continue;
    const rowLanguage = text(row.language);
    if (rowLanguage && rowLanguage !== selectedLanguage) continue;
    const existing = attributesByQid.get(qid) ?? {};
    existing[attribute] = text(row.value);
    attributesByQid.set(qid, existing);
  }

  const conditionsByQid = new Map<string, Array<Record<string, string>>>();
  for (const row of conditionRows) {
    const targetQid = text(row.qid);
    if (!targetQid) continue;
    const list = conditionsByQid.get(targetQid) ?? [];
    list.push(row);
    conditionsByQid.set(targetQid, list);
  }

  const mapConditionExpression = (qid: string): string | undefined => {
    const rows = conditionsByQid.get(qid) ?? [];
    if (rows.length === 0) return undefined;
    const parts: string[] = [];
    for (const row of rows) {
      const sourceQid = text(row.cqid) || (/(\d+)$/.exec(text(row.cfieldname))?.[1] ?? "");
      const sourceKey = qidToKey.get(sourceQid);
      const method = text(row.method) || "==";
      if (!sourceKey) return undefined;
      const operator =
        method === "==" || method === "=" ? "==" : ["!=", ">", "<", ">=", "<="].includes(method) ? method : undefined;
      if (!operator) return undefined;
      const value = text(row.value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      parts.push(`${sourceKey} ${operator} '${value}'`);
    }
    const expression = parts.join(" and ");
    const compiled = compileCrownFormula(expression);
    return compiled.error ? undefined : expression;
  };

  const mapQuestion = (row: Record<string, string>, key: string): FormField => {
    const qid = text(row.qid);
    const typeCode = text(row.type);
    const label = plainText(row.question) || text(row.title) || `Question ${qid || key}`;
    const hint = plainText(row.help) || undefined;
    const required = text(row.mandatory).toUpperCase() === "Y";
    const attrs = attributesByQid.get(qid) ?? {};
    const answers = answersByQid.get(qid) ?? [];
    const subquestions = subquestionsByParent.get(qid) ?? [];
    const extension = {
      limesurvey: {
        qid: qid || undefined,
        type: typeCode,
        title: text(row.title) || undefined,
        required,
        attributes: attrs,
        raw: row,
      },
    };
    const common: Partial<FormField> = {
      ...(hint ? { hint } : {}),
      required,
      extensions: extension,
    };
    if (text(attrs.hidden).toLowerCase() === "1" || text(row.hidden).toLowerCase() === "1") common.hidden = true;

    const logicAttributes = [
      "array_filter",
      "array_filter_exclude",
      "random_order",
      "em_validation_q",
      "em_validation_q_tip",
      "min_answers",
      "max_answers",
      "slider_layout",
      "statistics_showgraph",
    ];
    for (const attribute of logicAttributes) {
      if (attrs[attribute] !== undefined && attrs[attribute] !== "") {
        importerIssue(
          ctx,
          "limesurvey-question-attributes-preserved",
          `LimeSurvey question attribute "${attribute}" on "${label}" was preserved in extensions and not enforced.`,
          `questions.${key}.${attribute}`,
        );
      }
    }

    const emptyChoices = (): FormChoice[] => {
      if (answers.length > 0) return answers;
      importerIssue(
        ctx,
        "limesurvey-choices-missing",
        `LimeSurvey question "${label}" (${typeCode}) did not include answer rows; converted without options.`,
        `questions.${key}`,
      );
      return [];
    };

    let field: FormField;
    switch (typeCode) {
      case "S":
        field = baseField(key, "text", label, common);
        break;
      case "T":
      case "U":
        field = baseField(key, "textarea", label, common);
        break;
      case "N":
        field = baseField(key, "number", label, common);
        break;
      case "D":
        field = baseField(key, "date", label, common);
        break;
      case "L":
        field = baseField(key, "radio", label, { ...common, options: emptyChoices() });
        break;
      case "!":
        field = baseField(key, "select", label, { ...common, options: emptyChoices() });
        break;
      case "O":
        importerIssue(
          ctx,
          "limesurvey-comment-preserved",
          `LimeSurvey list-with-comment question "${label}" was converted to radio choices; comment metadata is preserved in extensions.`,
          `questions.${key}`,
        );
        field = baseField(key, "radio", label, { ...common, options: emptyChoices() });
        break;
      case "M":
        field = baseField(key, "checkboxes", label, {
          ...common,
          multiple: true,
          options: answers.length > 0 ? answers : subquestions,
        });
        break;
      case "P":
        importerIssue(
          ctx,
          "limesurvey-comment-preserved",
          `LimeSurvey multiple-choice-with-comments question "${label}" was converted to checkboxes; comment metadata is preserved in extensions.`,
          `questions.${key}`,
        );
        field = baseField(key, "checkboxes", label, {
          ...common,
          multiple: true,
          options: answers.length > 0 ? answers : subquestions,
        });
        break;
      case "Y":
        field = baseField(key, "radio", label, {
          ...common,
          options:
            answers.length > 0
              ? answers
              : [
                  { label: "Yes", value: "Y" },
                  { label: "No", value: "N" },
                ],
        });
        break;
      case "G":
        field = baseField(key, "select", label, {
          ...common,
          options:
            answers.length > 0
              ? answers
              : [
                  { label: "Male", value: "M" },
                  { label: "Female", value: "F" },
                  { label: "No answer", value: "N" },
                ],
        });
        break;
      case "R":
        field = baseField(key, "ranking", label, {
          ...common,
          options: answers.length > 0 ? answers : subquestions,
        });
        break;
      case "F":
      case "H":
      case "1": {
        if (subquestions.length === 0 || (answers.length === 0 && typeCode !== "1")) {
          importerIssue(
            ctx,
            "limesurvey-matrix-incomplete",
            `LimeSurvey array question "${label}" (${typeCode}) was missing subquestions or answer scales; converted to text with raw data preserved.`,
            `questions.${key}`,
          );
          field = baseField(key, "text", label, common);
          break;
        }
        if (typeCode === "1") {
          importerIssue(
            ctx,
            "limesurvey-dual-scale-preserved",
            `LimeSurvey dual-scale array "${label}" was mapped to a matrix; the second scale is preserved in extensions.`,
            `questions.${key}`,
          );
        }
        field = baseField(key, "matrix", label, {
          ...common,
          matrix: { rows: subquestions, columns: answers, multiple: typeCode === "1" },
        });
        break;
      }
      case "K":
      case "Q": {
        if (subquestions.length === 0) {
          importerIssue(
            ctx,
            "limesurvey-subquestions-missing",
            `LimeSurvey multi-part question "${label}" (${typeCode}) did not include subquestions; converted to a single ${typeCode === "K" ? "number" : "text"} field.`,
            `questions.${key}`,
          );
          field = baseField(key, typeCode === "K" ? "number" : "text", label, common);
          break;
        }
        const children: FormField[] = subquestions.map((subquestion, index) => {
          const childKey = makeFieldKey(`${key}_${subquestion.value}`, usedKeys, `${key}_${index + 1}`);
          return baseField(childKey, typeCode === "K" ? "number" : "text", subquestion.label || subquestion.value);
        });
        field = baseField(key, "group", label, { ...common, children });
        break;
      }
      case "X": {
        const content = label;
        field = baseField(key, "static", content, { ...common, content });
        break;
      }
      case "*":
        importerIssue(
          ctx,
          "limesurvey-equation-preserved",
          `LimeSurvey equation question "${label}" was converted to a calculated field; equation metadata is preserved in extensions.`,
          `questions.${key}`,
        );
        field = baseField(key, "calculated", label, common);
        break;
      case "|":
        field = baseField(key, "file", label, common);
        break;
      case ":":
        field = baseField(key, "signature", label, common);
        break;
      case "I":
        importerIssue(
          ctx,
          "limesurvey-language-switch-preserved",
          `LimeSurvey language switch "${label}" was converted to a static block.`,
          `questions.${key}`,
        );
        field = baseField(key, "static", label, { ...common, content: label });
        break;
      default:
        importerIssue(
          ctx,
          "limesurvey-question-type-unmapped",
          `LimeSurvey question type "${typeCode || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
          `questions.${key}`,
        );
        field = baseField(key, "text", label, common);
        break;
    }

    const relevanceRaw = text(row.relevance);
    if (relevanceRaw && !isConstantTrue(relevanceRaw)) {
      const translated = translateLimeSurveyExpression(relevanceRaw, questionKeys);
      if (translated) {
        field.visibleWhen = translated;
      } else {
        importerIssue(
          ctx,
          "limesurvey-relevance-preserved",
          `Relevance expression on "${label}" could not be translated; it is preserved in extensions.`,
          `questions.${key}.relevance`,
        );
      }
    }

    const conditions = conditionsByQid.get(qid);
    if (conditions && conditions.length > 0) {
      const limesurveyExt = isRecord(field.extensions?.limesurvey) ? field.extensions!.limesurvey : {};
      field.extensions = {
        ...(field.extensions ?? {}),
        limesurvey: { ...(isRecord(limesurveyExt) ? limesurveyExt : {}), conditions },
      };
      if (!field.visibleWhen) {
        const translated = mapConditionExpression(qid);
        if (translated) {
          field.visibleWhen = translated;
          importerIssue(
            ctx,
            "limesurvey-conditions-mapped",
            `LimeSurvey conditions on "${label}" were mapped to a visibility expression; review the translated logic.`,
            `questions.${key}.conditions`,
          );
        } else {
          importerIssue(
            ctx,
            "limesurvey-conditions-preserved",
            `LimeSurvey conditions on "${label}" could not be translated; they are preserved in extensions.`,
            `questions.${key}.conditions`,
          );
        }
      }
    }
    return field;
  };

  const groupDefinitions = byOrder(groupRows, "group_order")
    .map((row, index) => {
      const gid = text(row.gid) || `group-${index + 1}`;
      return { gid, row, index };
    });
  const seenGids = new Set(groupDefinitions.map((group) => group.gid));
  for (const question of sortedParents) {
    const gid = text(question.gid) || "0";
    if (!seenGids.has(gid)) {
      seenGids.add(gid);
      groupDefinitions.push({ gid, row: {}, index: groupDefinitions.length });
    }
  }

  const sections: FormSection[] = [];
  for (const group of groupDefinitions) {
    const groupTitle =
      plainText(group.row.group_name) || plainText(group.row.name) || (group.gid === "0" ? "General" : `Group ${group.index + 1}`);
    const groupDescription = plainText(group.row.description);
    const groupQuestions = sortedParents
      .filter((question) => (text(question.gid) || "0") === group.gid)
      .sort((a, b) => (finiteNumber(a.question_order) ?? 0) - (finiteNumber(b.question_order) ?? 0));
    const fields = groupQuestions
      .map((question) => qidToKey.get(text(question.qid)))
      .filter((key): key is string => Boolean(key))
      .map((key) => {
        const question = sortedParents.find((row) => qidToKey.get(text(row.qid)) === key)!;
        return mapQuestion(question, key);
      });
    sections.push(
      makeSection(safeSlug(`group_${group.gid}`, `group-${group.index + 1}`), groupTitle, fields, {
        ...(groupDescription ? { description: groupDescription } : {}),
      }),
    );
  }
  if (sections.length === 0) {
    importerIssue(ctx, "limesurvey-no-sections", "LimeSurvey export did not contain any question groups or questions.");
  }

  if (assessmentRows.length > 0) {
    importerIssue(
      ctx,
      "limesurvey-assessments-preserved",
      "LimeSurvey assessment/scoring rules were preserved in extensions; CrownForms does not enforce them automatically.",
      "assessments",
    );
  }
  const quotaNodes = ["quota", "quota_members", "quota_languagesettings"].filter((name) => xmlFindFirst(doc, name));
  if (quotaNodes.length > 0) {
    importerIssue(
      ctx,
      "limesurvey-quotas-preserved",
      "LimeSurvey quotas were preserved in extensions; configure equivalent CrownForms limits or flow conditions separately.",
      quotaNodes.join(","),
    );
  }

  const form = makeBaseForm({
    id: safeSlug(sid, "limesurvey-survey"),
    name: title,
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, {
    sourceId: sid,
    sourceName: title,
    extensionKey: "limesurvey",
  });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.limesurvey) ? existingExtensions.limesurvey : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      limesurvey: {
        ...existing,
        sid,
        language: selectedLanguage,
        ...(languages.length > 0 ? { languages } : {}),
        ...(text(surveyRow.template) ? { template: text(surveyRow.template) } : {}),
        ...(text(surveyRow.format) ? { format: text(surveyRow.format) } : {}),
        ...(text(surveyRow.anonymized) ? { anonymized: text(surveyRow.anonymized) } : {}),
        ...(text(surveyRow.active) ? { active: text(surveyRow.active) } : {}),
        languagesettings: languageSettings,
        ...(welcome ? { welcome } : {}),
        ...(endText ? { endText } : {}),
        rawSurvey: surveyRow,
        rawGroups: groupRows,
        rawQuestions: allQuestionRows,
        rawAnswers: answerRows,
        rawSubquestions: childQuestionRows,
        rawConditions: conditionRows,
        rawAssessments: assessmentRows,
        questionCount: sortedParents.length,
        groupCount: groupRows.length,
      },
    },
  };
  return result;
}
