import crypto from "node:crypto";
import fs from "node:fs";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { SignedXml } from "xml-crypto";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";

export type SoapVersion = "1.1" | "1.2";

export interface SoapWsSecurityUsernameConfig {
  username: string;
  password?: string;
  passwordType?: "PasswordText" | "PasswordDigest";
  includeNonce?: boolean;
  includeCreated?: boolean;
}

export interface SoapWsSecuritySigningConfig {
  privateKey?: string;
  privateKeyPath?: string;
  passphrase?: string;
  certificate?: string;
  certificatePath?: string;
  signatureAlgorithm?: "rsa-sha256" | "rsa-sha1" | "rsa-sha512";
  digestAlgorithm?: "sha256" | "sha1" | "sha512";
  includeKeyInfo?: boolean;
}

export interface SoapWsSecurityVerificationConfig {
  certificate?: string;
  certificatePath?: string;
  publicKey?: string;
  publicKeyPath?: string;
  signatureAlgorithm?: "rsa-sha256" | "rsa-sha1" | "rsa-sha512";
}

export interface SoapWsSecurityEncryptionConfig {
  /** Symmetric key: `base64:...`/`hex:...`/`env:VAR` (32 bytes) or literal passphrase (SHA-256 derived). */
  symmetricKey?: string;
  /** RSA public key (PEM, env:VAR or {{template}}) used to wrap the content key. */
  recipientPublicKey?: string;
  recipientPublicKeyPath?: string;
  /** Content encryption algorithm (default AES-256-CBC per XML Encryption 1.0). */
  algorithm?: "aes-256-cbc" | "aes-256-gcm";
  /** RSA key transport algorithm (default RSA-OAEP MGF1P with SHA-1). */
  keyTransport?: "rsa-oaep-mgf1p" | "rsa-1_5";
  /** Optional EncryptedData Id attribute. */
  id?: string;
}

export interface SoapWsSecurityDecryptionConfig {
  symmetricKey?: string;
  privateKey?: string;
  privateKeyPath?: string;
  passphrase?: string;
}

export interface SoapWsSecurityConfig {
  usernameToken?: SoapWsSecurityUsernameConfig;
  timestamp?: boolean | { ttlSeconds?: number; created?: string };
  sign?: boolean | SoapWsSecuritySigningConfig;
  verify?: boolean | SoapWsSecurityVerificationConfig;
  /** Encrypt the outgoing SOAP Body content as xenc:EncryptedData (before signing). */
  encrypt?: boolean | SoapWsSecurityEncryptionConfig;
  /** Decrypt xenc:EncryptedData in a SOAP response Body (after signature verification). */
  decrypt?: boolean | SoapWsSecurityDecryptionConfig;
}

export interface SoapMtomAttachmentConfig {
  /** Content-ID used by xop:Include href="cid:..." (normalized with @crownforms when omitted). */
  contentId?: string;
  /** MIME content type of the attachment (for example application/pdf). */
  contentType: string;
  /** Base64 content or data:*;base64,... string; supports {{path}} templates. */
  content: string;
  filename?: string;
}

export interface SoapMtomConfig {
  /** Enable MTOM/XOP multipart/related when attachments are present. */
  enabled?: boolean;
  attachments?: SoapMtomAttachmentConfig[];
}

export interface SoapWsAddressingConfig {
  /** WS-Addressing namespace version: 1.0 (default, W3C 2005/08) or submission (2004/08). */
  namespace?: "1.0" | "submission";
  to?: string;
  action?: string;
  from?: string;
  messageId?: string;
  /** ReplyTo address; `false` omits the header. Defaults to the WS-A anonymous address. */
  replyTo?: string | false;
  faultTo?: string;
  relatesTo?: string;
  mustUnderstand?: boolean;
  /** Require the response wsa:RelatesTo to match the request wsa:MessageID. */
  verifyRelatesTo?: boolean;
}

export interface SoapConfig {
  envelope?: string;
  action?: string;
  soapVersion?: SoapVersion;
  responsePath?: string;
  /** Optional WSDL 1.1 XML used to generate the envelope/action when envelope is omitted. */
  wsdl?: string;
  /** Operation name in the WSDL (required when the WSDL defines multiple operations). */
  operation?: string;
  /** Optional MTOM/XOP attachments (inline base64 or data URL, templates supported). */
  mtom?: SoapMtomConfig;
  /** Optional WS-Security UsernameToken/Timestamp header, XMLDSig signing and response signature verification. */
  wsSecurity?: SoapWsSecurityConfig;
  /** Optional WS-Addressing headers (To/Action/MessageID/ReplyTo/From/FaultTo/RelatesTo). */
  wsAddressing?: SoapWsAddressingConfig;
}

export type SoapEnvelopePlaceholder = "empty" | "inputs" | "payload" | ((path: string[]) => string);

export interface WsdlField {
  name: string;
  type?: string;
  minOccurs?: string;
  maxOccurs?: string;
  repeatable?: boolean;
  children?: WsdlField[];
}

export interface WsdlMessagePart {
  name: string;
  element?: string;
  type?: string;
  fields?: WsdlField[];
}

export interface WsdlMessageBinding {
  messageName?: string;
  element?: string;
  namespace?: string;
  fields: WsdlField[];
  parts: WsdlMessagePart[];
}

export interface WsdlOperation {
  name: string;
  bindingName?: string;
  portTypeName?: string;
  serviceName?: string;
  portName?: string;
  soapAction?: string;
  soapVersion: SoapVersion;
  style: "document" | "rpc";
  endpointUrl?: string;
  input: WsdlMessageBinding;
  output?: WsdlMessageBinding;
}

export interface WsdlDefinition {
  targetNamespace?: string;
  services: Array<{
    name: string;
    ports: Array<{ name: string; binding: string; endpointUrl?: string; soapVersion?: SoapVersion }>;
  }>;
  operations: WsdlOperation[];
  warnings: string[];
}

export interface ResolvedSoapAttachment {
  contentId: string;
  contentType: string;
  base64: string;
  filename?: string;
}

export interface ParsedMtomPart {
  contentId?: string;
  contentType?: string;
  contentTransferEncoding?: string;
  headers: Record<string, string>;
  content: Uint8Array;
  text: string;
  filename?: string;
}

export interface ParsedMtomResponse {
  envelopeXml: string;
  rootPart: ParsedMtomPart;
  attachments: ParsedMtomPart[];
}

