import { EditorView } from "@codemirror/view";
import { tokens } from "@fluentui/react-components";

/**
 * Fluent-flavoured CodeMirror theme. Token values are CSS variables, so the
 * editor follows the surrounding FluentProvider (including dark/high-contrast
 * themes) without re-creating the editor.
 */
export const crownEditorTheme = EditorView.theme({
  "&": {
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase300,
    borderRadius: tokens.borderRadiusMedium,
    boxSizing: "border-box",
    width: "100%",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase300,
    lineHeight: "20px",
    minHeight: "78px",
    maxHeight: "220px",
    overflow: "auto",
  },
  ".cm-content": {
    padding: "8px 10px",
    minHeight: "78px",
    caretColor: tokens.colorNeutralForeground1,
  },
  ".cm-line": {
    padding: "0",
  },
  ".cm-placeholder": {
    color: tokens.colorNeutralForeground4,
    fontStyle: "normal",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: tokens.colorNeutralForeground1,
    borderLeftWidth: "2px",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
    backgroundColor: tokens.colorBrandBackground2,
  },
  ".cm-activeLine": {
    backgroundColor: "transparent",
  },
  ".cm-tooltip": {
    zIndex: "2147483000",
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    boxShadow: tokens.shadow16,
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase200,
  },
  ".cm-tooltip-autocomplete": {
    padding: "4px",
    minWidth: "260px",
    maxWidth: "340px",
  },
  ".cm-tooltip-autocomplete > ul": {
    maxHeight: "260px",
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase200,
  },
  ".cm-tooltip-autocomplete > ul > li": {
    display: "flex",
    alignItems: "center",
    columnGap: "8px",
    padding: "6px 8px",
    borderRadius: tokens.borderRadiusMedium,
    color: tokens.colorNeutralForeground1,
  },
  "& .cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorNeutralForeground1,
    outline: `1px solid ${tokens.colorBrandStroke2}`,
    outlineOffset: "-1px",
  },
  ".cm-completionLabel": {
    fontFamily: tokens.fontFamilyMonospace,
    fontWeight: tokens.fontWeightSemibold,
  },
  ".cm-completionMatchedText": {
    color: tokens.colorBrandForegroundLink,
    textDecoration: "none",
    fontWeight: tokens.fontWeightBold,
  },
  ".cm-completionDetail": {
    marginLeft: "auto",
    color: tokens.colorNeutralForeground3,
    fontFamily: tokens.fontFamilyMonospace,
    fontStyle: "normal",
    fontSize: tokens.fontSizeBase200,
    maxWidth: "55%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  ".cm-completionIcon": {
    display: "none",
  },
  ".cm-completionInfo": {
    padding: "8px 10px",
    minWidth: "180px",
    maxWidth: "260px",
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    boxShadow: tokens.shadow16,
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
  },
  ".cm-cf-info": {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  ".cm-cf-info-signature": {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorBrandForegroundLink,
  },
  ".cm-cf-info-description": {
    color: tokens.colorNeutralForeground2,
    lineHeight: "1.4",
  },
  ".cm-cf-info-params": {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
  },
  ".cm-cf-param": {
    display: "inline-block",
    padding: "0 4px",
    borderRadius: tokens.borderRadiusSmall,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
    whiteSpace: "nowrap",
  },
  ".cm-cf-param-active": {
    border: `1px solid ${tokens.colorBrandStroke1}`,
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorNeutralForeground1,
    fontWeight: tokens.fontWeightSemibold,
  },
  ".cm-cf-signature": {
    display: "flex",
    alignItems: "center",
    columnGap: "8px",
    rowGap: "2px",
    flexWrap: "wrap",
    padding: "3px 8px",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    whiteSpace: "nowrap",
  },
  ".cm-cf-arg": {
    color: tokens.colorNeutralForeground3,
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase100,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  ".cm-lintRange-error": {
    backgroundImage: "none",
    textDecorationLine: "underline",
    textDecorationStyle: "wavy",
    textDecorationColor: tokens.colorPaletteRedForeground1,
  },
  ".expr-token": {
    color: tokens.colorBrandForegroundLink,
    fontWeight: tokens.fontWeightSemibold,
  },
  ".expr-string": {
    color: tokens.colorPaletteDarkGreenForeground2,
  },
  ".expr-number": {
    color: tokens.colorPaletteDarkOrangeForeground2,
  },
  ".expr-function": {
    color: tokens.colorPalettePurpleForeground2,
    fontWeight: tokens.fontWeightSemibold,
  },
  ".expr-keyword": {
    color: tokens.colorPaletteBlueForeground2,
    fontWeight: tokens.fontWeightSemibold,
  },
  ".expr-operator": {
    color: tokens.colorNeutralForeground2,
  },
  ".expr-punctuation": {
    color: tokens.colorNeutralForeground3,
  },
});
