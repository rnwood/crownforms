import type { ChangeEvent, RefObject } from "react";
import {
  Badge,
  Caption1,
  Field,
  Tab,
  TabList,
  Title3,
  Toolbar,
  ToolbarButton,
  ToolbarDivider,
} from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  ArrowLeftRegular,
  ArrowUndoRegular,
  ArrowUploadRegular,
  DeleteRegular,
  DocumentAddRegular,
  DocumentRegular,
  EyeRegular,
  FormRegular,
  PanelLeftRegular,
  SaveRegular,
} from "@fluentui/react-icons";
import type { FormTree, RendererMode } from "@crownforms/core";
import { hostLabel, manifest, type RemoteFormResult } from "../corpus";
import { FluentSelect } from "../FluentSelect";
import { draftSlug, type StoredDraft } from "./designer-store";
import type { DesignerStyles } from "./styles";

export function DesignerHeader({
  slug,
  tree,
  workingTree,
  mode,
  sourceUrl,
  remote,
  drafts,
  dirty,
  isDraft,
  stats,
  distinctTypes,
  fileInputRef,
  onNewForm,
  onImportClick,
  onImportFile,
  onExport,
  onSaveDraft,
  onDiscard,
  onDeleteDraft,
  onPreview,
  onExit,
  onSelectForm,
  onModeChange,
  styles,
}: {
  slug: string;
  tree: FormTree;
  workingTree: FormTree;
  mode: RendererMode;
  sourceUrl: string | null;
  remote: { result: RemoteFormResult; sourceUrl: string } | null;
  drafts: StoredDraft[];
  dirty: boolean;
  isDraft: boolean;
  stats: { sections: number; fields: number; subformReferences: number; loadedSubforms: number; expressions: number };
  distinctTypes: number;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onNewForm: () => void;
  onImportClick: () => void;
  onImportFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onExport: () => void;
  onSaveDraft: () => void;
  onDiscard: () => void;
  onDeleteDraft: () => void;
  onPreview: () => void;
  onExit: () => void;
  onSelectForm: (value: string) => void;
  onModeChange: (mode: RendererMode) => void;
  styles: DesignerStyles;
}) {
  const formOptions = [
    ...(remote ? [{ value: "live", text: `${tree.root.formName} — live retrieval` }] : []),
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
            {remote ? " · live retrieval" : isDraft ? " · local draft" : ` · sample ${slug}`}
          </Caption1>
        </div>
        <div className={styles.headerActions}>
          <Toolbar aria-label="Designer actions" size="small">
            <ToolbarButton icon={<DocumentAddRegular />} onClick={onNewForm}>
              New form
            </ToolbarButton>
            <ToolbarButton icon={<ArrowUploadRegular />} onClick={onImportClick}>
              Import
            </ToolbarButton>
            <ToolbarButton icon={<ArrowDownloadRegular />} onClick={onExport}>
              Export
            </ToolbarButton>
            <ToolbarButton icon={<SaveRegular />} onClick={onSaveDraft}>
              Save draft
            </ToolbarButton>
            {dirty ? (
              <ToolbarButton icon={<ArrowUndoRegular />} onClick={onDiscard}>
                Discard changes
              </ToolbarButton>
            ) : null}
            {isDraft ? (
              <ToolbarButton icon={<DeleteRegular />} onClick={onDeleteDraft}>
                Delete draft
              </ToolbarButton>
            ) : null}
            <ToolbarDivider />
            <ToolbarButton icon={<ArrowLeftRegular />} onClick={onPreview}>
              Preview form
            </ToolbarButton>
            <ToolbarButton icon={<DocumentRegular />} onClick={onExit}>
              All forms
            </ToolbarButton>
          </Toolbar>
          <input
            ref={fileInputRef}
            className={styles.hiddenInput}
            type="file"
            accept=".json,application/json"
            aria-label="Import form definition JSON"
            onChange={onImportFile}
          />
        </div>
      </div>

      <div className={styles.controlBar}>
        <Field label="Public form or saved draft" className={styles.formPicker}>
          <FluentSelect
            ariaLabel="Choose a form or draft to edit"
            value={slug}
            options={formOptions}
            onChange={onSelectForm}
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
            {stats.sections} sections
          </Badge>
          <Badge appearance="tint" color="informative">
            {stats.fields} fields
          </Badge>
          <Badge appearance="tint" color="informative">
            {stats.subformReferences} subform refs
          </Badge>
          <Badge appearance="tint" color="informative">
            {stats.loadedSubforms} subforms loaded
          </Badge>
          <Badge appearance="tint" color="informative">
            {stats.expressions} expressions
          </Badge>
          <Badge appearance="tint" color="informative">
            {distinctTypes} types
          </Badge>
        </div>
      </div>
    </header>
  );
}