const SOAP_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function lookupPath(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const segment of path.split(".")) {
    if (!segment) continue;
    if (!current || typeof current !== "object") return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function textContent(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (isRecord(value)) {
    if (typeof value["#text"] === "string") return value["#text"];
  }
  return undefined;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Validate and normalise a `soap` config object. */
export function validateSoapConfig(raw: unknown, options: { requireEnvelope?: boolean } = {}): SoapConfig {
  if (!isRecord(raw)) throw new Error("SOAP config must be a JSON object.");
  const envelope = typeof raw.envelope === "string" ? raw.envelope : "";
  if (raw.envelope !== undefined && typeof raw.envelope !== "string") {
    throw new Error("SOAP envelope must be an XML string.");
  }
  if (envelope.trim() !== "") {
    const validation = XMLValidator.validate(envelope.replace(/\{\{[^{}]+\}\}/g, "value"));
    if (validation !== true) {
      throw new Error(`SOAP envelope XML is invalid: ${validation.err.msg} (line ${validation.err.line})`);
    }
  }
  const action = typeof raw.action === "string" && raw.action.trim() ? raw.action.trim() : undefined;
  if (raw.action !== undefined && typeof raw.action !== "string") throw new Error("SOAP action must be a string.");
  let soapVersion: SoapVersion | undefined;
  if (raw.soapVersion !== undefined) {
    if (raw.soapVersion !== "1.1" && raw.soapVersion !== "1.2") {
      throw new Error('SOAP soapVersion must be "1.1" or "1.2".');
    }
    soapVersion = raw.soapVersion;
  }
  const responsePath = typeof raw.responsePath === "string" && raw.responsePath.trim() ? raw.responsePath.trim() : undefined;
  if (raw.responsePath !== undefined && typeof raw.responsePath !== "string") {
    throw new Error("SOAP responsePath must be a string.");
  }
  if (raw.wsdl !== undefined && typeof raw.wsdl !== "string") {
    throw new Error("SOAP wsdl must be an XML string.");
  }
  const wsdl = typeof raw.wsdl === "string" && raw.wsdl.trim() ? raw.wsdl : undefined;
  if (raw.operation !== undefined && typeof raw.operation !== "string") {
    throw new Error("SOAP operation must be a string.");
  }
  let operation = typeof raw.operation === "string" && raw.operation.trim() ? raw.operation.trim() : undefined;
  if (!wsdl && operation) throw new Error("SOAP operation requires a wsdl.");
  if (wsdl) {
    let definition: WsdlDefinition;
    try {
      definition = parseWsdl(wsdl);
    } catch (error) {
      throw new Error(`SOAP wsdl is invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!operation && definition.operations.length === 1) operation = definition.operations[0]!.name;
    if (!operation) {
      throw new Error("SOAP wsdl with multiple or zero operations requires operation.");
    }
    if (!definition.operations.some((candidate) => candidate.name === operation)) {
      throw new Error(`SOAP wsdl operation "${operation}" was not found.`);
    }
  }
  const wsSecurity = validateSoapWsSecurityConfig(raw.wsSecurity);
  const wsAddressing = validateSoapWsAddressingConfig(raw.wsAddressing);
  const mtom = validateSoapMtomConfig(raw.mtom);
  if (envelope.trim() === "" && !(wsdl && operation) && options.requireEnvelope) {
    throw new Error("SOAP lookup source requires an envelope XML template or wsdl plus operation.");
  }
  return {
    ...(envelope.trim() ? { envelope } : {}),
    ...(action ? { action } : {}),
    ...(soapVersion ? { soapVersion } : {}),
    ...(responsePath ? { responsePath } : {}),
    ...(wsdl ? { wsdl } : {}),
    ...(operation ? { operation } : {}),
    ...(mtom ? { mtom } : {}),
    ...(wsSecurity ? { wsSecurity } : {}),
    ...(wsAddressing ? { wsAddressing } : {}),
  };
}

/** Render a SOAP template with `{{path}}` substitutions, optionally XML-escaping values. */
export function renderSoapTemplate(
  template: string,
  scope: Record<string, unknown>,
  escapeValues = true,
): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, reference: string) => {
    const value = lookupPath(scope, reference);
    if (value === undefined || value === null) return "";
    if (typeof value === "string") return escapeValues ? escapeXml(value) : value;
    if (typeof value === "number" || typeof value === "boolean") {
      const text = String(value);
      return escapeValues ? escapeXml(text) : text;
    }
    const text = JSON.stringify(value);
    return escapeValues ? escapeXml(text) : text;
  });
}

/** Render a SOAP envelope template, XML-escaping substituted `{{path}}` values. */
export function renderSoapEnvelope(template: string, scope: Record<string, unknown>): string {
  return renderSoapTemplate(template, scope, true);
}

const SOAP_WSSE_NS = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd";
const SOAP_WSU_NS = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd";
const SOAP_PASSWORD_TEXT_TYPE =
  "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText";
const SOAP_PASSWORD_DIGEST_TYPE =
  "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest";
const SOAP_BASE64_ENCODING =
  "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary";

function resolveSoapEnvValue(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  const match = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(value.trim());
  if (!match) return value;
  const envValue = process.env[match[1]!];
  if (envValue === undefined || envValue === "") {
    throw new Error(`Environment variable "${match[1]}" for SOAP ${field} is not set.`);
  }
  return envValue;
}

function readSoapKeyMaterial(
  inlineValue: string | undefined,
  pathValue: string | undefined,
  field: string,
): string | undefined {
  if (inlineValue && inlineValue.trim()) {
    const resolved = resolveSoapEnvValue(inlineValue, field) ?? "";
    return resolved.includes("-----BEGIN") ? resolved.replace(/\\n/g, "\n") : resolved;
  }
  if (pathValue && pathValue.trim()) {
    const file = resolveSoapEnvValue(pathValue, field) ?? "";
    try {
      return fs.readFileSync(file, "utf8");
    } catch (error) {
      throw new Error(`Could not read SOAP ${field} file "${file}": ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return undefined;
}

function soapSignatureAlgorithm(value: string | undefined): string {
  switch (value ?? "rsa-sha256") {
    case "rsa-sha1":
      return "http://www.w3.org/2000/09/xmldsig#rsa-sha1";
    case "rsa-sha512":
      return "http://www.w3.org/2001/04/xmldsig-more#rsa-sha512";
    default:
      return "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
  }
}

function soapDigestAlgorithm(value: string | undefined): string {
  switch (value ?? "sha256") {
    case "sha1":
      return "http://www.w3.org/2000/09/xmldsig#sha1";
    case "sha512":
      return "http://www.w3.org/2001/04/xmlenc#sha512";
    default:
      return "http://www.w3.org/2001/04/xmlenc#sha256";
  }
}

/** Validate and normalise a `soap.wsSecurity` config object. */
export function validateSoapWsSecurityConfig(raw: unknown): SoapWsSecurityConfig | undefined {
  if (raw === undefined || raw === false) return undefined;
  if (!isRecord(raw)) throw new Error("SOAP wsSecurity must be a JSON object.");
  const output: SoapWsSecurityConfig = {};
  if (raw.usernameToken !== undefined) {
    if (!isRecord(raw.usernameToken)) throw new Error("SOAP wsSecurity.usernameToken must be a JSON object.");
    const username = typeof raw.usernameToken.username === "string" ? raw.usernameToken.username.trim() : "";
    if (!username) throw new Error("SOAP wsSecurity.usernameToken requires a username.");
    if (raw.usernameToken.password !== undefined && typeof raw.usernameToken.password !== "string") {
      throw new Error("SOAP wsSecurity.usernameToken.password must be a string (literal, env:VAR or {{template}}).");
    }
    const password = typeof raw.usernameToken.password === "string" ? raw.usernameToken.password : undefined;
    let passwordType: "PasswordText" | "PasswordDigest" | undefined;
    if (raw.usernameToken.passwordType !== undefined) {
      if (raw.usernameToken.passwordType !== "PasswordText" && raw.usernameToken.passwordType !== "PasswordDigest") {
        throw new Error('SOAP wsSecurity.usernameToken.passwordType must be "PasswordText" or "PasswordDigest".');
      }
      passwordType = raw.usernameToken.passwordType;
    }
    if (passwordType === "PasswordDigest" && (!password || !password.trim())) {
      throw new Error("SOAP wsSecurity PasswordDigest requires a password.");
    }
    for (const key of ["includeNonce", "includeCreated"] as const) {
      if (raw.usernameToken[key] !== undefined && typeof raw.usernameToken[key] !== "boolean") {
        throw new Error(`SOAP wsSecurity.usernameToken.${key} must be a boolean.`);
      }
    }
    output.usernameToken = {
      username,
      ...(password !== undefined ? { password } : {}),
      ...(passwordType ? { passwordType } : {}),
      ...(raw.usernameToken.includeNonce !== undefined ? { includeNonce: raw.usernameToken.includeNonce === true } : {}),
      ...(raw.usernameToken.includeCreated !== undefined ? { includeCreated: raw.usernameToken.includeCreated === true } : {}),
    };
  }
  if (raw.timestamp !== undefined && raw.timestamp !== false) {
    if (raw.timestamp === true) {
      output.timestamp = true;
    } else if (isRecord(raw.timestamp)) {
      const ttlRaw = raw.timestamp.ttlSeconds ?? 300;
      if (typeof ttlRaw !== "number" || !Number.isInteger(ttlRaw) || ttlRaw < 1 || ttlRaw > 86_400) {
        throw new Error("SOAP wsSecurity.timestamp.ttlSeconds must be an integer between 1 and 86400.");
      }
      if (raw.timestamp.created !== undefined) {
        if (
          typeof raw.timestamp.created !== "string" ||
          (!/\{\{/.test(raw.timestamp.created) && !Number.isFinite(Date.parse(raw.timestamp.created)))
        ) {
          throw new Error("SOAP wsSecurity.timestamp.created must be an ISO date-time string or template.");
        }
        output.timestamp = {
          ttlSeconds: ttlRaw,
          ...(raw.timestamp.created ? { created: raw.timestamp.created } : {}),
        };
      } else {
        output.timestamp = { ttlSeconds: ttlRaw };
      }
    } else {
      throw new Error("SOAP wsSecurity.timestamp must be a boolean or JSON object.");
    }
  }
  if (raw.sign !== undefined && raw.sign !== false) {
    if (raw.sign !== true && !isRecord(raw.sign)) {
      throw new Error("SOAP wsSecurity.sign must be a boolean or JSON object.");
    }
    const signConfig = raw.sign === true ? {} : (raw.sign as Record<string, unknown>);
    for (const key of [
      "privateKey",
      "privateKeyPath",
      "passphrase",
      "certificate",
      "certificatePath",
    ] as const) {
      if (signConfig[key] !== undefined && typeof signConfig[key] !== "string") {
        throw new Error(`SOAP wsSecurity.sign.${key} must be a string.`);
      }
    }
    const privateKey = typeof signConfig.privateKey === "string" && signConfig.privateKey.trim() ? signConfig.privateKey.trim() : undefined;
    const privateKeyPath =
      typeof signConfig.privateKeyPath === "string" && signConfig.privateKeyPath.trim()
        ? signConfig.privateKeyPath.trim()
        : undefined;
    if (!privateKey && !privateKeyPath) {
      throw new Error("SOAP wsSecurity.sign requires privateKey or privateKeyPath.");
    }
    let signatureAlgorithm: SoapWsSecuritySigningConfig["signatureAlgorithm"];
    if (signConfig.signatureAlgorithm !== undefined) {
      if (!["rsa-sha256", "rsa-sha1", "rsa-sha512"].includes(String(signConfig.signatureAlgorithm))) {
        throw new Error('SOAP wsSecurity.sign.signatureAlgorithm must be "rsa-sha256", "rsa-sha1" or "rsa-sha512".');
      }
      signatureAlgorithm = signConfig.signatureAlgorithm as SoapWsSecuritySigningConfig["signatureAlgorithm"];
    }
    let digestAlgorithm: SoapWsSecuritySigningConfig["digestAlgorithm"];
    if (signConfig.digestAlgorithm !== undefined) {
      if (!["sha256", "sha1", "sha512"].includes(String(signConfig.digestAlgorithm))) {
        throw new Error('SOAP wsSecurity.sign.digestAlgorithm must be "sha256", "sha1" or "sha512".');
      }
      digestAlgorithm = signConfig.digestAlgorithm as SoapWsSecuritySigningConfig["digestAlgorithm"];
    }
    if (signConfig.includeKeyInfo !== undefined && typeof signConfig.includeKeyInfo !== "boolean") {
      throw new Error("SOAP wsSecurity.sign.includeKeyInfo must be a boolean.");
    }
    output.sign = {
      ...(privateKey ? { privateKey } : {}),
      ...(privateKeyPath ? { privateKeyPath } : {}),
      ...(typeof signConfig.certificate === "string" && signConfig.certificate.trim()
        ? { certificate: signConfig.certificate.trim() }
        : {}),
      ...(typeof signConfig.certificatePath === "string" && signConfig.certificatePath.trim()
        ? { certificatePath: signConfig.certificatePath.trim() }
        : {}),
      ...(typeof signConfig.passphrase === "string" && signConfig.passphrase.trim()
        ? { passphrase: signConfig.passphrase.trim() }
        : {}),
      ...(signatureAlgorithm ? { signatureAlgorithm } : {}),
      ...(digestAlgorithm ? { digestAlgorithm } : {}),
      ...(signConfig.includeKeyInfo !== undefined ? { includeKeyInfo: signConfig.includeKeyInfo === true } : {}),
    };
  }
  if (raw.verify !== undefined && raw.verify !== false) {
    if (raw.verify === true) {
      throw new Error("SOAP wsSecurity.verify requires certificate, certificatePath, publicKey or publicKeyPath.");
    }
    if (!isRecord(raw.verify)) throw new Error("SOAP wsSecurity.verify must be a boolean or JSON object.");
    for (const key of ["certificate", "certificatePath", "publicKey", "publicKeyPath"] as const) {
      if (raw.verify[key] !== undefined && typeof raw.verify[key] !== "string") {
        throw new Error(`SOAP wsSecurity.verify.${key} must be a string.`);
      }
    }
    const verifyConfig: SoapWsSecurityVerificationConfig = {};
    for (const key of ["certificate", "certificatePath", "publicKey", "publicKeyPath"] as const) {
      const value = raw.verify[key];
      if (typeof value === "string" && value.trim()) verifyConfig[key] = value.trim();
    }
    if (!verifyConfig.certificate && !verifyConfig.certificatePath && !verifyConfig.publicKey && !verifyConfig.publicKeyPath) {
      throw new Error("SOAP wsSecurity.verify requires certificate, certificatePath, publicKey or publicKeyPath.");
    }
    if (raw.verify.signatureAlgorithm !== undefined) {
      if (!["rsa-sha256", "rsa-sha1", "rsa-sha512"].includes(String(raw.verify.signatureAlgorithm))) {
        throw new Error('SOAP wsSecurity.verify.signatureAlgorithm must be "rsa-sha256", "rsa-sha1" or "rsa-sha512".');
      }
      verifyConfig.signatureAlgorithm = raw.verify.signatureAlgorithm as SoapWsSecurityVerificationConfig["signatureAlgorithm"];
    }
    output.verify = verifyConfig;
  }
  if (raw.encrypt !== undefined && raw.encrypt !== false) {
    if (raw.encrypt === true) {
      throw new Error("SOAP wsSecurity.encrypt requires symmetricKey or recipientPublicKey/recipientPublicKeyPath.");
    }
    if (!isRecord(raw.encrypt)) throw new Error("SOAP wsSecurity.encrypt must be a boolean or JSON object.");
    for (const key of ["symmetricKey", "recipientPublicKey", "recipientPublicKeyPath", "id"] as const) {
      if (raw.encrypt[key] !== undefined && typeof raw.encrypt[key] !== "string") {
        throw new Error(`SOAP wsSecurity.encrypt.${key} must be a string.`);
      }
    }
    const symmetricKey = typeof raw.encrypt.symmetricKey === "string" && raw.encrypt.symmetricKey.trim() ? raw.encrypt.symmetricKey.trim() : undefined;
    const recipientPublicKey =
      typeof raw.encrypt.recipientPublicKey === "string" && raw.encrypt.recipientPublicKey.trim()
        ? raw.encrypt.recipientPublicKey.trim()
        : undefined;
    const recipientPublicKeyPath =
      typeof raw.encrypt.recipientPublicKeyPath === "string" && raw.encrypt.recipientPublicKeyPath.trim()
        ? raw.encrypt.recipientPublicKeyPath.trim()
        : undefined;
    if (!symmetricKey && !recipientPublicKey && !recipientPublicKeyPath) {
      throw new Error("SOAP wsSecurity.encrypt requires symmetricKey or recipientPublicKey/recipientPublicKeyPath.");
    }
    let algorithm: SoapWsSecurityEncryptionConfig["algorithm"];
    if (raw.encrypt.algorithm !== undefined) {
      if (raw.encrypt.algorithm !== "aes-256-cbc" && raw.encrypt.algorithm !== "aes-256-gcm") {
        throw new Error('SOAP wsSecurity.encrypt.algorithm must be "aes-256-cbc" or "aes-256-gcm".');
      }
      algorithm = raw.encrypt.algorithm;
    }
    let keyTransport: SoapWsSecurityEncryptionConfig["keyTransport"];
    if (raw.encrypt.keyTransport !== undefined) {
      if (raw.encrypt.keyTransport !== "rsa-oaep-mgf1p" && raw.encrypt.keyTransport !== "rsa-1_5") {
        throw new Error('SOAP wsSecurity.encrypt.keyTransport must be "rsa-oaep-mgf1p" or "rsa-1_5".');
      }
      keyTransport = raw.encrypt.keyTransport;
    }
    const id = typeof raw.encrypt.id === "string" && raw.encrypt.id.trim() ? raw.encrypt.id.trim() : undefined;
    if (id && !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(id)) {
      throw new Error("SOAP wsSecurity.encrypt.id must be a valid XML ID.");
    }
    output.encrypt = {
      ...(symmetricKey ? { symmetricKey } : {}),
      ...(recipientPublicKey ? { recipientPublicKey } : {}),
      ...(recipientPublicKeyPath ? { recipientPublicKeyPath } : {}),
      ...(algorithm ? { algorithm } : {}),
      ...(keyTransport ? { keyTransport } : {}),
      ...(id ? { id } : {}),
    };
  }
  if (raw.decrypt !== undefined && raw.decrypt !== false) {
    if (raw.decrypt === true) {
      throw new Error("SOAP wsSecurity.decrypt requires privateKey/privateKeyPath or symmetricKey.");
    }
    if (!isRecord(raw.decrypt)) throw new Error("SOAP wsSecurity.decrypt must be a boolean or JSON object.");
    for (const key of ["symmetricKey", "privateKey", "privateKeyPath", "passphrase"] as const) {
      if (raw.decrypt[key] !== undefined && typeof raw.decrypt[key] !== "string") {
        throw new Error(`SOAP wsSecurity.decrypt.${key} must be a string.`);
      }
    }
    const decryptConfig: SoapWsSecurityDecryptionConfig = {};
    for (const key of ["symmetricKey", "privateKey", "privateKeyPath", "passphrase"] as const) {
      const value = raw.decrypt[key];
      if (typeof value === "string" && value.trim()) decryptConfig[key] = value.trim();
    }
    if (!decryptConfig.privateKey && !decryptConfig.privateKeyPath && !decryptConfig.symmetricKey) {
      throw new Error("SOAP wsSecurity.decrypt requires privateKey/privateKeyPath or symmetricKey.");
    }
    output.decrypt = decryptConfig;
  }
  if (
    !output.usernameToken &&
    output.timestamp === undefined &&
    !output.sign &&
    !output.verify &&
    !output.encrypt &&
    !output.decrypt
  ) {
    throw new Error("SOAP wsSecurity must configure usernameToken, timestamp, sign, verify, encrypt or decrypt.");
  }
  return output;
}

function insertSoapHeader(envelope: string, headerContent: string): string {
  const match = /<((?:[A-Za-z_][\w.-]*:)?Envelope)\b[^>]*>/.exec(envelope);
  if (!match) throw new Error("SOAP envelope is missing an Envelope element.");
  const name = match[1]!;
  const prefix = name.includes(":") ? name.slice(0, name.indexOf(":") + 1) : "";
  const headerTag = `${prefix}Header`;
  const existing = new RegExp(`<${headerTag}\\b[^>]*>[\\s\\S]*?<\\/${headerTag}>`).exec(envelope);
  if (existing) {
    const inner = existing[0].replace(new RegExp(`^<${headerTag}\\b[^>]*>`), "").replace(new RegExp(`<\\/${headerTag}>$`), "");
    const replacement = `<${headerTag}>${inner}${headerContent}</${headerTag}>`;
    return envelope.slice(0, existing.index) + replacement + envelope.slice(existing.index + existing[0].length);
  }
  const selfClosing = new RegExp(`<${headerTag}\\b[^>]*\\/>`).exec(envelope);
  if (selfClosing) {
    return (
      envelope.slice(0, selfClosing.index) +
      `<${headerTag}>${headerContent}</${headerTag}>` +
      envelope.slice(selfClosing.index + selfClosing[0].length)
    );
  }
  const insertAt = match.index + match[0].length;
  return envelope.slice(0, insertAt) + `<${headerTag}>${headerContent}</${headerTag}>` + envelope.slice(insertAt);
}

/** Extract the SOAP envelope prefix (including colon) and whether the Envelope uses a namespace prefix. */
function soapEnvelopePrefix(envelope: string): string {
  const match = /<((?:[A-Za-z_][\w.-]*:)?)Envelope\b/.exec(envelope);
  return match?.[1] ?? "soap:";
}

const SOAP_XENC_NS = "http://www.w3.org/2001/04/xmlenc#";
const SOAP_XMLDSIG_NS = "http://www.w3.org/2000/09/xmldsig#";
const SOAP_XMLENC_AES256_CBC = "http://www.w3.org/2001/04/xmlenc#aes256-cbc";
const SOAP_XMLENC11_AES256_GCM = "http://www.w3.org/2009/xmlenc11#aes256-gcm";
const SOAP_XMLENC_RSA_OAEP = "http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p";
const SOAP_XMLENC_RSA_1_5 = "http://www.w3.org/2001/04/xmlenc#rsa-1_5";

function resolveSoapSymmetricKey(raw: string | undefined, field: string, scope: Record<string, unknown> = {}): Buffer {
  if (!raw) throw new Error(`SOAP ${field} is required.`);
  const rendered = renderSoapTemplate(raw, scope, false).trim();
  const resolved = (resolveSoapEnvValue(rendered, field) ?? "").trim();
  if (!resolved) throw new Error(`SOAP ${field} is empty.`);
  if (resolved.startsWith("hex:")) {
    const bytes = Buffer.from(resolved.slice(4), "hex");
    if (bytes.length !== 32) throw new Error(`SOAP ${field} hex value must decode to 32 bytes.`);
    return bytes;
  }
  if (resolved.startsWith("base64:")) {
    const bytes = Buffer.from(resolved.slice(7), "base64");
    if (bytes.length !== 32) throw new Error(`SOAP ${field} base64 value must decode to 32 bytes.`);
    return bytes;
  }
  return crypto.createHash("sha256").update(resolved, "utf8").digest();
}

function domLocalName(node: { localName?: string | null; nodeName?: string | null }): string {
  if (node.localName) return node.localName;
  const name = node.nodeName ?? "";
  const colon = name.indexOf(":");
  return colon >= 0 ? name.slice(colon + 1) : name;
}

function domElements(root: Document | Element, localName?: string): Element[] {
  const output: Element[] = [];
  const list = root.getElementsByTagName("*");
  for (let index = 0; index < list.length; index += 1) {
    const element = list.item(index);
    if (!element) continue;
    if (!localName || domLocalName(element) === localName) output.push(element);
  }
  return output;
}

function domDirectChild(parent: Element, localName: string): Element | undefined {
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1 && domLocalName(node as Element) === localName) return node as Element;
  }
  return undefined;
}

function domText(element: Element | undefined): string {
  if (!element) return "";
  return (element.textContent ?? "").trim();
}

function parseSoapXmlDocument(xml: string, label: string): Document {
  const validation = XMLValidator.validate(xml);
  if (validation !== true) {
    throw new Error(`${label}: ${validation.err.msg} (line ${validation.err.line})`);
  }
  return new DOMParser().parseFromString(xml, "text/xml");
}

function parseSoapXmlFragment(fragmentXml: string, label: string): Document {
  const wrapped = `<crownforms-root>${fragmentXml}</crownforms-root>`;
  const validation = XMLValidator.validate(wrapped);
  if (validation !== true) {
    throw new Error(`${label}: decrypted content is not valid XML: ${validation.err.msg} (line ${validation.err.line})`);
  }
  return new DOMParser().parseFromString(wrapped, "text/xml");
}

function encryptAesContent(key: Buffer, plaintext: string, algorithm: "aes-256-cbc" | "aes-256-gcm"): {
  cipherBytes: Buffer;
  methodUri: string;
} {
  const data = Buffer.from(plaintext, "utf8");
  if (algorithm === "aes-256-gcm") {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { cipherBytes: Buffer.concat([iv, tag, ciphertext]), methodUri: SOAP_XMLENC11_AES256_GCM };
  }
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  return { cipherBytes: Buffer.concat([iv, ciphertext]), methodUri: SOAP_XMLENC_AES256_CBC };
}

function decryptAesContent(key: Buffer, cipherBytes: Buffer, methodUri: string): string {
  if (key.length !== 32) throw new Error("SOAP AES-256 decryption key must be 32 bytes.");
  if (methodUri === SOAP_XMLENC11_AES256_GCM) {
    if (cipherBytes.length < 12 + 16) throw new Error("encrypted content is too short for AES-256-GCM.");
    const iv = cipherBytes.subarray(0, 12);
    const tag = cipherBytes.subarray(12, 28);
    const ciphertext = cipherBytes.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  }
  if (methodUri === SOAP_XMLENC_AES256_CBC) {
    if (cipherBytes.length < 32 || cipherBytes.length % 16 !== 0) {
      throw new Error("encrypted content is not a valid AES-256-CBC block.");
    }
    const iv = cipherBytes.subarray(0, 16);
    const ciphertext = cipherBytes.subarray(16);
    const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  }
  throw new Error(`unsupported XML encryption algorithm "${methodUri}".`);
}

function encryptSoapBodyContent(
  envelope: string,
  encryptConfig: SoapWsSecurityEncryptionConfig,
  scope: Record<string, unknown> = {},
): string {
  const doc = parseSoapXmlDocument(envelope, "SOAP WS-Security encryption failed");
  const body = domElements(doc, "Body")[0];
  if (!body) throw new Error("SOAP WS-Security encryption failed: envelope is missing a Body element.");
  const envelopeNamespaces: Array<[string, string]> = [];
  const rootElement = doc.documentElement;
  for (let index = 0; index < rootElement.attributes.length; index += 1) {
    const attribute = rootElement.attributes.item(index);
    if (!attribute) continue;
    if (attribute.name === "xmlns" || attribute.name.startsWith("xmlns:")) {
      envelopeNamespaces.push([attribute.name, attribute.value]);
    }
  }
  const serializer = new XMLSerializer();
  const pieces: string[] = [];
  for (let node = body.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3) {
      if ((node.nodeValue ?? "").trim()) pieces.push(serializer.serializeToString(node));
      continue;
    }
    if (node.nodeType !== 1) continue;
    const clone = node.cloneNode(true) as Element;
    for (const [name, value] of envelopeNamespaces) {
      if (!clone.hasAttribute(name)) clone.setAttribute(name, value);
    }
    pieces.push(serializer.serializeToString(clone));
  }
  const plaintext = pieces.join("");
  if (!plaintext.trim()) {
    throw new Error("SOAP WS-Security encryption failed: SOAP Body has no content to encrypt.");
  }

  const publicKeyPem = readSoapKeyMaterial(
    encryptConfig.recipientPublicKey ? renderSoapTemplate(encryptConfig.recipientPublicKey, scope, false) : undefined,
    encryptConfig.recipientPublicKeyPath,
    "wsSecurity.encrypt.recipientPublicKey",
  );
  const contentKey = encryptConfig.symmetricKey
    ? resolveSoapSymmetricKey(encryptConfig.symmetricKey, "wsSecurity.encrypt.symmetricKey", scope)
    : crypto.randomBytes(32);
  const algorithm = encryptConfig.algorithm ?? "aes-256-cbc";
  const { cipherBytes, methodUri } = encryptAesContent(contentKey, plaintext, algorithm);

  let keyInfoXml: string;
  if (publicKeyPem) {
    const keyTransport = encryptConfig.keyTransport ?? "rsa-oaep-mgf1p";
    const wrapped = crypto.publicEncrypt(
      {
        key: publicKeyPem,
        padding:
          keyTransport === "rsa-1_5" ? crypto.constants.RSA_PKCS1_PADDING : crypto.constants.RSA_PKCS1_OAEP_PADDING,
        ...(keyTransport === "rsa-1_5" ? {} : { oaepHash: "sha1" as const }),
      },
      contentKey,
    );
    keyInfoXml = `<ds:KeyInfo xmlns:ds="${SOAP_XMLDSIG_NS}"><xenc:EncryptedKey><xenc:EncryptionMethod Algorithm="${
      keyTransport === "rsa-1_5" ? SOAP_XMLENC_RSA_1_5 : SOAP_XMLENC_RSA_OAEP
    }"/><xenc:CipherData><xenc:CipherValue>${wrapped.toString("base64")}</xenc:CipherValue></xenc:CipherData></xenc:EncryptedKey></ds:KeyInfo>`;
  } else {
    keyInfoXml = `<ds:KeyInfo xmlns:ds="${SOAP_XMLDSIG_NS}"><ds:KeyName>crownforms-shared-key</ds:KeyName></ds:KeyInfo>`;
  }
  const idAttr = encryptConfig.id ? ` Id="${escapeXml(encryptConfig.id)}"` : "";
  const encryptedXml = `<xenc:EncryptedData xmlns:xenc="${SOAP_XENC_NS}" Type="${SOAP_XENC_NS}Content"${idAttr}><xenc:EncryptionMethod Algorithm="${methodUri}"/>${keyInfoXml}<xenc:CipherData><xenc:CipherValue>${cipherBytes.toString(
    "base64",
  )}</xenc:CipherValue></xenc:CipherData></xenc:EncryptedData>`;
  const encryptedFragment = parseSoapXmlFragment(encryptedXml, "SOAP WS-Security encryption failed");
  while (body.firstChild) body.removeChild(body.firstChild);
  for (let node = encryptedFragment.documentElement.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1) body.appendChild(doc.importNode(node, true));
  }
  return serializer.serializeToString(doc);
}

/**
 * Decrypt XML Encryption (xenc:EncryptedData) elements in a SOAP envelope,
 * supporting AES-256-CBC/AES-256-GCM content encryption with either a shared
 * symmetric key or an embedded RSA-OAEP/RSA-1.5 EncryptedKey.
 */
export function decryptSoapWsSecurity(xml: string, decryptInput: unknown): string {
  if (decryptInput === undefined || decryptInput === false) return xml;
  const decryptConfig = validateSoapWsSecurityConfig({ decrypt: decryptInput })?.decrypt;
  if (!decryptConfig || typeof decryptConfig !== "object") return xml;
  if (typeof xml !== "string" || !xml.trim()) throw new Error("SOAP WS-Security decryption requires XML.");
  const doc = parseSoapXmlDocument(xml, "SOAP WS-Security decryption failed");
  const encryptedElements = domElements(doc, "EncryptedData");
  if (encryptedElements.length === 0) {
    throw new Error("SOAP WS-Security decryption failed: no EncryptedData element was found.");
  }
  const serializer = new XMLSerializer();
  const privateKeyPem = readSoapKeyMaterial(
    decryptConfig.privateKey,
    decryptConfig.privateKeyPath,
    "wsSecurity.decrypt.privateKey",
  );
  const decryptPassphrase = decryptConfig.passphrase
    ? resolveSoapEnvValue(decryptConfig.passphrase, "wsSecurity.decrypt.passphrase")
    : undefined;
  const privateKey = privateKeyPem
    ? crypto.createPrivateKey({
        key: privateKeyPem,
        ...(decryptPassphrase ? { passphrase: decryptPassphrase } : {}),
      })
    : undefined;
  for (const encryptedElement of encryptedElements) {
    const methodElement = domDirectChild(encryptedElement, "EncryptionMethod");
    const methodUri = methodElement?.getAttribute("Algorithm") ?? "";
    const cipherData = domDirectChild(encryptedElement, "CipherData");
    const cipherValueElement = cipherData ? domDirectChild(cipherData, "CipherValue") : undefined;
    const cipherValueText = domText(cipherValueElement);
    if (!cipherValueText) {
      throw new Error("SOAP WS-Security decryption failed: EncryptedData is missing CipherValue.");
    }
    let contentKey: Buffer | undefined;
    const encryptedKeyElement = domElements(encryptedElement, "EncryptedKey")[0];
    if (encryptedKeyElement) {
      if (!privateKey) {
        throw new Error("SOAP WS-Security decryption failed: an encrypted key requires privateKey or privateKeyPath.");
      }
      const keyMethod = domDirectChild(encryptedKeyElement, "EncryptionMethod")?.getAttribute("Algorithm") ?? "";
      const keyCipherData = domDirectChild(encryptedKeyElement, "CipherData");
      const keyCipherText = domText(keyCipherData ? domDirectChild(keyCipherData, "CipherValue") : undefined);
      if (!keyCipherText) {
        throw new Error("SOAP WS-Security decryption failed: EncryptedKey is missing CipherValue.");
      }
      if (keyMethod !== SOAP_XMLENC_RSA_OAEP && keyMethod !== SOAP_XMLENC_RSA_1_5) {
        throw new Error(`SOAP WS-Security decryption failed: unsupported key transport algorithm "${keyMethod}".`);
      }
      const oaep = keyMethod === SOAP_XMLENC_RSA_OAEP;
      try {
        contentKey = crypto.privateDecrypt(
          {
            key: privateKey,
            padding: oaep ? crypto.constants.RSA_PKCS1_OAEP_PADDING : crypto.constants.RSA_PKCS1_PADDING,
            ...(oaep ? { oaepHash: "sha1" as const } : {}),
          },
          Buffer.from(keyCipherText, "base64"),
        );
      } catch {
        throw new Error("SOAP WS-Security decryption failed: could not decrypt the EncryptedKey.");
      }
    } else if (decryptConfig.symmetricKey) {
      contentKey = resolveSoapSymmetricKey(decryptConfig.symmetricKey, "wsSecurity.decrypt.symmetricKey");
    } else {
      throw new Error(
        "SOAP WS-Security decryption failed: no EncryptedKey was present and no symmetricKey is configured.",
      );
    }
    let plaintext: string;
    try {
      plaintext = decryptAesContent(contentKey, Buffer.from(cipherValueText, "base64"), methodUri);
    } catch (error) {
      throw new Error(
        `SOAP WS-Security decryption failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const fragment = parseSoapXmlFragment(plaintext, "SOAP WS-Security decryption failed");
    const parent = encryptedElement.parentNode;
    if (!parent) throw new Error("SOAP WS-Security decryption failed: EncryptedData has no parent element.");
    for (let node = fragment.documentElement.firstChild; node; node = node.nextSibling) {
      parent.insertBefore(doc.importNode(node, true), encryptedElement);
    }
    parent.removeChild(encryptedElement);
  }
  return serializer.serializeToString(doc);
}

function validateSoapAddressUri(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error(`SOAP wsAddressing.${field} must be a non-empty string.`);
  const trimmed = value.trim();
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error(`SOAP wsAddressing.${field} contains invalid control characters.`);
  return trimmed;
}

/** Validate and normalise a `soap.wsAddressing` config object. */
export function validateSoapWsAddressingConfig(raw: unknown): SoapWsAddressingConfig | undefined {
  if (raw === undefined || raw === false) return undefined;
  if (raw === true) return {};
  if (!isRecord(raw)) throw new Error("SOAP wsAddressing must be a boolean or JSON object.");
  const output: SoapWsAddressingConfig = {};
  if (raw.namespace !== undefined) {
    if (raw.namespace !== "1.0" && raw.namespace !== "submission") {
      throw new Error('SOAP wsAddressing.namespace must be "1.0" or "submission".');
    }
    output.namespace = raw.namespace;
  }
  for (const field of ["to", "action", "from", "messageId", "faultTo", "relatesTo"] as const) {
    const value = validateSoapAddressUri(raw[field], field);
    if (value !== undefined) output[field] = value;
  }
  if (raw.replyTo !== undefined && raw.replyTo !== false) {
    const replyTo = validateSoapAddressUri(raw.replyTo, "replyTo");
    if (replyTo !== undefined) output.replyTo = replyTo;
  } else if (raw.replyTo === false) {
    output.replyTo = false;
  }
  for (const field of ["mustUnderstand", "verifyRelatesTo"] as const) {
    if (raw[field] !== undefined) {
      if (typeof raw[field] !== "boolean") throw new Error(`SOAP wsAddressing.${field} must be a boolean.`);
      output[field] = raw[field] === true;
    }
  }
  return output;
}

function soapAddressingValue(
  raw: string,
  scope: Record<string, unknown>,
  field: string,
): string {
  const rendered = renderSoapTemplate(raw, scope, false).trim();
  if (!rendered) throw new Error(`SOAP WS-Addressing ${field} resolved to an empty value.`);
  if (/[\u0000-\u001f\u007f]/.test(rendered)) {
    throw new Error(`SOAP WS-Addressing ${field} contains invalid control characters.`);
  }
  return rendered;
}

/**
 * Add WS-Addressing 1.0 (or 2004/08 submission) headers to a SOAP envelope.
 * `wsa:Action` defaults to the configured/derived SOAP action and `wsa:To`
 * defaults to the runtime endpoint; `wsa:ReplyTo` defaults to the anonymous
 * address unless `replyTo: false` is configured.
 */
export function applySoapWsAddressing(
  envelope: string,
  configInput: unknown,
  options: {
    scope?: Record<string, unknown>;
    soapVersion?: SoapVersion;
    action?: string;
    endpoint?: string;
  } = {},
): string {
  const config = validateSoapWsAddressingConfig(configInput);
  if (!config) return envelope;
  const scope = options.scope ?? {};
  const soapVersion = options.soapVersion ?? "1.1";
  const namespace =
    config.namespace === "submission"
      ? "http://schemas.xmlsoap.org/ws/2004/08/addressing"
      : "http://www.w3.org/2005/08/addressing";
  const anonymous =
    config.namespace === "submission"
      ? "http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous"
      : "http://www.w3.org/2005/08/addressing/anonymous";
  const actionRaw = config.action ?? options.action;
  if (!actionRaw || !actionRaw.trim()) {
    throw new Error("SOAP WS-Addressing requires an action (set wsAddressing.action or a SOAP action).");
  }
  const action = soapAddressingValue(actionRaw, scope, "action");
  const toRaw = config.to ?? options.endpoint;
  if (!toRaw || !toRaw.trim()) {
    throw new Error("SOAP WS-Addressing requires a To address (set wsAddressing.to or pass endpoint).");
  }
  const to = soapAddressingValue(toRaw, scope, "to");
  const messageId = config.messageId
    ? soapAddressingValue(config.messageId, scope, "messageId")
    : `urn:uuid:${crypto.randomUUID()}`;
  const envelopePrefix = soapEnvelopePrefix(envelope);
  const mustUnderstand =
    config.mustUnderstand === true
      ? ` ${envelopePrefix ? `${envelopePrefix.slice(0, -1)}:mustUnderstand` : "mustUnderstand"}="${
          soapVersion === "1.2" ? "true" : "1"
        }"`
      : "";
  const nsAttr = `xmlns:wsa="${namespace}"`;
  const simpleHeader = (name: string, value: string): string =>
    `<wsa:${name} ${nsAttr}${mustUnderstand}>${escapeXml(value)}</wsa:${name}>`;
  const addressHeader = (name: string, value: string): string =>
    `<wsa:${name} ${nsAttr}${mustUnderstand}><wsa:Address>${escapeXml(value)}</wsa:Address></wsa:${name}>`;
  const parts: string[] = [simpleHeader("To", to), simpleHeader("Action", action), simpleHeader("MessageID", messageId)];
  if (config.replyTo !== false) {
    const replyTo = config.replyTo ? soapAddressingValue(config.replyTo, scope, "replyTo") : anonymous;
    parts.push(addressHeader("ReplyTo", replyTo));
  }
  if (config.from) parts.push(addressHeader("From", soapAddressingValue(config.from, scope, "from")));
  if (config.faultTo) parts.push(addressHeader("FaultTo", soapAddressingValue(config.faultTo, scope, "faultTo")));
  if (config.relatesTo) parts.push(simpleHeader("RelatesTo", soapAddressingValue(config.relatesTo, scope, "relatesTo")));
  return insertSoapHeader(envelope, parts.join(""));
}

function decodeSoapXmlText(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

/** Extract the wsa:MessageID value from a SOAP envelope (or MTOM request body containing one). */
export function extractSoapAddressingMessageId(xml: string): string | undefined {
  if (typeof xml !== "string" || !xml) return undefined;
  const match = /<(?:[A-Za-z0-9_.-]+:)?MessageID\b[^>]*>([^<]+)<\/(?:[A-Za-z0-9_.-]+:)?MessageID>/.exec(xml);
  return match ? decodeSoapXmlText(match[1]!) : undefined;
}

/**
 * Verify a WS-Addressing response contains a wsa:RelatesTo header matching the
 * request's wsa:MessageID. Throws descriptive errors when missing/mismatched.
 */
export function verifySoapAddressingResponse(responseXml: string, expectedMessageId: string | undefined): void {
  if (!expectedMessageId) {
    throw new Error("SOAP WS-Addressing response verification requires the request MessageID.");
  }
  if (typeof responseXml !== "string" || !responseXml.trim()) {
    throw new Error("SOAP WS-Addressing response verification requires XML.");
  }
  const related: string[] = [];
  const pattern = /<(?:[A-Za-z0-9_.-]+:)?RelatesTo\b[^>]*>([^<]+)<\/(?:[A-Za-z0-9_.-]+:)?RelatesTo>/g;
  for (const match of responseXml.matchAll(pattern)) {
    related.push(decodeSoapXmlText(match[1]!));
  }
  if (related.length === 0) {
    throw new Error("SOAP WS-Addressing response did not include a RelatesTo header.");
  }
  if (!related.includes(expectedMessageId)) {
    throw new Error("SOAP WS-Addressing response RelatesTo did not match the request MessageID.");
  }
}

/**
 * Apply WS-Security to a rendered SOAP envelope: UsernameToken (PasswordText or
 * PasswordDigest), Timestamp, and/or an enveloped XMLDSig signature over the
 * SOAP Body placed inside the wsse:Security header. Supports `{{path}}`
 * templates in credentials and `env:VAR` indirection.
 */
export function applySoapWsSecurity(
  envelope: string,
  configInput: unknown,
  options: { scope?: Record<string, unknown>; now?: number; soapVersion?: SoapVersion } = {},
): string {
  const config = validateSoapWsSecurityConfig(configInput);
  if (
    !config ||
    (!config.usernameToken && config.timestamp === undefined && !config.sign && !config.encrypt)
  ) {
    return envelope;
  }
  const scope = options.scope ?? {};
  const nowMs = options.now ?? Date.now();
  const soapVersion = options.soapVersion ?? "1.1";
  const envelopePrefix = soapEnvelopePrefix(envelope);
  const mustUnderstand = `${envelopePrefix ? ` ${envelopePrefix.slice(0, -1)}:mustUnderstand` : " mustUnderstand"}="${
    soapVersion === "1.2" ? "true" : "1"
  }"`;
  const headerParts: string[] = [];
  if (config.timestamp !== undefined && config.timestamp !== false) {
    const timestampConfig = typeof config.timestamp === "object" ? config.timestamp : {};
    const ttlSeconds = timestampConfig.ttlSeconds ?? 300;
    let created = timestampConfig.created
      ? renderSoapTemplate(timestampConfig.created, scope, false).trim()
      : new Date(nowMs).toISOString();
    const createdMs = Date.parse(created);
    if (!Number.isFinite(createdMs)) throw new Error("SOAP wsSecurity timestamp created value is not a valid date-time.");
    created = new Date(createdMs).toISOString();
    const expires = new Date(createdMs + ttlSeconds * 1000).toISOString();
    headerParts.push(
      `<wsu:Timestamp wsu:Id="Timestamp-${crypto.randomBytes(4).toString("hex")}"><wsu:Created>${escapeXml(
        created,
      )}</wsu:Created><wsu:Expires>${escapeXml(expires)}</wsu:Expires></wsu:Timestamp>`,
    );
  }
  if (config.usernameToken) {
    const token = config.usernameToken;
    const rawUsername = resolveSoapEnvValue(renderSoapTemplate(token.username, scope, false), "wsSecurity.usernameToken.username") ?? "";
    const rawPassword = resolveSoapEnvValue(renderSoapTemplate(token.password ?? "", scope, false), "wsSecurity.usernameToken.password") ?? "";
    const digestMode = token.passwordType === "PasswordDigest";
    const nonce = crypto.randomBytes(16);
    const created = new Date(nowMs).toISOString();
    const includeCreated = token.includeCreated ?? true;
    const includeNonce = token.includeNonce ?? digestMode;
    const parts: string[] = [`<wsse:Username>${escapeXml(rawUsername)}</wsse:Username>`];
    if (digestMode) {
      const digest = crypto
        .createHash("sha1")
        .update(Buffer.concat([nonce, Buffer.from(created, "utf8"), Buffer.from(rawPassword, "utf8")]))
        .digest("base64");
      parts.push(
        `<wsse:Password Type="${SOAP_PASSWORD_DIGEST_TYPE}">${digest}</wsse:Password>`,
        `<wsse:Nonce EncodingType="${SOAP_BASE64_ENCODING}">${nonce.toString("base64")}</wsse:Nonce>`,
      );
      if (includeCreated) parts.push(`<wsu:Created>${created}</wsu:Created>`);
    } else {
      parts.push(`<wsse:Password Type="${SOAP_PASSWORD_TEXT_TYPE}">${escapeXml(rawPassword)}</wsse:Password>`);
      if (includeNonce) {
        parts.push(`<wsse:Nonce EncodingType="${SOAP_BASE64_ENCODING}">${nonce.toString("base64")}</wsse:Nonce>`);
      }
      if (includeCreated) parts.push(`<wsu:Created>${created}</wsu:Created>`);
    }
    headerParts.push(
      `<wsse:UsernameToken wsu:Id="UsernameToken-${crypto.randomBytes(4).toString("hex")}">${parts.join("")}</wsse:UsernameToken>`,
    );
  }
  let secured = envelope;
  if (headerParts.length > 0 || config.sign) {
    const securityAttributes = `xmlns:wsse="${SOAP_WSSE_NS}" xmlns:wsu="${SOAP_WSU_NS}"${mustUnderstand}`;
    const securityHeader = `<wsse:Security ${securityAttributes}>${headerParts.join("")}</wsse:Security>`;
    secured = insertSoapHeader(envelope, securityHeader);
  }
  if (config.encrypt && typeof config.encrypt === "object") {
    secured = encryptSoapBodyContent(secured, config.encrypt, scope);
  }
  if (config.sign && typeof config.sign === "object") {
    const signConfig = config.sign;
    if (!signConfig.privateKey && !signConfig.privateKeyPath) {
      throw new Error("SOAP wsSecurity.sign requires privateKey or privateKeyPath.");
    }
    const passphrase = resolveSoapEnvValue(signConfig.passphrase, "wsSecurity.sign.passphrase");
    const privateKey = readSoapKeyMaterial(signConfig.privateKey, signConfig.privateKeyPath, "wsSecurity.sign.privateKey");
    const publicCert = readSoapKeyMaterial(
      signConfig.certificate,
      signConfig.certificatePath,
      "wsSecurity.sign.certificate",
    );
    if (!privateKey) throw new Error("SOAP wsSecurity.sign private key is empty.");
    const includeKeyInfo = signConfig.includeKeyInfo !== false && Boolean(publicCert);
    const signer = new SignedXml({
      privateKey: passphrase ? crypto.createPrivateKey({ key: privateKey, passphrase }) : privateKey,
      ...(publicCert ? { publicCert } : {}),
      signatureAlgorithm: soapSignatureAlgorithm(signConfig.signatureAlgorithm) as never,
      canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
      ...(includeKeyInfo ? {} : { getKeyInfoContent: () => null }),
    });
    signer.addReference({
      xpath: "//*[local-name(.)='Body']",
      transforms: [
        "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
        "http://www.w3.org/2001/10/xml-exc-c14n#",
      ],
      digestAlgorithm: soapDigestAlgorithm(signConfig.digestAlgorithm) as never,
    });
    try {
      signer.computeSignature(secured, {
        location: { reference: "//*[local-name(.)='Security']", action: "prepend" },
      });
    } catch (error) {
      throw new Error(
        `SOAP WS-Security signing failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    secured = signer.getSignedXml();
  }
  return secured;
}

/**
 * Verify an XMLDSig signature on a SOAP response using the configured
 * certificate/public key (never trusting embedded KeyInfo certificates).
 * Throws a descriptive error when the signature is missing or invalid.
 */
export function verifySoapWsSecuritySignature(
  xml: string,
  verifyInput: unknown,
  options: { signatureAlgorithm?: "rsa-sha256" | "rsa-sha1" | "rsa-sha512" } = {},
): boolean {
  if (typeof xml !== "string" || !xml.trim()) throw new Error("SOAP response signature verification requires XML.");
  if (verifyInput === undefined || verifyInput === false) return true;
  const verifyConfig = validateSoapWsSecurityConfig({ verify: verifyInput })?.verify;
  if (!verifyConfig || typeof verifyConfig !== "object") return true;
  const config = verifyConfig;
  const certificate = readSoapKeyMaterial(
    config.certificate,
    config.certificatePath,
    "wsSecurity.verify.certificate",
  );
  const publicKey = readSoapKeyMaterial(config.publicKey, config.publicKeyPath, "wsSecurity.verify.publicKey");
  const keyMaterial = certificate ?? publicKey;
  if (!keyMaterial) {
    throw new Error("SOAP wsSecurity.verify requires a certificate or public key.");
  }
  const algorithm = soapSignatureAlgorithm(config.signatureAlgorithm ?? options.signatureAlgorithm);
  const verifier = new SignedXml({
    publicCert: keyMaterial,
    signatureAlgorithm: algorithm as never,
    canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
  });
  // Always validate against the configured key material, not a certificate embedded in the response.
  verifier.getCertFromKeyInfo = () => keyMaterial;
  const signatureMatch = /<((?:[A-Za-z_][\w.-]*:)?)Signature\b[^>]*>[\s\S]*?<\/\1Signature>/.exec(xml);
  if (!signatureMatch) {
    throw new Error("SOAP response signature verification failed: no Signature element found.");
  }
  let valid = false;
  try {
    verifier.loadSignature(signatureMatch[0]);
    valid = verifier.checkSignature(xml);
  } catch (error) {
    throw new Error(
      `SOAP response signature verification failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!valid) throw new Error("SOAP response signature verification failed.");
  return true;
}

/** Redact WS-Security password text from SOAP bodies before exposing them in dry-run previews. */
export function redactSoapPreviewBody(body: string): string {
  return body
    .replace(/(<[A-Za-z0-9_.-]*:?Password\b[^>]*>)[\s\S]*?(<\/[A-Za-z0-9_.-]*:?Password>)/g, "$1***$2")
    .replace(/<[A-Za-z0-9_.-]*:?Nonce\b([^>]*)>[\s\S]*?<\/[A-Za-z0-9_.-]*:?Nonce>/g, "<wsse:Nonce$1>***</wsse:Nonce>");
}

/** Headers required for a SOAP request (content type/accept and optional SOAPAction). */
export function soapRequestHeaders(config: SoapConfig): Record<string, string> {
  const version = config.soapVersion ?? "1.1";
  const headers: Record<string, string> = {};
  if (version === "1.2") {
    headers["content-type"] = config.action
      ? `application/soap+xml; charset=utf-8; action="${config.action.replace(/"/g, "")}"`
      : "application/soap+xml; charset=utf-8";
    headers.accept = "application/soap+xml, text/xml";
  } else {
    headers["content-type"] = "text/xml; charset=utf-8";
    headers.accept = "text/xml, application/soap+xml";
    if (config.action) headers.SOAPAction = `"${config.action}"`;
  }
  return headers;
}

function describeFault(fault: unknown): string {
  if (typeof fault === "string") return fault;
  if (!isRecord(fault)) return "Unknown SOAP fault";
  const candidates: unknown[] = [
    fault.faultstring,
    fault.faultcode,
    isRecord(fault.Reason) ? fault.Reason.Text : undefined,
    isRecord(fault.Code) ? fault.Code.Value : undefined,
  ];
  for (const candidate of candidates) {
    const text = textContent(candidate);
    if (text) return text;
  }
  return "Unknown SOAP fault";
}

export interface ParsedSoapResponse {
  document: Record<string, unknown>;
  envelope: Record<string, unknown>;
  body: unknown;
}

/** Validate XML, parse a SOAP response and throw on SOAP Fault envelopes. */
export function parseSoapResponse(xml: string, label = "SOAP endpoint"): ParsedSoapResponse {
  const trimmed = typeof xml === "string" ? xml.trim() : "";
  if (!trimmed) throw new Error(`${label} returned an empty SOAP response.`);
  const validation = XMLValidator.validate(trimmed);
  if (validation !== true) {
    throw new Error(`${label} returned invalid XML: ${validation.err.msg} (line ${validation.err.line})`);
  }
  let parsed: unknown;
  try {
    parsed = SOAP_PARSER.parse(trimmed) as unknown;
  } catch (error) {
    throw new Error(`${label} returned invalid XML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed)) throw new Error(`${label} returned an unexpected SOAP response.`);
  const envelope = isRecord(parsed.Envelope) ? parsed.Envelope : parsed;
  const body = envelope.Body ?? parsed.Body;
  const fault =
    (isRecord(body) ? body.Fault : undefined) ??
    (isRecord(envelope) ? envelope.Fault : undefined) ??
    parsed.Fault;
  if (fault !== undefined) throw new Error(`SOAP fault: ${describeFault(fault)}`);
  return { document: parsed, envelope, body };
}

function findSoapPath(parsed: ParsedSoapResponse, responsePath: string): unknown {
  const direct = lookupPath(parsed.document, responsePath);
  if (direct !== undefined) return direct;
  const inEnvelope = lookupPath(parsed.envelope, responsePath);
  if (inEnvelope !== undefined) return inEnvelope;
  const bodyPath = responsePath.replace(/^(?:Envelope\.)?Body\./, "");
  const inBody = lookupPath(parsed.body, bodyPath);
  if (inBody !== undefined) return inBody;
  throw new Error(`SOAP response path "${responsePath}" was not found.`);
}

function findFirstArray(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (isRecord(value)) {
    for (const entry of Object.values(value)) {
      const found = findFirstArray(entry);
      if (found) return found;
    }
  }
  return undefined;
}

/** Extract rows for a SOAP lookup response (configured path, first nested array, or the Body object). */
export function extractSoapRows(payload: ParsedSoapResponse, responsePath?: string): unknown[] {
  let value: unknown;
  if (responsePath) {
    value = findSoapPath(payload, responsePath);
  } else {
    value = payload.body;
    const firstArray = findFirstArray(value);
    if (firstArray) return firstArray;
  }
  if (Array.isArray(value)) return value;
  if (isRecord(value)) return [value];
  return [];
}

/** Extract the value passed to response mapping for a SOAP action connector. */
export function extractSoapActionResponse(payload: ParsedSoapResponse, responsePath?: string): unknown {
  if (responsePath) return findSoapPath(payload, responsePath);
  return payload.document;
}

const WSDL_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
});

const wsdlCache = new Map<string, WsdlDefinition>();

function localTagName(tag: string): string {
  const index = tag.indexOf(":");
  return index >= 0 ? tag.slice(index + 1) : tag;
}

function localQName(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const index = trimmed.indexOf(":");
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function wsdlAttr(node: Record<string, unknown>, name: string): string | undefined {
  const value = node[`@_${name}`];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function wsdlRecords(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  return isRecord(value) ? [value] : [];
}

function wsdlChildren(node: Record<string, unknown>, localName: string): Record<string, unknown>[] {
  const output: Record<string, unknown>[] = [];
  for (const [tag, value] of Object.entries(node)) {
    if (tag.startsWith("@_") || localTagName(tag) !== localName) continue;
    output.push(...wsdlRecords(value));
  }
  return output;
}

function wsdlChildEntries(node: Record<string, unknown>): Array<{ tag: string; localName: string; node: Record<string, unknown> }> {
  const output: Array<{ tag: string; localName: string; node: Record<string, unknown> }> = [];
  for (const [tag, value] of Object.entries(node)) {
    if (tag.startsWith("@_")) continue;
    for (const entry of wsdlRecords(value)) {
      output.push({ tag, localName: localTagName(tag), node: entry });
    }
  }
  return output;
}

function collectWsdlNamespaces(node: Record<string, unknown>, namespaces: Map<string, string>): void {
  for (const [key, value] of Object.entries(node)) {
    if (!key.startsWith("@_xmlns") || typeof value !== "string") continue;
    const prefix = key === "@_xmlns" ? "" : key.slice("@_xmlns:".length);
    namespaces.set(prefix, value);
  }
}

interface RawXsdField {
  name: string;
  type?: string;
  ref?: string;
  minOccurs?: string;
  maxOccurs?: string;
  inlineChildren?: RawXsdField[];
}

interface RawXsdElement {
  name: string;
  type?: string;
  ref?: string;
  children?: RawXsdField[];
  namespace?: string;
}

interface RawXsdComplexType {
  name: string;
  fields: RawXsdField[];
  namespace?: string;
}

function collectRawXsdFields(container: Record<string, unknown>): RawXsdField[] {
  const output: RawXsdField[] = [];
  for (const entry of wsdlChildEntries(container)) {
    if (entry.localName === "sequence" || entry.localName === "all" || entry.localName === "choice") {
      output.push(...collectRawXsdFields(entry.node));
      continue;
    }
    if (entry.localName !== "element") continue;
    const node = entry.node;
    const ref = localQName(wsdlAttr(node, "ref"));
    const name = wsdlAttr(node, "name") ?? ref;
    if (!name) continue;
    const type = localQName(wsdlAttr(node, "type"));
    const minOccurs = wsdlAttr(node, "minOccurs");
    const maxOccurs = wsdlAttr(node, "maxOccurs");
    let inlineChildren: RawXsdField[] | undefined;
    const inlineComplex = wsdlChildren(node, "complexType")[0];
    if (inlineComplex) inlineChildren = collectRawXsdFields(inlineComplex);
    output.push({
      name,
      ...(type ? { type } : {}),
      ...(ref && !type ? { ref } : {}),
      ...(minOccurs ? { minOccurs } : {}),
      ...(maxOccurs ? { maxOccurs } : {}),
      ...(inlineChildren && inlineChildren.length > 0 ? { inlineChildren } : {}),
    });
  }
  return output;
}

function parseInlineSchemas(typesNode: Record<string, unknown> | undefined, namespaces: Map<string, string>): {
  elements: Map<string, RawXsdElement>;
  complexTypes: Map<string, RawXsdComplexType>;
} {
  const elements = new Map<string, RawXsdElement>();
  const complexTypes = new Map<string, RawXsdComplexType>();
  if (!typesNode) return { elements, complexTypes };
  for (const schemaNode of wsdlChildren(typesNode, "schema")) {
    collectWsdlNamespaces(schemaNode, namespaces);
    const schemaNamespaces = new Map(namespaces);
    const targetNamespace = wsdlAttr(schemaNode, "targetNamespace");
    for (const elementNode of wsdlChildren(schemaNode, "element")) {
      const name = wsdlAttr(elementNode, "name");
      if (!name) continue;
      const type = localQName(wsdlAttr(elementNode, "type"));
      const ref = localQName(wsdlAttr(elementNode, "ref"));
      const inlineComplex = wsdlChildren(elementNode, "complexType")[0];
      const children = inlineComplex ? collectRawXsdFields(inlineComplex) : undefined;
      elements.set(name, {
        name,
        ...(type ? { type } : {}),
        ...(ref ? { ref } : {}),
        ...(children && children.length > 0 ? { children } : {}),
        ...(targetNamespace ? { namespace: targetNamespace } : {}),
      });
    }
    for (const complexNode of wsdlChildren(schemaNode, "complexType")) {
      const name = wsdlAttr(complexNode, "name");
      if (!name) continue;
      const fields = collectRawXsdFields(complexNode);
      complexTypes.set(name, {
        name,
        fields,
        ...(targetNamespace ? { namespace: targetNamespace } : {}),
      });
    }
  }
  return { elements, complexTypes };
}

interface RawWsdlMessagePart {
  name: string;
  element?: string;
  type?: string;
}

interface RawWsdlMessage {
  name: string;
  parts: RawWsdlMessagePart[];
}

interface RawPortOperation {
  name: string;
  inputMessage?: string;
  outputMessage?: string;
}

interface RawBindingOperation {
  name: string;
  soapAction?: string;
  style?: "document" | "rpc";
  inputParts?: string[];
  inputNamespace?: string;
  outputParts?: string[];
  outputNamespace?: string;
}

interface RawBinding {
  name: string;
  portTypeName?: string;
  soapVersion: SoapVersion;
  defaultStyle?: "document" | "rpc";
  operations: RawBindingOperation[];
}

interface RawService {
  name: string;
  ports: Array<{ name: string; binding: string; endpointUrl?: string; soapVersion?: SoapVersion }>;
}

function soapVersionFromNamespace(namespace: string | undefined): SoapVersion | undefined {
  if (!namespace) return undefined;
  if (namespace.includes("2003/05/soap-envelope") || namespace.includes("soap/1.2") || namespace.includes("wsdl/soap12/")) {
    return "1.2";
  }
  if (
    namespace.includes("soap-envelope") ||
    namespace.includes("soap/1.1") ||
    namespace.includes("schemas.xmlsoap.org/wsdl/soap")
  ) {
    return "1.1";
  }
  return undefined;
}

function parseWsdlUncached(xml: string): WsdlDefinition {
  if (typeof xml !== "string" || !xml.trim()) throw new Error("WSDL XML is empty.");
  const validation = XMLValidator.validate(xml);
  if (validation !== true) throw new Error(`WSDL XML is invalid: ${validation.err.msg} (line ${validation.err.line})`);
  let parsed: unknown;
  try {
    parsed = WSDL_PARSER.parse(xml) as unknown;
  } catch (error) {
    throw new Error(`WSDL XML could not be parsed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed)) throw new Error("WSDL XML is invalid.");
  const rootEntry = Object.entries(parsed).find(([key]) => !key.startsWith("@_") && localTagName(key) === "definitions");
  const root = rootEntry && isRecord(rootEntry[1]) ? rootEntry[1] : undefined;
  if (!root) throw new Error("WSDL XML does not contain a definitions element.");
  const namespaces = new Map<string, string>();
  collectWsdlNamespaces(root, namespaces);
  const targetNamespace = wsdlAttr(root, "targetNamespace");
  const warnings: string[] = [];
  const typesNode = wsdlChildren(root, "types")[0];
  const schemas = parseInlineSchemas(typesNode, namespaces);

  const findElement = (name: string): RawXsdElement | undefined => schemas.elements.get(localQName(name) ?? name);
  const findComplexType = (name: string): RawXsdComplexType | undefined =>
    schemas.complexTypes.get(localQName(name) ?? name);

  const resolveComplexTypeFields = (typeName: string, seen = new Set<string>()): WsdlField[] => {
    const local = localQName(typeName) ?? typeName;
    if (seen.has(local)) return [];
    const complex = findComplexType(local);
    if (!complex) return [];
    const nextSeen = new Set(seen);
    nextSeen.add(local);
    return resolveRawFields(complex.fields, nextSeen);
  };
  const resolveElementFields = (elementName: string, seen = new Set<string>()): WsdlField[] => {
    const local = localQName(elementName) ?? elementName;
    const element = findElement(local);
    if (!element || seen.has(local)) return [];
    const nextSeen = new Set(seen);
    nextSeen.add(local);
    if (element.ref) return resolveElementFields(element.ref, nextSeen);
    if (element.children && element.children.length > 0) return resolveRawFields(element.children, nextSeen);
    if (element.type) return resolveComplexTypeFields(element.type, nextSeen);
    return [];
  };
  const resolveRawFields = (rawFields: RawXsdField[], seen: Set<string>): WsdlField[] => {
    const output: WsdlField[] = [];
    for (const raw of rawFields) {
      const repeatable =
        raw.maxOccurs === "unbounded" || (raw.maxOccurs !== undefined && Number(raw.maxOccurs) > 1);
      let children: WsdlField[] | undefined;
      if (raw.inlineChildren && raw.inlineChildren.length > 0) {
        children = resolveRawFields(raw.inlineChildren, seen);
      } else if (raw.type) {
        children = resolveComplexTypeFields(raw.type, seen);
      } else if (raw.ref) {
        children = resolveElementFields(raw.ref, seen);
      }
      if (children && children.length === 0) children = undefined;
      output.push({
        name: raw.name,
        ...(raw.type ? { type: raw.type } : {}),
        ...(raw.minOccurs ? { minOccurs: raw.minOccurs } : {}),
        ...(raw.maxOccurs ? { maxOccurs: raw.maxOccurs } : {}),
        ...(repeatable ? { repeatable: true } : {}),
        ...(children ? { children } : {}),
      });
    }
    return output;
  };

  const messages = new Map<string, RawWsdlMessage>();
  for (const messageNode of wsdlChildren(root, "message")) {
    const name = wsdlAttr(messageNode, "name");
    if (!name) continue;
    const parts: RawWsdlMessagePart[] = [];
    for (const partNode of wsdlChildren(messageNode, "part")) {
      const partName = wsdlAttr(partNode, "name");
      if (!partName) continue;
      const element = localQName(wsdlAttr(partNode, "element"));
      const type = localQName(wsdlAttr(partNode, "type"));
      parts.push({
        name: partName,
        ...(element ? { element } : {}),
        ...(type ? { type } : {}),
      });
    }
    messages.set(name, { name, parts });
  }

  const portTypes = new Map<string, Map<string, RawPortOperation>>();
  for (const portTypeNode of wsdlChildren(root, "portType")) {
    const name = wsdlAttr(portTypeNode, "name");
    if (!name) continue;
    const operations = new Map<string, RawPortOperation>();
    for (const operationNode of wsdlChildren(portTypeNode, "operation")) {
      const opName = wsdlAttr(operationNode, "name");
      if (!opName) continue;
      const inputNode = wsdlChildren(operationNode, "input")[0];
      const outputNode = wsdlChildren(operationNode, "output")[0];
      operations.set(opName, {
        name: opName,
        ...(inputNode && wsdlAttr(inputNode, "message")
          ? { inputMessage: localQName(wsdlAttr(inputNode, "message")) }
          : {}),
        ...(outputNode && wsdlAttr(outputNode, "message")
          ? { outputMessage: localQName(wsdlAttr(outputNode, "message")) }
          : {}),
      });
    }
    portTypes.set(name, operations);
  }

  const bindings: RawBinding[] = [];
  for (const bindingNode of wsdlChildren(root, "binding")) {
    const name = wsdlAttr(bindingNode, "name");
    if (!name) continue;
    const portTypeName = localQName(wsdlAttr(bindingNode, "type"));
    let soapVersion: SoapVersion = "1.1";
    let defaultStyle: "document" | "rpc" | undefined;
    for (const entry of wsdlChildEntries(bindingNode)) {
      if (entry.localName !== "binding") continue;
      const prefix = entry.tag.includes(":") ? entry.tag.slice(0, entry.tag.indexOf(":")) : "";
      const namespace = namespaces.get(prefix);
      const detected = soapVersionFromNamespace(namespace);
      if (detected) soapVersion = detected;
      const style = wsdlAttr(entry.node, "style");
      if (style === "document" || style === "rpc") defaultStyle = style;
    }
    const operations: RawBindingOperation[] = [];
    for (const opNode of wsdlChildren(bindingNode, "operation")) {
      const opName = wsdlAttr(opNode, "name");
      if (!opName) continue;
      const soapOpNode = wsdlChildren(opNode, "operation")[0];
      const soapAction = soapOpNode ? wsdlAttr(soapOpNode, "soapAction") : undefined;
      const styleAttr = soapOpNode ? wsdlAttr(soapOpNode, "style") : undefined;
      const style = styleAttr === "document" || styleAttr === "rpc" ? styleAttr : undefined;
      const inputNode = wsdlChildren(opNode, "input")[0];
      const inputBody = inputNode ? wsdlChildren(inputNode, "body")[0] : undefined;
      const outputNode = wsdlChildren(opNode, "output")[0];
      const outputBody = outputNode ? wsdlChildren(outputNode, "body")[0] : undefined;
      const splitParts = (value: string | undefined): string[] | undefined =>
        value
          ?.split(/\s+/)
          .map((part) => part.trim())
          .filter(Boolean);
      operations.push({
        name: opName,
        ...(soapAction ? { soapAction } : {}),
        ...(style ? { style } : {}),
        ...(inputBody && wsdlAttr(inputBody, "parts") ? { inputParts: splitParts(wsdlAttr(inputBody, "parts")) } : {}),
        ...(inputBody && wsdlAttr(inputBody, "namespace") ? { inputNamespace: wsdlAttr(inputBody, "namespace") } : {}),
        ...(outputBody && wsdlAttr(outputBody, "parts") ? { outputParts: splitParts(wsdlAttr(outputBody, "parts")) } : {}),
        ...(outputBody && wsdlAttr(outputBody, "namespace") ? { outputNamespace: wsdlAttr(outputBody, "namespace") } : {}),
      });
    }
    bindings.push({
      name,
      ...(portTypeName ? { portTypeName } : {}),
      soapVersion,
      ...(defaultStyle ? { defaultStyle } : {}),
      operations,
    });
  }

  const services: RawService[] = [];
  for (const serviceNode of wsdlChildren(root, "service")) {
    const name = wsdlAttr(serviceNode, "name");
    if (!name) continue;
    const ports: RawService["ports"] = [];
    for (const portNode of wsdlChildren(serviceNode, "port")) {
      const portName = wsdlAttr(portNode, "name");
      const binding = localQName(wsdlAttr(portNode, "binding"));
      if (!portName || !binding) continue;
      const addressNode = wsdlChildren(portNode, "address")[0];
      const endpointUrl = addressNode ? wsdlAttr(addressNode, "location") : undefined;
      let soapVersion: SoapVersion | undefined;
      if (addressNode) {
        const prefix = Object.entries(portNode)
          .filter(([key, value]) => value === addressNode && !key.startsWith("@_"))
          .map(([key]) => (key.includes(":") ? key.slice(0, key.indexOf(":")) : ""))[0];
        soapVersion = soapVersionFromNamespace(prefix !== undefined ? namespaces.get(prefix) : undefined);
      }
      ports.push({
        name: portName,
        binding,
        ...(endpointUrl ? { endpointUrl } : {}),
        ...(soapVersion ? { soapVersion } : {}),
      });
    }
    services.push({ name, ports });
  }

  const buildMessageBinding = (
    messageName: string | undefined,
    partsFilter: string[] | undefined,
    bodyNamespace: string | undefined,
    style: "document" | "rpc",
    operationName: string,
  ): WsdlMessageBinding => {
    const message = messageName ? messages.get(messageName) : undefined;
    const rawParts = message?.parts ?? [];
    const selectedParts =
      partsFilter && partsFilter.length > 0
        ? rawParts.filter((part) => partsFilter.includes(part.name))
        : rawParts;
    const parts: WsdlMessagePart[] = selectedParts.map((part) => {
      const fields = part.element
        ? resolveElementFields(part.element)
        : part.type
          ? resolveComplexTypeFields(part.type)
          : [];
      return {
        name: part.name,
        ...(part.element ? { element: part.element } : {}),
        ...(part.type ? { type: part.type } : {}),
        ...(fields.length > 0 ? { fields } : {}),
      };
    });
    if (style === "rpc") {
      const fields: WsdlField[] = parts.map((part) => ({
        name: part.name,
        ...(part.type ? { type: part.type } : {}),
        ...(part.fields && part.fields.length > 0 ? { children: part.fields } : {}),
      }));
      return {
        ...(message ? { messageName: message.name } : {}),
        element: operationName,
        ...(bodyNamespace ?? targetNamespace ? { namespace: bodyNamespace ?? targetNamespace } : {}),
        fields,
        parts,
      };
    }
    const elementPart = parts.find((part) => part.element);
    const wrapperName = elementPart?.element ?? parts[0]?.element ?? operationName;
    const elementNamespace = wrapperName ? findElement(wrapperName)?.namespace : undefined;
    let fields = elementPart?.fields ?? [];
    if (fields.length === 0 && parts.length > 0) {
      if (parts.length === 1 && parts[0]!.fields) fields = parts[0]!.fields ?? [];
      else {
        fields = parts.map((part) => ({
          name: part.name,
          ...(part.type ? { type: part.type } : {}),
          ...(part.fields && part.fields.length > 0 ? { children: part.fields } : {}),
        }));
      }
    }
    return {
      ...(message ? { messageName: message.name } : {}),
      element: wrapperName,
      ...(bodyNamespace ?? elementNamespace ?? targetNamespace
        ? { namespace: bodyNamespace ?? elementNamespace ?? targetNamespace }
        : {}),
      fields,
      parts,
    };
  };

  const operations: WsdlOperation[] = [];
  for (const binding of bindings) {
    const portTypeOps = binding.portTypeName ? portTypes.get(binding.portTypeName) : undefined;
    if (!portTypeOps) {
      warnings.push(`WSDL binding "${binding.name}" references unknown portType "${binding.portTypeName ?? ""}".`);
    }
    for (const bindingOp of binding.operations) {
      const portOp = portTypeOps?.get(bindingOp.name);
      if (!portOp) {
        warnings.push(`WSDL operation "${bindingOp.name}" has no matching portType operation.`);
        continue;
      }
      const style = bindingOp.style ?? binding.defaultStyle ?? "document";
      const input = buildMessageBinding(
        portOp.inputMessage,
        bindingOp.inputParts,
        bindingOp.inputNamespace,
        style,
        bindingOp.name,
      );
      const output = portOp.outputMessage
        ? buildMessageBinding(
            portOp.outputMessage,
            bindingOp.outputParts,
            bindingOp.outputNamespace,
            style,
            `${bindingOp.name}Response`,
          )
        : undefined;
      const servicePort = services
        .flatMap((service) => service.ports.map((port) => ({ service, port })))
        .find(({ port }) => port.binding === binding.name);
      operations.push({
        name: bindingOp.name,
        bindingName: binding.name,
        ...(binding.portTypeName ? { portTypeName: binding.portTypeName } : {}),
        ...(servicePort
          ? {
              serviceName: servicePort.service.name,
              portName: servicePort.port.name,
              ...(servicePort.port.endpointUrl ? { endpointUrl: servicePort.port.endpointUrl } : {}),
            }
          : {}),
        ...(bindingOp.soapAction ? { soapAction: bindingOp.soapAction } : {}),
        soapVersion: servicePort?.port.soapVersion ?? binding.soapVersion,
        style,
        input,
        ...(output ? { output } : {}),
      });
    }
  }
  if (operations.length === 0) throw new Error("WSDL does not define any SOAP operations.");
  return {
    ...(targetNamespace ? { targetNamespace } : {}),
    services,
    operations,
    warnings,
  };
}

/** Parse a WSDL 1.1 document into services, operations, SOAP actions and input/output field trees. */
export function parseWsdl(xml: string): WsdlDefinition {
  if (typeof xml !== "string") throw new Error("WSDL XML must be a string.");
  const cached = wsdlCache.get(xml);
  if (cached) return cached;
  const parsed = parseWsdlUncached(xml);
  if (wsdlCache.size > 20) wsdlCache.clear();
  wsdlCache.set(xml, parsed);
  return parsed;
}

/** Find a parsed WSDL operation by name. */
export function findWsdlOperation(wsdl: WsdlDefinition | string, operationName: string): WsdlOperation {
  const definition = typeof wsdl === "string" ? parseWsdl(wsdl) : wsdl;
  const operation = definition.operations.find((candidate) => candidate.name === operationName);
  if (!operation) throw new Error(`WSDL operation "${operationName}" was not found.`);
  return operation;
}

function placeholderForField(placeholder: SoapEnvelopePlaceholder, path: string[]): string {
  const joined = path.join(".");
  if (placeholder === "empty") return "";
  if (placeholder === "inputs") return `{{inputs.${joined}}}`;
  if (placeholder === "payload") return `{{payload.values.${joined}}}`;
  return placeholder(path) ?? "";
}

function renderWsdlFields(fields: WsdlField[], parentPath: string[], indent: string, placeholder: SoapEnvelopePlaceholder): string[] {
  const lines: string[] = [];
  for (const field of fields) {
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(field.name)) continue;
    const path = [...parentPath, field.name];
    if (field.children && field.children.length > 0) {
      lines.push(`${indent}<${field.name}>`);
      lines.push(...renderWsdlFields(field.children, path, `${indent}  `, placeholder));
      lines.push(`${indent}</${field.name}>`);
    } else {
      lines.push(`${indent}<${field.name}>${placeholderForField(placeholder, path)}</${field.name}>`);
    }
  }
  return lines;
}

/** Generate a SOAP envelope template for a WSDL operation with placeholder leaves. */
export function generateSoapEnvelopeFromWsdl(
  wsdl: WsdlDefinition | string,
  operationName: string,
  options: { placeholder?: SoapEnvelopePlaceholder; soapVersion?: SoapVersion } = {},
): { envelope: string; operation: WsdlOperation; soapAction?: string; soapVersion: SoapVersion; endpointUrl?: string } {
  const operation = findWsdlOperation(wsdl, operationName);
  const soapVersion = options.soapVersion ?? operation.soapVersion;
  const placeholder = options.placeholder ?? "empty";
  const soapNamespace = soapVersion === "1.2"
    ? "http://www.w3.org/2003/05/soap-envelope"
    : "http://schemas.xmlsoap.org/soap/envelope/";
  const wrapper = operation.input.element ?? operationName;
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(wrapper)) {
    throw new Error(`WSDL operation "${operationName}" has an invalid input element name.`);
  }
  const namespaceAttr = operation.input.namespace ? ` xmlns="${escapeXml(operation.input.namespace)}"` : "";
  const fieldLines = renderWsdlFields(operation.input.fields, [], "      ", placeholder);
  const bodyContent =
    fieldLines.length > 0
      ? `    <${wrapper}${namespaceAttr}>\n${fieldLines.join("\n")}\n    </${wrapper}>\n  `
      : `    <${wrapper}${namespaceAttr} />\n  `;
  const envelope = `<soap:Envelope xmlns:soap="${soapNamespace}">\n  <soap:Body>\n${bodyContent}</soap:Body>\n</soap:Envelope>`;
  return {
    envelope,
    operation,
    ...(operation.soapAction ? { soapAction: operation.soapAction } : {}),
    soapVersion,
    ...(operation.endpointUrl ? { endpointUrl: operation.endpointUrl } : {}),
  };
}

/** Resolve envelope/action/version/endpoint from inline envelope or WSDL operation (if configured). */
export function resolveSoapRequestConfig(
  config: SoapConfig,
  options: { placeholder?: SoapEnvelopePlaceholder; requireEnvelope?: boolean } = {},
): { config: SoapConfig; operation?: WsdlOperation } {
  if (config.envelope && config.envelope.trim() !== "") {
    return { config: { ...config, envelope: config.envelope } };
  }
  if (config.wsdl && config.operation) {
    const defined = parseWsdl(config.wsdl);
    const generated = generateSoapEnvelopeFromWsdl(defined, config.operation, {
      placeholder: options.placeholder ?? "empty",
      ...(config.soapVersion ? { soapVersion: config.soapVersion } : {}),
    });
    return {
      config: {
        ...config,
        envelope: generated.envelope,
        action: config.action ?? generated.soapAction,
        soapVersion: config.soapVersion ?? generated.soapVersion,
      },
      operation: generated.operation,
    };
  }
  if (options.requireEnvelope) {
    throw new Error("SOAP request requires an envelope XML template or wsdl plus operation.");
  }
  return { config };
}

/** Normalize an MTOM Content-ID (strip angle brackets and add @crownforms when no domain). */
export function normalizeSoapContentId(value: string | undefined, fallbackIndex = 0): string {
  const raw = typeof value === "string" ? value.trim().replace(/^<|>$/g, "") : "";
  const base = raw || `attachment${fallbackIndex + 1}@crownforms`;
  return base.includes("@") ? base : `${base}@crownforms`;
}

/** Validate and normalise a `soap.mtom` config object. */
export function validateSoapMtomConfig(raw: unknown): SoapMtomConfig | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "boolean") return raw ? { enabled: true } : { enabled: false };
  if (!isRecord(raw)) throw new Error("SOAP mtom must be a boolean or JSON object.");
  let enabled: boolean | undefined;
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== "boolean") throw new Error("SOAP mtom.enabled must be a boolean.");
    enabled = raw.enabled;
  }
  let attachments: SoapMtomAttachmentConfig[] | undefined;
  if (raw.attachments !== undefined) {
    if (!Array.isArray(raw.attachments)) throw new Error("SOAP mtom.attachments must be an array.");
    attachments = raw.attachments.map((entry, index) => {
      if (!isRecord(entry)) throw new Error(`SOAP mtom attachment ${index + 1} must be a JSON object.`);
      const contentType = typeof entry.contentType === "string" ? entry.contentType.trim() : "";
      if (!contentType || /[\r\n]/.test(contentType)) {
        throw new Error(`SOAP mtom attachment ${index + 1} requires a single-line contentType.`);
      }
      const content = typeof entry.content === "string" ? entry.content : "";
      if (!content.trim()) throw new Error(`SOAP mtom attachment ${index + 1} requires base64 content.`);
      let contentId: string | undefined;
      if (entry.contentId !== undefined) {
        if (typeof entry.contentId !== "string") {
          throw new Error(`SOAP mtom attachment ${index + 1} contentId must be a string.`);
        }
        contentId = normalizeSoapContentId(entry.contentId, index);
        if (!/^[A-Za-z0-9._@+-]+$/.test(contentId)) {
          throw new Error(`SOAP mtom attachment ${index + 1} contentId is invalid.`);
        }
      }
      let filename: string | undefined;
      if (entry.filename !== undefined) {
        if (typeof entry.filename !== "string" || /[\r\n]/.test(entry.filename)) {
          throw new Error(`SOAP mtom attachment ${index + 1} filename must be a single-line string.`);
        }
        filename = entry.filename.trim() || undefined;
      }
      return {
        ...(contentId ? { contentId } : {}),
        contentType,
        content,
        ...(filename ? { filename } : {}),
      };
    });
  }
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(attachments ? { attachments } : {}),
  };
}

/** Resolve MTOM attachment templates to base64 attachment descriptors. */
export function resolveSoapAttachments(
  mtom: SoapMtomConfig | undefined,
  scope: Record<string, unknown>,
): ResolvedSoapAttachment[] {
  if (!mtom || mtom.enabled === false) return [];
  const attachments = mtom.attachments ?? [];
  if (attachments.length === 0) return [];
  return attachments.map((attachment, index) => {
    const contentId = normalizeSoapContentId(attachment.contentId, index);
    let content = renderSoapTemplate(attachment.content, scope, false).trim();
    const dataUrl = /^data:[^;,]*;base64,([\s\S]+)$/i.exec(content);
    if (dataUrl) content = dataUrl[1]!.trim();
    const compact = content.replace(/\s+/g, "");
    if (!compact || compact.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
      throw new Error(`SOAP MTOM attachment "${contentId}" content must be base64 or a data:*;base64,... value.`);
    }
    const renderedType = renderSoapTemplate(attachment.contentType, scope, false).trim();
    const renderedFilename = attachment.filename ? renderSoapTemplate(attachment.filename, scope, false).trim() : "";
    return {
      contentId,
      contentType: renderedType || "application/octet-stream",
      base64: compact,
      ...(renderedFilename ? { filename: renderedFilename } : {}),
    };
  });
}

function wrapBase64Lines(value: string, width = 76): string {
  const lines: string[] = [];
  for (let index = 0; index < value.length; index += width) {
    lines.push(value.slice(index, index + width));
  }
  return lines.join("\r\n");
}

/** Build an MTOM/XOP multipart/related SOAP request. */
export function buildMtomSoapRequest(
  envelope: string,
  attachments: ResolvedSoapAttachment[],
  options: { soapVersion?: SoapVersion; boundary?: string; rootContentId?: string; action?: string } = {},
): { contentType: string; body: string; boundary: string; rootContentId: string } {
  if (typeof envelope !== "string" || !envelope.trim()) throw new Error("MTOM request requires a SOAP envelope.");
  if (!Array.isArray(attachments) || attachments.length === 0) {
    throw new Error("MTOM request requires at least one attachment.");
  }
  const soapVersion = options.soapVersion ?? "1.1";
  const rootType = soapVersion === "1.2" ? "application/soap+xml" : "text/xml";
  const boundary =
    options.boundary?.trim() ||
    `crownforms_mtom_${globalThis.crypto?.randomUUID?.().replace(/-/g, "") ?? Date.now().toString(36)}`;
  if (!/^[A-Za-z0-9'()+_,\-./:=? ]{1,70}$/.test(boundary) || boundary.startsWith("--")) {
    throw new Error("MTOM boundary contains invalid characters or is too long.");
  }
  const rootContentId = normalizeSoapContentId(options.rootContentId ?? "root@crownforms", 0);
  const startInfo =
    soapVersion === "1.2" && options.action
      ? `${rootType}; action="${options.action.replace(/["\\\r\n]/g, "")}"`
      : rootType;
  const lines: string[] = [
    `--${boundary}`,
    `Content-Type: application/xop+xml; charset=utf-8; type="${rootType}"`,
    "Content-Transfer-Encoding: 8bit",
    `Content-ID: <${rootContentId}>`,
    "",
    envelope,
  ];
  for (const attachment of attachments) {
    lines.push(`--${boundary}`);
    lines.push(`Content-Type: ${attachment.contentType}`);
    lines.push("Content-Transfer-Encoding: base64");
    lines.push(`Content-ID: <${normalizeSoapContentId(attachment.contentId)}>`);
    if (attachment.filename) {
      lines.push(`Content-Disposition: attachment; filename="${attachment.filename.replace(/["\\\r\n]/g, "_")}"`);
    }
    lines.push("");
    lines.push(wrapBase64Lines(attachment.base64));
  }
  lines.push(`--${boundary}--`);
  lines.push("");
  const escapedStartInfo = startInfo.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return {
    contentType: `multipart/related; type="application/xop+xml"; boundary="${boundary}"; start="<${rootContentId}>"; start-info="${escapedStartInfo}"`,
    body: lines.join("\r\n"),
    boundary,
    rootContentId,
  };
}

function parseMimeHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name) headers[name] = value;
  }
  return headers;
}

