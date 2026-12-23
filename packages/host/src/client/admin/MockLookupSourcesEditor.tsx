import { useMemo } from "react";
import {
  Button,
  Caption1,
  Checkbox,
  Field,
  Input,
  Select,
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { AddRegular, DeleteRegular } from "@fluentui/react-icons";
import { generateMockRows } from "../../lookup-mock";
import {
  MOCK_PROPERTY_TYPES,
  MOCK_PROPERTY_TYPE_LABELS,
  type MockLookupDraft,
  type MockPropertyType,
} from "../../lookup-usage";

const useStyles = makeStyles({
  list: {
    display: "flex",
    flexDirection: "column",
    rowGap: "14px",
  },
  card: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
    padding: "14px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  cardHeader: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    columnGap: "12px",
    rowGap: "4px",
    flexWrap: "wrap",
  },
  cardTitle: {
    display: "flex",
    flexDirection: "column",
    rowGap: "2px",
    minWidth: 0,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
    gap: "10px 14px",
    alignItems: "start",
  },
  properties: {
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
  },
  propertyRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(150px, 190px) auto",
    columnGap: "8px",
    rowGap: "6px",
    alignItems: "end",
  },
  propertyRowActions: {
    display: "flex",
    alignItems: "center",
    paddingBottom: "3px",
  },
  subtle: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  mono: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
    overflowWrap: "anywhere",
  },
  preview: {
    margin: 0,
    padding: "10px 12px",
    maxHeight: "220px",
    overflow: "auto",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground2,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: "18px",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  previewBlock: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  typeSelect: {
    minWidth: "150px",
  },
});

function propertyKey(source: string, index: number): string {
  return `${source}-${index}`;
}

