import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";
import {
  AddRegular,
  ArrowDownRegular,
  ArrowDownloadRegular,
  ArrowLeftRegular,
  ArrowSyncRegular,
  ArrowUndoRegular,
  ArrowUpRegular,
  ArrowUploadRegular,
  BranchForkRegular,
  CodeRegular,
  DeleteRegular,
  DocumentAddRegular,
  DocumentRegular,
  EyeRegular,
  FlashRegular,
  FormRegular,
  InfoRegular,
  PanelLeftRegular,
  PlayRegular,
  SaveRegular,
  SearchRegular,
} from "@fluentui/react-icons";
import {
  Badge,
  Button,
  Caption1,
  Card,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Divider,
  Field,
  FluentProvider,
  Input,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Subtitle2,
  Switch,
  Tab,
  TabList,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Textarea,
  Text,
  Title3,
  Toolbar,
  ToolbarButton,
  ToolbarDivider,
  Tree,
  TreeItem,
  TreeItemLayout,
  makeStyles,
  shorthands,
  tokens,
  webLightTheme,
  type TreeOpenChangeData,
  type TreeOpenChangeEvent,
} from "@fluentui/react-components";
import {
  FormEngine,
  type AchieveChoice,
  type AchieveField,
  type AchieveForm,
  type AchieveSection,
  type FormTree,
  type RendererMode,
} from "@crownforms/core";
import { FormRenderer } from "@crownforms/renderer";
import { hostLabel, manifest, type RemoteFormResult } from "./corpus";
import {
  buildDesignerModel,
  collectBranchIds,
  collectFormulaTokens,
  countTreeNodes,
  fieldTypeLabel,
  filterDesignerNodes,
  type DesignerNode,
} from "./designer-model";
import { ExpressionEditor } from "./ExpressionEditor";
import { FluentSelect } from "./FluentSelect";
import {
  cloneTree,
  createBlankTree,
  deleteDraft,
  draftSlug,
  getDraft,
  loadDrafts,
  newAchieveId,
  newSection,
  newTextField,
  parseDraftSlug,
  saveDraft,
  type StoredDraft,
} from "./designer-store";

type InspectorTab = "overview" | "logic" | "choices" | "json";
type DesignerView = "preview" | "designer";

interface DesignerPageProps {
  slug: string;
  tree: FormTree;
  mode: RendererMode;
  sourceUrl: string | null;
  remote: { result: RemoteFormResult; sourceUrl: string } | null;
  onSelectCorpusForm: (slug: string) => void;
  onPreviewSavedDraft: (slug: string) => void;
  onModeChange: (mode: RendererMode) => void;
  onViewChange: (view: DesignerView) => void;
  onExit: () => void;
}

const FIELD_TYPE_OPTIONS = [
  "text",
  "textarea",
  "richText",
  "html",
  "staticText",
  "radio",
  "checkbox",
  "select",
  "date",
  "datetime",
  "time",
  "number",
  "upload",
  "subform",
  "autoLookup",
  "button",
  "line",
  "mapSingle",
  "mapMultiple",
];

const TEXT_LIKE_TYPES = new Set(["text", "textarea", "richText", "number", "date", "datetime", "time"]);
const CHOICE_TYPES = new Set(["radio", "checkbox", "select"]);
const CONTENT_TYPES = new Set(["html", "staticText"]);
const LOOKUP_TRIGGERS = ["", "once", "onDisplay", "onDisplayInputChange", "onInputChange", "onButton"];

interface TextPropSpec {
  key: string;
  label: string;
  multiline?: boolean;
}

const COMMON_TEXT_PROPS: TextPropSpec[] = [
  { key: "mandatoryMessage", label: "Required error message" },
  { key: "validationConditionMessage", label: "Validation condition error message" },
];

const LENGTH_PROPS: TextPropSpec[] = [
  { key: "validationMask", label: "Validation mask (regex or pattern)" },
  { key: "validationMaskMessage", label: "Validation mask error message" },
  { key: "validationMaskMessageValue", label: "Validation mask description" },
  { key: "minimumLength", label: "Minimum length" },
  { key: "maximumLength", label: "Maximum length" },
  { key: "minimumLengthMessage", label: "Minimum length error message" },
  { key: "maximumLengthMessage", label: "Maximum length error message" },
];

const NUMBER_DATE_PROPS: TextPropSpec[] = [
  { key: "minimumValue", label: "Minimum value (number, token or expression)" },
  { key: "maximumValue", label: "Maximum value (number, token or expression)" },
  { key: "minimumValueMessage", label: "Minimum value error message" },
  { key: "maximumValueMessage", label: "Maximum value error message" },
];

const CHOICE_PROPS: TextPropSpec[] = [
  { key: "minimumChoices", label: "Minimum choices" },
  { key: "maximumChoices", label: "Maximum choices" },
  { key: "minimumChoicesMessage", label: "Minimum choices error message" },
  { key: "maximumChoicesMessage", label: "Maximum choices error message" },
];

const UPLOAD_PROPS: TextPropSpec[] = [
  { key: "maximumNumberOfFiles", label: "Maximum number of files" },
  { key: "maximumFileSize", label: "Maximum file size (MB)" },
  { key: "maximumNumberOfFilesMessage", label: "Maximum files error message" },
  { key: "maximumFileSizeMessage", label: "Maximum file size error message" },
  { key: "fileTypeMessage", label: "File type error message" },
  { key: "fileTypeHelpText", label: "File type help text" },
];

const SUBFORM_PROPS: TextPropSpec[] = [
  { key: "minimumRepeats", label: "Minimum repeats" },
  { key: "maximumRepeats", label: "Maximum repeats" },
  { key: "minimumRepeatsMessage", label: "Minimum repeats error message" },
  { key: "maximumRepeatsMessage", label: "Maximum repeats error message" },
  { key: "buttonText", label: "Add button text" },
];

const CONDITION_FIELDS: Array<{ key: string; label: string; help: string }> = [
  { key: "displayCondition", label: "Display condition", help: "The field is shown when this expression is true." },
  { key: "mandatoryCondition", label: "Mandatory condition", help: "The field becomes required when this expression is true." },
  { key: "readonlyCondition", label: "Read-only condition", help: "The field becomes read-only when this expression is true." },
  { key: "validationCondition", label: "Custom validation condition", help: "The field is valid when this expression is true. Use the validation message below for the error." },
];

