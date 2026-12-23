import { compileExpression, evaluateNode, interpolateString } from "../expressions";
import type { AchieveField } from "../types";
import { getChoices, getFieldLabel, getSectionTitle, valueForSummary } from "./choices";
import type { EngineHost } from "./host";
import { ANSWERABLE_EXCLUDED, domIdFor, parseBooleanProp, propValueMode } from "./model";
import type {
  FieldDescriptor,
  FieldView,
  SectionView,
  SummaryItem,
  ValidationError,
} from "./types";

export function rebuild(host: EngineHost, runLookups: boolean): void {
  if (host.destroyed) return;
  const errors: Record<string, string> = {};
  const errorList: ValidationError[] = [];
  const summaryCandidates: Array<
    SummaryItem & { explicit: boolean; answerable: boolean; required: boolean; answered: boolean }
  > = [];
  const buildSections = (
    sections: FieldDescriptor["sections"],
    scope: string,
    topSectionKey: string | null,
    depth: number,
    parentVisible: boolean,
    ancestorLabelPrefix: string,
  ): SectionView[] =>
    sections.map((sectionDescriptor) => {
      const sectionKey = scope ? `${scope}::${sectionDescriptor.key}` : sectionDescriptor.key;
      const errorDomId = `${domIdFor(sectionKey)}-section-error`;
      let visible = parentVisible;
      let hiddenReason: string | undefined;
      if (!visible) {
        hiddenReason = "Hidden because a parent section or field is hidden.";
      } else if (parseBooleanProp(sectionDescriptor.section.props?.hidden)) {
        visible = false;
        hiddenReason = "Marked hidden in the form definition.";
      } else {
        const sectionDisplay = sectionDescriptor.section.props?.displayCondition;
        if (typeof sectionDisplay === "string" && sectionDisplay.trim() !== "") {
          host.warnExpression(sectionDisplay, sectionDescriptor.key);
        }
        if (!host.evaluate(sectionDisplay, scope, true)) {
          visible = false;
          const condition = typeof sectionDisplay === "string" ? sectionDisplay.trim() : "";
          hiddenReason = condition ? `Display condition is false: ${condition}` : "Hidden by a display condition.";
        }
      }
      const topKey = topSectionKey ?? sectionKey;
      const fields = sectionDescriptor.fields.map((fieldDescriptor) =>
        buildField(fieldDescriptor, scope, visible, sectionKey, topKey, depth, ancestorLabelPrefix),
      );
      let error: string | undefined;
      const sectionValidation = sectionDescriptor.section.props?.validation;
      if (visible && typeof sectionValidation === "string" && sectionValidation.trim() !== "") {
        host.warnExpression(sectionValidation, sectionDescriptor.key);
        const showSectionError =
          host.validationActive || host.submitAttempted || host.touched.has(sectionKey) || host.touched.has(sectionDescriptor.key);
        if (showSectionError) {
          if (!host.evaluate(sectionValidation, scope, true)) {
            const sectionProps = sectionDescriptor.section.props ?? {};
            const rawMessage =
              typeof sectionProps.validationMessage === "string" ? sectionProps.validationMessage : "";
            let evaluatedMessage: string | undefined;
            if (
              propValueMode(sectionProps, "validationMessage") === "expression" &&
              rawMessage.trim() !== ""
            ) {
              const compiled = compileExpression(rawMessage);
              if (compiled.ast) {
                try {
                  const value = evaluateNode(compiled.ast, host.expressionContext(scope));
                  if (value !== undefined && value !== null && String(value) !== "") evaluatedMessage = String(value);
                } catch {
                  // fall back to static/token message below
                }
              }
            }
            error =
              evaluatedMessage ??
              interpolateString(rawMessage || "This section is invalid", (path) => host.resolveToken(path, scope));
            host.warnExpression(sectionValidation, sectionDescriptor.key);
          }
        }
      }
      return {
        key: sectionKey,
        templateKey: sectionDescriptor.key,
        title: interpolateString(getSectionTitle(sectionDescriptor.section), (path) => host.resolveToken(path, scope)),
        visible,
        ...(hiddenReason ? { hiddenReason } : {}),
        fields,
        error,
        errorDomId,
        topSectionKey: topKey,
        depth,
      };
    });

  const collectSummary = (field: FieldView, labelPrefix: string, scope: string): void => {
    if (!field.visible || field.type === "subform" || field.instances) return;
    const rawSummaryExpression = typeof field.props.summaryField === "string" ? field.props.summaryField.trim() : "";
    const summaryIsExpression =
      propValueMode(field.props, "summaryField") === "expression" && rawSummaryExpression !== "";
    if (summaryIsExpression && !host.evaluate(rawSummaryExpression, scope, false)) return;
    const explicit =
      summaryIsExpression || parseBooleanProp(field.props.summaryField) || parseBooleanProp(field.props.showInSummary);
    const answerable = !ANSWERABLE_EXCLUDED.has(field.type);
    if (!explicit && !answerable) return;
    const label = labelPrefix ? `${labelPrefix} - ${field.label}` : field.label;
    const rawValue = field.value;
    const answered =
      typeof rawValue === "boolean"
        ? rawValue
        : Array.isArray(rawValue)
          ? rawValue.length > 0
          : rawValue !== null && rawValue !== undefined && String(rawValue).trim() !== "";
    summaryCandidates.push({
      key: field.key,
      label,
      value: valueForSummary(
        { type: field.type, props: field.props } as AchieveField,
        field.value,
        field.choices,
      ),
      sectionKey: field.sectionKey,
      topSectionKey: field.topSectionKey,
      targetId: field.focusTargetId,
      explicit,
      answerable,
      required: field.required,
      answered,
    });
  };

  const buildField = (
    descriptor: FieldDescriptor,
    scope: string,
    parentVisible: boolean,
    sectionKey: string,
    topSectionKey: string,
    depth: number,
    labelPrefix: string,
  ): FieldView => {
    const field = descriptor.field;
    const props = field.props;
    const key = host.runtimeKey(descriptor, scope);
    const domId = domIdFor(key);
    const rawLabel = getFieldLabel(field);
    const label = interpolateString(rawLabel, (path) => host.resolveToken(path, scope));
    const hint = interpolateString(
      typeof props.helpText === "string" ? props.helpText : "",
      (path) => host.resolveToken(path, scope),
    );
    let visible = parentVisible;
    let hiddenReason: string | undefined;
    if (!visible) {
      hiddenReason = "Hidden because a parent section or field is hidden.";
    } else if (parseBooleanProp(props.hidden)) {
      visible = false;
      hiddenReason = "Marked hidden in the form definition.";
    } else {
      if (typeof props.displayCondition === "string" && props.displayCondition.trim() !== "") {
        host.warnExpression(props.displayCondition, descriptor.key);
      }
      if (!host.evaluate(props.displayCondition, scope, true)) {
        visible = false;
        const condition = typeof props.displayCondition === "string" ? props.displayCondition.trim() : "";
        hiddenReason = condition ? `Display condition is false: ${condition}` : "Hidden by a display condition.";
      } else if (
        typeof props.selectCondition === "string" &&
        props.selectCondition.trim() !== "" &&
        !host.evaluateSelectCondition(props.selectCondition, scope)
      ) {
        visible = false;
        hiddenReason = `Select condition is false: ${props.selectCondition.trim()}`;
      }
    }
    if (typeof props.readonlyCondition === "string" && props.readonlyCondition.trim() !== "") {
      host.warnExpression(props.readonlyCondition, descriptor.key);
    }
    if (typeof props.mandatoryCondition === "string" && props.mandatoryCondition.trim() !== "") {
      host.warnExpression(props.mandatoryCondition, descriptor.key);
    }
    const readOnly = parseBooleanProp(props.readOnly) || host.evaluate(props.readonlyCondition, scope, false);
    const required =
      visible &&
      field.type !== "autoLookup" &&
      (parseBooleanProp(props.mandatory) || host.evaluate(props.mandatoryCondition, scope, false));
    const value = field.type === "subform" ? undefined : host.values[key];
    const lookupState = host.lookupStates[key];
    const choices = getChoices(field, lookupState?.choices);
    const showError = visible && (host.validationActive || host.submitAttempted || host.touched.has(key));
    const focusTargetId =
      field.type === "subform"
        ? `${domId}-group`
        : field.type === "date"
          ? `${domId}-day`
          : field.type === "datetime"
            ? `${domId}-day`
            : field.type === "time"
              ? `${domId}-hour`
              : field.type === "radio" && choices.length > 0
                ? `${domId}-1`
                : field.type === "checkbox" && choices.length > 1
                  ? `${domId}-1`
                  : domId;

    const view: FieldView = {
      key,
      templateKey: descriptor.key,
      domId,
      focusTargetId,
      dataName: descriptor.dataName,
      type: field.type,
      label,
      rawLabel,
      hint,
      visible,
      ...(hiddenReason ? { hiddenReason } : {}),
      required,
      readOnly,
      value,
      choices,
      props,
      sectionKey,
      topSectionKey,
      depth,
      lookupStatus: lookupState?.status,
      lookupError: lookupState?.error,
      lookupTrigger: typeof props.lookupCondition === "string" ? props.lookupCondition : undefined,
    };

    if (field.type === "subform") {
      const formId = (props.formId || "").trim();
      const subform = formId ? host.tree.subforms?.[formId] : undefined;
      if (!subform || descriptor.sections.length === 0) {
        view.missingSubform = formId || "unknown";
        view.instances = [];
        view.error = showError ? interpolateString(props.mandatoryMessage || "This subform could not be loaded", (p) => host.resolveToken(p, scope)) : undefined;
      } else {
        const min = host.minRepeats(descriptor);
        const max = host.maxRepeats(descriptor);
        let ids: string[];
        if (host.isRepeatable(descriptor)) {
          ids = host.instances[key] ?? [];
          const minMessage = interpolateString(
            props.minimumRepeatsMessage || props.mandatoryMessage || "Add at least _min_ entry",
            (p) => host.resolveToken(p, scope),
          ).replaceAll("_min_", String(min));
          const maxMessage = interpolateString(
            props.maximumRepeatsMessage || "Add no more than _max_ entries",
            (p) => host.resolveToken(p, scope),
          ).replaceAll("_max_", String(Number.isFinite(max) ? max : ""));
          if (showError) {
            if (ids.length < min) view.error = minMessage;
            else if (ids.length > max) view.error = maxMessage;
          }
        } else {
          ids = [""];
        }
        view.repeatable = host.isRepeatable(descriptor);
        view.minimumRepeats = min;
        view.maximumRepeats = Number.isFinite(max) ? max : undefined;
        view.canAdd = host.canAddInstance(key);
        view.canRemove = host.canRemoveInstance(key);
        view.instances = ids.map((id) => {
          const instanceScope = host.isRepeatable(descriptor) ? `${key}#${id}` : key;
          // Internal-looking subform labels (for example `customerDetails`)
          // make poor summary prefixes; only use human-readable labels.
          const readableLabel = /\s/.test(label) && !/^[a-z][A-Za-z0-9]*[A-Z]/.test(label) ? label : "";
          const instanceLabelPrefix = host.isRepeatable(descriptor)
            ? `${labelPrefix ? `${labelPrefix} - ` : ""}${readableLabel || label || descriptor.dataName} ${ids.indexOf(id) + 1}`
            : readableLabel
              ? labelPrefix
                ? `${labelPrefix} - ${readableLabel}`
                : readableLabel
              : labelPrefix;
          const sections = buildSections(
            descriptor.sections,
            instanceScope,
            topSectionKey,
            depth + 1,
            visible,
            instanceLabelPrefix,
          );
          return { id, scope: instanceScope, sections };
        });
      }
    } else if (showError) {
      const error = host.validateField(descriptor, key, scope, value, required, choices);
      if (error) view.error = error;
    }

    if (field.type !== "subform") {
      if (key in (host.values as object)) {
        // nothing; value already available
      }
      collectSummary(view, labelPrefix, scope);
    }
    if (view.error) errors[key] = view.error;
    return view;
  };

  const sections = buildSections(host.rootSections, "", null, 0, true, "");

  const flattenErrors = (list: SectionView[]): void => {
    for (const section of list) {
      if (!section.visible) continue;
      if (section.error) {
        errorList.push({
          key: `section:${section.key}`,
          message: section.error,
          targetId: section.errorDomId,
          sectionKey: section.key,
          topSectionKey: section.topSectionKey,
        });
        errors[`section:${section.key}`] = section.error;
      }
      for (const field of section.fields) {
        if (!field.visible) continue;
        if (field.error) {
          errorList.push({
            key: field.key,
            message: field.error,
            targetId: field.focusTargetId,
            sectionKey: field.sectionKey,
            topSectionKey: field.topSectionKey,
          });
        }
        if (field.instances) {
          for (const instance of field.instances) flattenErrors(instance.sections);
        }
      }
    }
  };
  flattenErrors(sections);

  const explicitSummary = summaryCandidates.filter((candidate) => candidate.explicit);
  // When a form declares no summary fields at all, show the questions the
  // user had to answer (or did answer) instead of every optional field.
  const fallbackSummary = summaryCandidates.filter((candidate) => candidate.answerable && (candidate.required || candidate.answered));
  const summarySource = explicitSummary.length > 0 ? explicitSummary : fallbackSummary;
  const summary: SummaryItem[] = summarySource.map(
    ({ explicit: _explicit, answerable: _answerable, required: _required, answered: _answered, ...item }) => item,
  );

  const submission =
    host.snapshot && !["idle", "error"].includes(host.snapshot.submission.status) && host.snapshot.submission.status === "submitting"
      ? host.snapshot.submission
      : host.snapshot?.submission ?? { status: "idle" as const };
  // Preserve explicit success/error states set via submit helpers.
  const preservedSubmission = host.submissionOverride ?? submission;

  host.version += 1;
  host.snapshot = {
    version: host.version,
    formId: host.tree.root.props?.id,
    name: host.tree.root.formName,
    description: host.tree.root.formDescription ?? "",
    mode: host.mode,
    sections,
    values: { ...host.values },
    errors,
    errorList,
    summary,
    submission: preservedSubmission,
    diagnostics: [...host.diagnostics.values()],
    visibleSections: sections.filter((section) => section.visible),
    validationActive: host.validationActive,
  };
  host.notify();
  if (runLookups) host.triggerAutomaticLookups();
}
