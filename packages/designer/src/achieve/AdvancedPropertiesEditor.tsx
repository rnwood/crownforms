import { useEffect, useState } from "react";
import {
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Subtitle2,
  Textarea,
} from "@fluentui/react-components";
import { ArrowResetRegular, CheckmarkRegular } from "@fluentui/react-icons";
import { formatPropertiesJson, parseAdvancedPropertiesJson } from "./helpers";
import type { DesignerStyles } from "./styles";

/**
 * Validated JSON editor for the raw Service Designer properties preserved on a
 * field or section. Applying replaces the raw props object (so removed keys
 * are removed) and the normal conversion pipeline writes it back into
 * `extensions.achieve.properties` / exported props.
 */
export function AdvancedPropertiesEditor({
  ownerId,
  properties,
  styles,
  onApply,
}: {
  ownerId?: string;
  properties: Record<string, unknown>;
  styles: DesignerStyles;
  onApply: (next: Record<string, unknown>) => void;
}) {
  const [text, setText] = useState(() => formatPropertiesJson(properties));
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState(false);

  useEffect(() => {
    setText(formatPropertiesJson(properties));
    setError(null);
    setApplied(false);
    // Reset the draft only when switching to another node.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId]);

  const apply = (): void => {
    const parsed = parseAdvancedPropertiesJson(text);
    if (!parsed.ok) {
      setError(parsed.error);
      setApplied(false);
      return;
    }
    setError(null);
    setApplied(true);
    onApply(parsed.value);
  };

  const reset = (): void => {
    setText(formatPropertiesJson(properties));
    setError(null);
    setApplied(false);
  };

  return (
    <section className={styles.advancedSection} aria-label="Advanced properties">
      <Subtitle2>Advanced properties</Subtitle2>
      <Caption1>
        Raw Service Designer props. Edit as JSON to preserve or change properties not covered by the controls above.
        Applying replaces the properties object.
      </Caption1>
      <Textarea
        aria-label="Advanced properties JSON"
        className={styles.advancedArea}
        resize="vertical"
        value={text}
        onChange={(_event, data) => {
          setText(data.value);
          setApplied(false);
          if (error) setError(null);
        }}
      />
      {error ? (
        <MessageBar intent="error">
          <MessageBarBody>
            <MessageBarTitle>Invalid advanced properties</MessageBarTitle>
            {error}
          </MessageBarBody>
        </MessageBar>
      ) : null}
      {applied && !error ? (
        <Caption1 role="status">Advanced properties applied.</Caption1>
      ) : null}
      <div className={styles.switchRow}>
        <Button size="small" appearance="primary" icon={<CheckmarkRegular />} onClick={apply}>
          Apply properties
        </Button>
        <Button size="small" appearance="outline" icon={<ArrowResetRegular />} onClick={reset}>
          Reset properties
        </Button>
      </div>
    </section>
  );
}
