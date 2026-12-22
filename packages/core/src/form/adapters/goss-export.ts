/**
 * GOSS reverse exporter public entry point.
 *
 * The implementation lives in `./goss/export.ts`; this shim keeps the
 * historical import path and exported symbols stable.
 */
export type { GossExportOptions, GossExportResult } from "./goss/export";
export { exportToGoss, exportToGossXml } from "./goss/export";