function findHeaderSeparator(buffer: Buffer, start: number, end: number): { headerEnd: number; bodyStart: number } | undefined {
  for (let index = start; index < end - 1; index += 1) {
    if (
      index + 3 < end &&
      buffer[index] === 13 &&
      buffer[index + 1] === 10 &&
      buffer[index + 2] === 13 &&
      buffer[index + 3] === 10
    ) {
      return { headerEnd: index, bodyStart: index + 4 };
    }
    if (buffer[index] === 10 && buffer[index + 1] === 10) {
      return { headerEnd: index, bodyStart: index + 2 };
    }
  }
  return undefined;
}

function mtomPartFromBuffer(headersText: string, body: Buffer): ParsedMtomPart {
  const headers = parseMimeHeaders(headersText);
  const contentType = headers["content-type"];
  const encoding = headers["content-transfer-encoding"]?.toLowerCase();
  let content: Buffer = body;
  if (encoding?.includes("base64")) {
    const compact = body.toString("ascii").replace(/\s+/g, "");
    content = Buffer.from(compact, "base64");
  }
  const disposition = headers["content-disposition"];
  const filenameMatch = disposition ? /filename="?([^";]+)"?/i.exec(disposition) : null;
  const rawId = headers["content-id"];
  const contentId = rawId ? rawId.trim().replace(/^<|>$/g, "") : undefined;
  return {
    ...(contentId ? { contentId } : {}),
    ...(contentType ? { contentType } : {}),
    ...(encoding ? { contentTransferEncoding: encoding } : {}),
    headers,
    content: new Uint8Array(content),
    text: new TextDecoder().decode(content),
    ...(filenameMatch?.[1] ? { filename: filenameMatch[1].trim() } : {}),
  };
}

