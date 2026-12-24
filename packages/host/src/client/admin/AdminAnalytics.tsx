import { useState } from "react";
import { Button, Field, Select, Text, makeStyles, tokens } from "@fluentui/react-components";
import type { SurveyCrossFormBenchmarkReport, SurveyResultsReport } from "@crownforms/core";
import type { AdminFormListItem } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, KeyValue, LoadingPanel, PageHeader, Panel } from "../components";

interface SlaSummary {
  withSla: number;
  active: number;
  overdue: number;
  dueSoon: number;
  openWithoutSla: number;
  completedOnTime: number;
  breached: number;
  metRate: number | null;
}

interface QueueAssigneeWorkload {
  assignee: string;
  totalCases: number;
  openCases: number;
  overdueCases: number;
  openTasks: number;
  overdueTasks: number;
}

interface QueueSummary {
  queue: string | null;
  total: number;
  open: number;
  unassigned: number;
  byStatus: Record<string, number>;
  byPriority: Record<string, number>;
  sla: SlaSummary;
  openTasks: number;
  overdueTasks: number;
  assignees: QueueAssigneeWorkload[];
}

interface AssigneeSummary {
  assignee: string;
  queues: string[];
  totalCases: number;
  openCases: number;
  overdueCases: number;
  byPriority: Record<string, number>;
  openTasks: number;
  overdueTasks: number;
  nextDueAt: string | null;
  nextSlaDueAt: string | null;
}

interface AnalyticsResponse {
  generatedAt: string;
  filters: { days: number; formId?: string; from: string; to: string };
  totals: {
    submissions: number;
    forms: number;
    cases: number;
    openCases?: number;
    unassignedCases?: number;
    slaOverdueCases?: number;
    openTasks: number;
    overdueTasks: number;
  };
  submissionsByDay: Array<{ date: string; count: number }>;
  submissionsByForm: Array<{ formId: string; formTitle: string; count: number }>;
  cases: {
    byStatus: Record<string, number>;
    byPriority?: Record<string, number>;
    open?: number;
    unassigned?: number;
    sla?: SlaSummary;
    queues?: QueueSummary[];
    assignees?: AssigneeSummary[];
  };
  tasks: { total: number; open: number; inProgress: number; done: number; cancelled: number; overdue: number };
  survey?: { forms: SurveyResultsReport[]; crossForm?: SurveyCrossFormBenchmarkReport };
  outbox?: { pending: number; processing: number; delivered: number; failed: number };
  auditEventsTotal?: number;
}

const useStyles = makeStyles({
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
    gap: "16px",
    alignItems: "start",
  },
  wide: { gridColumn: "1 / -1" },
  filters: { display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "flex-end" },
  cards: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
    gap: "12px",
  },
  card: {
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    padding: "12px",
    display: "grid",
    gap: "2px",
  },
  cardValue: { fontSize: tokens.fontSizeHero800, fontWeight: tokens.fontWeightSemibold, lineHeight: 1.1 },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  chart: {
    display: "flex",
    alignItems: "flex-end",
    gap: "3px",
    height: "160px",
    paddingTop: "8px",
    overflowX: "auto",
  },
  barColumn: {
    flex: "1 0 14px",
    minWidth: "14px",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: "4px",
  },
  bar: {
    width: "100%",
    minHeight: "2px",
    backgroundColor: tokens.colorBrandBackground,
    borderRadius: "2px 2px 0 0",
  },
  table: { width: "100%", borderCollapse: "collapse", fontSize: tokens.fontSizeBase300 },
  cell: {
    textAlign: "left",
    padding: "6px 8px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  cellRight: { textAlign: "right", padding: "6px 8px", borderBottom: `1px solid ${tokens.colorNeutralStroke3}` },
  list: { margin: 0, paddingLeft: "18px", display: "grid", gap: "4px" },
});

