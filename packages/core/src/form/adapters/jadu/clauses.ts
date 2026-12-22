import {
  asRecord,
  isNumericText,
  lookupAnswerReference,
  lookupQuestionKey,
  parseJsonValue,
  quoteCrown,
  textValue,
  type JaduRegistry,
} from "./model";

/* -------------------------------------------------------------------------- */
/* Jadu clauses → Crown Expression                                            */
/* -------------------------------------------------------------------------- */
export function comparisonExpression(left: string, operator: string | null | undefined, right?: unknown, rightTwo?: unknown): string | null {
  const op = (operator ?? "").trim().toLowerCase();
  if (!op) return null;
  const literalText = right === null || right === undefined ? "" : String(right);
  const literal = quoteCrown(literalText);
  const numericLiteral = isNumericText(literalText) ? literalText.trim() : null;
  switch (op.replace(/\s+/g, " ")) {
    case "equal":
    case "equals":
    case "is equal to":
    case "=":
    case "==":
      return `text(${left}) == ${quoteCrown(literalText)}`;
    case "not equal":
    case "not equals":
    case "is not equal to":
    case "!=":
    case "<>":
      return `text(${left}) != ${quoteCrown(literalText)}`;
    case "greater than":
    case "is greater than":
      return numericLiteral !== null ? `number(${left}) > ${numericLiteral}` : `text(${left}) > ${literal}`;
    case "greater equal":
    case "greater than or equal":
    case "greater than or equal to":
    case "is greater than or equal to":
      return numericLiteral !== null ? `number(${left}) >= ${numericLiteral}` : `text(${left}) >= ${literal}`;
    case "less than":
    case "is less than":
      return numericLiteral !== null ? `number(${left}) < ${numericLiteral}` : `text(${left}) < ${literal}`;
    case "less equal":
    case "less than or equal":
    case "less than or equal to":
    case "is less than or equal to":
      return numericLiteral !== null ? `number(${left}) <= ${numericLiteral}` : `text(${left}) <= ${literal}`;
    case "between":
      if (numericLiteral === null || rightTwo === null || rightTwo === undefined) return null;
      return `(number(${left}) >= ${numericLiteral} and number(${left}) <= ${String(rightTwo).trim()})`;
    case "contains":
    case "selection contains":
      return `contains(${left}, ${literal})`;
    case "not contains":
    case "does not contain":
      return `not (contains(${left}, ${literal}))`;
    case "icontains":
      return `contains(${left}, ${literal}, true)`;
    case "was answered":
    case "is answered":
    case "answered":
    case "is not empty":
      return `notEmpty(${left})`;
    case "was not answered":
    case "is not answered":
    case "not answered":
    case "is empty":
      return `empty(${left})`;
    case "matches":
      return `matches(${left}, ${literal})`;
    case "in":
      return `text(${left}) in ${literal}`;
    default:
      return null;
  }
}

export function combineConditions(parts: string[], mode: "and" | "or"): string {
  if (parts.length === 1) return parts[0]!;
  return `(${parts.map((part) => `(${part})`).join(` ${mode} `)})`;
}

export function clauseTypeName(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "";
  const lower = value.toLowerCase();
  if (lower.includes("questionclause")) return "question";
  if (lower.includes("pageclause")) return "page";
  if (lower.includes("channelclause")) return "channel";
  if (lower.includes("signedin") || lower.includes("signed-in") || lower.includes("onbehalf") || lower.includes("administrator")) return "signedin";
  if (lower.includes("usertype") || lower.includes("userclause") || lower.includes("userrole")) return "user";
  if (lower.includes("dayclause") || lower.includes("dayofweek") || lower.includes("weekdayclause")) return "day";
  if (lower.includes("timeclause")) return "time";
  if (lower.includes("dateclause")) return "date";
  if (lower === "date" || lower === "day" || lower === "time" || lower === "usertype") return lower;
  // Legacy hashed clause identifiers from public Jadu library exports.
  if (lower === "002ff598115d84595ffeee6219cb5c03d3a1d4a6") return "question";
  if (lower === "fb06270f7c212baabc8749ffc36e49dc8f321548") return "page";
  if (lower === "66d31946de2a6716a133eaf6f4029ef227310866") return "channel";
  return "unknown";
}

