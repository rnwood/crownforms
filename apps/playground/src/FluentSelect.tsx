import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { ChevronDownRegular } from "@fluentui/react-icons";

export interface FluentSelectOption {
  value: string;
  text: string;
  description?: string;
}

interface FluentSelectProps {
  ariaLabel: string;
  value: string;
  options: FluentSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}

const useStyles = makeStyles({
  trigger: {
    width: "100%",
    minHeight: "32px",
    height: "auto",
    justifyContent: "space-between",
    fontWeight: tokens.fontWeightRegular,
    ...shorthands.padding("4px", "8px", "4px", "10px"),
  },
  value: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    textAlign: "left",
    minWidth: 0,
    flexGrow: 1,
  },
  menuList: {
    minWidth: "280px",
    maxWidth: "min(560px, 90vw)",
    maxHeight: "360px",
  },
  menuItemText: {
    display: "flex",
    flexDirection: "column",
    whiteSpace: "normal",
    lineHeight: tokens.lineHeightBase300,
  },
  description: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
});

/**
 * A Fluent UI 9 select built from Menu + Button. It behaves like a select for
 * pointer and keyboard users and avoids React 19 blur/click re-render edge
 * cases in Fluent's Dropdown trigger.
 */
export function FluentSelect({ ariaLabel, value, options, onChange, placeholder = "Select…", disabled }: FluentSelectProps) {
  const styles = useStyles();
  const selected = options.find((option) => option.value === value);
  return (
    <Menu positioning="below-start">
      <MenuTrigger disableButtonEnhancement>
        <Button
          type="button"
          appearance="outline"
          className={styles.trigger}
          aria-label={selected ? `${ariaLabel}: ${selected.text}` : ariaLabel}
          disabled={disabled}
          icon={<ChevronDownRegular />}
          iconPosition="after"
        >
          <span className={styles.value}>{selected?.text ?? placeholder}</span>
        </Button>
      </MenuTrigger>
      <MenuPopover>
        <MenuList className={styles.menuList} aria-label={ariaLabel}>
          {options.map((option) => (
            <MenuItem
              key={option.value}
              onClick={() => onChange(option.value)}
              aria-checked={option.value === value}
              role="menuitemradio"
              icon={option.value === value ? <span aria-hidden="true">●</span> : undefined}
            >
              <span className={styles.menuItemText}>
                <span>{option.text}</span>
                {option.description ? <span className={styles.description}>{option.description}</span> : null}
              </span>
            </MenuItem>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
