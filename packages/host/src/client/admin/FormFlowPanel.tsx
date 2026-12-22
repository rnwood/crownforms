import { Badge, Text, makeStyles, tokens } from "@fluentui/react-components";
import { FlowchartRegular } from "@fluentui/react-icons";
import type { AdminFlowStageSummary, AdminFlowSummary } from "../../admin-types";
import { EmptyState, KeyValue } from "../components";

const STAGE_TYPE_LABELS: Record<string, string> = {
  form: "Form stage",
  condition: "Condition stage",
  redirect: "Redirect stage",
  action: "Action stage",
  confirmation: "Confirmation stage",
};

const useStyles = makeStyles({
  stack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "16px",
  },
  kvGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
    gap: "14px 20px",
    margin: 0,
  },
  badges: {
    display: "inline-flex",
    flexWrap: "wrap",
    gap: "4px",
    alignItems: "center",
  },
  sectionTitle: {
    margin: "0 0 8px",
    fontSize: tokens.fontSizeBase400,
    fontWeight: tokens.fontWeightSemibold,
  },
  stageList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    rowGap: "10px",
  },
  stageCard: {
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    padding: "12px 14px",
    backgroundColor: tokens.colorNeutralBackground1,
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
  },
  stageHeader: {
    display: "flex",
    alignItems: "flex-start",
    gap: "10px",
  },
  step: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "24px",
    height: "24px",
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground2,
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
  },
  stageTitleGroup: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  stageTitle: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "6px",
  },
  meta: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    overflowWrap: "anywhere",
  },
  detail: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: "6px",
    fontSize: tokens.fontSizeBase300,
    overflowWrap: "anywhere",
  },
  detailLabel: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
    textTransform: "uppercase",
    letterSpacing: "0.03em",
  },
  inlineList: {
    margin: 0,
    paddingLeft: "18px",
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  subtle: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
  icon: {
    color: tokens.colorNeutralForeground3,
    flexShrink: 0,
  },
});

export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** Short flow counts used in service grids, version tables and summaries. */
export function flowCountsSummary(flow: AdminFlowSummary): string {
  if (flow.stageCount === 0) return "No flow";
  const parts = [plural(flow.stageCount, "flow stage")];
  if (flow.routeCount > 0) parts.push(plural(flow.routeCount, "flow route"));
  if (flow.actionCount > 0) parts.push(plural(flow.actionCount, "flow action"));
  return parts.join(" · ");
}

/** Sections, fields and flow counts for a form/version summary line. */
export function structureSummary(item: { sections: number; fields: number; flow: AdminFlowSummary }): string {
  return `${plural(item.sections, "section")} · ${plural(item.fields, "field")} · ${flowCountsSummary(item.flow)}`;
}

export function FlowBadges({
  flow,
  showSingle = false,
}: {
  flow: AdminFlowSummary;
  showSingle?: boolean;
}) {
  const styles = useStyles();
  if (flow.stageCount === 0) return null;
  return (
    <span className={styles.badges}>
      {flow.isMultiStage ? (
        <Badge appearance="tint" color="brand" size="small">
          Multi-stage
        </Badge>
      ) : showSingle ? (
        <Badge appearance="tint" color="informative" size="small">
          Single-stage
        </Badge>
      ) : null}
      {flow.hasBranching ? (
        <Badge appearance="tint" color="warning" size="small">
          Branching
        </Badge>
      ) : null}
    </span>
  );
}

export function FlowStageTypeBadge({ type }: { type: AdminFlowStageSummary["type"] }) {
  return (
    <Badge appearance="tint" color="informative" size="small">
      {STAGE_TYPE_LABELS[type] ?? `${type} stage`}
    </Badge>
  );
}

