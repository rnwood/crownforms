import { Button } from "@fluentui/react-components";
import { AddRegular, PlayRegular, SaveRegular } from "@fluentui/react-icons";
import type { ChangeEvent, RefObject } from "react";
import type { FormStageType } from "@crownforms/core";
import { FluentSelect } from "@crownforms/designer";
import { ImportFileInput } from "./FlowDialogs";

interface FlowToolbarProps {
  title: string;
  sourceLabel: string;
  stageCount: number;
  draftId: string | null;
  powerPagesSchema: "classic" | "modern";
  saveMessage: string;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onBack: () => void;
  onSaveDraft: () => void;
  onOpenPreview: () => void;
  onAddStage: (type: FormStageType) => void;
  onAutoLayout: () => void;
  onStartNewFlow: () => void;
  onImportJson: (event: ChangeEvent<HTMLInputElement>) => void | Promise<void>;
  onExportJson: () => void;
  onExportAchieve: () => void;
  onExportPowerPages: () => void;
  onPowerPagesSchemaChange: (value: "classic" | "modern") => void;
}

export function FlowToolbar({
  title,
  sourceLabel,
  stageCount,
  draftId,
  powerPagesSchema,
  saveMessage,
  fileInputRef,
  onBack,
  onSaveDraft,
  onOpenPreview,
  onAddStage,
  onAutoLayout,
  onStartNewFlow,
  onImportJson,
  onExportJson,
  onExportAchieve,
  onExportPowerPages,
  onPowerPagesSchemaChange,
}: FlowToolbarProps) {
  return (
    <header className="cf-flow-header">
      <Button appearance="secondary" onClick={onBack}>
        Back to forms
      </Button>
      <div className="cf-flow-title">
        <h1>{title}</h1>
        <span>
          Flow designer · {sourceLabel} · {stageCount} stages
          {draftId ? ` · draft ${draftId}` : ""}
        </span>
      </div>
      <div className="cf-flow-toolbar">
        <Button icon={<SaveRegular />} appearance="primary" onClick={onSaveDraft}>
          Save draft
        </Button>
        <Button icon={<PlayRegular />} onClick={onOpenPreview}>
          Preview flow
        </Button>
        <Button icon={<AddRegular />} appearance="outline" onClick={() => onAddStage("form")}>
          Add form step
        </Button>
        <Button appearance="outline" onClick={() => onAddStage("condition")}>
          Add condition
        </Button>
        <Button appearance="outline" onClick={() => onAddStage("redirect")}>
          Add redirect
        </Button>
        <Button appearance="outline" onClick={() => onAddStage("action")}>
          Add action
        </Button>
        <Button appearance="outline" onClick={onAutoLayout}>
          Auto layout
        </Button>
        <Button appearance="outline" onClick={onStartNewFlow}>
          New flow
        </Button>
        <Button appearance="outline" onClick={() => fileInputRef.current?.click()}>
          Import JSON
        </Button>
        <Button appearance="outline" onClick={onExportJson}>
          Export form JSON
        </Button>
        <Button appearance="outline" onClick={onExportAchieve}>
          Export AchieveForms JSON
        </Button>
        <div className="cf-flow-export-select">
          <FluentSelect
            ariaLabel="Power Pages schema"
            value={powerPagesSchema}
            options={[
              { value: "classic", text: "Classic Power Pages (standard data model)" },
              { value: "modern", text: "Modern Power Pages (enhanced data model)" },
            ]}
            onChange={(value) => onPowerPagesSchemaChange(value === "modern" ? "modern" : "classic")}
          />
        </div>
        <Button appearance="outline" onClick={onExportPowerPages}>
          Export Power Pages ZIP
        </Button>
        <ImportFileInput inputRef={fileInputRef} onImportJson={onImportJson} />
        {saveMessage ? (
          <span className="cf-flow-ok" role="status">
            {saveMessage}
          </span>
        ) : null}
      </div>
    </header>
  );
}
