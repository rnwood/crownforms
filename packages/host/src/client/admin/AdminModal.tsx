import { useEffect, type ReactNode } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";

const useStyles = makeStyles({
  surface: {
    maxWidth: "760px",
    width: "min(760px, calc(100vw - 32px))",
    maxHeight: "calc(100vh - 48px)",
    padding: 0,
    overflow: "hidden",
    borderRadius: tokens.borderRadiusXLarge,
  },
  body: {
    display: "flex",
    flexDirection: "column",
    maxHeight: "calc(100vh - 48px)",
    padding: 0,
  },
  titleRow: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    columnGap: "12px",
    padding: "20px 22px 10px",
  },
  titleBlock: {
    display: "flex",
    flexDirection: "column",
    rowGap: "2px",
  },
  title: {
    margin: 0,
    fontSize: tokens.fontSizeBase500,
    lineHeight: tokens.lineHeightBase500,
    fontWeight: tokens.fontWeightSemibold,
  },
  subtitle: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
  },
  content: {
    padding: "6px 22px 16px",
    overflowY: "auto",
    minHeight: 0,
  },
  footer: {
    padding: "12px 22px 18px",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    display: "flex",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    gap: "8px",
  },
});

export function AdminModal({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const styles = useStyles();
  useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(() => {
      document.querySelectorAll("i[data-tabster-dummy]").forEach((node) => node.remove());
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={(_event, data) => { if (!data.open) onClose(); }} modalType="modal">
      <DialogSurface className={styles.surface} aria-label={title}>
        <DialogBody className={styles.body}>
          <div className={styles.titleRow}>
            <div className={styles.titleBlock}>
              <DialogTitle className={styles.title}>{title}</DialogTitle>
              {subtitle ? <Text className={styles.subtitle}>{subtitle}</Text> : null}
            </div>
            <Button
              appearance="subtle"
              size="small"
              icon={<DismissRegular />}
              aria-label="Close dialog"
              onClick={onClose}
            />
          </div>
          <DialogContent className={styles.content}>{children}</DialogContent>
          {footer ? <DialogActions className={styles.footer}>{footer}</DialogActions> : null}
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
