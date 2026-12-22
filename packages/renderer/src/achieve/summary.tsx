import type { ReactNode } from "react";
import type { FieldView, FormSnapshot } from "@crownforms/core";
import { GovUkSummaryList, type GovUkSummaryRow } from "../components/GovUkComponents";

function summaryValueNode(field: FieldView, value: string): ReactNode {
  // Preserve line breaks in long text answers without allowing HTML injection.
  const lines = value.split(/\r?\n/);
  if (lines.length <= 1) return <span className="cf-summary-value">{value}</span>;
  return (
    <span className="cf-summary-value">
      {lines.map((line, index) => (
        <span key={index}>
          {line}
          {index < lines.length - 1 ? <br /> : null}
        </span>
      ))}
    </span>
  );
}

export function AnswersSummary({
  snapshot,
  onChange,
  interactive,
}: {
  snapshot: FormSnapshot;
  onChange?: (sectionKey: string, fieldKey: string) => void;
  interactive: boolean;
}) {
  const groups = new Map<string, { title: string; rows: GovUkSummaryRow[] }>();
  for (const item of snapshot.summary) {
    const groupKey = item.topSectionKey;
    const existing = groups.get(groupKey) ?? { title: "", rows: [] };
    if (!existing.title) {
      const section = snapshot.sections.find((candidate) => candidate.key === groupKey);
      existing.title = section?.title ?? "";
    }
    existing.rows.push({
      key: item.key,
      label: item.label,
      value: summaryValueNode(
        {
          key: item.key,
          type: "",
          value: item.value,
          props: {},
          choices: [],
        } as unknown as FieldView,
        item.value,
      ),
      changeHref: `#${item.targetId}`,
      visuallyHiddenChangeText: item.label,
      onChange: interactive && onChange ? () => onChange(item.topSectionKey, item.key) : undefined,
    });
    groups.set(groupKey, existing);
  }
  const visibleGroups = [...groups.entries()].filter(([, group]) => group.rows.length > 0);
  return (
    <>
      {visibleGroups.map(([sectionKey, group], index) => (
        <section
          className="cf-summary-section"
          key={sectionKey}
          aria-labelledby={group.title ? `summary-heading-${index}` : undefined}
        >
          {group.title ? (
            <h2 className="govuk-heading-m" id={`summary-heading-${index}`}>
              {group.title}
            </h2>
          ) : null}
          <GovUkSummaryList rows={group.rows} />
        </section>
      ))}
      {visibleGroups.length === 0 ? <p className="govuk-body">There are no answers to review yet.</p> : null}
    </>
  );
}
