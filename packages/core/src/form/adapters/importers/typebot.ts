import type { ConversionResult, FormChoice, FormDefinition, FormField, FormSection, FormStage } from "../../model/types";
import {
  asArray,
  asRecord,
  baseField,
  bool,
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

interface TypebotVariable {
  id: string;
  name: string;
  value?: unknown;
  isSessionVariable?: boolean;
  raw: Record<string, unknown>;
}

function typebotRoot(input: unknown): Record<string, unknown> | undefined {
  if (!isRecord(input)) return undefined;
  if (isRecord(input.typebot) && Array.isArray(input.typebot.groups)) return input.typebot;
  if (Array.isArray(input.groups)) return input;
  return undefined;
}

/** Detects Typebot JSON exports (v5/v6/v7 graph with groups, blocks, edges, variables). */
export function looksLikeTypebot(value: unknown): boolean {
  const root = typebotRoot(value);
  if (!root) return false;
  const groups = asArray(root.groups).filter(isRecord);
  if (groups.length === 0) return false;
  const blocks = groups.flatMap((group) => asArray(group.blocks).filter(isRecord));
  if (blocks.length === 0) return false;
  const hasTypedBlocks = blocks.some((block) => typeof block.type === "string" && block.type.trim() !== "");
  if (!hasTypedBlocks) return false;
  const typebotMarkers =
    typeof root.id === "string" ||
    typeof root.name === "string" ||
    Array.isArray(root.events) ||
    Array.isArray(root.variables) ||
    Array.isArray(root.edges) ||
    isRecord(root.settings) ||
    isRecord(root.theme) ||
    (isRecord(value) && isRecord(value.typebot));
  const hasTypebotBlockType = blocks.some((block) => {
    const type = text(block.type).toLowerCase();
    return [
      "start",
      "text input",
      "email input",
      "phone number input",
      "number input",
      "url input",
      "date input",
      "time input",
      "rating input",
      "payment input",
      "choice input",
      "picture choice input",
      "file input",
      "cards",
      "text",
      "condition",
      "set variable",
    ].includes(type);
  });
  const hasGroupEdges = groups.some((group) => Array.isArray(group.edges));
  return Boolean(typebotMarkers && (hasTypebotBlockType || hasGroupEdges));
}

function humanizeVariableName(value: string): string {
  const spaced = value
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!spaced) return value;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function typebotTextContent(content: unknown): string {
  if (typeof content === "string") {
    return `<p>${escapeHtml(content).replace(/\r?\n/g, "<br>")}</p>`;
  }
  if (!isRecord(content)) return "";
  if (typeof content.plainText === "string" && content.plainText.trim() !== "") {
    return `<p>${escapeHtml(content.plainText).replace(/\r?\n/g, "<br>")}</p>`;
  }
  if (typeof content.html === "string" && content.html.trim() !== "") return content.html;
  if (typeof content.richText === "string" && content.richText.trim() !== "") return content.richText;
  return "";
}

function typebotVariables(root: Record<string, unknown>): Map<string, TypebotVariable> {
  const map = new Map<string, TypebotVariable>();
  for (const item of asArray(root.variables).filter(isRecord)) {
    const id = text(item.id);
    if (!id) continue;
    map.set(id, {
      id,
      name: text(item.name) || id,
      ...(item.value !== undefined && item.value !== null ? { value: item.value } : {}),
      ...(item.isSessionVariable !== undefined ? { isSessionVariable: bool(item.isSessionVariable) } : {}),
      raw: item,
    });
  }
  return map;
}

function typebotChoiceValue(items: unknown, ctx: ImporterContext, path: string, kind: "choice" | "picture" | "cards"): FormChoice[] {
  const choices: FormChoice[] = [];
  for (const item of asArray(items).filter(isRecord)) {
    if (kind === "choice") {
      const label = text(item.content) || text(item.value) || text(item.id);
      const value = text(item.value) || text(item.content) || text(item.id);
      if (!label && !value) continue;
      const fields: Record<string, unknown> = {};
      if (text(item.id)) fields.typebotItemId = text(item.id);
      const choice: FormChoice = { label: label || value, value: value || label, ...(Object.keys(fields).length > 0 ? { fields } : {}) };
      choices.push(choice);
      if (isRecord(item.displayCondition) && bool(item.displayCondition.isEnabled)) {
        importerIssue(
          ctx,
          "typebot-display-condition-preserved",
          `Choice "${label}" on ${kind === "choice" ? "choice" : kind} block has a display condition; it was preserved in extensions.`,
          `${path}.items`,
        );
      }
      continue;
    }
    if (kind === "picture") {
      const label = text(item.title) || text(item.value) || text(item.id);
      const value = text(item.value) || text(item.title) || text(item.id);
      if (!label && !value) continue;
      const fields: Record<string, unknown> = {};
      if (text(item.pictureSrc)) fields.image = text(item.pictureSrc);
      if (text(item.description)) fields.description = text(item.description);
      if (text(item.id)) fields.typebotItemId = text(item.id);
      choices.push({ label: label || value, value: value || label, ...(Object.keys(fields).length > 0 ? { fields } : {}) });
      continue;
    }
    const label = text(item.title) || text(item.description) || text(item.internalValue) || text(item.id);
    const value = text(item.internalValue) || text(item.title) || text(item.id);
    if (!label && !value) continue;
    const fields: Record<string, unknown> = {};
    if (text(item.imageUrl)) fields.image = text(item.imageUrl);
    if (text(item.description)) fields.description = text(item.description);
    if (text(item.id)) fields.typebotItemId = text(item.id);
    choices.push({ label: label || value, value: value || label, ...(Object.keys(fields).length > 0 ? { fields } : {}) });
  }
  return choices;
}

interface TypebotConversionState {
  ctx: ImporterContext;
  variables: Map<string, TypebotVariable>;
  usedKeys: Set<string>;
  blockCount: number;
}

function typebotBaseLabel(
  block: Record<string, unknown>,
  variable: TypebotVariable | undefined,
  fallback: string,
): string {
  const explicit = text(block.label) || text(block.title);
  if (explicit) return explicit;
  if (variable?.name) return humanizeVariableName(variable.name);
  return fallback;
}

function typebotFieldKey(
  block: Record<string, unknown>,
  variableId: string,
  variable: TypebotVariable | undefined,
  state: TypebotConversionState,
): string {
  return makeFieldKey(
    variable?.name || variableId || text(block.id) || `step-${state.blockCount}`,
    state.usedKeys,
    "field",
  );
}

function typebotStringList(raw: unknown): string[] {
  return asArray(raw)
    .map((item) => text(item))
    .filter(Boolean);
}

function convertTypebotBlock(
  block: Record<string, unknown>,
  state: TypebotConversionState,
  path: string,
): FormField | null {
  const { ctx } = state;
  state.blockCount += 1;
  const type = text(block.type).toLowerCase();
  const blockId = text(block.id) || `block-${state.blockCount}`;
  const options = asRecord(block.options);
  const variableId = text(options.variableId);
  const variable = variableId ? state.variables.get(variableId) : undefined;
  const preserve = (field: FormField, extra: Record<string, unknown> = {}): void => {
    const existing = isRecord(field.extensions?.typebot) ? field.extensions.typebot : {};
    field.extensions = {
      ...(field.extensions ?? {}),
      typebot: {
        ...existing,
        blockId,
        blockType: text(block.type),
        ...(Object.keys(options).length > 0 ? { options } : {}),
        ...(variableId ? { variableId, ...(variable?.name ? { variableName: variable.name } : {}) } : {}),
        raw: block,
        ...extra,
      },
    };
  };
  const applyDefaults = (field: FormField): void => {
    if (variable?.value !== undefined) {
      const value = variable.value;
      if (field.type === "checkbox" && typeof value !== "object") field.defaultValue = bool(value);
      else if (Array.isArray(value) || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        field.defaultValue = value;
      }
    }
  };
  const labels = asRecord(options.labels);
  const placeholder = text(labels.placeholder) || text(options.placeholder);
  const isRequired = bool(options.isRequired ?? options.required);

  if (type === "start") return null;

  if (type === "text") {
    const content = typebotTextContent(block.content) || text(block.content);
    if (!content) return null;
    const key = makeFieldKey(`message-${blockId}`, state.usedKeys, "message");
    const field = baseField(key, "html", "", { content });
    field.label = "";
    preserve(field);
    return field;
  }

  if (["image", "video", "embed", "audio"].includes(type)) {
    const content = asRecord(block.content);
    const url = text(content.url) || text(content.src);
    const key = makeFieldKey(`media-${blockId}`, state.usedKeys, "media");
    const safeUrl = /^(?:https?:\/\/|\/(?!\/))/i.test(url) ? url : "";
    const label = `${type.charAt(0).toUpperCase()}${type.slice(1)}`;
    const body = safeUrl
      ? `<p><a href="${escapeHtml(safeUrl)}">${escapeHtml(safeUrl)}</a></p>`
      : `<p>[${escapeHtml(label)}]</p>`;
    const field = baseField(key, "html", "", { content: body });
    field.label = "";
    preserve(field, { url: safeUrl });
    importerIssue(
      ctx,
      "typebot-media-preserved",
      `Typebot ${type} block "${blockId}" was preserved as a link/placeholder; vendor media is not embedded or executed.`,
      path,
    );
    return field;
  }

  if (["Condition", "condition"].includes(text(block.type))) {
    importerIssue(
      ctx,
      "typebot-condition-preserved",
      `Typebot condition block "${blockId}" was preserved in the graph; branching was converted to linear stage order.`,
      path,
    );
    return null;
  }
  if (type === "set variable") {
    importerIssue(
      ctx,
      "typebot-set-variable-preserved",
      `Typebot Set variable block "${blockId}" was preserved in extensions; recreate it with a Crown calculated field or flow action.`,
      path,
    );
    return null;
  }
  if (type === "redirect") {
    importerIssue(
      ctx,
      "typebot-redirect-preserved",
      `Typebot Redirect block "${blockId}" was preserved in extensions; configure a CrownForms redirect/confirmation or flow action.`,
      path,
    );
    return null;
  }
  if (type === "code") {
    importerIssue(
      ctx,
      "typebot-code-preserved",
      `Typebot Code block "${blockId}" was preserved in extensions and never executed; vendor JavaScript is not run.`,
      path,
    );
    return null;
  }
  if (["webhook", "http request"].includes(type)) {
    importerIssue(
      ctx,
      "typebot-integration-preserved",
      `Typebot HTTP request block "${blockId}" was preserved in extensions; configure a CrownForms connector/action instead.`,
      path,
    );
    return null;
  }
  if (["text input", "email input", "phone number input", "url input", "number input", "date input", "time input"].includes(type)) {
    let fieldType: FormField["type"] = "text";
    if (type === "email input") fieldType = "email";
    else if (type === "phone number input") fieldType = "phone";
    else if (type === "url input") fieldType = "url";
    else if (type === "number input") fieldType = "number";
    else if (type === "date input") fieldType = bool(options.hasTime) ? "datetime" : "date";
    else if (type === "time input") fieldType = "time";
    else {
      if (bool(options.isLong)) fieldType = "textarea";
      else {
        const inputMode = text(options.inputMode).toLowerCase();
        if (inputMode === "email") fieldType = "email";
        else if (inputMode === "tel") fieldType = "phone";
        else if (inputMode === "url") fieldType = "url";
        else if (inputMode === "decimal" || inputMode === "numeric") fieldType = "number";
      }
    }
    const key = typebotFieldKey(block, variableId, variable, state);
    const label = typebotBaseLabel(block, variable, `Question ${state.blockCount}`);
    const field = baseField(key, fieldType, label, {
      ...(placeholder ? { placeholder } : {}),
      ...(isRequired ? { required: true } : {}),
      extensions: { typebot: { blockId, blockType: text(block.type), options, raw: block, ...(variableId ? { variableId, ...(variable?.name ? { variableName: variable.name } : {}) } : {}) } },
    });
    if (text(labels.button)) {
      preserve(field, { buttonLabel: text(labels.button) });
    }
    if (type === "number input") {
      const validation: NonNullable<FormField["validation"]> = {};
      const min = finiteNumber(options.min);
      const max = finiteNumber(options.max);
      if (min !== undefined) validation.min = min;
      if (max !== undefined) validation.max = max;
      if (Object.keys(validation).length > 0) field.validation = validation;
      if (text(options.style) || text(options.currency) || text(options.unit) || finiteNumber(options.step) !== undefined) {
        preserve(field, {
          style: options.style,
          currency: options.currency,
          unit: options.unit,
          step: options.step,
          locale: options.locale,
        });
      }
    }
    if (type === "date input") {
      if (text(options.format)) field.dateFormat = text(options.format);
      if (text(options.min) || text(options.max)) {
        field.validation = {
          ...(field.validation ?? {}),
          ...(text(options.min) ? { min: text(options.min) } : {}),
          ...(text(options.max) ? { max: text(options.max) } : {}),
        };
      }
      if (bool(options.isRange)) {
        preserve(field, { isRange: true });
        importerIssue(
          ctx,
          "typebot-date-range-preserved",
          `Typebot date range option on "${label}" was preserved in extensions; use two date fields or a custom host rule.`,
          path,
        );
      }
    }
    if (type === "time input" && text(options.format)) field.timeFormat = text(options.format);
    if (bool(asRecord(options.attachments).isEnabled) || bool(asRecord(options.audioClip).isEnabled)) {
      preserve(field, { attachments: options.attachments, audioClip: options.audioClip });
      importerIssue(
        ctx,
        "typebot-attachments-preserved",
        `Typebot input attachments/audio on "${label}" were preserved in extensions; add a Crown file upload field or host upload adapter.`,
        path,
      );
    }
    preserve(field);
    applyDefaults(field);
    return field;
  }

  if (type === "rating input") {
    const startsAt = finiteNumber(options.startsAt) ?? 1;
    const length = finiteNumber(options.length) ?? 5;
    const key = typebotFieldKey(block, variableId, variable, state);
    const label = typebotBaseLabel(block, variable, `Rating ${state.blockCount}`);
    const field = baseField(key, "rating", label, {
      ...(isRequired ? { required: true } : {}),
      rating: {
        min: startsAt,
        max: startsAt + Math.max(1, Math.floor(length)) - 1,
        icon: text(options.customIcon) === "heart" ? "heart" : "star",
      },
    });
    preserve(field, {
      buttonType: options.buttonType,
      length: options.length,
      startsAt: options.startsAt,
      labels: options.labels,
      customIcon: options.customIcon,
      isOneClickSubmitEnabled: options.isOneClickSubmitEnabled,
    });
    applyDefaults(field);
    return field;
  }

  if (type === "payment input") {
    const key = typebotFieldKey(block, variableId, variable, state);
    const label = typebotBaseLabel(block, variable, "Payment");
    const amount = finiteNumber(options.amount);
    const field = baseField(key, "payment", label, {
      readOnly: true,
      ...(isRequired ? { required: true } : {}),
      payment: {
        provider: "sandbox",
        currency: (text(options.currency) || "GBP").toUpperCase(),
        ...(amount !== undefined ? { amount } : {}),
        ...(label ? { description: label } : {}),
        testMode: true,
      },
    });
    preserve(field, { buttons: options.buttons, credentialsId: options.credentialsId });
    importerIssue(
      ctx,
      "typebot-payment-approximated",
      `Typebot payment block "${label}" was mapped to the host payment field with the sandbox provider; configure the real provider in CrownForms.`,
      path,
    );
    return field;
  }

  if (type === "file input") {
    const key = typebotFieldKey(block, variableId, variable, state);
    const label = typebotBaseLabel(block, variable, "File upload");
    const field = baseField(key, "file", label, {
      ...(isRequired ? { required: true } : {}),
      ...(bool(options.isMultipleAllowed) ? { multiple: true } : {}),
    });
    const fileTypes = asRecord(options.allowedFileTypes);
    if (bool(fileTypes.isEnabled)) {
      const accept = typebotStringList(fileTypes.types).map((item) => (item.includes("/") || item.startsWith(".") ? item : `.${item}`));
      if (accept.length > 0) field.validation = { ...(field.validation ?? {}), accept };
    }
    preserve(field, {
      capture: options.capture,
      visibility: options.visibility,
      labels: options.labels,
      allowedFileTypes: options.allowedFileTypes,
    });
    applyDefaults(field);
    return field;
  }

  if (type === "choice input" || type === "picture choice input" || type === "cards") {
    const kind: "choice" | "picture" | "cards" =
      type === "choice input" ? "choice" : type === "picture choice input" ? "picture" : "cards";
    const multiple =
      kind === "cards" ? false : bool(options.isMultipleChoice);
    const key = typebotFieldKey(block, variableId, variable, state);
    const label = typebotBaseLabel(
      block,
      variable,
      kind === "cards" ? `Cards ${state.blockCount}` : `Choices ${state.blockCount}`,
    );
    const choices = typebotChoiceValue(block.items, ctx, path, kind);
    const field = baseField(key, multiple ? "checkboxes" : "radio", label, {
      ...(placeholder ? { placeholder } : {}),
      ...(isRequired ? { required: true } : {}),
      ...(choices.length > 0 ? { options: choices } : {}),
      ...(multiple ? { multiple: true } : {}),
    });
    if (choices.length === 0) {
      importerIssue(
        ctx,
        "typebot-options-missing",
        `Typebot ${kind === "cards" ? "cards" : "choice"} block "${label}" has no static options; dynamic options were preserved in extensions.`,
        path,
      );
    }
    if (text(options.dynamicVariableId) || bool(asRecord(options.dynamicItems).isEnabled)) {
      preserve(field, { dynamicVariableId: options.dynamicVariableId, dynamicItems: options.dynamicItems });
      importerIssue(
        ctx,
        "typebot-dynamic-options-preserved",
        `Typebot dynamic options on "${label}" were preserved in extensions; map them to a CrownForms lookup source.`,
        path,
      );
    }
    if (kind === "picture") {
      preserve(field, { isSearchable: options.isSearchable, buttonLabel: options.buttonLabel, items: block.items });
      importerIssue(
        ctx,
        "typebot-picture-choice-approximated",
        `Typebot picture choice block "${label}" was mapped to ${multiple ? "checkboxes" : "radios"} with image/description choice metadata preserved.`,
        path,
      );
    } else if (kind === "cards") {
      preserve(field, { saveResponseMapping: options.saveResponseMapping, items: block.items });
      importerIssue(
        ctx,
        "typebot-cards-approximated",
        `Typebot cards block "${label}" was mapped to radios with card metadata preserved in extensions.`,
        path,
      );
    } else {
      preserve(field, {
        isSearchable: options.isSearchable,
        searchInputPlaceholder: options.searchInputPlaceholder,
        areInitialSearchButtonsVisible: options.areInitialSearchButtonsVisible,
        buttonLabel: options.buttonLabel,
        items: block.items,
      });
    }
    applyDefaults(field);
    return field;
  }

  // Other logic, integration, waiting and third-party blocks are preserved without execution.
  const preservedTypes = new Set([
    "wait",
    "jump",
    "return",
    "typebot link",
    "ab test",
    "openhook",
    "chatwoot",
    "google analytics",
    "google analytics 4",
    "openai",
    "email",
    "pixel",
    "google sheets",
    "make.com",
    "pabbly",
    "zapier",
    "zendesk",
    "nocodb",
    "segment",
    "posthog",
    "cal.com",
    "qr code",
    "dify ai",
    "mistral",
    "elevenlabs",
    "anthropic",
    "together ai",
    "openrouter",
    "groq",
    "perplexity",
    "deepseek",
    "blink",
    "gmail",
    "http request",
    "typebot link",
    "ab test",
    "google analytics 4",
    "dify ai",
    "together ai",
    "qr code",
  ]);
  if (preservedTypes.has(type)) {
    importerIssue(
      ctx,
      "typebot-block-preserved",
      `Typebot block "${text(block.type) || blockId}" ("${blockId}") was preserved in extensions but not executed.`,
      path,
    );
    return null;
  }
  importerIssue(
    ctx,
    "typebot-block-unsupported",
    `Typebot block type "${text(block.type) || "unknown"}" ("${blockId}") is not supported natively and was preserved in extensions.`,
    path,
  );
  return null;
}

interface TypebotGraphOrder {
  orderedGroups: Record<string, unknown>[];
  edges: Record<string, unknown>[];
  branching: boolean;
  hasBranchingBlock: boolean;
  startGroupId?: string;
}

function orderTypebotGroups(root: Record<string, unknown>): TypebotGraphOrder {
  const groups = asArray(root.groups).filter(isRecord);
  const groupById = new Map<string, Record<string, unknown>>();
  const blockToGroup = new Map<string, string>();
  for (const group of groups) {
    const id = text(group.id);
    if (id) groupById.set(id, group);
    for (const block of asArray(group.blocks).filter(isRecord)) {
      const blockId = text(block.id);
      if (blockId && id) blockToGroup.set(blockId, id);
    }
  }
  const edges = [...asArray(root.edges).filter(isRecord), ...groups.flatMap((group) => asArray(group.edges).filter(isRecord))];
  const edgeById = new Map<string, Record<string, unknown>>();
  for (const edge of edges) {
    const id = text(edge.id);
    if (id) edgeById.set(id, edge);
  }
  const edgeTargetGroup = (edge: Record<string, unknown> | undefined): string | undefined => {
    if (!edge) return undefined;
    const to = asRecord(edge.to);
    const groupId = text(to.groupId);
    if (groupId && groupById.has(groupId)) return groupId;
    const blockId = text(to.blockId);
    if (blockId) {
      const groupForBlock = blockToGroup.get(blockId);
      if (groupForBlock) return groupForBlock;
    }
    return undefined;
  };
  const targetsForGroup = (groupId: string): string[] => {
    const group = groupById.get(groupId);
    if (!group) return [];
    const targets = new Set<string>();
    const blocks = asArray(group.blocks).filter(isRecord);
    for (const block of blocks) {
      const outgoing = text(block.outgoingEdgeId);
      if (outgoing) {
        const target = edgeTargetGroup(edgeById.get(outgoing));
        if (target && target !== groupId) targets.add(target);
      }
      const blockId = text(block.id);
      if (blockId) {
        for (const edge of edges) {
          const from = asRecord(edge.from);
          if (text(from.blockId) !== blockId) continue;
          const target = edgeTargetGroup(edge);
          if (target && target !== groupId) targets.add(target);
        }
      }
      for (const item of [...asArray(block.items).filter(isRecord), ...asArray(asRecord(block.options).items).filter(isRecord)]) {
        const itemOutgoing = text(item.outgoingEdgeId);
        if (itemOutgoing) {
          const target = edgeTargetGroup(edgeById.get(itemOutgoing));
          if (target && target !== groupId) targets.add(target);
        }
      }
    }
    return [...targets];
  };

  const events = asArray(root.events).filter(isRecord);
  const startEvent = events.find((event) => text(event.type).toLowerCase() === "start");
  let startGroupId: string | undefined;
  if (startEvent) {
    const outgoing = text(startEvent.outgoingEdgeId);
    startGroupId = edgeTargetGroup(edgeById.get(outgoing));
    if (!startGroupId) {
      for (const edge of edges) {
        if (text(asRecord(edge.from).eventId) === text(startEvent.id)) {
          startGroupId = edgeTargetGroup(edge);
          if (startGroupId) break;
        }
      }
    }
  }
  if (!startGroupId) {
    const startGroup = groups.find((group) =>
      asArray(group.blocks)
        .filter(isRecord)
        .some((block) => text(block.type).toLowerCase() === "start"),
    );
    startGroupId = text(startGroup?.id) || text(groups[0]?.id);
  }

  let branching = false;
  let hasBranchingBlock = false;
  for (const group of groups) {
    const groupId = text(group.id);
    if (!groupId) continue;
    const targets = targetsForGroup(groupId);
    if (targets.length > 1) branching = true;
    if (
      asArray(group.blocks)
        .filter(isRecord)
        .some((block) => ["condition", "ab test", "jump", "return"].includes(text(block.type).toLowerCase()))
    ) {
      hasBranchingBlock = true;
    }
  }

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  if (startGroupId) {
    const queue = [startGroupId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      if (groupById.has(current)) orderedIds.push(current);
      for (const target of targetsForGroup(current)) {
        if (!seen.has(target)) queue.push(target);
      }
    }
  }
  for (const group of groups) {
    const id = text(group.id);
    if (id && !seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  }
  return {
    orderedGroups: orderedIds.map((id) => groupById.get(id)).filter((group): group is Record<string, unknown> => Boolean(group)),
    edges,
    branching: branching || hasBranchingBlock,
    hasBranchingBlock,
    ...(startGroupId ? { startGroupId } : {}),
  };
}

/**
 * Convert a Typebot JSON export (v5/v6/v7 graph: groups → blocks, edges,
 * variables, events, theme/settings). Conversational steps become fields and
 * content bubbles inside group sections with a linear flow through the graph;
 * branching, integrations, code and third-party blocks are preserved in
 * `metadata.extensions.typebot` with warnings and never executed.
 */
export function convertTypebot(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("typebot", options);
  const root = typebotRoot(input);
  if (!root) throw new Error("Typebot input must be a Typebot JSON export with a groups array.");
  if (asArray(root.groups).filter(isRecord).length === 0) {
    throw new Error("Typebot input must contain at least one group with blocks.");
  }
  const variables = typebotVariables(root);
  const graph = orderTypebotGroups(root);
  const settings = asRecord(root.settings);
  const metadata = asRecord(settings.metadata);
  const title = text(root.name) || text(metadata.title) || "Imported Typebot";
  const description = text(metadata.description) || text(root.description);
  const idSource = text(root.id) || title;
  const id = safeSlug(`typebot-${idSource}`, "typebot-form");
  const state: TypebotConversionState = {
    ctx,
    variables,
    usedKeys: new Set<string>(),
    blockCount: 0,
  };
  const sections: FormSection[] = [];
  const blockSummary: Array<Record<string, unknown>> = [];
  for (const [groupIndex, group] of graph.orderedGroups.entries()) {
    const groupId = text(group.id) || `group-${groupIndex + 1}`;
    const blocks = asArray(group.blocks).filter(isRecord);
    const fields: FormField[] = [];
    for (const [blockIndex, block] of blocks.entries()) {
      const field = convertTypebotBlock(block, state, `groups.${groupId}.blocks[${blockIndex}]`);
      if (field) fields.push(field);
      blockSummary.push({
        groupId,
        blockId: text(block.id),
        type: text(block.type),
        mappedFieldKey: field?.key,
      });
    }
    if (fields.length > 0) {
      sections.push(
        makeSection(
          `section-${safeSlug(groupId)}`,
          text(group.title) || `Step ${groupIndex + 1}`,
          fields,
        ),
      );
    }
  }
  if (sections.length === 0) {
    sections.push(makeSection("form", "Form", []));
  }

  const stages: FormStage[] = [];
  for (const [index, section] of sections.entries()) {
    const stageId = `stage-${safeSlug(section.id)}`;
    const nextId = index < sections.length - 1 ? `stage-${safeSlug(sections[index + 1]!.id)}` : "done";
    stages.push({
      id: stageId,
      title: section.title,
      type: "form",
      sectionId: section.id,
      next: nextId,
    });
  }
  stages.push({ id: "done", title: "Done", type: "confirmation" });

  if (graph.branching) {
    importerIssue(
      ctx,
      "typebot-branching-preserved",
      "Typebot graph contains branching/conditional/AB-test paths; groups were converted to a linear stage order and the full graph/edges were preserved in extensions.",
      "edges",
    );
  }
  const form = makeBaseForm({
    id,
    name: title,
    title,
    ...(description ? { description } : {}),
    sections,
    flow: { start: stages[0]!.id, stages },
  });
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      typebot: {
        id: root.id,
        name: root.name,
        ...(root.version !== undefined ? { version: root.version } : {}),
        ...(root.selectedThemeTemplateId !== undefined ? { selectedThemeTemplateId: root.selectedThemeTemplateId } : {}),
        ...(root.folderId !== undefined ? { folderId: root.folderId } : {}),
        ...(root.publicId !== undefined ? { publicId: root.publicId } : {}),
        ...(root.customDomain !== undefined ? { customDomain: root.customDomain } : {}),
        groups: root.groups,
        events: root.events,
        edges: root.edges,
        ...(graph.edges.length !== asArray(root.edges).length ? { groupEdges: graph.edges } : {}),
        variables: root.variables,
        theme: root.theme,
        settings: root.settings,
        orderedGroupIds: graph.orderedGroups.map((group) => text(group.id)),
        ...(graph.startGroupId ? { startGroupId: graph.startGroupId } : {}),
        branching: graph.branching,
        blockSummary,
        raw: root,
      },
    },
  };

  return finalizeImportedForm(ctx, form, {
    sourceId: text(root.id) || id,
    sourceName: title,
    extensionKey: "typebot",
  });
}
