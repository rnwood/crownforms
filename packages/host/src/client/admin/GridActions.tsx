import type { ReactElement } from "react";
import {
  Button,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { MoreHorizontalRegular } from "@fluentui/react-icons";

export interface GridAction {
  id: string;
  label: string;
  icon?: ReactElement;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
  hidden?: boolean;
}

const useStyles = makeStyles({
  trigger: {
    minWidth: "32px",
  },
  danger: {
    color: tokens.colorPaletteRedForeground1,
  },
});

/**
 * Overflow actions menu for grid rows. Every grid pairs a row click default
 * action with this "…" menu containing the complete list of row actions.
 */
export function RowActionsMenu({
  label,
  actions,
  buttonLabel,
}: {
  label: string;
  actions: GridAction[];
  buttonLabel?: string;
}) {
  const styles = useStyles();
  const visible = actions.filter((action) => !action.hidden);
  if (visible.length === 0) return null;
  return (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <Button
          appearance="subtle"
          size="small"
          icon={<MoreHorizontalRegular />}
          aria-label={buttonLabel ?? `Actions for ${label}`}
          title="Actions"
          className={styles.trigger}
        />
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {visible.map((action) => (
            <MenuItem
              key={action.id}
              icon={action.icon}
              disabled={action.disabled}
              onClick={action.onSelect}
            >
              {action.danger ? <span className={styles.danger}>{action.label}</span> : action.label}
            </MenuItem>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
