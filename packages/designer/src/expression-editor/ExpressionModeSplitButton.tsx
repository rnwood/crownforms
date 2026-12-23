import { Button, makeStyles, tokens } from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";

export interface ExpressionModeSplitButtonProps {
  /** Property label used for accessible names. */
  label: string;
  /** True while the property is in expression/formula mode. */
  active: boolean;
  /** Enables expression mode, or focuses/opens the formula editor when already active. */
  onEdit: () => void;
  /** Reverts to static mode. The X segment is only rendered when active and this is provided. */
  onRevert?: () => void;
  /** Accessible label for the main segment; defaults depend on active state. */
  editLabel?: string;
  revertLabel?: string;
  disabled?: boolean;
}

const useStyles = makeStyles({
  group: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
  },
  main: {
    minWidth: "30px",
    paddingLeft: "6px",
    paddingRight: "6px",
  },
  splitMain: {
    borderTopRightRadius: "0 !important",
    borderBottomRightRadius: "0 !important",
  },
  revert: {
    minWidth: "26px",
    paddingLeft: "4px",
    paddingRight: "4px",
    borderTopLeftRadius: "0 !important",
    borderBottomLeftRadius: "0 !important",
    borderLeft: `1px solid ${tokens.colorNeutralBackground1}`,
  },
});

/**
 * Universal expression-mode control: the main segment enables expression mode
 * or edits the formula, and the adjacent X segment (only when active and
 * revertible) returns the property to static mode.
 */
export function ExpressionModeSplitButton({
  label,
  active,
  onEdit,
  onRevert,
  editLabel,
  revertLabel,
  disabled = false,
}: ExpressionModeSplitButtonProps) {
  const styles = useStyles();
  const showRevert = active && Boolean(onRevert);
  const mainLabel =
    editLabel ??
    (active ? `Edit formula for ${label} with fx` : `Use expression for ${label} with fx`);

  return (
    <div className={styles.group}>
      <Button
        type="button"
        size="small"
        appearance={active ? "primary" : "subtle"}
        className={`${styles.main}${showRevert ? ` ${styles.splitMain}` : ""}`}
        aria-label={mainLabel}
        aria-pressed={active}
        title={
          active
            ? `Formula mode is active. ${onRevert ? "Click to edit the formula; use X to return to static mode." : "Click to edit the formula."}`
            : "Static mode is active. Click fx to use an expression."
        }
        disabled={disabled}
        onClick={onEdit}
      >
        fx
      </Button>
      {showRevert ? (
        <Button
          type="button"
          size="small"
          appearance={active ? "primary" : "subtle"}
          className={styles.revert}
          icon={<DismissRegular />}
          aria-label={revertLabel ?? `Revert ${label} to static value`}
          title="Revert to static mode"
          disabled={disabled}
          onClick={onRevert}
        />
      ) : null}
    </div>
  );
}
