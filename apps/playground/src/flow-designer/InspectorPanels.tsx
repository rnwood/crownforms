import { Button, Input, Textarea } from "@fluentui/react-components";
import { DeleteRegular } from "@fluentui/react-icons";
import type { FormDefinition, FormRoute, FormStage } from "@crownforms/core";
import { ExpressionEditor } from "@crownforms/designer";
import { FluentSelect, type FluentSelectOption } from "@crownforms/designer";
import { STAGE_TYPE_LABELS, type ExpressionSharedProps } from "./helpers";

interface EdgeInspectorProps {
  edgeSource: FormStage;
  route: FormRoute | undefined;
  routeIndex: number | undefined;
  stages: FormStage[];
  routeTargetOptions: (stageId: string) => FluentSelectOption[];
  expressionProps: ExpressionSharedProps;
  onUpdateRoute: (stageId: string, routeIndex: number, patch: Partial<FormRoute>) => void;
  onDeleteRoute: (stageId: string, routeIndex: number) => void;
  onDeleteDefault: () => void;
}

export function EdgeInspector({
  edgeSource,
  route,
  routeIndex,
  stages,
  routeTargetOptions,
  expressionProps,
  onUpdateRoute,
  onDeleteRoute,
  onDeleteDefault,
}: EdgeInspectorProps) {
  return (
    <>
      <h2>{routeIndex === undefined ? "Default route" : `Route ${routeIndex + 1}`}</h2>
      <p className="cf-flow-help">
        From <strong>{edgeSource.title}</strong> to{" "}
        <strong>{stages.find((stage) => stage.id === (route?.next ?? edgeSource.next))?.title ?? "unknown"}</strong>.
      </p>
      {route ? (
        <>
          <div className="cf-flow-field">
            <ExpressionEditor
              label="Route condition"
              value={route.when ?? ""}
              onChange={(value) => onUpdateRoute(edgeSource.id, routeIndex!, { when: value || undefined })}
              helpText="Leave blank for the fallback route taken when no earlier condition matches."
              {...expressionProps}
            />
          </div>
          <div className="cf-flow-field">
            <label htmlFor="flow-edge-label">Label (optional)</label>
            <Input
              id="flow-edge-label"
              aria-label="Route label"
              value={route.label ?? ""}
              onChange={(event) => onUpdateRoute(edgeSource.id, routeIndex!, { label: event.currentTarget.value || undefined })}
            />
          </div>
          <div className="cf-flow-field">
            <label>Go to step</label>
            <FluentSelect
              ariaLabel="Route target"
              value={route.next}
              options={routeTargetOptions(edgeSource.id)}
              onChange={(value) => onUpdateRoute(edgeSource.id, routeIndex!, { next: value })}
            />
          </div>
          <Button
            icon={<DeleteRegular />}
            appearance="secondary"
            onClick={() => onDeleteRoute(edgeSource.id, routeIndex!)}
          >
            Delete route
          </Button>
        </>
      ) : (
        <>
          <p className="cf-flow-note">This default connector is the step's default next step. Remove it or choose another default in the source step inspector.</p>
          <Button icon={<DeleteRegular />} appearance="secondary" onClick={onDeleteDefault}>
            Delete default route
          </Button>
        </>
      )}
    </>
  );
}

interface ServiceInspectorProps {
  formState: FormDefinition;
  stages: FormStage[];
  onUpdateFormDetails: (patch: Partial<Pick<FormDefinition, "title" | "name" | "description">>) => void;
  onSelectStage: (stageId: string) => void;
}

export function ServiceInspector({ formState, stages, onUpdateFormDetails, onSelectStage }: ServiceInspectorProps) {
  const start = formState.flow?.start;
  return (
    <>
      <h2>Service details</h2>
      <p className="cf-flow-help">
        Select a step or route on the canvas to edit it, or edit the service details below. Use{" "}
        <strong>Add form step</strong>, <strong>Add condition</strong>, <strong>Add redirect</strong> and <strong>Add action</strong>{" "}
        to build a multi-stage service.
      </p>
      <div className="cf-flow-field">
        <label htmlFor="flow-service-title">Service title</label>
        <Input
          id="flow-service-title"
          aria-label="Service title"
          value={formState.title ?? formState.name}
          onChange={(_event, data) => onUpdateFormDetails({ title: data.value })}
        />
      </div>
      <div className="cf-flow-field">
        <label htmlFor="flow-service-name">Service name</label>
        <Input
          id="flow-service-name"
          aria-label="Service name"
          value={formState.name}
          onChange={(_event, data) => onUpdateFormDetails({ name: data.value })}
        />
      </div>
      <div className="cf-flow-field">
        <label htmlFor="flow-service-description">Description</label>
        <Textarea
          id="flow-service-description"
          aria-label="Service description"
          resize="vertical"
          value={formState.description ?? ""}
          onChange={(_event, data) => onUpdateFormDetails({ description: data.value })}
        />
      </div>
      <h3>Steps ({stages.length})</h3>
      {stages.map((stage) => (
        <div className="cf-flow-card" key={stage.id}>
          <div className="cf-flow-card-header">
            <span>
              {stage.title || "(untitled)"}
              {stage.id === start ? " · Start" : ""}
            </span>
            <span>{STAGE_TYPE_LABELS[stage.type] ?? stage.type}</span>
          </div>
          <Button size="small" appearance="outline" onClick={() => onSelectStage(stage.id)}>
            Select step
          </Button>
        </div>
      ))}
      <h3>Actions on the active path</h3>
      <p className="cf-flow-note">
        Actions belong to steps and are included in the submission payload for the active path. Edits are stored in
        your browser only.
      </p>
    </>
  );
}
