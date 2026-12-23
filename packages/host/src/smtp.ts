import net from "node:net";
import tls from "node:tls";
import crypto from "node:crypto";

export interface SmtpMessage {
  host: string;
  port: number;
  secure?: boolean;
  starttls?: boolean;
  username?: string;
  password?: string;
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  subject: string;
  text?: string;
  html?: string;
  timeoutMs?: number;
}

interface SmtpResponse {
  code: number;
  lines: string[];
}

function assertHeaderValue(name: string, value: string): void {
  if (/[\r\n]/.test(value)) throw new Error(`SMTP header "${name}" must not contain new lines.`);
}

function encodeHeader(value: string): string {
  assertHeaderValue("header", value);
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function validateAddress(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || /[\r\n<>]/.test(trimmed)) throw new Error(`Invalid email address "${value}".`);
  if (!/^[^@\s]+@[^@\s]+$/.test(trimmed)) throw new Error(`Invalid email address "${value}".`);
  return trimmed;
}

class SmtpSession {
  private socket: net.Socket | tls.TLSSocket;
  private buffer = "";
  private responses: SmtpResponse[] = [];
  private waiters: Array<{ resolve: (response: SmtpResponse) => void; reject: (error: Error) => void }> = [];
  private failure: Error | null = null;
  private onData: (chunk: Buffer) => void;
  private onError: (error: Error) => void;
  private onClose: () => void;

  constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    this.onData = (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      this.flush();
    };
    this.onError = (error: Error) => this.fail(error);
    this.onClose = () => this.fail(new Error("SMTP connection closed unexpectedly."));
    this.attach(socket);
  }

  private attach(socket: net.Socket | tls.TLSSocket): void {
    this.socket = socket;
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
  }

  private detach(): void {
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
    this.socket.off("close", this.onClose);
  }

  private flush(): void {
    while (this.waiters.length > 0) {
      const parsed = this.parseResponse();
      if (!parsed) break;
      const waiter = this.waiters.shift()!;
      waiter.resolve(parsed.response);
      this.buffer = parsed.rest;
    }
    if (this.waiters.length > 0 && this.buffer) {
      // Keep partial response in buffer until the terminating line arrives.
      return;
    }
  }

  private parseResponse(): { response: SmtpResponse; rest: string } | null {
    let offset = 0;
    const lines: string[] = [];
    let code: number | null = null;
    while (offset < this.buffer.length) {
      const newline = this.buffer.indexOf("\n", offset);
      if (newline < 0) return null;
      const line = this.buffer.slice(offset, newline).replace(/\r$/, "");
      offset = newline + 1;
      const match = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!match) {
        if (line.trim() === "") continue;
        return null;
      }
      const lineCode = Number(match[1]);
      if (code === null) code = lineCode;
      if (lineCode !== code) return null;
      lines.push(match[3] ?? "");
      if (match[2] === " ") {
        return { response: { code, lines }, rest: this.buffer.slice(offset) };
      }
    }
    return null;
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    while (this.waiters.length > 0) this.waiters.shift()!.reject(error);
  }

  nextResponse(): Promise<SmtpResponse> {
    if (this.responses.length > 0) return Promise.resolve(this.responses.shift()!);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.flush();
    });
  }

  async command(command: string): Promise<SmtpResponse> {
    await new Promise<void>((resolve, reject) => {
      this.socket.write(`${command}\r\n`, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    return this.nextResponse();
  }

  async upgrade(host: string): Promise<void> {
    const oldSocket = this.socket;
    this.detach();
    const upgraded = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const tlsSocket = tls.connect({ socket: oldSocket, servername: host }, () => resolve(tlsSocket));
      tlsSocket.once("error", reject);
    });
    this.buffer = "";
    this.failure = null;
    this.attach(upgraded);
  }

  close(): void {
    this.detach();
    this.socket.destroy();
  }
}

function expectCode(response: SmtpResponse, expected: number | number[], command: string): void {
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(response.code)) {
    throw new Error(`SMTP ${command} failed (${response.code}): ${response.lines.join(" ")}`);
  }
}