function statusLabel(value: string): string {
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function queueLabel(queue: string | null): string {
  return queue ?? "Unassigned";
}

function formatDeadline(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("en-GB");
}

function priorityBreakdown(counts: Record<string, number> | undefined): string {
  if (!counts) return "—";
  return ["urgent", "high", "normal", "low"]
    .map((priority) => `${counts[priority] ?? 0} ${priority}`)
    .join(" / ");
}

function metRateLabel(rate: number | null | undefined): string {
  return rate === null || rate === undefined ? "—" : `${rate}%`;
}

export function AdminAnalytics({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const [days, setDays] = useState("30");
  const [formId, setFormId] = useState("");
  const formsLoader = useLoader(
    () => adminApi<{ forms: AdminFormListItem[] }>(basePath, "/forms"),
    [basePath],
  );
  const query = new URLSearchParams({ days });
  if (formId) query.set("formId", formId);
  const { data, loading, error, reload } = useLoader(
    () => adminApi<AnalyticsResponse>(basePath, `/analytics?${query.toString()}`),
    [basePath, days, formId],
  );
  const maxDay = Math.max(1, ...(data?.submissionsByDay.map((item) => item.count) ?? [0]));
  const queues = data?.cases.queues ?? [];
  const queueAssignees = queues.flatMap((queue) =>
    queue.assignees.map((workload) => ({ queue: queue.queue, ...workload })),
  );
  const assignees = data?.cases.assignees ?? [];
  const sla = data?.cases.sla;
  const surveyExportQuery = (format: "csv" | "json"): string => {
    const params = new URLSearchParams({ days, format });
    if (formId) params.set("formId", formId);
    return `${basePath}/admin/api/analytics/survey/export?${params.toString()}`;
  };
  const crossForm = data?.survey?.crossForm;

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Analytics"
        description="Submission volume, case progress, task workload and outbox health from the host database."
      />
      <Panel>
        <div className={styles.filters}>
          <Field label="Period">
            <Select value={days} onChange={(event) => setDays(event.target.value)}>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="365">Last 365 days</option>
            </Select>
          </Field>
          <Field label="Form">
            <Select value={formId} onChange={(event) => setFormId(event.target.value)}>
              <option value="">All forms</option>
              {(formsLoader.data?.forms ?? []).map((form) => (
                <option key={form.id} value={form.id}>
                  {form.title}
                </option>
              ))}
            </Select>
          </Field>
          {data ? (
            <Text className={styles.muted}>
              {new Date(data.filters.from).toLocaleDateString("en-GB")} to{" "}
              {new Date(data.filters.to).toLocaleDateString("en-GB")}
            </Text>
          ) : null}
        </div>
      </Panel>
      {loading && !data ? <LoadingPanel label="Loading analytics." /> : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
      {data ? (
        <>
          <div className={styles.cards}>
            <div className={styles.card}>
              <span className={styles.muted}>Submissions</span>
              <span className={styles.cardValue}>{data.totals.submissions}</span>
            </div>
            <div className={styles.card}>
              <span className={styles.muted}>Forms with submissions</span>
              <span className={styles.cardValue}>{data.totals.forms}</span>
            </div>
            <div className={styles.card}>
              <span className={styles.muted}>Cases</span>
              <span className={styles.cardValue}>{data.totals.cases}</span>
            </div>
            <div className={styles.card}>
              <span className={styles.muted}>Open cases</span>
              <span className={styles.cardValue}>{data.totals.openCases ?? data.cases.open ?? 0}</span>
            </div>
            <div className={styles.card}>
              <span className={styles.muted}>Unassigned cases</span>
              <span className={styles.cardValue}>{data.totals.unassignedCases ?? data.cases.unassigned ?? 0}</span>
            </div>
            <div className={styles.card}>
              <span className={styles.muted}>SLA overdue cases</span>
              <span className={styles.cardValue}>{data.totals.slaOverdueCases ?? data.cases.sla?.overdue ?? 0}</span>
            </div>
            <div className={styles.card}>
              <span className={styles.muted}>Open tasks</span>
              <span className={styles.cardValue}>{data.totals.openTasks}</span>
            </div>
            <div className={styles.card}>
              <span className={styles.muted}>Overdue tasks</span>
              <span className={styles.cardValue}>{data.totals.overdueTasks}</span>
            </div>
          </div>

          <div className={styles.grid}>
            <div className={styles.wide}>
              <Panel title="Submissions over time" description={`Daily submitted records across the selected period.`}>
                <div className={styles.chart} role="img" aria-label="Daily submission counts">
                  {data.submissionsByDay.map((item) => (
                    <div
                      key={item.date}
                      className={styles.barColumn}
                      title={`${item.date}: ${item.count} submission${item.count === 1 ? "" : "s"}`}
                    >
                      <div
                        className={styles.bar}
                        style={{ height: `${Math.max(2, Math.round((item.count / maxDay) * 140))}px` }}
                      />
                      <span className={styles.muted} style={{ fontSize: 10 }}>
                        {item.date.slice(8)}
                      </span>
                    </div>
                  ))}
                </div>
                <Text className={styles.muted}>
                  Peak day: {maxDay} submission{maxDay === 1 ? "" : "s"}. Hover a bar for its date and count.
                </Text>
              </Panel>
            </div>

            <Panel title="Submissions by form">
              {data.submissionsByForm.length === 0 ? (
                <Text className={styles.muted}>No submissions in this period.</Text>
              ) : (
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th className={styles.cell}>Form</th>
                      <th className={styles.cellRight}>Submissions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.submissionsByForm.map((item) => (
                      <tr key={item.formId}>
                        <td className={styles.cell}>
                          {item.formTitle} <span className={styles.muted}>({item.formId})</span>
                        </td>
                        <td className={styles.cellRight}>{item.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Panel>

            <div className={styles.wide}>
              <Panel
                title="Call-centre queue dashboard"
                description="Open workload, SLA position, priority mix and task backlog by queue."
              >
                <div data-testid="queue-dashboard" style={{ display: "grid", gap: "16px" }}>
                  {queues.length === 0 ? (
                    <Text className={styles.muted}>No cases in queues for this period.</Text>
                  ) : (
                    <>
                      <table className={styles.table} aria-label="Queue SLA and priority breakdown">
                        <thead>
                          <tr>
                            <th className={styles.cell}>Queue</th>
                            <th className={styles.cellRight}>Open</th>
                            <th className={styles.cellRight}>Total</th>
                            <th className={styles.cellRight}>Unassigned</th>
                            <th className={styles.cellRight}>SLA overdue</th>
                            <th className={styles.cellRight}>Due within 1h</th>
                            <th className={styles.cellRight}>Overdue tasks</th>
                            <th className={styles.cell}>Priority (urgent / high / normal / low)</th>
                            <th className={styles.cellRight}>SLA met rate</th>
                          </tr>
                        </thead>
                        <tbody>
                          {queues.map((queue) => (
                            <tr key={queue.queue ?? "unassigned"} data-testid={`queue-row-${queue.queue ?? "unassigned"}`}>
                              <td className={styles.cell}>{queueLabel(queue.queue)}</td>
                              <td className={styles.cellRight}>{queue.open}</td>
                              <td className={styles.cellRight}>{queue.total}</td>
                              <td className={styles.cellRight}>{queue.unassigned}</td>
                              <td className={styles.cellRight}>{queue.sla.overdue}</td>
                              <td className={styles.cellRight}>{queue.sla.dueSoon}</td>
                              <td className={styles.cellRight}>{queue.overdueTasks}</td>
                              <td className={styles.cell}>{priorityBreakdown(queue.byPriority)}</td>
                              <td className={styles.cellRight}>{metRateLabel(queue.sla.metRate)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <div>
                        <h3 className="govuk-heading-s" style={{ marginTop: 0 }}>
                          Queue and assignee workload
                        </h3>
                        {queueAssignees.length === 0 ? (
                          <Text className={styles.muted}>No assigned cases or tasks in queues.</Text>
                        ) : (
                          <table className={styles.table} aria-label="Queue assignee workload">
                            <thead>
                              <tr>
                                <th className={styles.cell}>Queue</th>
                                <th className={styles.cell}>Assignee</th>
                                <th className={styles.cellRight}>Open cases</th>
                                <th className={styles.cellRight}>Total cases</th>
                                <th className={styles.cellRight}>SLA overdue cases</th>
                                <th className={styles.cellRight}>Open tasks</th>
                                <th className={styles.cellRight}>Overdue tasks</th>
                              </tr>
                            </thead>
                            <tbody>
                              {queueAssignees.map((row) => (
                                <tr key={`${row.queue ?? "unassigned"}:${row.assignee}`}>
                                  <td className={styles.cell}>{queueLabel(row.queue)}</td>
                                  <td className={styles.cell}>{row.assignee}</td>
                                  <td className={styles.cellRight}>{row.openCases}</td>
                                  <td className={styles.cellRight}>{row.totalCases}</td>
                                  <td className={styles.cellRight}>{row.overdueCases}</td>
                                  <td className={styles.cellRight}>{row.openTasks}</td>
                                  <td className={styles.cellRight}>{row.overdueTasks}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </Panel>
            </div>

            <Panel title="SLA and priority">
              {sla ? (
                <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "10px", margin: 0 }}>
                  <KeyValue label="Active with SLA">{sla.active}</KeyValue>
                  <KeyValue label="SLA overdue">{sla.overdue}</KeyValue>
                  <KeyValue label="Due within 1 hour">{sla.dueSoon}</KeyValue>
                  <KeyValue label="Open without SLA">{sla.openWithoutSla}</KeyValue>
                  <KeyValue label="Completed on time">{sla.completedOnTime}</KeyValue>
                  <KeyValue label="SLA breached">{sla.breached}</KeyValue>
                  <KeyValue label="On-time rate">{metRateLabel(sla.metRate)}</KeyValue>
                </dl>
              ) : (
                <Text className={styles.muted}>No case SLA data in this period.</Text>
              )}
              <h3 className="govuk-heading-s">Priority breakdown</h3>
              <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: "10px", margin: 0 }}>
                {["urgent", "high", "normal", "low"].map((priority) => (
                  <KeyValue key={priority} label={statusLabel(priority)}>
                    {data.cases.byPriority?.[priority] ?? 0}
                  </KeyValue>
                ))}
              </dl>
            </Panel>

            <div className={styles.wide}>
              <Panel
                title="Assignee workload"
                description="Open cases, SLA overdue cases, tasks and next deadlines by assigned staff member."
              >
                <div data-testid="assignee-dashboard">
                  {assignees.length === 0 ? (
                    <Text className={styles.muted}>No assigned cases or tasks in this period.</Text>
                  ) : (
                    <table className={styles.table} aria-label="Assignee workload">
                      <thead>
                        <tr>
                          <th className={styles.cell}>Assignee</th>
                          <th className={styles.cell}>Queues</th>
                          <th className={styles.cellRight}>Open cases</th>
                          <th className={styles.cellRight}>Total cases</th>
                          <th className={styles.cellRight}>SLA overdue cases</th>
                          <th className={styles.cell}>Priority mix</th>
                          <th className={styles.cellRight}>Open tasks</th>
                          <th className={styles.cellRight}>Overdue tasks</th>
                          <th className={styles.cell}>Next task due</th>
                          <th className={styles.cell}>Next SLA due</th>
                        </tr>
                      </thead>
                      <tbody>
                        {assignees.map((assignee) => (
                          <tr key={assignee.assignee} data-testid={`assignee-row-${assignee.assignee}`}>
                            <td className={styles.cell}>{assignee.assignee}</td>
                            <td className={styles.cell}>{assignee.queues.join(", ") || "—"}</td>
                            <td className={styles.cellRight}>{assignee.openCases}</td>
                            <td className={styles.cellRight}>{assignee.totalCases}</td>
                            <td className={styles.cellRight}>{assignee.overdueCases}</td>
                            <td className={styles.cell}>{priorityBreakdown(assignee.byPriority)}</td>
                            <td className={styles.cellRight}>{assignee.openTasks}</td>
                            <td className={styles.cellRight}>{assignee.overdueTasks}</td>
                            <td className={styles.cell}>{formatDeadline(assignee.nextDueAt)}</td>
                            <td className={styles.cell}>{formatDeadline(assignee.nextSlaDueAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </Panel>
            </div>

            <Panel title="Survey results">
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "12px" }}>
                <Button as="a" href={surveyExportQuery("csv")} appearance="secondary" size="small">
                  Export survey CSV
                </Button>
                <Button as="a" href={surveyExportQuery("json")} appearance="secondary" size="small">
                  Export survey JSON
                </Button>
              </div>
              {!data.survey || data.survey.forms.length === 0 ? (
                <Text className={styles.muted}>No survey responses in this period.</Text>
              ) : (
                <div style={{ display: "grid", gap: "20px" }}>
                  {data.survey.forms.map((report) => (
                    <section key={report.formId} aria-label={`Survey results for ${report.formTitle}`}>
                      <h3 className="govuk-heading-s" style={{ marginTop: 0 }}>
                        Survey results: {report.formTitle} <span className={styles.muted}>({report.responses} responses)</span>
                      </h3>
                      {report.nps.length > 0 ? (
                        <div style={{ marginBottom: "12px" }}>
                          <h4 className="govuk-heading-xs">Net Promoter Score</h4>
                          <table className={styles.table}>
                            <thead>
                              <tr>
                                <th className={styles.cell}>Question</th>
                                <th className={styles.cellRight}>NPS</th>
                                <th className={styles.cellRight}>Promoters</th>
                                <th className={styles.cellRight}>Passives</th>
                                <th className={styles.cellRight}>Detractors</th>
                                <th className={styles.cellRight}>Average</th>
                              </tr>
                            </thead>
                            <tbody>
                              {report.nps.map((item) => (
                                <tr key={item.fieldKey}>
                                  <td className={styles.cell}>{item.label ?? item.fieldKey}</td>
                                  <td className={styles.cellRight}>
                                    {item.score}
                                    {item.benchmark !== undefined ? ` (target ${item.benchmark}${item.benchmarkMet ? ", met" : ", below"})` : ""}
                                  </td>
                                  <td className={styles.cellRight}>{item.promoters}</td>
                                  <td className={styles.cellRight}>{item.passives}</td>
                                  <td className={styles.cellRight}>{item.detractors}</td>
                                  <td className={styles.cellRight}>{item.average}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                      {report.scores.length > 0 ? (
                        <div style={{ marginBottom: "12px" }}>
                          <h4 className="govuk-heading-xs">Scores</h4>
                          <table className={styles.table}>
                            <thead>
                              <tr>
                                <th className={styles.cell}>Score</th>
                                <th className={styles.cellRight}>Average</th>
                                <th className={styles.cellRight}>Range</th>
                                <th className={styles.cell}>Bands</th>
                              </tr>
                            </thead>
                            <tbody>
                              {report.scores.map((score) => (
                                <tr key={score.id}>
                                  <td className={styles.cell}>
                                    {score.label ?? score.id} <span className={styles.muted}>({score.responses} responses)</span>
                                  </td>
                                  <td className={styles.cellRight}>
                                    {score.average}
                                    {score.averagePercentage !== undefined ? ` (${score.averagePercentage}%)` : ""}
                                  </td>
                                  <td className={styles.cellRight}>
                                    {score.min}–{score.max}
                                  </td>
                                  <td className={styles.cell}>
                                    {score.bands.length > 0
                                      ? score.bands.map((band) => `${band.label ?? band.id}: ${band.count} (${band.percentage}%)`).join("; ")
                                      : "—"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                      {report.quotas.length > 0 ? (
                        <div style={{ marginBottom: "12px" }}>
                          <h4 className="govuk-heading-xs">Quotas</h4>
                          <table className={styles.table}>
                            <thead>
                              <tr>
                                <th className={styles.cell}>Quota</th>
                                <th className={styles.cellRight}>Used</th>
                                <th className={styles.cellRight}>Responses</th>
                                <th className={styles.cellRight}>Limit</th>
                                <th className={styles.cellRight}>Remaining</th>
                              </tr>
                            </thead>
                            <tbody>
                              {report.quotas.map((quota) => (
                                <tr key={quota.quotaId}>
                                  <td className={styles.cell}>
                                    {quota.label ?? quota.quotaId} {quota.weighted ? <span className={styles.muted}>(weighted)</span> : null}{" "}
                                    {quota.exceeded ? <strong>(full)</strong> : null}
                                  </td>
                                  <td className={styles.cellRight}>{quota.used}</td>
                                  <td className={styles.cellRight}>{quota.responses}</td>
                                  <td className={styles.cellRight}>{quota.limit}</td>
                                  <td className={styles.cellRight}>{quota.remaining}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                      {report.benchmarks.length > 0 ? (
                        <div style={{ marginBottom: "12px" }}>
                          <h4 className="govuk-heading-xs">Benchmarks</h4>
                          <table className={styles.table}>
                            <thead>
                              <tr>
                                <th className={styles.cell}>Benchmark</th>
                                <th className={styles.cell}>Metric</th>
                                <th className={styles.cellRight}>Value</th>
                                <th className={styles.cellRight}>Target</th>
                                <th className={styles.cell}>Status</th>
                              </tr>
                            </thead>
                            <tbody>
                              {report.benchmarks.map((benchmark) => (
                                <tr key={benchmark.id}>
                                  <td className={styles.cell}>{benchmark.label ?? benchmark.id}</td>
                                  <td className={styles.cell}>{benchmark.metric}</td>
                                  <td className={styles.cellRight}>{benchmark.value ?? "—"}</td>
                                  <td className={styles.cellRight}>
                                    {benchmark.direction === "atMost" ? "≤ " : "≥ "}
                                    {benchmark.target}
                                  </td>
                                  <td className={styles.cell}>
                                    {benchmark.met === undefined ? "No data" : benchmark.met ? "Met" : "Not met"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                      {report.questions.length > 0 ? (
                        <div>
                          <h4 className="govuk-heading-xs">Responses by question</h4>
                          <table className={styles.table}>
                            <thead>
                              <tr>
                                <th className={styles.cell}>Question</th>
                                <th className={styles.cellRight}>Answered</th>
                                <th className={styles.cellRight}>Missing</th>
                                <th className={styles.cellRight}>Average</th>
                                <th className={styles.cell}>Distribution</th>
                              </tr>
                            </thead>
                            <tbody>
                              {report.questions.map((question) => (
                                <tr key={question.fieldKey}>
                                  <td className={styles.cell}>{question.label}</td>
                                  <td className={styles.cellRight}>{question.answered}</td>
                                  <td className={styles.cellRight}>{question.missing}</td>
                                  <td className={styles.cellRight}>{question.average ?? "—"}</td>
                                  <td className={styles.cell}>
                                    {question.distribution.length > 0
                                      ? question.distribution
                                          .slice(0, 8)
                                          .map((item) => `${item.label}: ${item.count} (${item.percentage}%)`)
                                          .join("; ") + (question.distribution.length > 8 ? `; +${question.distribution.length - 8} more` : "")
                                      : "—"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                      {report.warnings.length > 0 ? (
                        <ul className={styles.list} aria-label={`Survey configuration warnings for ${report.formTitle}`}>
                          {report.warnings.map((warning, index) => (
                            <li key={`${warning.code}-${index}`}>{warning.message}</li>
                          ))}
                        </ul>
                      ) : null}
                    </section>
                  ))}
                  {crossForm && (crossForm.benchmarks.length > 0 || crossForm.metrics.length > 0) ? (
                    <section aria-label="Cross-form survey benchmarks">
                      <h3 className="govuk-heading-s" style={{ marginTop: 0 }}>
                        Cross-form benchmarks
                      </h3>
                      <p className={styles.muted} style={{ marginTop: 0 }}>
                        Compares forms reporting the same metric. Cohort status compares each form to the average across
                        forms; rank is direction-aware (1 = best, ties share a rank).
                      </p>
                      {crossForm.benchmarks.length > 0 ? (
                        <div style={{ marginBottom: "12px" }}>
                          <h4 className="govuk-heading-xs">Benchmark comparison</h4>
                          <table className={styles.table}>
                            <thead>
                              <tr>
                                <th className={styles.cell}>Benchmark</th>
                                <th className={styles.cell}>Form</th>
                                <th className={styles.cell}>Metric</th>
                                <th className={styles.cellRight}>Value</th>
                                <th className={styles.cellRight}>Target</th>
                                <th className={styles.cell}>Status</th>
                                <th className={styles.cellRight}>Cohort avg</th>
                                <th className={styles.cellRight}>Difference</th>
                                <th className={styles.cell}>Cohort status</th>
                                <th className={styles.cell}>Rank</th>
                              </tr>
                            </thead>
                            <tbody>
                              {crossForm.benchmarks.map((benchmark) => (
                                <tr key={`${benchmark.formId}-${benchmark.benchmarkId}`}>
                                  <td className={styles.cell}>{benchmark.label ?? benchmark.benchmarkId}</td>
                                  <td className={styles.cell}>{benchmark.formTitle}</td>
                                  <td className={styles.cell}>{benchmark.metric}</td>
                                  <td className={styles.cellRight}>{benchmark.value ?? "-"}</td>
                                  <td className={styles.cellRight}>
                                    {benchmark.direction === "atMost" ? "≤ " : "≥ "}
                                    {benchmark.target}
                                  </td>
                                  <td className={styles.cell}>
                                    {benchmark.met === undefined ? "No data" : benchmark.met ? "Met" : "Not met"}
                                  </td>
                                  <td className={styles.cellRight}>{benchmark.cohortAverage ?? "-"}</td>
                                  <td className={styles.cellRight}>
                                    {benchmark.deltaFromCohort !== undefined
                                      ? `${benchmark.deltaFromCohort > 0 ? "+" : ""}${benchmark.deltaFromCohort}`
                                      : "-"}
                                  </td>
                                  <td className={styles.cell}>
                                    {benchmark.cohortMet === undefined
                                      ? "No data"
                                      : benchmark.cohortMet
                                        ? benchmark.direction === "atLeast"
                                          ? "At/above cohort"
                                          : "At/below cohort"
                                        : benchmark.direction === "atLeast"
                                          ? "Below cohort"
                                          : "Above cohort"}
                                  </td>
                                  <td className={styles.cell}>
                                    {benchmark.rank !== undefined ? `#${benchmark.rank} of ${benchmark.formsInCohort}` : "-"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                      {crossForm.metrics.length > 0 ? (
                        <div>
                          <h4 className="govuk-heading-xs">Metric cohorts</h4>
                          <table className={styles.table}>
                            <thead>
                              <tr>
                                <th className={styles.cell}>Metric</th>
                                <th className={styles.cellRight}>Forms</th>
                                <th className={styles.cellRight}>Responses</th>
                                <th className={styles.cellRight}>Average</th>
                                <th className={styles.cell}>Lowest</th>
                                <th className={styles.cell}>Highest</th>
                              </tr>
                            </thead>
                            <tbody>
                              {crossForm.metrics.map((metric) => (
                                <tr key={metric.metric}>
                                  <td className={styles.cell}>{metric.metric}</td>
                                  <td className={styles.cellRight}>{metric.formsWithValue}</td>
                                  <td className={styles.cellRight}>{metric.totalResponses}</td>
                                  <td className={styles.cellRight}>{metric.average ?? "-"}</td>
                                  <td className={styles.cell}>
                                    {metric.min ? `${metric.min.formTitle}: ${metric.min.value ?? "-"}` : "-"}
                                  </td>
                                  <td className={styles.cell}>
                                    {metric.max ? `${metric.max.formTitle}: ${metric.max.value ?? "-"}` : "-"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                    </section>
                  ) : null}
                </div>
              )}
            </Panel>

            <Panel title="Cases by status">
              <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "10px", margin: 0 }}>
                {Object.entries(data.cases.byStatus).map(([status, count]) => (
                  <KeyValue key={status} label={statusLabel(status)}>
                    {count}
                  </KeyValue>
                ))}
              </dl>
            </Panel>

            <Panel title="Task workload">
              <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: "10px", margin: 0 }}>
                <KeyValue label="Total">{data.tasks.total}</KeyValue>
                <KeyValue label="Open">{data.tasks.open}</KeyValue>
                <KeyValue label="In progress">{data.tasks.inProgress}</KeyValue>
                <KeyValue label="Done">{data.tasks.done}</KeyValue>
                <KeyValue label="Cancelled">{data.tasks.cancelled}</KeyValue>
                <KeyValue label="Overdue">{data.tasks.overdue}</KeyValue>
              </dl>
            </Panel>

            <Panel title="System health">
              <dl style={{ display: "grid", gap: "8px", margin: 0 }}>
                {data.outbox ? (
                  <>
                    <KeyValue label="Outbox pending">{data.outbox.pending}</KeyValue>
                    <KeyValue label="Outbox processing">{data.outbox.processing}</KeyValue>
                    <KeyValue label="Outbox delivered">{data.outbox.delivered}</KeyValue>
                    <KeyValue label="Outbox failed">{data.outbox.failed}</KeyValue>
                  </>
                ) : null}
                {data.auditEventsTotal !== undefined ? (
                  <KeyValue label="Audit events">{data.auditEventsTotal}</KeyValue>
                ) : null}
                <KeyValue label="Generated">{new Date(data.generatedAt).toLocaleString("en-GB")}</KeyValue>
              </dl>
            </Panel>
          </div>
        </>
      ) : null}
    </div>
  );
}
