import { Badge, Button, Caption1, Card, Divider, Subtitle2 } from "@fluentui/react-components";
import { ArrowSyncRegular, PlayRegular } from "@fluentui/react-icons";
import type { AchieveFormEngine, FormTree, RendererMode } from "@crownforms/core";
import { AchieveFormRenderer } from "@crownforms/renderer";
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
  return (
    <Card appearance="outline" className={`${styles.panel} ${styles.previewPanel}`}>
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleGroup}>
          <PlayRegular />
          <Subtitle2>Live preview</Subtitle2>
          <Badge appearance="outline" color="informative" size="small">
            {mode === "gds" ? "GDS components" : "Compatibility layout"}
          </Badge>
          <Caption1 className={styles.previewMeta}>All sections · no page chrome</Caption1>
        </div>
        <Button size="small" appearance="subtle" icon={<ArrowSyncRegular />} onClick={onResetPreview}>
          Reset preview
        </Button>
      </div>
      <Divider />
      <div className={styles.previewScroll} data-testid="live-preview">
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
    </Card>
  );
}
