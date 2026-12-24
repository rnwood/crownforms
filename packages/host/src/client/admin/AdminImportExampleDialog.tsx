import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Button,
  Field,
  Input,
  Tab,
  TabList,
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ArrowDownloadRegular, SearchRegular } from "@fluentui/react-icons";
import { exportToAchieveTree, type FormTree } from "@crownforms/core";
import type { AdminLookupSourceListResponse } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, LoadingPanel, Notice } from "../components";
import { adminHref, navigate } from "../router";
import { buildMockStaticSource } from "../../lookup-mock";
import {
  collectTreeLookupReferences,
  createMockLookupDraft,
  type MockLookupDraft,
} from "../../lookup-usage";
import { AdminModal } from "./AdminModal";
import { includedMockDrafts, MockLookupSourcesEditor } from "./MockLookupSourcesEditor";
import {
  DESIGNER_IMPORT_STORAGE_KEY,
  type DesignerImportPayload,
} from "./AdminFormDesigner";
import {
  EXAMPLE_VENDOR_LABELS,
  loadAchieveExample,
  loadConvertedExample,
  loadExampleLibrary,
  loadPublicExample,
} from "./example-library";

interface SampleItem {
  key: string;
  source: "achieve" | "converted";
  id: string;
  title: string;
  subtitle: string;
  meta: string;
}