function buildMimeMessage(message: SmtpMessage): string {
  const to = message.to.map(validateAddress);
  const cc = (message.cc ?? []).map(validateAddress);
  const envelopeFrom = validateAddress(message.from);
  const headers: string[] = [
    `From: ${encodeHeader(envelopeFrom)}`,
    `To: ${to.map(encodeHeader).join(", ")}`,
  ];
  if (cc.length > 0) headers.push(`Cc: ${cc.map(encodeHeader).join(", ")}`);
  if (message.replyTo) headers.push(`Reply-To: ${encodeHeader(validateAddress(message.replyTo))}`);
  headers.push(`Subject: ${encodeHeader(message.subject)}`);
  headers.push(`Date: ${new Date().toUTCString().replace("GMT", "+0000")}`);
  headers.push(`Message-ID: <${crypto.randomUUID()}@crownforms.local>`);
  headers.push("MIME-Version: 1.0");

  if (message.html && message.text) {
    const boundary = `crownforms-${crypto.randomUUID()}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    return [
      ...headers,
      "",
      `--${boundary}`,
      'Content-Type: text/plain; charset="utf-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      message.text,
      "",
      `--${boundary}`,
      'Content-Type: text/html; charset="utf-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      message.html,
      "",
      `--${boundary}--`,
      "",
    ].join("\r\n");
  }
  if (message.html) {
    headers.push('Content-Type: text/html; charset="utf-8"');
    headers.push("Content-Transfer-Encoding: 8bit");
    return [...headers, "", message.html].join("\r\n");
  }
  headers.push('Content-Type: text/plain; charset="utf-8"');
  headers.push("Content-Transfer-Encoding: 8bit");
  return [...headers, "", message.text ?? ""].join("\r\n");
}

export async function sendSmtpMessage(message: SmtpMessage): Promise<void> {
  const host = message.host.trim();
  if (!host) throw new Error("SMTP host is required.");
  const port = message.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SMTP port is invalid.");
  const timeoutMs = Math.max(500, message.timeoutMs ?? 10_000);
  const socket = message.secure
    ? tls.connect({ host, port, servername: host })
    : net.connect({ host, port });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("SMTP connection timed out.")), timeoutMs);
    socket.once(message.secure ? "secureConnect" : "connect", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  const session = new SmtpSession(socket);
  const globalTimer = setTimeout(() => session.close(), timeoutMs);
  try {
    const greeting = await session.nextResponse();
    expectCode(greeting, 220, "greeting");
    let ehlo = await session.command("EHLO crownforms.local");
    expectCode(ehlo, 250, "EHLO");
    if (message.starttls && !message.secure && ehlo.lines.some((line) => /^STARTTLS\b/i.test(line))) {
      const starttls = await session.command("STARTTLS");
      expectCode(starttls, 220, "STARTTLS");
      await session.upgrade(host);
      ehlo = await session.command("EHLO crownforms.local");
      expectCode(ehlo, 250, "EHLO");
    }
    if (message.username) {
      const token = Buffer.from(`\u0000${message.username}\u0000${message.password ?? ""}`, "utf8").toString("base64");
      const auth = await session.command(`AUTH PLAIN ${token}`);
      expectCode(auth, [235, 503], "AUTH PLAIN");
    }
    const from = validateAddress(message.from);
    const recipients = [
      ...message.to.map(validateAddress),
      ...(message.cc ?? []).map(validateAddress),
      ...(message.bcc ?? []).map(validateAddress),
    ];
    if (recipients.length === 0) throw new Error("At least one email recipient is required.");
    expectCode(await session.command(`MAIL FROM:<${from}>`), 250, "MAIL FROM");
    for (const recipient of recipients) {
      expectCode(await session.command(`RCPT TO:<${recipient}>`), [250, 251], "RCPT TO");
    }
    expectCode(await session.command("DATA"), 354, "DATA");
    const mime = buildMimeMessage(message)
      .replace(/\r?\n/g, "\r\n")
      .replace(/^\./gm, "..");
    await new Promise<void>((resolve, reject) => {
      session.command(`${mime}\r\n.`).then((response) => {
        try {
          expectCode(response, 250, "message data");
          resolve();
        } catch (error) {
          reject(error);
        }
      }, reject);
    });
    try {
      await session.command("QUIT");
    } catch {
      // The server may close the connection immediately after accepting the message.
    }
  } finally {
    clearTimeout(globalTimer);
    session.close();
  }
}