const useStyles = makeStyles({
  provider: {
    minHeight: "100vh",
    backgroundColor: tokens.colorNeutralBackground2,
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyBase,
  },
  shell: {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
  },
  header: {
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    ...shorthands.padding("10px", "16px", "8px", "16px"),
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
  },
  headerTop: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: "12px",
    rowGap: "8px",
    flexWrap: "wrap",
  },
  brand: {
    display: "flex",
    alignItems: "center",
    columnGap: "8px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  brandMark: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "28px",
    height: "28px",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorBrandBackground,
    color: tokens.colorNeutralForegroundOnBrand,
    fontSize: "16px",
    flexShrink: 0,
  },
  headerActions: {
    display: "flex",
    alignItems: "center",
    columnGap: "6px",
    rowGap: "6px",
    flexWrap: "wrap",
  },
  controlBar: {
    display: "flex",
    alignItems: "flex-end",
    columnGap: "16px",
    rowGap: "8px",
    flexWrap: "wrap",
  },
  formPicker: {
    minWidth: "340px",
    maxWidth: "520px",
    flexGrow: 1,
  },
  modeField: {
    minWidth: "260px",
  },
  statsRow: {
    display: "flex",
    alignItems: "center",
    columnGap: "6px",
    rowGap: "6px",
    flexWrap: "wrap",
    ...shorthands.padding("0", "0", "3px", "0"),
  },
  notice: {
    marginLeft: "16px",
    marginRight: "16px",
    marginTop: "10px",
  },
  workspace: {
    display: "grid",
    gridTemplateColumns: "300px minmax(0, 1fr) minmax(0, 1.05fr)",
    columnGap: "12px",
    rowGap: "12px",
    ...shorthands.padding("12px", "16px", "16px", "16px"),
    boxSizing: "border-box",
    height: "calc(100vh - 168px)",
    minHeight: "560px",
    "@media (max-width: 1280px)": {
      gridTemplateColumns: "280px minmax(0, 1fr)",
      height: "auto",
    },
    "@media (max-width: 820px)": {
      gridTemplateColumns: "minmax(0, 1fr)",
    },
  },
  panel: {
    ...shorthands.padding("0"),
    ...shorthands.gap("0"),
    overflow: "hidden",
    minWidth: 0,
    minHeight: 0,
    height: "100%",
    display: "flex",
    flexDirection: "column",
    "@media (max-width: 1280px)": {
      height: "620px",
    },
  },
  sidebarPanel: {
    "@media (max-width: 820px)": {
      height: "420px",
    },
  },
  previewPanel: {
    "@media (max-width: 1280px)": {
      gridColumn: "1 / -1",
      height: "620px",
    },
  },
  panelHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: "8px",
    ...shorthands.padding("12px", "14px", "10px", "14px"),
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    flexShrink: 0,
  },
  panelTitleGroup: {
    display: "flex",
    alignItems: "center",
    columnGap: "8px",
    minWidth: 0,
    flexWrap: "wrap",
  },
  panelBody: {
    ...shorthands.padding("12px", "14px", "16px", "14px"),
    overflowY: "auto",
    flexGrow: 1,
    minHeight: 0,
  },
  treeTools: {
    ...shorthands.padding("10px", "12px"),
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
    flexShrink: 0,
  },
  treeButtonRow: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: "2px",
    rowGap: "4px",
  },
  treeScroll: {
    overflowY: "auto",
    flexGrow: 1,
    minHeight: 0,
    ...shorthands.padding("6px", "4px", "10px", "4px"),
  },
  treeItemLabel: {
    display: "inline-flex",
    alignItems: "center",
    width: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  path: {
    color: tokens.colorNeutralForeground3,
    overflowWrap: "anywhere",
  },
  nodeHeading: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
    ...shorthands.padding("12px", "14px", "8px", "14px"),
  },
  nodeBadges: {
    display: "flex",
    flexWrap: "wrap",
    rowGap: "4px",
    columnGap: "4px",
  },
  tabs: {
    ...shorthands.padding("0", "10px"),
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    flexShrink: 0,
  },
  fieldStack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
  },
  fieldGrid: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
    columnGap: "12px",
    rowGap: "12px",
  },
  switchRow: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: "20px",
    rowGap: "8px",
    alignItems: "center",
  },
  issueList: {
    marginTop: 0,
    marginBottom: 0,
    ...shorthands.padding("0", "0", "0", "20px"),
  },
  jsonArea: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    minHeight: "360px",
    width: "100%",
  },
  choiceRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) auto",
    columnGap: "8px",
    alignItems: "center",
  },
  previewScroll: {
    overflowY: "auto",
    flexGrow: 1,
    minHeight: 0,
    backgroundColor: "#ffffff",
    ...shorthands.padding("18px", "22px", "24px", "22px"),
  },
  previewMeta: {
    color: tokens.colorNeutralForeground3,
  },
  sectionDivider: {
    ...shorthands.margin("4px", "0", "0", "0"),
  },
  hiddenInput: {
    display: "none",
  },
});

function nodeBadgeColor(node: DesignerNode): "brand" | "important" | "informative" {
  if (node.kind === "section") return "brand";
  if (node.kind === "subform") return "important";
  return "informative";
}

function nodeAside(node: DesignerNode): string {
  if (node.kind === "section") return `${node.children.length}`;
  if (node.kind === "subform") return "subform";
  return node.type ?? "field";
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value, null, 2);
}

function nonEmpty(value: unknown): boolean {
  return typeof value === "string" ? value.trim() !== "" : value !== null && value !== undefined;
}

function asBoolean(value: unknown): boolean {
  return value === true || value === "true";
}

function findOwningSection(nodes: DesignerNode[], id: string, current: DesignerNode | null = null): DesignerNode | null {
  for (const node of nodes) {
    if (node.id === id) return node.kind === "section" ? node : current;
    if (id.startsWith(`${node.id}/`)) {
      const next = node.kind === "section" ? node : current;
      const found = findOwningSection(node.children, id, next);
      if (found) return found;
    }
  }
  return null;
}