/** Parse an MTOM/XOP multipart/related SOAP response into its root envelope and attachment parts. */
export function parseMtomResponse(contentType: string, body: Uint8Array | string): ParsedMtomResponse {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
  if (!boundary) throw new Error("MTOM response is missing a multipart/related boundary.");
  const buffer = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body);
  const delimiter = Buffer.from(`--${boundary}`, "utf8");
  const parts: ParsedMtomPart[] = [];
  let position = buffer.indexOf(delimiter);
  while (position >= 0) {
    let start = position + delimiter.length;
    if (buffer[start] === 45 && buffer[start + 1] === 45) break;
    if (buffer[start] === 13 && buffer[start + 1] === 10) start += 2;
    else if (buffer[start] === 10) start += 1;
    const next = buffer.indexOf(delimiter, start);
    if (next < 0) break;
    let partEnd = next;
    if (partEnd >= start + 2 && buffer[partEnd - 2] === 13 && buffer[partEnd - 1] === 10) partEnd -= 2;
    else if (partEnd >= start + 1 && buffer[partEnd - 1] === 10) partEnd -= 1;
    const separator = findHeaderSeparator(buffer, start, partEnd);
    if (separator) {
      const headersText = buffer.subarray(start, separator.headerEnd).toString("utf8");
      const partBody = buffer.subarray(separator.bodyStart, partEnd);
      parts.push(mtomPartFromBuffer(headersText, partBody));
    }
    position = next;
  }
  if (parts.length === 0) throw new Error("MTOM response did not contain any parts.");
  const startMatch = /start="?<?([^">;]+)>?"?/i.exec(contentType);
  const startId = startMatch?.[1]?.trim();
  const rootPart = (startId ? parts.find((part) => part.contentId === startId) : undefined) ?? parts[0]!;
  const attachments = parts.filter((part) => part !== rootPart);
  return {
    envelopeXml: rootPart.text,
    rootPart,
    attachments,
  };
}