export function resolveClauseReference(raw: unknown, registry: JaduRegistry): string | undefined {
  const payload = asRecord(typeof raw === "string" ? parseJsonValue(raw) : raw);
  if (payload) {
    const refValue = textValue(payload.value) ?? "";
    const refType = (textValue(payload.type) ?? "answer").toLowerCase();
    if (refType === "logic") return registry.logicById.get(refValue) ?? registry.logicByName.get(refValue);
    if (refType === "answer" || refType === "question") return lookupAnswerReference(registry, refValue);
    return undefined;
  }
  if (typeof raw === "string" && raw.trim() !== "") return lookupAnswerReference(registry, raw.trim());
  return undefined;
}

export function clauseDataRecord(rawData: unknown): Record<string, unknown> | undefined {
  if (typeof rawData === "string") {
    const parsed = asRecord(parseJsonValue(rawData));
    if (parsed) return parsed;
    const trimmed = rawData.trim();
    return trimmed ? { value: trimmed } : undefined;
  }
  return asRecord(rawData);
}

export function clauseFieldKey(record: Record<string, unknown>, registry: JaduRegistry): string | undefined {
  for (const key of ["question", "questionName", "field", "questionReference", "dateQuestion", "answerQuestion"]) {
    const raw = record[key];
    if (raw === null || raw === undefined || raw === "") continue;
    const direct = resolveClauseReference(raw, registry);
    if (direct) return direct;
    const name = textValue(raw);
    if (!name) continue;
    const byName = lookupQuestionKey(registry, {
      questionName: name,
      pageId: textValue(record.pageID) ?? textValue(record.questionPageID),
      sectionName: textValue(record.sectionName),
    });
    if (byName) return byName;
  }
  return undefined;
}

export function translateQuestionClauseData(
  rawData: unknown,
  registry: JaduRegistry,
  fallbackPageId?: string,
  fallbackSection?: string,
): string | null {
  const data = asRecord(typeof rawData === "string" ? parseJsonValue(rawData) : rawData);
  if (!data) return null;
  const rawQuestion = data.question;
  const questionPayload = typeof rawQuestion === "string" ? asRecord(parseJsonValue(rawQuestion)) : asRecord(rawQuestion);
  let key: string | undefined;
  if (questionPayload) {
    const refValue = textValue(questionPayload.value) ?? "";
    const refType = textValue(questionPayload.type) ?? "answer";
    if (refType === "logic") {
      key = registry.logicById.get(refValue) ?? registry.logicByName.get(refValue);
    } else if (refType === "answer" || refType === "question") {
      key = lookupAnswerReference(registry, refValue);
    } else if (refType === "static" || refType === "staticText") {
      key = undefined;
    }
  } else if (typeof rawQuestion === "string" && rawQuestion.trim() !== "") {
    key = lookupAnswerReference(registry, rawQuestion.trim());
  }
  if (!key) {
    // Composite fields can also appear as separate keys.
    key = lookupQuestionKey(registry, { questionName: textValue(data.questionName), pageId: textValue(data.pageID) ?? fallbackPageId, sectionName: textValue(data.sectionName) ?? fallbackSection });
  }
  if (!key) return null;
  const action = textValue(data.action) ?? textValue(data.operator) ?? "";
  const answer = data.answer ?? data.value ?? data.literalValue ?? data.conditionLiteralValue;
  return comparisonExpression(key, action, answer);
}

export interface ClauseOperand {
  expression: string;
  normalized: string;
  isField: boolean;
}

export function normalizedDateExpression(expression: string): string {
  return `formatDate(${expression}, 'yyyy-MM-dd')`;
}

export function normalizeTimeLiteral(value: string): string {
  const trimmed = value.trim();
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(trimmed);
  if (!match) return trimmed;
  return `${match[1]!.padStart(2, "0")}:${match[2]}`;
}

export function isTodayToken(value: string): boolean {
  return ["today", "current", "currentdate", "current date", "currenttime", "current time", "now"].includes(value.trim().toLowerCase());
}

