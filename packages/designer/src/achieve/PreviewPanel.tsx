import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  Button,
  Card,
  Divider,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  SplitButton,
  Subtitle2,
  Switch,
  type MenuButtonProps,
} from "@fluentui/react-components";
import { AddRegular, ArrowSyncRegular, EyeRegular, PlayRegular } from "@fluentui/react-icons";
import type { AchieveFormEngine, FormTree, RendererMode } from "@crownforms/core";
import { AchieveFormRenderer } from "@crownforms/renderer";
import { InspectorContent } from "./Inspector";
import type { DesignerStyles } from "./styles";

export interface PreviewSelectionKeys {
  fieldTemplateKey?: string;
  sectionTemplateKey?: string;
}

export function PreviewPanel({
  deferredTree,
  mode,
  previewEngine,
  previewNonce,
  onResetPreview,
  onAddField,
  onAddSection,
  onSelectNode,
  selectedPreview,
  styles,
}: {
  deferredTree: FormTree;
  mode: RendererMode;
  previewEngine: AchieveFormEngine;
  previewNonce: number;
  onResetPreview: () => void;
  onAddField: () => void;
  onAddSection: () => void;
  onSelectNode?: (keys: PreviewSelectionKeys) => void;
  selectedPreview?: PreviewSelectionKeys;
  styles: DesignerStyles;
}) {
  const [inspecting, setInspecting] = useState(false);
  const [showHidden, setShowHidden] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fieldKey = selectedPreview?.fieldTemplateKey;
  const sectionKey = selectedPreview?.sectionTemplateKey;
  const selectionKey = fieldKey ? `field:${fieldKey}` : sectionKey ? `section:${sectionKey}` : "";
  const lastScrolledKeyRef = useRef<string | null>(selectionKey || null);
  useEffect(() => {
    if (inspecting || !selectionKey || lastScrolledKeyRef.current === selectionKey) return;
    const container = scrollRef.current;
    if (!container) return;
    const selector = fieldKey
      ? `.cf-preview-field[data-cf-field-template="${CSS.escape(fieldKey)}"]`
      : `.cf-preview-section[data-cf-section-template="${CSS.escape(sectionKey ?? "")}"]`;
    const target = container.querySelector<HTMLElement>(selector);
    if (!target) return;
    lastScrolledKeyRef.current = selectionKey;
    const frame = requestAnimationFrame(() => {
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const margin = 12;
      if (targetRect.top < containerRect.top + margin) {
        container.scrollTo({
          top: container.scrollTop + targetRect.top - containerRect.top - margin,
          behavior: "smooth",
        });
        return;
      }
      if (targetRect.bottom <= containerRect.bottom - margin) return;
      const tallTarget = targetRect.height > containerRect.height - margin * 2;
      const nextTop = tallTarget
        ? container.scrollTop + targetRect.top - containerRect.top - margin
        : container.scrollTop + targetRect.bottom - containerRect.bottom + margin;
      container.scrollTo({ top: nextTop, behavior: "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectionKey, fieldKey, sectionKey, deferredTree, inspecting]);
  const resetPreview = (): void => {
    setInspecting(false);
    onResetPreview();
  };
  const handlePreviewClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (inspecting || !onSelectNode) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const hit = target.closest<HTMLElement>("[data-cf-field-template], [data-cf-section-template]");
    if (!hit) return;
    const fieldTemplateKey = hit.dataset.cfFieldTemplate;
    const sectionTemplateKey = hit.dataset.cfSectionTemplate;
    if (!fieldTemplateKey && !sectionTemplateKey) return;
    onSelectNode({
      ...(fieldTemplateKey ? { fieldTemplateKey } : {}),
      ...(sectionTemplateKey ? { sectionTemplateKey } : {}),
    });
  };

  return (
    <Card appearance="outline" className={`${styles.panel} ${styles.previewPanel}`}>
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleGroup}>
          {inspecting ? <EyeRegular /> : <PlayRegular />}
          <Subtitle2>{inspecting ? "Live form state" : "Live preview"}</Subtitle2>
        </div>
        <div className={styles.previewActions}>
          <Switch
            checked={showHidden}
            onChange={(_event, data) => setShowHidden(data.checked)}
            label="Show hidden fields"
          />
          <Button
            size="small"
            appearance={inspecting ? "primary" : "subtle"}
            icon={inspecting ? <PlayRegular /> : <EyeRegular />}
            onClick={() => setInspecting((value) => !value)}
          >
            {inspecting ? "Back to live preview" : "Inspect live form state"}
          </Button>
          <Menu positioning="below-end">
            <MenuTrigger disableButtonEnhancement>
              {(triggerProps: MenuButtonProps) => (
                <SplitButton
                  size="small"
                  appearance="outline"
                  icon={<AddRegular />}
                  menuButton={{ ...triggerProps, "aria-label": "More add options" }}
                  primaryActionButton={{ onClick: onAddField }}
                >
                  Add field
                </SplitButton>
              )}
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem icon={<AddRegular />} onClick={onAddField}>
                  Add field
                </MenuItem>
                <MenuItem icon={<AddRegular />} onClick={onAddSection}>
                  Add section
                </MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
          <Button
            size="small"
            appearance="subtle"
            icon={<ArrowSyncRegular />}
            aria-label="Reset preview"
            title="Reset preview"
            onClick={resetPreview}
          />
        </div>
      </div>
      <Divider />
      <div className={styles.previewScroll} ref={scrollRef}>
        <div data-testid="live-preview" hidden={inspecting} onClick={handlePreviewClick}>
          <AchieveFormRenderer
            key={`preview-${mode}-${previewNonce}`}
            tree={deferredTree}
            mode={mode}
            engine={previewEngine}
            chrome={false}
            wizard={false}
            showSummary={false}
            showHidden={showHidden}
            previewSelection
            previewSelectedField={selectedPreview?.fieldTemplateKey}
            previewSelectedSection={selectedPreview?.sectionTemplateKey}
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
