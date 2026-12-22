/**
 * GOSS adapter public entry point.
 *
 * The implementation is split into `./goss/*` modules; this shim keeps the
 * historical import path and exported symbols stable.
 */
export type {
  GossDocument,
  GossField,
  GossForm,
  GossPage,
  GossProperties,
  GossProperty,
  ParsedGossXml,
} from "./goss/model";
export { parseGossXml } from "./goss/model";
export { convertGossDocument, convertGossXml, looksLikeGossXml } from "./goss/convert";