export function dateOperandFromRaw(raw: unknown, registry: JaduRegistry): ClauseOperand | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const parsed = asRecord(parseJsonValue(trimmed));
    if (parsed) return dateOperandFromRaw(parsed, registry);
    if (isTodayToken(trimmed)) {
      return { expression: "today()", normalized: normalizedDateExpression("today()"), isField: false };
    }
    const field = lookupAnswerReference(registry, trimmed);
    if (field) return { expression: field, normalized: normalizedDateExpression(field), isField: true };
    return { expression: quoteCrown(trimmed), normalized: normalizedDateExpression(quoteCrown(trimmed)), isField: false };
  }
  const record = asRecord(raw);
  if (!record) return undefined;
  const type = (textValue(record.type) ?? textValue(record.sourceType) ?? "").toLowerCase();
  if (["answer", "question", "field", "logic", "questionresponse"].includes(type)) {
    const key = resolveClauseReference(record, registry);
    if (key) return { expression: key, normalized: normalizedDateExpression(key), isField: true };
  }
  if (type === "today" || type === "current" || type === "currentdate" || type === "now") {
    return { expression: "today()", normalized: normalizedDateExpression("today()"), isField: false };
  }
  const field = clauseFieldKey(record, registry);
  if (field) return { expression: field, normalized: normalizedDateExpression(field), isField: true };
  if (type === "static" || type === "statictext" || type === "literal" || type === "specificdate" || type === "date") {
    const literal = textValue(record.value) ?? textValue(record.date) ?? textValue(record.literalValue) ?? "";
    return { expression: quoteCrown(literal), normalized: normalizedDateExpression(quoteCrown(literal)), isField: false };
  }
  return dateOperandFromRaw(record.value ?? record.date ?? record.dateValue ?? record.literalValue ?? record.answer, registry);
}

export function timeOperandFromRaw(raw: unknown, registry: JaduRegistry): ClauseOperand | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const parsed = asRecord(parseJsonValue(trimmed));
    if (parsed) return timeOperandFromRaw(parsed, registry);
    if (isTodayToken(trimmed)) {
      const nowExpression = "formatDate(now(), 'HH:mm')";
      return { expression: nowExpression, normalized: nowExpression, isField: false };
    }
    const field = lookupAnswerReference(registry, trimmed);
    if (field) return { expression: field, normalized: field, isField: true };
    const literal = quoteCrown(normalizeTimeLiteral(trimmed));
    return { expression: literal, normalized: literal, isField: false };
  }
  const record = asRecord(raw);
  if (!record) return undefined;
  const type = (textValue(record.type) ?? textValue(record.sourceType) ?? "").toLowerCase();
  if (["answer", "question", "field", "logic", "questionresponse"].includes(type)) {
    const key = resolveClauseReference(record, registry);
    if (key) return { expression: key, normalized: key, isField: true };
  }
  if (type === "today" || type === "current" || type === "currenttime" || type === "now") {
    const nowExpression = "formatDate(now(), 'HH:mm')";
    return { expression: nowExpression, normalized: nowExpression, isField: false };
  }
  const field = clauseFieldKey(record, registry);
  if (field) return { expression: field, normalized: field, isField: true };
  return timeOperandFromRaw(record.value ?? record.time ?? record.timeValue ?? record.literalValue ?? record.answer, registry);
}

export function normalizeDayName(raw: string): string | undefined {
  const lower = raw.trim().toLowerCase().replace(/\.$/, "");
  const full = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  if (full.includes(lower)) return lower;
  const short: Record<string, string> = {
    sun: "sunday",
    mon: "monday",
    tue: "tuesday",
    tues: "tuesday",
    wed: "wednesday",
    thu: "thursday",
    thur: "thursday",
    thurs: "thursday",
    fri: "friday",
    sat: "saturday",
  };
  if (short[lower]) return short[lower]!;
  if (/^[0-7]$/.test(lower)) {
    const n = Number(lower);
    return n === 0 || n === 7 ? "sunday" : full[n]!;
  }
  return undefined;
}