function DesignerTree({
  nodes,
  selectedId,
  onSelect,
  openItems,
  onOpenChange,
  styles,
}: {
  nodes: DesignerNode[];
  selectedId: string;
  onSelect: (id: string) => void;
  openItems: string[];
  onOpenChange: (event: TreeOpenChangeEvent, data: TreeOpenChangeData) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const renderNode = (node: DesignerNode): ReactNode => (
    <TreeItem key={node.id} itemType={node.children.length > 0 ? "branch" : "leaf"} value={node.id}>
      <TreeItemLayout
        onClick={() => onSelect(node.id)}
        aria-current={node.id === selectedId ? "true" : undefined}
        iconBefore={
          node.kind === "section" ? (
            <DocumentRegular />
          ) : node.kind === "subform" ? (
            <BranchForkRegular />
          ) : (
            <FormRegular />
          )
        }
        aside={
          <Badge size="small" appearance="tint" color={nodeBadgeColor(node)}>
            {nodeAside(node)}
          </Badge>
        }
      >
        <span
          className={styles.treeItemLabel}
          style={node.id === selectedId ? { fontWeight: 700, color: tokens.colorBrandForegroundLink } : undefined}
          title={`${node.label}${node.dataName ? ` (${node.dataName})` : ""}`}
        >
          {node.label}
        </span>
      </TreeItemLayout>
      {node.children.length > 0 ? (
        <Tree aria-label={`${node.label} children`}>{node.children.map(renderNode)}</Tree>
      ) : null}
    </TreeItem>
  );

  return (
    <Tree aria-label="Form structure" openItems={openItems} onOpenChange={onOpenChange}>
      {nodes.map(renderNode)}
    </Tree>
  );
}

function SectionOverview({
  node,
  styles,
  onRootFormChange,
  onSectionNameChange,
}: {
  node: DesignerNode;
  styles: ReturnType<typeof useStyles>;
  onRootFormChange: (patch: { formName?: string; formDescription?: string }) => void;
  onSectionNameChange: (name: string) => void;
}) {
  const section = node.section;
  return (
    <div className={styles.fieldStack}>
      <Field label="Section name">
        <Input value={section?.name ?? node.label} onChange={(_event, data) => onSectionNameChange(data.value)} />
      </Field>
      <div className={styles.fieldGrid}>
        <Field label="Kind">
          <Input readOnly value={node.formRef ? "Subform section" : "Section"} />
        </Field>
        <Field label="Fields">
          <Input readOnly value={String(node.children.length)} />
        </Field>
      </div>
      <Field label="Form / service name" hint="Edits the root form title used by the engine and page chrome.">
        <Input
          value={node.rootFormName ?? ""}
          onChange={(_event, data) => onRootFormChange({ formName: data.value })}
        />
      </Field>
      <Field label="Form description" hint="Shown beneath the title in single-page and custom renderers.">
        <Textarea
          value={node.rootFormDescription ?? ""}
          resize="vertical"
          onChange={(_event, data) => onRootFormChange({ formDescription: data.value })}
        />
      </Field>
      <Field label="Properties">
        {node.flags.length > 0 ? (
          <div className={styles.nodeBadges}>
            {node.flags.map((flag) => (
              <Badge key={flag} appearance="tint" color="informative">
                {flag}
              </Badge>
            ))}
          </div>
        ) : (
          <Caption1>No conditions or validation rules are declared on this section.</Caption1>
        )}
      </Field>
    </div>
  );
}

function LogicPanel({
  node,
  styles,
  formulaTokens,
  evaluateToken,
  onFieldPatch,
  onSectionPatch,
}: {
  node: DesignerNode;
  styles: ReturnType<typeof useStyles>;
  formulaTokens: ReturnType<typeof collectFormulaTokens>;
  evaluateToken: (path: string) => unknown;
  onFieldPatch: (patch: Record<string, unknown>) => void;
  onSectionPatch: (patch: Record<string, unknown>) => void;
}) {
  if (node.kind === "section") {
    const props = node.section?.props ?? {};
    return (
      <div className={styles.fieldStack}>
        <ExpressionEditor
          label="Section display condition"
          value={formatValue(props.displayCondition)}
          onChange={(value) => onSectionPatch({ displayCondition: value })}
          tokens={formulaTokens}
          helpText="The section is shown when this expression is true. Leave blank to always show the section."
          evaluateToken={evaluateToken}
        />
        <ExpressionEditor
          label="Section validation"
          value={formatValue(props.validation)}
          onChange={(value) => onSectionPatch({ validation: value })}
          tokens={formulaTokens}
          helpText="The section is valid when this expression is true."
          evaluateToken={evaluateToken}
        />
        <Field label="Section validation message">
          <Input
            value={formatValue(props.validationMessage)}
            onChange={(_event, data) => onSectionPatch({ validationMessage: data.value })}
          />
        </Field>
      </div>
    );
  }

  const field = node.field as AchieveField | undefined;
  if (!field) return null;
  const props = field.props;
  const type = field.type;
  const textProps: TextPropSpec[] = [...COMMON_TEXT_PROPS];
  if (TEXT_LIKE_TYPES.has(type)) textProps.push(...LENGTH_PROPS);
  if (["number", "date", "datetime", "time"].includes(type)) textProps.push(...NUMBER_DATE_PROPS);
  if (["date", "datetime"].includes(type)) textProps.push({ key: "dateFormatMessage", label: "Date format error message" });
  if (type === "time") textProps.push({ key: "timeFormatMessage", label: "Time format error message" });
  if (CHOICE_TYPES.has(type)) {
    textProps.push(...CHOICE_PROPS);
    if (type === "checkbox") textProps.push({ key: "selectCondition", label: "Select condition (advanced object syntax)" });
  }
  if (type === "upload") textProps.push(...UPLOAD_PROPS);
  if (type === "subform") textProps.push(...SUBFORM_PROPS);

  const trigger = formatValue(props.lookupCondition);
  return (
    <div className={styles.fieldStack}>
      {CONDITION_FIELDS.map((condition) => (
        <ExpressionEditor
          key={condition.key}
          label={condition.label}
          value={formatValue(props[condition.key])}
          onChange={(value) => onFieldPatch({ [condition.key]: value })}
          tokens={formulaTokens}
          helpText={condition.help}
          evaluateToken={evaluateToken}
        />
      ))}

      <Field label="Lookup integration id" hint="lookup">
        <Input value={formatValue(props.lookup)} onChange={(_event, data) => onFieldPatch({ lookup: data.value })} />
      </Field>
      <div className={styles.fieldGrid}>
        <Field label="Lookup trigger" hint="lookupCondition">
          <FluentSelect
            ariaLabel="Lookup trigger"
            value={trigger || "Not set"}
            options={LOOKUP_TRIGGERS.map((option) => ({ value: option || "Not set", text: option || "Not set" }))}
            onChange={(selected) => onFieldPatch({ lookupCondition: selected === "Not set" ? "" : selected })}
          />
        </Field>
        <Field label="List source" hint="listSource">
          <Input value={formatValue(props.listSource)} onChange={(_event, data) => onFieldPatch({ listSource: data.value })} />
        </Field>
      </div>

      {textProps.map((spec) => (
        <Field key={spec.key} label={spec.label} hint={spec.key}>
          <Input
            value={formatValue(props[spec.key])}
            onChange={(_event, data) => onFieldPatch({ [spec.key]: data.value })}
          />
        </Field>
      ))}

      {type === "upload" ? (
        <Field label="Accepted file types" hint="fileType — comma-separated extensions, for example .pdf, .jpg">
          <Input
            value={Array.isArray(props.fileType) ? props.fileType.join(", ") : ""}
            onChange={(_event, data) =>
              onFieldPatch({
                fileType: data.value
                  .split(",")
                  .map((part) => part.trim())
                  .filter(Boolean),
              })
            }
          />
        </Field>
      ) : null}
    </div>
  );
}

function ChoicesPanel({
  node,
  styles,
  onFieldPatch,
}: {
  node: DesignerNode;
  styles: ReturnType<typeof useStyles>;
  onFieldPatch: (patch: Record<string, unknown>) => void;
}) {
  const field = node.field;
  const props = field?.props;
  const choices = Array.isArray(props?.listOfValues) ? (props.listOfValues as AchieveChoice[]) : [];
  if (!field || node.kind === "section") {
    return (
      <MessageBar intent="info">
        <MessageBarBody>
          <MessageBarTitle>No choices</MessageBarTitle>
          Sections do not define lists of values. Select a radio, checkbox or select field to edit its choices.
        </MessageBarBody>
      </MessageBar>
    );
  }
  if (!CHOICE_TYPES.has(field.type)) {
    return (
      <div className={styles.fieldStack}>
        <Field label="Lookup integration id" hint="lookup">
          <Input value={formatValue(props?.lookup)} onChange={(_event, data) => onFieldPatch({ lookup: data.value })} />
        </Field>
        <MessageBar intent="info">
          <MessageBarBody>
            <MessageBarTitle>No static list of values</MessageBarTitle>
            {field.type === "autoLookup"
              ? "Automatic lookup fields are populated by a lookup adapter at runtime. This field is not shown to citizens."
              : "Only radio, checkbox and select fields have editable lists of values. For other field types use Logic & validation for lookup settings."}
          </MessageBarBody>
        </MessageBar>
      </div>
    );
  }

  const updateChoices = (next: AchieveChoice[]) => onFieldPatch({ listOfValues: next });

  return (
    <div className={styles.fieldStack}>
      <div className={styles.fieldGrid}>
        <Field label="List source" hint="listSource">
          <Input value={formatValue(props?.listSource)} onChange={(_event, data) => onFieldPatch({ listSource: data.value })} />
        </Field>
        <Field label="Select placeholder" hint="selectLabel">
          <Input value={formatValue(props?.selectLabel)} onChange={(_event, data) => onFieldPatch({ selectLabel: data.value })} />
        </Field>
      </div>
      <div className={styles.switchRow}>
        <Switch
          label="Allow multiple answers"
          checked={asBoolean(props?.allowMultiple)}
          onChange={(_event, data) => onFieldPatch({ allowMultiple: data.checked })}
        />
        <Switch
          label="Allow an “Other” option"
          checked={asBoolean(props?.allowOther)}
          onChange={(_event, data) => onFieldPatch({ allowOther: data.checked })}
        />
      </div>

      {choices.length > 0 ? (
        <div className={styles.fieldStack}>
          <div className={styles.choiceRow}>
            <Caption1>Label shown to the citizen</Caption1>
            <Caption1>Stored value</Caption1>
            <span />
          </div>
          {choices.map((choice, index) => (
            <div className={styles.choiceRow} key={index}>
              <Input
                aria-label={`Choice ${index + 1} label`}
                value={formatValue(choice.label)}
                onChange={(_event, data) => {
                  const next = choices.map((candidate, candidateIndex) =>
                    candidateIndex === index ? { ...candidate, label: data.value } : candidate,
                  );
                  updateChoices(next);
                }}
              />
              <Input
                aria-label={`Choice ${index + 1} value`}
                value={formatValue(choice.value)}
                onChange={(_event, data) => {
                  const next = choices.map((candidate, candidateIndex) =>
                    candidateIndex === index ? { ...candidate, value: data.value } : candidate,
                  );
                  updateChoices(next);
                }}
              />
              <Button
                appearance="subtle"
                icon={<DeleteRegular />}
                aria-label={`Delete choice ${index + 1}`}
                onClick={() => updateChoices(choices.filter((_candidate, candidateIndex) => candidateIndex !== index))}
              />
            </div>
          ))}
        </div>
      ) : (
        <MessageBar intent="info">
          <MessageBarBody>
            <MessageBarTitle>No choices yet</MessageBarTitle>
            Add the first choice, or connect this field to a lookup integration.
          </MessageBarBody>
        </MessageBar>
      )}

      <div>
        <Button
          size="small"
          appearance="outline"
          icon={<AddRegular />}
          onClick={() => {
            const nextIndex = choices.length + 1;
            updateChoices([
              ...choices,
              { label: `Option ${nextIndex}`, value: `option${nextIndex}` },
            ]);
          }}
        >
          Add choice
        </Button>
      </div>
    </div>
  );
}

function blankPropsForType(type: string): Record<string, any> {
  if (CONTENT_TYPES.has(type)) return { content: "<p>Add your content here.</p>", label: type === "html" ? "HTML content" : "Static text" };
  if (type === "line") return { label: "Divider", width: "" };
  if (type === "button") return { label: "Button", buttonText: "Continue", action: "" };
  if (type === "subform") return { label: "Subform", repeatable: false, buttonText: "Add another" };
  if (CHOICE_TYPES.has(type)) {
    return {
      label: "New question",
      listSource: "one-time-list",
      allowOther: false,
      listOfValues: [
        { label: "Option 1", value: "option1" },
        { label: "Option 2", value: "option2" },
      ],
    };
  }
  if (type === "upload") return { label: "Upload a file", maximumNumberOfFiles: "1", maximumFileSize: "5", fileType: [".pdf"] };
  return { label: "New question", helpText: "" };
}

export function DesignerPage({
  slug,
  tree,
  mode,
  sourceUrl,
  remote,
  onSelectCorpusForm,
  onPreviewSavedDraft,
  onModeChange,
  onViewChange,
  onExit,
}: DesignerPageProps) {
  const styles = useStyles();
  const draftIdFromSlug = parseDraftSlug(slug);

  const [workingTree, setWorkingTree] = useState<FormTree>(() => cloneTree(tree));
  const [draftId, setDraftId] = useState<string | null>(draftIdFromSlug);
  const [drafts, setDrafts] = useState<StoredDraft[]>(() => loadDrafts());
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState<{ intent: "success" | "warning" | "error" | "info"; title: string; body: string } | null>(null);

  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string>("");
  const [selectedTab, setSelectedTab] = useState<InspectorTab>("overview");
  const [manualOpenIds, setManualOpenIds] = useState<string[] | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [newDialogOpen, setNewDialogOpen] = useState(false);
  const [newFormName, setNewFormName] = useState("");
  const [newFormDescription, setNewFormDescription] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Reset local state when the underlying document (prop tree) changes because
  // the user switched form/draft through the app router.
  useEffect(() => {
    setWorkingTree(cloneTree(tree));
    setDraftId(parseDraftSlug(slug));
    setDirty(false);
    setFilter("");
    setSelectedTab("overview");
    setManualOpenIds(null);
    setPreviewNonce(0);
    setDrafts(loadDrafts());
  }, [tree, slug]);

  const model = useMemo(() => buildDesignerModel(workingTree), [workingTree]);
  const formulaTokens = useMemo(() => collectFormulaTokens(workingTree), [workingTree]);
  const allOpenIds = useMemo(() => collectBranchIds(model.nodes), [model.nodes]);
  const filteredNodes = useMemo(() => filterDesignerNodes(model.nodes, filter), [model.nodes, filter]);
  const openItems = manualOpenIds ?? (filter.trim() ? collectBranchIds(filteredNodes) : allOpenIds);

  useEffect(() => {
    if (selectedId && model.flat.has(selectedId)) return;
    const firstRootSection = model.nodes[0];
    setSelectedId(firstRootSection?.id ?? "");
  }, [model, selectedId]);

  const selectedNode = model.flat.get(selectedId) ?? model.nodes[0];
  const owningSection = selectedNode ? findOwningSection(model.nodes, selectedNode.id) : null;

  const deferredTree = useDeferredValue(workingTree);
  const query = useMemo(() => {
    if (!sourceUrl) return {};
    try {
      return Object.fromEntries(new URL(sourceUrl).searchParams.entries());
    } catch {
      return {};
    }
  }, [sourceUrl]);

  const previewEngine = useMemo(
    () => new FormEngine(deferredTree, { mode, query, tokens: { product1: "self" } }),
    // previewNonce recalculates gives a clean preview after "Reset preview".
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deferredTree, mode, query, previewNonce],
  );
  useEffect(() => () => previewEngine.destroy(), [previewEngine]);

  const evaluateToken = useMemo(
    () => (path: string) => previewEngine.resolveToken(path),
    [previewEngine],
  );

  useEffect(() => {
    document.title = `Designer – ${workingTree.root.formName} – CrownForms`;
  }, [workingTree.root.formName]);

  const rootForm = useMemo(() => {
    // Section nodes carry a display snapshot of root form metadata so the form
    // settings remain editable from the Overview tab.
    return { name: workingTree.root.formName, description: workingTree.root.formDescription ?? "" };
  }, [workingTree.root.formName, workingTree.root.formDescription]);

  // -------------------------------------------------------------------------
  // Immutable tree updates
  // -------------------------------------------------------------------------
  const updateFormInTree = (prev: FormTree, formRef: string | null | undefined, updater: (form: AchieveForm) => void): FormTree => {
    const next = cloneTree(prev);
    const form = formRef ? next.subforms[formRef] : next.root;
    if (!form) return prev;
    updater(form);
    return next;
  };

  const editField = (node: DesignerNode, updater: (field: AchieveField, form: AchieveForm) => void): void => {
    if (node.sectionIndex === undefined || node.fieldIndex === undefined) return;
    setWorkingTree((prev) =>
      updateFormInTree(prev, node.formRef ?? null, (form) => {
        const field = form.sections?.[node.sectionIndex!]?.fields?.[node.fieldIndex!];
        if (field) updater(field, form);
      }),
    );
    setDirty(true);
  };

  const editSection = (node: DesignerNode, updater: (section: AchieveSection, form: AchieveForm) => void): void => {
    if (node.sectionIndex === undefined) return;
    setWorkingTree((prev) =>
      updateFormInTree(prev, node.formRef ?? null, (form) => {
        const section = form.sections?.[node.sectionIndex!];
        if (section) updater(section, form);
      }),
    );
    setDirty(true);
  };

  const patchFieldProps = (node: DesignerNode, patch: Record<string, unknown>): void => {
    editField(node, (field) => {
      field.props = { ...field.props, ...patch };
    });
  };

  const patchSectionProps = (node: DesignerNode, patch: Record<string, unknown>): void => {
    editSection(node, (section) => {
      section.props = { ...section.props, ...patch };
    });
  };

  const patchRootForm = (patch: { formName?: string; formDescription?: string }): void => {
    setWorkingTree((prev) => {
      const next = cloneTree(prev);
      if (patch.formName !== undefined) next.root.formName = patch.formName;
      if (patch.formDescription !== undefined) next.root.formDescription = patch.formDescription;
      return next;
    });
    setDirty(true);
  };

  const changeFieldType = (node: DesignerNode, nextType: string): void => {
    editField(node, (field) => {
      if (field.type === nextType) return;
      field.type = nextType;
      const blank = blankPropsForType(nextType);
      // Preserve the field's identity and authored copy, then add new defaults.
      field.props = { ...field.props, ...blank, label: field.props.label || blank.label || "New question" };
      if (nextType === "subform" && !field.props.formId) {
        const firstSubformEntry = Object.entries(workingTree.subforms ?? {})[0];
        if (firstSubformEntry) {
          field.props.formId = firstSubformEntry[0];
          field.props.formName = firstSubformEntry[1].formName;
        }
      }
      if (CHOICE_TYPES.has(nextType) && !Array.isArray(field.props.listOfValues)) {
        field.props.listOfValues = blank.listOfValues;
      }
      if (nextType === "html" || nextType === "staticText") {
        field.props.content = typeof field.props.content === "string" ? field.props.content : "<p>Add your content here.</p>";
      }
    });
    setSelectedTab("overview");
  };

  const addFieldToOwningSection = (): void => {
    if (!owningSection || owningSection.sectionIndex === undefined) {
      setNotice({ intent: "warning", title: "No section selected", body: "Select a section first, then add a field." });
      return;
    }
    const sectionNode = owningSection;
    const dataNames = new Set(
      (workingTree.root.sections ?? []).flatMap((section) => (section.fields ?? []).map((field) => String(field.props.dataName ?? ""))),
    );
    const existingFieldCount = sectionNode.children.length;
    setWorkingTree((prev) =>
      updateFormInTree(prev, sectionNode.formRef ?? null, (form) => {
        const section = form.sections[sectionNode.sectionIndex!]!;
        section.fields = section.fields ?? [];
        let suffix = section.fields.length + 1;
        let dataName = `newField${suffix}`;
        while (dataNames.has(dataName)) {
          suffix += 1;
          dataName = `newField${suffix}`;
        }
        const field = newTextField("New question", dataName, 0);
        field.props.summaryField = true;
        section.fields.push(field);
      }),
    );
    setDirty(true);
    setFilter("");
    setManualOpenIds((current) => [...new Set([...(current ?? allOpenIds), sectionNode.id])]);
    setSelectedId(`${sectionNode.id}/f${existingFieldCount}`);
    setSelectedTab("overview");
  };

  const addRootSection = (): void => {
    const newCount = (workingTree.root.sections ?? []).length + 1;
    setWorkingTree((prev) => {
      const next = cloneTree(prev);
      next.root.sections = [...(next.root.sections ?? []), newSection(`Section ${newCount}`)];
      return next;
    });
    setDirty(true);
    setFilter("");
    setManualOpenIds((current) => [...new Set([...(current ?? allOpenIds), "form"])]);
    setSelectedId(`form/s${newCount - 1}`);
    setSelectedTab("overview");
    setNotice({ intent: "info", title: "Section added", body: "Select the new section and use “Add field” to add questions." });
  };

  const deleteSelectedField = (): void => {
    if (!selectedNode || selectedNode.kind === "section" || selectedNode.sectionIndex === undefined || selectedNode.fieldIndex === undefined) return;
    if (!window.confirm(`Delete “${selectedNode.label}” from this form definition?`)) return;
    const owner = owningSection;
    const node = selectedNode;
    setWorkingTree((prev) =>
      updateFormInTree(prev, node.formRef ?? null, (form) => {
        const fields = form.sections?.[node.sectionIndex!]?.fields ?? [];
        fields.splice(node.fieldIndex!, 1);
      }),
    );
    setDirty(true);
    setSelectedId(owner?.id ?? model.nodes[0]?.id ?? "");
    setSelectedTab("overview");
  };

  const deleteSelectedSection = (): void => {
    if (!selectedNode || selectedNode.kind !== "section" || selectedNode.sectionIndex === undefined) return;
    const node = selectedNode;
    const form = node.formRef ? workingTree.subforms[node.formRef] : workingTree.root;
    if (!form) return;
    if ((form.sections ?? []).length <= 1) {
      setNotice({ intent: "warning", title: "Cannot delete the last section", body: "A form definition needs at least one section. Add another section first." });
      return;
    }
    if (!window.confirm(`Delete section “${selectedNode.label}” and all of its fields?`)) return;
    const prefix = node.id.replace(/\/s\d+$/, "");
    setWorkingTree((prev) =>
      updateFormInTree(prev, node.formRef ?? null, (target) => {
        target.sections.splice(node.sectionIndex!, 1);
      }),
    );
    setDirty(true);
    setSelectedId(`${prefix}/s0`);
    setSelectedTab("overview");
  };

  const moveSelectedField = (delta: -1 | 1): void => {
    if (!selectedNode || selectedNode.kind === "section" || selectedNode.sectionIndex === undefined || selectedNode.fieldIndex === undefined) return;
    const node = selectedNode;
    const sectionIndex = selectedNode.sectionIndex;
    const fieldIndex = selectedNode.fieldIndex;
    const formRef = node.formRef ?? null;
    const sourceForm = formRef ? workingTree.subforms[formRef] : workingTree.root;
    const fields = sourceForm?.sections?.[sectionIndex]?.fields ?? [];
    const nextIndex = fieldIndex + delta;
    if (nextIndex < 0 || nextIndex >= fields.length) return;
    const sectionPrefix = node.id.replace(/\/f\d+$/, "");
    setWorkingTree((prev) =>
      updateFormInTree(prev, formRef, (form) => {
        const list = form.sections?.[sectionIndex]?.fields;
        if (!list) return;
        [list[fieldIndex], list[nextIndex]] = [list[nextIndex]!, list[fieldIndex]!];
      }),
    );
    setDirty(true);
    setSelectedId(`${sectionPrefix}/f${nextIndex}`);
  };

  // -------------------------------------------------------------------------
  // Drafts, import and export
  // -------------------------------------------------------------------------
  const refreshDrafts = (): StoredDraft[] => {
    const next = loadDrafts();
    setDrafts(next);
    return next;
  };

  const persistDraft = (): string => {
    const now = new Date().toISOString();
    const existing = draftId ? getDraft(draftId) : null;
    const id = draftId ?? newAchieveId("AF-Form");
    const draft: StoredDraft = {
      id,
      name: workingTree.root.formName || "Untitled form",
      sourceSlug: existing?.sourceSlug ?? (draftId ? undefined : slug),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      tree: cloneTree(workingTree),
    };
    saveDraft(draft);
    refreshDrafts();
    setDraftId(id);
    setDirty(false);
    return id;
  };

  const handleSaveDraft = (): void => {
    const wasDraft = Boolean(draftId);
    const id = persistDraft();
    setNotice({ intent: "success", title: "Draft saved", body: "Stored in this browser’s local drafts. Use Export JSON to keep a portable copy." });
    if (!wasDraft) onSelectCorpusForm(draftSlug(id));
  };

  const handlePreview = (): void => {
    if (!dirty && !draftId) {
      onViewChange("preview");
      return;
    }
    const id = dirty ? persistDraft() : draftId!;
    onPreviewSavedDraft(draftSlug(id));
  };

  const handleDiscard = (): void => {
    const saved = draftId ? getDraft(draftId)?.tree : null;
    const restored = saved ?? tree;
    if (!window.confirm("Discard unsaved changes and restore the last saved version?")) return;
    setWorkingTree(cloneTree(restored));
    setDirty(false);
    setFilter("");
    setManualOpenIds(null);
    setSelectedId(buildDesignerModel(restored).nodes[0]?.id ?? "");
    setSelectedTab("overview");
    setPreviewNonce((value) => value + 1);
    setNotice({ intent: "info", title: "Changes discarded", body: "The working copy matches the last saved version." });
  };

  const handleNewForm = (): void => {
    const name = newFormName.trim();
    if (!name) return;
    const blank = createBlankTree(name, newFormDescription.trim());
    const id = newAchieveId("AF-Form");
    const now = new Date().toISOString();
    saveDraft({ id, name, createdAt: now, updatedAt: now, tree: blank });
    refreshDrafts();
    setNewDialogOpen(false);
    setNewFormName("");
    setNewFormDescription("");
    // Let Fluent's modal dialog finish restoring focus/inert state before the
    // route swaps out this workspace for the new draft.
    window.setTimeout(() => {
      // Fluent's modal focus scope can leave aria-hidden on the React root when
      // the whole designer unmounts during navigation; clear it before routing.
      document.getElementById("root")?.removeAttribute("aria-hidden");
      onSelectCorpusForm(draftSlug(id));
    }, 60);
  };

  const handleExport = (): void => {
    const blob = new Blob([JSON.stringify(workingTree, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${(workingTree.root.formName || "crownforms-definition").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.achieve.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setNotice({ intent: "success", title: "Definition exported", body: `Downloaded ${anchor.download}.` });
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as Partial<FormTree> & Partial<AchieveForm> & { root?: AchieveForm; subforms?: Record<string, AchieveForm> };
      let imported: FormTree;
      if (parsed.root && typeof parsed.root === "object" && Array.isArray(parsed.root.sections)) {
        imported = { root: parsed.root, subforms: parsed.subforms && typeof parsed.subforms === "object" ? parsed.subforms : {} };
      } else if (Array.isArray(parsed.sections) && typeof parsed.formName === "string") {
        imported = { root: parsed as AchieveForm, subforms: parsed.subforms ?? {} };
      } else {
        throw new Error("The JSON file must be a CrownForms tree ({ root, subforms }) or an AchieveForms definition with formName and sections.");
      }
      const name = imported.root.formName || file.name.replace(/\.json$/i, "");
      imported = { ...imported, root: { ...imported.root, formName: name } };
      const id = newAchieveId("AF-Form");
      const now = new Date().toISOString();
      saveDraft({ id, name, createdAt: now, updatedAt: now, tree: imported });
      refreshDrafts();
      onSelectCorpusForm(draftSlug(id));
    } catch (error) {
      setNotice({ intent: "error", title: "Import failed", body: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleDeleteDraft = (): void => {
    if (!draftId) return;
    if (!window.confirm("Delete this saved draft permanently from this browser?")) return;
    deleteDraft(draftId);
    refreshDrafts();
    onExit();
  };

  const handleExit = (): void => {
    if (dirty && !window.confirm("You have unsaved changes. Leave the designer and discard them?")) return;
    onExit();
  };

  const handleSelectForm = (optionValue: string): void => {
    if (!optionValue || optionValue === slug) return;
    if (dirty && !window.confirm("You have unsaved changes in this form. Switching forms will discard them. Continue?")) return;
    onSelectCorpusForm(optionValue);
  };

  const handleOpenChange = (_event: TreeOpenChangeEvent, data: TreeOpenChangeData) => {
    setManualOpenIds([...data.openItems].map(String));
  };

  const handleSelectNode = (id: string): void => {
    setSelectedId(id);
    setSelectedTab("overview");
  };

  const formOptions = [
    ...(remote
      ? [{ value: "live", text: `${tree.root.formName} — live retrieval` }]
      : []),
    ...drafts.map((draft) => ({
      value: draftSlug(draft.id),
      text: `${draft.name}${draft.sourceSlug ? ` — draft from ${draft.sourceSlug}` : " — draft"}`,
    })),
    ...(slug === "live" && !remote ? [] : [{ value: slug, text: `${tree.root.formName} — ${hostLabel(sourceUrl ?? "local")}` }]),
    ...manifest.forms.map((form) => ({
      value: form.slug,
      text: `${form.formName} — ${hostLabel(form.sourceUrl)}`,
    })),
  ].filter((option, index, all) => all.findIndex((candidate) => candidate.value === option.value) === index);
  const selectedOption = formOptions.find((option) => option.value === slug) ?? formOptions[0];
  const distinctTypes = Object.keys(model.stats.types).length;
  const isDraft = Boolean(draftId);
  const statusBadge = dirty ? (
    <Badge appearance="tint" color="warning">
      Unsaved changes
    </Badge>
  ) : isDraft ? (
    <Badge appearance="tint" color="success">
      Draft saved
    </Badge>
  ) : (
    <Badge appearance="tint" color="informative">
      Editing local copy
    </Badge>
  );

  return (
    <FluentProvider theme={webLightTheme} className={styles.provider}>
      <div className={styles.shell}>
        <header className={styles.header}>
          <div className={styles.headerTop}>
            <div className={styles.brand}>
              <span className={styles.brandMark} aria-hidden="true">
                <FormRegular />
              </span>
              <Title3>CrownForms designer</Title3>
              {statusBadge}
              <Caption1 className={styles.path}>
                {workingTree.root.formName}
                {remote ? " · live retrieval" : isDraft ? " · local draft" : ` · corpus ${slug}`}
              </Caption1>
            </div>
            <div className={styles.headerActions}>
              <Toolbar aria-label="Designer actions" size="small">
                <ToolbarButton icon={<DocumentAddRegular />} onClick={() => setNewDialogOpen(true)}>
                  New form
                </ToolbarButton>
                <ToolbarButton icon={<ArrowUploadRegular />} onClick={() => fileInputRef.current?.click()}>
                  Import
                </ToolbarButton>
                <ToolbarButton icon={<ArrowDownloadRegular />} onClick={handleExport}>
                  Export
                </ToolbarButton>
                <ToolbarButton icon={<SaveRegular />} onClick={handleSaveDraft}>
                  Save draft
                </ToolbarButton>
                {dirty ? (
                  <ToolbarButton icon={<ArrowUndoRegular />} onClick={handleDiscard}>
                    Discard changes
                  </ToolbarButton>
                ) : null}
                {isDraft ? (
                  <ToolbarButton icon={<DeleteRegular />} onClick={handleDeleteDraft}>
                    Delete draft
                  </ToolbarButton>
                ) : null}
                <ToolbarDivider />
                <ToolbarButton icon={<ArrowLeftRegular />} onClick={handlePreview}>
                  Preview form
                </ToolbarButton>
                <ToolbarButton icon={<DocumentRegular />} onClick={handleExit}>
                  All forms
                </ToolbarButton>
              </Toolbar>
              <input
                ref={fileInputRef}
                className={styles.hiddenInput}
                type="file"
                accept=".json,application/json"
                aria-label="Import form definition JSON"
                onChange={(event) => void handleImportFile(event)}
              />
            </div>
          </div>

          <div className={styles.controlBar}>
            <Field label="Public form or saved draft" className={styles.formPicker}>
              <FluentSelect
                ariaLabel="Choose a form or draft to edit"
                value={slug}
                options={formOptions}
                onChange={handleSelectForm}
                placeholder={tree.root.formName}
              />
            </Field>

            <Field label="Render mode" className={styles.modeField}>
              <TabList
                size="small"
                selectedValue={mode}
                onTabSelect={(_event, data) => onModeChange(data.value as RendererMode)}
                aria-label="Render mode"
              >
                <Tab value="gds" icon={<EyeRegular />}>
                  GDS default
                </Tab>
                <Tab value="compatibility" icon={<PanelLeftRegular />}>
                  Compatibility
                </Tab>
              </TabList>
            </Field>

            <div className={styles.statsRow} aria-label="Definition statistics">
              <Badge appearance="tint" color="informative">
                {model.stats.sections} sections
              </Badge>
              <Badge appearance="tint" color="informative">
                {model.stats.fields} fields
              </Badge>
              <Badge appearance="tint" color="informative">
                {model.stats.subformReferences} subform refs
              </Badge>
              <Badge appearance="tint" color="informative">
                {model.stats.loadedSubforms} subforms loaded
              </Badge>
              <Badge appearance="tint" color="informative">
                {model.stats.expressions} expressions
              </Badge>
              <Badge appearance="tint" color="informative">
                {distinctTypes} types
              </Badge>
            </div>
          </div>
        </header>

        {notice ? (
          <MessageBar intent={notice.intent} className={styles.notice}>
            <MessageBarBody>
              <MessageBarTitle>{notice.title}</MessageBarTitle>
              {notice.body}
              <div>
                <Button size="small" appearance="transparent" onClick={() => setNotice(null)}>
                  Dismiss
                </Button>
              </div>
            </MessageBarBody>
          </MessageBar>
        ) : null}

        <MessageBar intent="info" className={styles.notice}>
          <MessageBarBody>
            <MessageBarTitle>Full designer — edits stay in this browser until you export them</MessageBarTitle>
            Edit the structure, field properties, choices and formulas, or create a new form/service from a blank
            AchieveForms definition. Save drafts locally, export JSON, or import an existing definition. The live
            preview reflects changes as you type.
          </MessageBarBody>
        </MessageBar>

        <div className={styles.workspace}>
          <Card appearance="outline" className={`${styles.panel} ${styles.sidebarPanel}`}>
            <div className={styles.panelHeader}>
              <div className={styles.panelTitleGroup}>
                <PanelLeftRegular />
                <Subtitle2>Structure</Subtitle2>
              </div>
              <Badge appearance="tint" color="informative" size="small">
                {countTreeNodes(filteredNodes)} nodes
              </Badge>
            </div>
            <div className={styles.treeTools}>
              <Input
                aria-label="Filter structure"
                contentBefore={<SearchRegular />}
                placeholder="Filter by label, data name or type"
                value={filter}
                onChange={(_event, data) => setFilter(data.value)}
              />
              <div className={styles.treeButtonRow}>
                <Button size="small" appearance="subtle" icon={<AddRegular />} onClick={addFieldToOwningSection}>
                  Add field
                </Button>
                <Button size="small" appearance="subtle" icon={<AddRegular />} onClick={addRootSection}>
                  Add section
                </Button>
              </div>
              <div className={styles.treeButtonRow}>
                <Button size="small" appearance="subtle" onClick={() => setManualOpenIds(allOpenIds)}>
                  Expand all
                </Button>
                <Button size="small" appearance="subtle" onClick={() => setManualOpenIds([])}>
                  Collapse all
                </Button>
              </div>
            </div>
            <div className={styles.treeScroll}>
              {filteredNodes.length > 0 ? (
                <DesignerTree
                  nodes={filteredNodes}
                  selectedId={selectedNode?.id ?? ""}
                  onSelect={handleSelectNode}
                  openItems={openItems}
                  onOpenChange={handleOpenChange}
                  styles={styles}
                />
              ) : (
                <Text>No sections, fields or subforms match “{filter}”.</Text>
              )}
            </div>
          </Card>

          <Card appearance="outline" className={styles.panel}>
            {selectedNode ? (
              <>
                <div className={styles.nodeHeading}>
                  <Caption1 className={styles.path}>{selectedNode.path}</Caption1>
                  <div className={styles.nodeBadges}>
                    <Badge appearance="tint" color={nodeBadgeColor(selectedNode)}>
                      {selectedNode.kind === "section"
                        ? "Section"
                        : selectedNode.kind === "subform"
                          ? "Subform reference"
                          : fieldTypeLabel(selectedNode.type)}
                    </Badge>
                    {selectedNode.dataName ? (
                      <Badge appearance="outline" color="informative">
                        {selectedNode.dataName}
                      </Badge>
                    ) : null}
                    {selectedNode.flags.map((flag) => (
                      <Badge key={flag} appearance="tint" color="informative">
                        {flag}
                      </Badge>
                    ))}
                  </div>
                  <Subtitle2>{selectedNode.label}</Subtitle2>
                </div>
                <div className={styles.tabs}>
                  <TabList
                    size="small"
                    selectedValue={selectedTab}
                    onTabSelect={(_event, data) => setSelectedTab(data.value as InspectorTab)}
                    aria-label="Definition details"
                  >
                    <Tab value="overview" icon={<InfoRegular />}>
                      Overview
                    </Tab>
                    <Tab value="logic" icon={<FlashRegular />}>
                      Logic &amp; validation
                    </Tab>
                    <Tab value="choices" icon={<DocumentRegular />}>
                      Choices
                    </Tab>
                    <Tab value="json" icon={<CodeRegular />}>
                      JSON
                    </Tab>
                  </TabList>
                </div>
                <div className={styles.panelBody}>
                  {selectedNode.issues.length > 0 ? (
                    <MessageBar intent="warning" style={{ marginBottom: 12 }}>
                      <MessageBarBody>
                        <MessageBarTitle>Inspection notes</MessageBarTitle>
                        <ul className={styles.issueList}>
                          {selectedNode.issues.map((issue) => (
                            <li key={issue}>{issue}</li>
                          ))}
                        </ul>
                      </MessageBarBody>
                    </MessageBar>
                  ) : null}

                  {selectedTab === "overview" && selectedNode.kind === "section" ? (
                    <>
                      <div className={styles.fieldStack}>
                        <SectionOverview
                          node={selectedNode}
                          styles={styles}
                          onRootFormChange={patchRootForm}
                          onSectionNameChange={(name) =>
                            editSection(selectedNode, (section) => {
                              section.name = name;
                            })
                          }
                        />
                        <div className={styles.switchRow}>
                          <Button
                            size="small"
                            appearance="outline"
                            icon={<AddRegular />}
                            onClick={addFieldToOwningSection}
                          >
                            Add field to this section
                          </Button>
                          <Button
                            size="small"
                            appearance="outline"
                            icon={<DeleteRegular />}
                            onClick={deleteSelectedSection}
                          >
                            Delete section
                          </Button>
                        </div>
                      </div>
                    </>
                  ) : null}

                  {selectedTab === "overview" && selectedNode.kind !== "section" ? (
                    <div className={styles.fieldStack}>
                      <Field label="Label">
                        <Input
                          value={formatValue(selectedNode.field?.props.label)}
                          onChange={(_event, data) =>
                            patchFieldProps(selectedNode, { label: data.value })
                          }
                        />
                      </Field>
                      <div className={styles.fieldGrid}>
                        <Field label="Data name" hint="dataName">
                          <Input
                            value={formatValue(selectedNode.field?.props.dataName)}
                            onChange={(_event, data) =>
                              patchFieldProps(selectedNode, { dataName: data.value })
                            }
                          />
                        </Field>
                        <Field label="Field type">
                          <FluentSelect
                            ariaLabel="Field type"
                            value={selectedNode.type ?? "text"}
                            options={FIELD_TYPE_OPTIONS.map((type) => ({
                              value: type,
                              text: `${fieldTypeLabel(type)} (${type})`,
                            }))}
                            onChange={(type) => changeFieldType(selectedNode, type)}
                          />
                        </Field>
                      </div>

                      {!CONTENT_TYPES.has(selectedNode.type ?? "") ? (
                        <Field label="Help text" hint="helpText">
                          <Textarea
                            value={formatValue(selectedNode.field?.props.helpText)}
                            resize="vertical"
                            onChange={(_event, data) =>
                              patchFieldProps(selectedNode, { helpText: data.value })
                            }
                          />
                        </Field>
                      ) : (
                        <Field label="Content (sanitised HTML)" hint="content">
                          <Textarea
                            className={styles.jsonArea}
                            value={formatValue(selectedNode.field?.props.content)}
                            resize="vertical"
                            onChange={(_event, data) =>
                              patchFieldProps(selectedNode, { content: data.value })
                            }
                          />
                        </Field>
                      )}

                      {selectedNode.kind !== "subform" ? (
                        <div className={styles.switchRow}>
                          <Switch
                            label="Required (mandatory)"
                            checked={asBoolean(selectedNode.field?.props.mandatory)}
                            onChange={(_event, data) => patchFieldProps(selectedNode, { mandatory: data.checked })}
                          />
                          <Switch
                            label="Read only"
                            checked={asBoolean(selectedNode.field?.props.readOnly)}
                            onChange={(_event, data) => patchFieldProps(selectedNode, { readOnly: data.checked })}
                          />
                          <Switch
                            label="Initially hidden"
                            checked={asBoolean(selectedNode.field?.props.hidden)}
                            onChange={(_event, data) => patchFieldProps(selectedNode, { hidden: data.checked })}
                          />
                          <Switch
                            label="Include in summary"
                            checked={asBoolean(selectedNode.field?.props.summaryField)}
                            onChange={(_event, data) => patchFieldProps(selectedNode, { summaryField: data.checked })}
                          />
                        </div>
                      ) : null}

                      {selectedNode.kind === "subform" ? (
                        <>
                          <div className={styles.fieldGrid}>
                            <Field label="Subform definition" hint="formId">
                              <FluentSelect
                                ariaLabel="Subform definition"
                                value={String(selectedNode.field?.props.formId ?? "")}
                                placeholder="Select a loaded subform"
                                options={Object.entries(workingTree.subforms).map(([formId, subform]) => ({
                                  value: formId,
                                  text: `${subform.formName} — ${formId}`,
                                }))}
                                onChange={(formId) => {
                                  const subform = workingTree.subforms[formId];
                                  patchFieldProps(selectedNode, {
                                    formId,
                                    formName: subform?.formName ?? "",
                                    form: formId ? `"${formId}"` : "",
                                  });
                                }}
                              />
                            </Field>
                            <Field label="Subform display name" hint="formName">
                              <Input
                                value={formatValue(selectedNode.field?.props.formName)}
                                onChange={(_event, data) => patchFieldProps(selectedNode, { formName: data.value })}
                              />
                            </Field>
                          </div>
                          <div className={styles.switchRow}>
                            <Switch
                              label="Repeatable (multiple entries)"
                              checked={asBoolean(selectedNode.field?.props.repeatable)}
                              onChange={(_event, data) => patchFieldProps(selectedNode, { repeatable: data.checked })}
                            />
                          </div>
                        </>
                      ) : null}

                      {["text", "textarea", "richText", "number", "select", "radio"].includes(selectedNode.type ?? "") ? (
                        <Field label="Default value" hint="defaultValue">
                          <Input
                            value={formatValue(selectedNode.field?.props.defaultValue)}
                            onChange={(_event, data) =>
                              patchFieldProps(selectedNode, { defaultValue: data.value })
                            }
                          />
                        </Field>
                      ) : null}

                      <div className={styles.switchRow}>
                        <Button
                          size="small"
                          appearance="outline"
                          icon={<ArrowUpRegular />}
                          onClick={() => moveSelectedField(-1)}
                        >
                          Move field up
                        </Button>
                        <Button
                          size="small"
                          appearance="outline"
                          icon={<ArrowDownRegular />}
                          onClick={() => moveSelectedField(1)}
                        >
                          Move field down
                        </Button>
                        <Button
                          size="small"
                          appearance="outline"
                          icon={<DeleteRegular />}
                          onClick={deleteSelectedField}
                        >
                          Delete field
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {selectedTab === "logic" ? (
                    <LogicPanel
                      node={selectedNode}
                      styles={styles}
                      formulaTokens={formulaTokens}
                      evaluateToken={evaluateToken}
                      onFieldPatch={(patch) => patchFieldProps(selectedNode, patch)}
                      onSectionPatch={(patch) => patchSectionProps(selectedNode, patch)}
                    />
                  ) : null}

                  {selectedTab === "choices" ? (
                    <ChoicesPanel
                      node={selectedNode}
                      styles={styles}
                      onFieldPatch={(patch) => patchFieldProps(selectedNode, patch)}
                    />
                  ) : null}

                  {selectedTab === "json" ? (
                    <div className={styles.fieldStack}>
                      <Caption1>Raw definition for the selected node. Use Overview, Logic &amp; validation or Choices to edit it.</Caption1>
                      <Textarea
                        aria-label="Raw definition JSON"
                        className={styles.jsonArea}
                        readOnly
                        resize="vertical"
                        value={JSON.stringify(selectedNode.raw, null, 2)}
                      />
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <div className={styles.panelBody}>
                <Text>Select a node in the structure tree to edit it.</Text>
              </div>
            )}
          </Card>

          <Card appearance="outline" className={`${styles.panel} ${styles.previewPanel}`}>
            <div className={styles.panelHeader}>
              <div className={styles.panelTitleGroup}>
                <PlayRegular />
                <Subtitle2>Live preview</Subtitle2>
                <Badge appearance="outline" color="informative" size="small">
                  {mode === "gds" ? "GDS components" : "Compatibility layout"}
                </Badge>
                <Caption1 className={styles.previewMeta}>All sections · no page chrome</Caption1>
              </div>
              <Button
                size="small"
                appearance="subtle"
                icon={<ArrowSyncRegular />}
                onClick={() => setPreviewNonce((value) => value + 1)}
              >
                Reset preview
              </Button>
            </div>
            <Divider />
            <div className={styles.previewScroll} data-testid="live-preview">
              <FormRenderer
                key={`preview-${mode}-${previewNonce}`}
                tree={deferredTree}
                mode={mode}
                engine={previewEngine}
                chrome={false}
                wizard={false}
                showSummary={false}
                onSubmit={() => ({ message: "Live preview only." })}
              />
            </div>
          </Card>
        </div>
      </div>

      <Dialog open={newDialogOpen} onOpenChange={(_event, data) => setNewDialogOpen(data.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>New form or service</DialogTitle>
            <DialogContent className={styles.fieldStack}>
              <Field label="Form / service name" required>
                <Input
                  autoFocus
                  value={newFormName}
                  placeholder="For example: Report a missed bin"
                  onChange={(_event, data) => setNewFormName(data.value)}
                />
              </Field>
              <Field label="Description" hint="Optional. Shown beneath the title.">
                <Textarea
                  value={newFormDescription}
                  resize="vertical"
                  onChange={(_event, data) => setNewFormDescription(data.value)}
                />
              </Field>
              <Caption1>
                CrownForms creates a new AchieveForms definition with generated ids, a first section and a sample text
                question. It is saved as a local draft immediately.
              </Caption1>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setNewDialogOpen(false)}>
                Cancel
              </Button>
              <Button appearance="primary" disabled={!newFormName.trim()} onClick={handleNewForm}>
                Create form
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </FluentProvider>
  );
}