const useStyles = makeStyles({
  stack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
    maxHeight: "420px",
    overflowY: "auto",
    paddingRight: "2px",
  },
  row: {
    appearance: "none",
    width: "100%",
    textAlign: "left",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto auto",
    alignItems: "center",
    gap: "12px",
    padding: "10px 12px",
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    cursor: "pointer",
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase300,
    ":hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
    },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "1px",
    },
    ":disabled": {
      cursor: "default",
      opacity: 0.7,
    },
  },
  rowMain: {
    display: "flex",
    flexDirection: "column",
    rowGap: "2px",
    minWidth: 0,
  },
  rowTitle: {
    fontWeight: tokens.fontWeightSemibold,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  subtle: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowMeta: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    whiteSpace: "nowrap",
  },
  rowAction: {
    color: tokens.colorBrandForegroundLink,
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
    whiteSpace: "nowrap",
  },
  urlForm: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    rowGap: "12px",
  },
  summary: {
    margin: 0,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
});

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function AdminImportExampleDialog({
  basePath,
  open,
  onClose,
}: {
  basePath: string;
  open: boolean;
  onClose: () => void;
}) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader(() => loadExampleLibrary(basePath), [basePath]);
  const [tab, setTab] = useState<"library" | "url">("library");
  const [filter, setFilter] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [step, setStep] = useState<"choose" | "mock">("choose");
  const [pendingImport, setPendingImport] = useState<{ tree: FormTree; source: string } | null>(null);
  const [mockDrafts, setMockDrafts] = useState<MockLookupDraft[] | null>(null);
  const [mockError, setMockError] = useState<string | null>(null);
  const [mockSaving, setMockSaving] = useState(false);

  useEffect(() => {
    if (open) return;
    setStep("choose");
    setPendingImport(null);
    setMockDrafts(null);
    setMockError(null);
    setMockSaving(false);
  }, [open]);

  const samples = useMemo<SampleItem[]>(() => {
    if (!data) return [];
    const achieve: SampleItem[] = data.manifest.forms.map((form) => ({
      key: `achieve:${form.slug}`,
      source: "achieve",
      id: form.slug,
      title: form.formName,
      subtitle: `Service Designer sample · ${form.slug}`,
      meta: `${form.sections} sections · ${form.fields} fields`,
    }));
    const converted: SampleItem[] = data.formManifest.entries.map((entry) => ({
      key: `converted:${entry.id}`,
      source: "converted",
      id: entry.id,
      title: entry.title || entry.name,
      subtitle: `${EXAMPLE_VENDOR_LABELS[entry.vendor] ?? entry.vendor} sample · ${entry.id}`,
      meta: `${entry.sections} sections · ${entry.fields} fields`,
    }));
    const byTitle = (a: SampleItem, b: SampleItem): number =>
      a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || a.key.localeCompare(b.key);
    return [...achieve.sort(byTitle), ...converted.sort(byTitle)];
  }, [data]);

  const visibleSamples = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return samples;
    return samples.filter((sample) =>
      `${sample.title} ${sample.subtitle} ${sample.id} ${sample.meta}`.toLowerCase().includes(needle),
    );
  }, [filter, samples]);

  const completeImport = (tree: FormTree, source: string): void => {
    try {
      const payload: DesignerImportPayload = {
        tree,
        source,
        draftId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      };
      window.sessionStorage.setItem(DESIGNER_IMPORT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      setDialogError("This browser blocked session storage, so the example could not be opened in the designer.");
      return;
    }
    onClose();
    navigate(adminHref(basePath, "/designer?import=1"));
  };

  const prepareImport = async (tree: FormTree, source: string): Promise<void> => {
    let existingSources: AdminLookupSourceListResponse["sources"] = [];
    try {
      const lookupResponse = await adminApi<AdminLookupSourceListResponse>(basePath, "/lookups");
      existingSources = lookupResponse.sources;
    } catch {
      // Mock source creation is optional; continue importing if the catalogue cannot be read.
    }
    const references = collectTreeLookupReferences(tree);
    const unmapped = references.filter(
      (reference) =>
        !existingSources.some(
          (existing) => existing.id === reference.source || existing.aliases.includes(reference.source),
        ),
    );
    if (unmapped.length === 0) {
      completeImport(tree, source);
      return;
    }
    const existingIds = existingSources.map((existing) => existing.id);
    const drafts = unmapped.map((reference) => {
      const draft = createMockLookupDraft(reference, existingIds);
      existingIds.push(draft.id);
      return draft;
    });
    setDialogError(null);
    setMockError(null);
    setPendingImport({ tree, source });
    setMockDrafts(drafts);
    setStep("mock");
  };

  const importSample = async (sample: SampleItem): Promise<void> => {
    if (busyKey) return;
    setBusyKey(sample.key);
    setDialogError(null);
    try {
      let tree: FormTree;
      if (sample.source === "achieve") {
        tree = await loadAchieveExample(basePath, sample.id);
      } else {
        const definition = await loadConvertedExample(basePath, sample.id);
        tree = exportToAchieveTree(definition);
      }
      if (!tree?.root || !tree.subforms) throw new Error("The example did not contain a form definition.");
      await prepareImport(tree, sample.title);
    } catch (reason: unknown) {
      setDialogError(getErrorMessage(reason));
    } finally {
      setBusyKey(null);
    }
  };

  const skipMockSources = (): void => {
    if (!pendingImport || mockSaving) return;
    completeImport(pendingImport.tree, pendingImport.source);
  };

  const createMockSources = async (): Promise<void> => {
    if (!pendingImport || !mockDrafts || mockSaving) return;
    const selected = includedMockDrafts(mockDrafts);
    if (selected.length === 0) {
      skipMockSources();
      return;
    }
    setMockSaving(true);
    setMockError(null);
    try {
      for (const draft of selected) {
        const input = buildMockStaticSource(draft);
        await adminApi(basePath, `/lookups/${encodeURIComponent(input.id)}`, {
          method: "PUT",
          json: input,
        });
      }
      setMockSaving(false);
      completeImport(pendingImport.tree, pendingImport.source);
    } catch (reason: unknown) {
      setMockError(getErrorMessage(reason));
      setMockSaving(false);
    }
  };

  const importFromUrl = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busyKey) return;
    const target = url.trim();
    if (!target) {
      setDialogError("Enter the URL of a public Service Designer page.");
      return;
    }
    setBusyKey("url");
    setDialogError(null);
    try {
      const result = await loadPublicExample(basePath, target);
      const tree: FormTree = { root: result.root, subforms: result.subforms };
      await prepareImport(tree, hostLabel(target));
    } catch (reason: unknown) {
      setDialogError(getErrorMessage(reason));
    } finally {
      setBusyKey(null);
    }
  };

  const includedCount = mockDrafts ? includedMockDrafts(mockDrafts).length : 0;

  return (
    <AdminModal
      open={open}
      title={step === "mock" ? "Create mock data sources" : "Import an example"}
      subtitle={
        step === "mock"
          ? "This imported form references lookups that are not mapped in this host yet. Review the generated mock properties and suggested types, then create static sources or skip."
          : "Choose a sample from the library or fetch a public Service Designer URL. The example opens in the designer as an unpublished form; it only becomes a live form when you publish it."
      }
      onClose={() => {
        if (step === "mock" ? !mockSaving : !busyKey) onClose();
      }}
      footer={
        step === "mock" ? (
          <>
            <Button appearance="secondary" onClick={skipMockSources} disabled={mockSaving}>
              Skip for now
            </Button>
            <Button
              appearance="primary"
              onClick={() => void createMockSources()}
              disabled={mockSaving || includedCount === 0}
            >
              {mockSaving ? "Creating." : "Create mock data sources"}
            </Button>
          </>
        ) : (
          <Button appearance="secondary" onClick={onClose} disabled={busyKey !== null}>
            Cancel
          </Button>
        )
      }
    >
      {step === "mock" && mockDrafts ? (
        <div className={styles.stack}>
          {mockError ? (
            <Notice intent="error" onDismiss={() => setMockError(null)}>
              {mockError}
            </Notice>
          ) : null}
          <MockLookupSourcesEditor drafts={mockDrafts} onChange={setMockDrafts} disabled={mockSaving} />
        </div>
      ) : (
      <div className={styles.stack}>
        <TabList
          selectedValue={tab}
          onTabSelect={(_event, item) => {
            setTab(item.value === "url" ? "url" : "library");
            setDialogError(null);
          }}
          aria-label="Example source"
        >
          <Tab value="library">Sample library{samples.length > 0 ? ` (${samples.length})` : ""}</Tab>
          <Tab value="url">Public URL</Tab>
        </TabList>

        {dialogError ? (
          <Notice intent="error" onDismiss={() => setDialogError(null)}>
            {dialogError}
          </Notice>
        ) : null}

        {tab === "library" ? (
          loading && !data ? (
            <LoadingPanel label="Loading sample library…" />
          ) : error ? (
            <ErrorPanel message={error} onRetry={reload} />
          ) : data ? (
            <>
              <p className={styles.summary}>
                {data.manifest.forms.length} Service Designer samples · {data.formManifest.entries.length} converted samples.
                Importing does not publish or create a live form.
              </p>
              <Input
                aria-label="Filter examples"
                contentBefore={<SearchRegular />}
                type="search"
                placeholder="Search examples by name, vendor or ID"
                value={filter}
                onChange={(event) => setFilter(event.currentTarget.value)}
              />
              {visibleSamples.length === 0 ? (
                <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                  No examples match “{filter}”.
                </Text>
              ) : (
                <div className={styles.list} role="list" aria-label="Example forms">
                  {visibleSamples.map((sample) => (
                    <div role="listitem" key={sample.key}>
                      <button
                        type="button"
                        className={styles.row}
                        disabled={busyKey !== null}
                        onClick={() => void importSample(sample)}
                      >
                        <span className={styles.rowMain}>
                          <span className={styles.rowTitle}>{sample.title}</span>
                          <span className={styles.subtle}>{sample.subtitle}</span>
                        </span>
                        <span className={styles.rowMeta}>{sample.meta}</span>
                        <span className={styles.rowAction}>{busyKey === sample.key ? "Importing…" : "Import"}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : null
        ) : (
          <form className={styles.urlForm} onSubmit={(event) => void importFromUrl(event)}>
            <Field
              label="Public Service Designer page URL"
              hint="Use the full page URL containing form_uri=. Login-only forms cannot be retrieved. The fetched form opens in the designer for editing and is not live until published."
            >
              <Input
                type="url"
                inputMode="url"
                placeholder="https://forms.example.gov.uk/en/AchieveForms/?form_uri=..."
                value={url}
                onChange={(event) => setUrl(event.currentTarget.value)}
              />
            </Field>
            <Button
              type="submit"
              appearance="primary"
              icon={<ArrowDownloadRegular />}
              disabled={busyKey !== null}
            >
              {busyKey === "url" ? "Fetching…" : "Fetch and import"}
            </Button>
          </form>
        )}
      </div>
      )}
    </AdminModal>
  );
}
