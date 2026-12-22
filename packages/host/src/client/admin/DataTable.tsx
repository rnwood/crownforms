import type { MouseEvent, ReactNode } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";

export interface DataTableColumn<T> {
  id: string;
  header: ReactNode;
  render: (row: T, index: number) => ReactNode;
  headerHidden?: boolean;
  className?: string;
}

const useStyles = makeStyles({
  wrap: {
    width: "100%",
    overflowX: "auto",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  table: {
    minWidth: "560px",
  },
  headerCell: {
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2,
    backgroundColor: tokens.colorNeutralBackground2,
    whiteSpace: "nowrap",
  },
  row: {
    transitionProperty: "background-color",
    transitionDuration: tokens.durationFaster,
  },
  rowClickable: {
    cursor: "pointer",
    ":hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
    },
  },
  rowSelected: {
    backgroundColor: tokens.colorBrandBackground2,
    ":hover": {
      backgroundColor: tokens.colorBrandBackground2Hover,
    },
  },
  cell: {
    verticalAlign: "top",
  },
});

export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  ariaLabel,
  selectedKey,
  onRowSelect,
  onRowActivate,
  emptyText = "No records found.",
}: {
  columns: DataTableColumn<T>[];
  rows: T[];
  getRowKey: (row: T, index: number) => string;
  ariaLabel: string;
  selectedKey?: string | null;
  onRowSelect?: (row: T) => void;
  /** Default action performed by clicking a row outside its interactive controls. */
  onRowActivate?: (row: T) => void;
  emptyText?: string;
}) {
  const styles = useStyles();
  if (rows.length === 0) {
    return <p className={styles.cell}>{emptyText}</p>;
  }
  const clickable = Boolean(onRowActivate || onRowSelect);
  const handleRowClick = (event: MouseEvent<HTMLTableRowElement>, row: T): void => {
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        'button, a, input, select, textarea, [role="menuitem"], [role="menu"], [role="checkbox"], [role="switch"]',
      )
    ) {
      return;
    }
    if (onRowActivate) onRowActivate(row);
    else onRowSelect?.(row);
  };
  return (
    <div className={styles.wrap}>
      <Table size="small" aria-label={ariaLabel} className={styles.table}>
        <TableHeader>
          <TableRow>
            {columns.map((column) => (
              <TableHeaderCell key={column.id} className={mergeClasses(styles.headerCell, column.className)}>
                {column.headerHidden ? <span className="cf-visually-hidden">{column.header}</span> : column.header}
              </TableHeaderCell>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => {
            const key = getRowKey(row, index);
            const selected = selectedKey !== undefined && selectedKey === key;
            return (
              <TableRow
                key={key}
                className={mergeClasses(styles.row, clickable && styles.rowClickable, selected && styles.rowSelected)}
                onClick={clickable ? (event) => handleRowClick(event, row) : undefined}
              >
                {columns.map((column) => (
                  <TableCell key={column.id} className={mergeClasses(styles.cell, column.className)}>
                    {column.render(row, index)}
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
