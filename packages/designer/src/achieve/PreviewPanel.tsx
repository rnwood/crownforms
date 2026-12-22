import { useState } from "react";
import { Badge, Button, Caption1, Card, Divider, Subtitle2 } from "@fluentui/react-components";
import { ArrowSyncRegular, EyeRegular, PlayRegular } from "@fluentui/react-icons";
import type { AchieveFormEngine, FormTree, RendererMode } from "@crownforms/core";
import { AchieveFormRenderer } from "@crownforms/renderer";
import { InspectorContent } from "./Inspector";
import type { DesignerStyles } from "./styles";

export function PreviewPanel({
  deferredTree,
  mode,
  previewEngine,
  previewNonce,
  onResetPreview,
  styles,
}: {
  deferredTree: FormTree;
  mode: RendererMode;
  previewEngine: AchieveFormEngine;
  previewNonce: number;
  onResetPreview: () => void;
  styles: DesignerStyles;
}) {
  const [inspecting, setInspecting] = useState(false);
  const resetPreview = (): void => {
    setInspecting(false);
    onResetPreview();
  };

  return (
    <Card appearance="outline" className={`${styles.panel} ${styles.previewPanel}`}>
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleGroup}>
          {inspecting ? <EyeRegular /> : <PlayRegular />}
          <Subtitle2>{inspecting ? "Live form state" : "Live preview"}</Subtitle2>
          <Badge appearance="outline" color="informative" size="small">
            {mode === "gds" ? "GDS components" : "Compatibility layout"}
          </Badge>
          <Caption1 className={styles.previewMeta}>
            {inspecting ? "Current preview form instance" : "All sections · no page chrome"}
          </Caption1>
        </div>
        <div className={styles.previewActions}>
          <Button
            size="small"
            appearance={inspecting ? "primary" : "subtle"}
            icon={inspecting ? <PlayRegular /> : <EyeRegular />}
            onClick={() => setInspecting((value) => !value)}
          >
            {inspecting ? "Back to live preview" : "Inspect live form state"}
          </Button>
          <Button size="small" appearance="subtle" icon={<ArrowSyncRegular />} onClick={resetPreview}>
            Reset preview
          </Button>
        </div>
      </div>
      <Divider />
      <div className={styles.previewScroll}>
        <div data-testid="live-preview" hidden={inspecting}>
          <AchieveFormRenderer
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
        {inspecting ? (
          <section
            className="cf-inspector cf-inspector--panel"
            id="designer-live-state"
            aria-label="Live form state"
            data-testid="designer-live-state"
          >
            <InspectorContent engine={previewEngine} lastSubmission={null} />
          </section>
        ) : null}
      </div>
    </Card>
  );
}