export function MockLookupSourcesEditor({
  drafts,
  onChange,
  disabled = false,
}: {
  drafts: MockLookupDraft[];
  onChange: (drafts: MockLookupDraft[]) => void;
  disabled?: boolean;
}) {
  const styles = useStyles();

  const updateDraft = (index: number, patch: Partial<MockLookupDraft>): void => {
    onChange(drafts.map((draft, draftIndex) => (draftIndex === index ? { ...draft, ...patch } : draft)));
  };

  const updateProperty = (
    draftIndex: number,
    propertyIndex: number,
    patch: Partial<MockLookupDraft["properties"][number]>,
  ): void => {
    const draft = drafts[draftIndex];
    if (!draft) return;
    updateDraft(draftIndex, {
      properties: draft.properties.map((property, index) =>
        index === propertyIndex ? { ...property, ...patch } : property,
      ),
    });
  };

  return (
    <div className={styles.list}>
      {drafts.map((draft, draftIndex) => {
        const fieldSummary = draft.fields
          .map((field) => field.label || field.key)
          .filter(Boolean)
          .filter((label, index, list) => list.indexOf(label) === index)
          .join(", ");
        const previewRows = generateMockRows(draft.properties, Math.min(draft.rowCount, 5), draft.source || draft.id);
        const totalRows = Math.max(1, Math.min(50, Math.floor(draft.rowCount) || 5));
        return (
          <section key={draft.source} className={styles.card} aria-label={`Mock source ${draft.source}`}>
            <div className={styles.cardHeader}>
              <div className={styles.cardTitle}>
                <Text weight="semibold">{draft.name || "Untitled lookup"}</Text>
                <code className={styles.mono}>{draft.source}</code>
                {fieldSummary ? <Caption1 className={styles.subtle}>Used by: {fieldSummary}</Caption1> : null}
              </div>
              <Checkbox
                checked={draft.include}
                disabled={disabled}
                onChange={(_event, data) => updateDraft(draftIndex, { include: data.checked === true })}
                label={`Include mock data source for ${draft.source}`}
              />
            </div>

            <div className={styles.grid}>
              <Field label="Data source name">
                <Input
                  aria-label={`Data source name for ${draft.source}`}
                  value={draft.name}
                  disabled={disabled}
                  onChange={(event) => updateDraft(draftIndex, { name: event.currentTarget.value })}
                />
              </Field>
              <Field label="Data source ID">
                <Input
                  aria-label={`Data source ID for ${draft.source}`}
                  value={draft.id}
                  disabled={disabled}
                  onChange={(event) => updateDraft(draftIndex, { id: event.currentTarget.value })}
                />
              </Field>
              <Field label="Rows">
                <Input
                  aria-label={`Mock row count for ${draft.source}`}
                  type="number"
                  min={1}
                  max={50}
                  value={String(draft.rowCount)}
                  disabled={disabled}
                  onChange={(event) => {
                    const next = Number(event.currentTarget.value);
                    updateDraft(draftIndex, { rowCount: Number.isFinite(next) ? Math.max(1, Math.min(50, Math.floor(next))) : 1 });
                  }}
                />
              </Field>
            </div>

            <div className={styles.properties}>
              <Text weight="semibold" size={200}>
                Mock properties
              </Text>
              <Caption1 className={styles.subtle}>
                Property names and suggested types generate the static rows. Change any type to regenerate that column.
              </Caption1>
              {draft.properties.map((property, propertyIndex) => (
                <div key={propertyKey(draft.source, propertyIndex)} className={styles.propertyRow}>
                  <Field label="Property name">
                    <Input
                      aria-label={`Property ${propertyIndex + 1} name for ${draft.source}`}
                      value={property.name}
                      disabled={disabled}
                      onChange={(event) =>
                        updateProperty(draftIndex, propertyIndex, { name: event.currentTarget.value })
                      }
                    />
                  </Field>
                  <Field label="Type">
                    <Select
                      aria-label={`Property ${propertyIndex + 1} type for ${draft.source}`}
                      className={styles.typeSelect}
                      value={property.type}
                      disabled={disabled}
                      onChange={(event) =>
                        updateProperty(draftIndex, propertyIndex, {
                          type: event.currentTarget.value as MockPropertyType,
                        })
                      }
                    >
                      {MOCK_PROPERTY_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {MOCK_PROPERTY_TYPE_LABELS[type]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <div className={styles.propertyRowActions}>
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<DeleteRegular />}
                      aria-label={`Remove property ${propertyIndex + 1} from ${draft.source}`}
                      disabled={disabled || draft.properties.length <= 1}
                      onClick={() =>
                        updateDraft(draftIndex, {
                          properties: draft.properties.filter((_, index) => index !== propertyIndex),
                        })
                      }
                    />
                  </div>
                </div>
              ))}
              <div>
                <Button
                  size="small"
                  appearance="outline"
                  icon={<AddRegular />}
                  disabled={disabled}
                  onClick={() =>
                    updateDraft(draftIndex, {
                      properties: [...draft.properties, { name: `property${draft.properties.length + 1}`, type: "text" }],
                    })
                  }
                >
                  Add property
                </Button>
              </div>
            </div>

            <div className={styles.previewBlock}>
              <Text weight="semibold" size={200}>
                Generated rows ({totalRows})
              </Text>
              <pre className={styles.preview} tabIndex={0} aria-label={`Mock data preview for ${draft.source}`}>
                <code>{JSON.stringify(previewRows, null, 2)}</code>
              </pre>
              {totalRows > previewRows.length ? (
                <Caption1 className={styles.subtle}>
                  Preview shows the first {previewRows.length} of {totalRows} rows. All rows are saved in the static source.
                </Caption1>
              ) : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function mockDraftExistingIds(sources: Array<{ id: string }>): string[] {
  return sources.map((source) => source.id);
}

export function includedMockDrafts(drafts: MockLookupDraft[]): MockLookupDraft[] {
  return drafts.filter((draft) => draft.include);
}

export function MockLookupSourcesSummary({ drafts }: { drafts: MockLookupDraft[] }) {
  const styles = useStyles();
  const rows = useMemo(
    () =>
      drafts
        .filter((draft) => draft.include)
        .map((draft) => `${draft.name || draft.id} (${draft.source})`),
    [drafts],
  );
  if (rows.length === 0) {
    return <Caption1 className={styles.subtle}>No mock data sources selected.</Caption1>;
  }
  return <Caption1 className={styles.subtle}>Selected: {rows.join(", ")}</Caption1>;
}