export function dayNamesFromRaw(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.flatMap((entry) => dayNamesFromRaw(entry));
  const text = textValue(raw);
  if (!text) return [];
  const parts = text.split(/[,\s]+/).map((part) => part.trim()).filter(Boolean);
  const names: string[] = [];
  for (const part of parts) {
    const name = normalizeDayName(part);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function comparisonOperatorSymbol(operator: string): string | null {
  const op = operator.trim().toLowerCase().replace(/\s+/g, " ");
  if (["equal", "equals", "is", "is equal to", "on", "=", "==", "matches"].includes(op)) return "==";
  if (["not equal", "not equals", "is not", "is not equal to", "not", "!=", "<>", "does not equal"].includes(op)) return "!=";
  if (["before", "is before", "earlier than", "is earlier than", "less than", "is less than", "prior to", "<"].includes(op)) return "<";
  if (["after", "is after", "later than", "is later than", "greater than", "is greater than", ">"].includes(op)) return ">";
  if (["on or before", "before or equal", "before or on", "less than or equal", "less than or equal to", "less equal", "is less than or equal to", "is on or before", "<="].includes(op)) return "<=";
  if (["on or after", "after or equal", "after or on", "greater than or equal", "greater than or equal to", "greater equal", "is greater than or equal to", "is on or after", ">="].includes(op)) return ">=";
  if (op === "between") return "between";
  if (["was answered", "is answered", "answered", "is not empty"].includes(op)) return "notEmpty";
  if (["was not answered", "is not answered", "not answered", "is empty"].includes(op)) return "empty";
  return null;
}

export function translateDateClauseData(data: Record<string, unknown>, registry: JaduRegistry): string | null {
  if (data.day !== undefined || data.dayOfWeek !== undefined || data.weekday !== undefined) {
    return translateDayClauseData(data, registry);
  }
  const questionKey = clauseFieldKey(data, registry);
  const operatorRaw = textValue(data.action) ?? textValue(data.operator) ?? textValue(data.conditionOperator) ?? "";
  const symbol = comparisonOperatorSymbol(operatorRaw);
  if (!symbol) return null;

  const dateCandidate = data.date ?? data.dateValue ?? data.subject ?? data.startDate;
  let left: ClauseOperand | undefined;
  let rightRaw: unknown;
  let rightTwoRaw: unknown;

  if (questionKey) {
    left = { expression: questionKey, normalized: normalizedDateExpression(questionKey), isField: true };
    rightRaw = data.answer ?? data.value ?? data.literalValue ?? data.compareDate ?? data.targetDate ?? data.dateValue ?? data.conditionLiteralValue ?? data.valueTwo;
    rightTwoRaw = data.valueTwo ?? data.literalValueTwo ?? data.answerTwo ?? data.endDate ?? data.toDate ?? data.conditionLiteralValueTwo;
    if (rightRaw === data.valueTwo && data.answer === undefined && data.value === undefined && data.literalValue === undefined && data.compareDate === undefined && data.targetDate === undefined && data.dateValue === undefined && data.conditionLiteralValue === undefined) {
      rightTwoRaw = undefined;
    }
  } else if (dateCandidate !== undefined) {
    left = dateOperandFromRaw(dateCandidate, registry);
    rightRaw = data.answer ?? data.value ?? data.literalValue ?? data.compareDate ?? data.targetDate ?? data.valueTwo ?? data.conditionLiteralValue;
    rightTwoRaw = data.valueTwo ?? data.literalValueTwo ?? data.answerTwo ?? data.endDate ?? data.toDate ?? data.conditionLiteralValueTwo;
    if (rightRaw === data.valueTwo && data.answer === undefined && data.value === undefined && data.literalValue === undefined && data.compareDate === undefined && data.targetDate === undefined && data.conditionLiteralValue === undefined) {
      rightTwoRaw = undefined;
    }
  } else {
    left = { expression: "today()", normalized: normalizedDateExpression("today()"), isField: false };
    rightRaw = data.answer ?? data.value ?? data.literalValue ?? data.compareDate ?? data.targetDate ?? data.conditionLiteralValue;
    rightTwoRaw = data.valueTwo ?? data.literalValueTwo ?? data.answerTwo ?? data.endDate ?? data.toDate ?? data.conditionLiteralValueTwo;
  }
  if (!left) return null;

  if (symbol === "empty") return `empty(${left.expression})`;
  if (symbol === "notEmpty") return `notEmpty(${left.expression})`;

  const right = rightRaw !== undefined ? dateOperandFromRaw(rightRaw, registry) : undefined;
  const rightTwo = rightTwoRaw !== undefined ? dateOperandFromRaw(rightTwoRaw, registry) : undefined;
  if (symbol === "between") {
    if (!right || !rightTwo) return null;
    return `(${left.normalized} >= ${right.normalized} and ${left.normalized} <= ${rightTwo.normalized})`;
  }
  const resolvedRight =
    right ??
    (symbol === "==" || symbol === "!=" || symbol === "<" || symbol === "<=" || symbol === ">" || symbol === ">="
      ? { expression: "today()", normalized: normalizedDateExpression("today()"), isField: false }
      : undefined);
  if (!resolvedRight) return null;
  return `${left.normalized} ${symbol} ${resolvedRight.normalized}`;
}

export function translateDayClauseData(data: Record<string, unknown>, registry: JaduRegistry): string | null {
  const field = clauseFieldKey(data, registry);
  let subject = "lower(dayName(today()))";
  if (field) {
    subject = `lower(dayName(${field}))`;
  } else {
    const dateCandidate = data.date ?? data.dateValue ?? data.subject;
    if (dateCandidate !== undefined) {
      const operand = dateOperandFromRaw(dateCandidate, registry);
      if (operand) subject = `lower(dayName(${operand.expression}))`;
    }
  }
  const rawValues = data.day ?? data.dayOfWeek ?? data.weekday ?? data.days ?? data.value ?? data.answer ?? data.literalValue;
  const names = dayNamesFromRaw(rawValues);
  if (names.length === 0) return null;
  const operatorRaw = textValue(data.action) ?? textValue(data.operator) ?? textValue(data.conditionOperator) ?? "";
  const symbol = comparisonOperatorSymbol(operatorRaw);
  if (symbol === "empty") return `empty(${subject})`;
  if (symbol === "notEmpty") return `notEmpty(${subject})`;
  const negated = symbol === "!=";
  if (symbol !== null && symbol !== "==" && symbol !== "!=") return null;
  const parts = names.map((name) => `${subject} ${negated ? "!=" : "=="} ${quoteCrown(name)}`);
  return negated ? combineConditions(parts, "and") : combineConditions(parts, "or");
}

export function translateTimeClauseData(data: Record<string, unknown>, registry: JaduRegistry): string | null {
  const field = clauseFieldKey(data, registry);
  const nowExpression = "formatDate(now(), 'HH:mm')";
  const left: ClauseOperand = field
    ? { expression: field, normalized: field, isField: true }
    : { expression: nowExpression, normalized: nowExpression, isField: false };
  const operatorRaw = textValue(data.action) ?? textValue(data.operator) ?? textValue(data.conditionOperator) ?? "";
  const symbol = comparisonOperatorSymbol(operatorRaw);
  if (!symbol) return null;
  if (symbol === "empty") return `empty(${left.expression})`;
  if (symbol === "notEmpty") return `notEmpty(${left.expression})`;
  const rightRaw = data.answer ?? data.value ?? data.time ?? data.timeValue ?? data.literalValue ?? data.compareTime ?? data.conditionLiteralValue;
  const right = rightRaw !== undefined ? timeOperandFromRaw(rightRaw, registry) : undefined;
  const resolvedRight = right ?? (symbol === "==" || symbol === "!=" || symbol === "<" || symbol === "<=" || symbol === ">" || symbol === ">=" ? { expression: nowExpression, normalized: nowExpression, isField: false } : undefined);
  if (!resolvedRight) return null;
  if (symbol === "between") return null;
  return `${left.normalized} ${symbol} ${resolvedRight.normalized}`;
}

export function translateClause(clauseType: string | null | undefined, rawData: unknown, registry: JaduRegistry): string | null {
  const name = clauseTypeName(clauseType);
  if (name === "question") return translateQuestionClauseData(rawData, registry);
  const data = clauseDataRecord(rawData);
  if (!data) return null;
  if (name === "date") return translateDateClauseData(data, registry);
  if (name === "day") return translateDayClauseData(data, registry);
  if (name === "time") return translateTimeClauseData(data, registry);
  return null;
}
