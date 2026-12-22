import { useSyncExternalStore } from "react";
import type { AchieveFormEngine } from "@crownforms/core";

export interface SubmittedRecord {
  submittedAt: string;
  reference?: string;
  formName: string;
  values: Record<string, unknown>;
  payloadTokens: Record<string, unknown>;
}

function truncateJson(value: unknown, limit = 28000): string {
  const text = JSON.stringify(value, null, 2) ?? "null";
  return text.length > limit ? `${text.slice(0, limit)}\n… truncated at ${limit.toLocaleString("en-GB")} characters` : text;
}

export interface InspectorProps {
  engine: AchieveFormEngine;
  lastSubmission: SubmittedRecord | null;
}

/** Live engine snapshot used by the collapsible inspector and the designer's preview panel. */
export function InspectorContent({ engine, lastSubmission }: InspectorProps) {
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const diagnostics = snapshot.diagnostics;

  return (
    <>
      <p className="govuk-body-s">
        Version {snapshot.version} · {snapshot.visibleSections.length} of {snapshot.sections.length} sections visible ·{" "}
        {snapshot.errorList.length} visible validation {snapshot.errorList.length === 1 ? "error" : "errors"} ·{" "}
        {diagnostics.length} {diagnostics.length === 1 ? "diagnostic" : "diagnostics"}
      </p>
      {diagnostics.length > 0 ? (
        <>
          <h3 className="govuk-heading-s">Diagnostics</h3>
          <table className="govuk-table govuk-table--small-text-until-tablet">
            <caption className="govuk-visually-hidden">Engine diagnostics</caption>
            <thead className="govuk-table__head">
              <tr className="govuk-table__row">
                <th scope="col" className="govuk-table__header">
                  Code
                </th>
                <th scope="col" className="govuk-table__header">
                  Field
                </th>
                <th scope="col" className="govuk-table__header">
                  Message
                </th>
              </tr>
            </thead>
            <tbody className="govuk-table__body">
              {diagnostics.map((diagnostic, index) => (
                <tr className="govuk-table__row" key={`${diagnostic.code}-${diagnostic.fieldKey ?? "form"}-${index}`}>
                  <td className="govuk-table__cell">
                    <code>{diagnostic.code}</code>
                  </td>
                  <td className="govuk-table__cell">
                    <code>{diagnostic.fieldKey ?? "—"}</code>
                  </td>
                  <td className="govuk-table__cell">{diagnostic.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}

      <h3 className="govuk-heading-s">Values</h3>
      <pre className="cf-code-block" tabIndex={0} aria-label="Current form values as JSON">
        {truncateJson(snapshot.values)}
      </pre>

      <h3 className="govuk-heading-s">Visible errors</h3>
      {snapshot.errorList.length > 0 ? (
        <pre className="cf-code-block" tabIndex={0} aria-label="Visible validation errors as JSON">
          {truncateJson(snapshot.errorList, 10000)}
        </pre>
      ) : (
        <p className="govuk-body-s">No validation errors are currently visible.</p>
      )}

      <h3 className="govuk-heading-s">Summary model</h3>
      {snapshot.summary.length > 0 ? (
        <pre className="cf-code-block" tabIndex={0} aria-label="Check your answers summary as JSON">
          {truncateJson(snapshot.summary, 12000)}
        </pre>
      ) : (
        <p className="govuk-body-s">No summary rows are visible yet.</p>
      )}

      {lastSubmission ? (
        <>
          <h3 className="govuk-heading-s">Last local submission</h3>
          <p className="govuk-body-s">
            {lastSubmission.reference ? (
              <>
                Reference <strong>{lastSubmission.reference}</strong> ·{" "}
              </>
            ) : null}
            {lastSubmission.submittedAt}
          </p>
          <pre className="cf-code-block" tabIndex={0} aria-label="Last submission payload as JSON">
            {truncateJson(
              {
                rawValues: lastSubmission.values,
                submissionEnvelope: {
                  formName: lastSubmission.formName,
                  tokens: lastSubmission.payloadTokens,
                },
              },
              16000,
            )}
          </pre>
        </>
      ) : null}
    </>
  );
}

export function Inspector(props: InspectorProps) {
  return (
    <details className="govuk-details cf-inspector" id="live-state">
      <summary className="govuk-details__summary">
        <span className="govuk-details__summary-text">Inspect live form state</span>
      </summary>
      <div className="govuk-details__text">
        <InspectorContent {...props} />
      </div>
    </details>
  );
}