export function FormFlowPanel({ flow }: { flow: AdminFlowSummary }) {
  const styles = useStyles();
  if (flow.stageCount === 0) {
    return (
      <EmptyState title="No flow">
        This form definition does not include a flow. Publish it from the designer to generate a flow with one stage per
        section and a confirmation stage.
      </EmptyState>
    );
  }

  const stageById = new Map(flow.stages.map((stage) => [stage.id, stage]));
  const stageLabel = (id: string): string => {
    const stage = stageById.get(id);
    return stage?.title && stage.title !== stage.id ? `${stage.title} (${stage.id})` : id;
  };
  const stageBreakdown = [
    plural(flow.formStageCount, "form"),
    plural(flow.conditionStageCount, "condition"),
    plural(flow.redirectStageCount, "redirect"),
    plural(flow.actionStageCount, "action"),
    plural(flow.confirmationStageCount, "confirmation"),
  ].join(" · ");

  return (
    <div className={styles.stack}>
      <span className={styles.badges}>
        <FlowchartRegular className={styles.icon} aria-hidden="true" />
        <FlowBadges flow={flow} showSingle />
      </span>

      <dl className={styles.kvGrid}>
        <KeyValue label="Start stage">{flow.start ? stageLabel(flow.start) : "Not set"}</KeyValue>
        <KeyValue label="Flow stages">
          <div>
            <Text weight="semibold">{flow.stageCount}</Text>
          </div>
          <div className={styles.subtle}>{stageBreakdown}</div>
        </KeyValue>
        <KeyValue label="Flow routes">
          <div>
            <Text weight="semibold">{flow.routeCount}</Text>
          </div>
          <div className={styles.subtle}>{plural(flow.conditionalRouteCount, "conditional route")}</div>
        </KeyValue>
        <KeyValue label="Flow actions">
          <div>
            <Text weight="semibold">{flow.actionCount}</Text>
          </div>
          <div className={styles.subtle}>
            {flow.actionStageCount > 0 ? `${plural(flow.actionStageCount, "action stage")}` : "No action stages"}
          </div>
        </KeyValue>
        {flow.name || flow.id ? (
          <KeyValue label="Flow ID">{flow.name && flow.id ? `${flow.name} (${flow.id})` : flow.name ?? flow.id}</KeyValue>
        ) : null}
      </dl>

      <section aria-labelledby="flow-stages-heading">
        <h3 id="flow-stages-heading" className={styles.sectionTitle}>
          Flow stages
        </h3>
        <ol className={styles.stageList} aria-label="Flow stages">
          {flow.stages.map((stage, index) => (
            <li key={stage.id} className={styles.stageCard}>
              <div className={styles.stageHeader}>
                <span className={styles.step} aria-hidden="true">
                  {index + 1}
                </span>
                <div className={styles.stageTitleGroup}>
                  <div className={styles.stageTitle}>
                    <Text weight="semibold">{stage.title || stage.id}</Text>
                    {flow.start === stage.id ? (
                      <Badge appearance="tint" color="brand" size="small">
                        Start
                      </Badge>
                    ) : null}
                    <FlowStageTypeBadge type={stage.type} />
                  </div>
                  <div className={styles.meta}>
                    <code>{stage.id}</code>
                    {stage.sectionId ? (
                      <>
                        {" "}
                        · section <code>{stage.sectionId}</code>
                      </>
                    ) : null}
                  </div>
                </div>
              </div>

              {stage.condition ? (
                <div className={styles.detail}>
                  <span className={styles.detailLabel}>Condition</span>
                  <code>{stage.condition}</code>
                </div>
              ) : null}

              <div className={styles.detail}>
                <span className={styles.detailLabel}>{stage.routes.length > 0 ? "Flow routes" : "Next"}</span>
                {stage.routes.length > 0 ? (
                  <ul className={styles.inlineList}>
                    {stage.routes.map((route, routeIndex) => (
                      <li key={`${stage.id}:route:${route.id ?? routeIndex}`}>
                        {route.label ? <strong>{route.label}: </strong> : null}
                        {route.when ? (
                          <>
                            when <code>{route.when}</code> →{" "}
                          </>
                        ) : (
                          <>otherwise → </>
                        )}
                        {stageLabel(route.next)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span>{stage.next ? `→ ${stageLabel(stage.next)}` : <span className={styles.subtle}>End of flow</span>}</span>
                )}
              </div>

              {stage.actions.length > 0 ? (
                <div className={styles.detail}>
                  <span className={styles.detailLabel}>Flow actions</span>
                  <ul className={styles.inlineList}>
                    {stage.actions.map((action, actionIndex) => (
                      <li key={`${stage.id}:action:${action.id ?? actionIndex}`}>
                        <strong>{action.title || action.type}</strong>{" "}
                        <span className={styles.subtle}>({action.type})</span>
                        {action.when ? (
                          <>
                            {" "}
                            when <code>{action.when}</code>
                          </>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
