/**
 * GOSS handler translator public entry point.
 *
 * The AST-based implementation lives in `./goss/script.ts`; this shim keeps
 * the historical import path and exported symbols stable.
 */
export type {
  GossHandlerOptions,
  GossHandlerTranslation,
  GossValueRule,
  GossVisibilityRule,
} from "./goss/script";
export { translateGossHandler } from "./goss/script";
