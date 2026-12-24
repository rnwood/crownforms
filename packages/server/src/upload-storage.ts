import crypto from "node:crypto";

/**
 * Minimal object-storage contract used for uploads/quarantine when the host
 * is configured with S3-compatible storage instead of the local filesystem.
 */
export interface UploadObjectSummary {
  key: string;
  size?: number;
  lastModified?: string;
}

export interface UploadObjectStore {
  put(key: string, data: Uint8Array, contentType?: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<UploadObjectSummary[]>;
}

/** In-memory object store for tests and embedded use. */
export class MemoryObjectStore implements UploadObjectStore {
  private readonly objects = new Map<string, { data: Uint8Array; contentType?: string; lastModified: string }>();

  async put(key: string, data: Uint8Array, contentType?: string): Promise<void> {
    this.objects.set(key, { data: new Uint8Array(data), ...(contentType ? { contentType } : {}), lastModified: new Date().toISOString() });
  }

  async get(key: string): Promise<Uint8Array | null> {
    const entry = this.objects.get(key);
    return entry ? new Uint8Array(entry.data) : null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async list(prefix: string): Promise<UploadObjectSummary[]> {
    return [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, entry]) => ({ key, size: entry.data.byteLength, lastModified: entry.lastModified }));
  }
}

export interface S3ObjectStoreOptions {
  bucket: string;
  region?: string;
  /** Endpoint such as https://s3.eu-west-2.amazonaws.com or http://127.0.0.1:9000 (MinIO). */
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  /** Key prefix inside the bucket (default "crownforms/"). */
  prefix?: string;
  /**
   * Path-style URLs (`endpoint/bucket/key`, default true for compatibility
   * with MinIO/LocalStack). Set false for virtual-hosted-style endpoints.
   */
  forcePathStyle?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeKeyPath(key: string): string {
  return key.split("/").map((segment) => encodeRfc3986(segment)).join("/");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function xmlTag(block: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(block);
  return match ? decodeXml(match[1]!) : undefined;
}

/**
 * S3-compatible object storage using AWS Signature Version 4 (works with AWS
 * S3, MinIO, Cloudflare R2 and other S3-compatible services). Pure HTTP via
 * injectable fetch so it can be tested without credentials or a live bucket.
 */
export class S3ObjectStore implements UploadObjectStore {
  private readonly options: S3ObjectStoreOptions;
  private readonly region: string;
  private readonly prefix: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(options: S3ObjectStoreOptions) {
    if (!options.bucket || !/^[A-Za-z0-9._-]{1,255}$/.test(options.bucket)) {
      throw new Error("S3 object store requires a valid bucket name.");
    }
    if (!options.accessKeyId || !options.secretAccessKey) {
      throw new Error("S3 object store requires accessKeyId and secretAccessKey.");
    }
    this.options = options;
    this.region = options.region ?? "us-east-1";
    this.prefix = (options.prefix ?? "crownforms/").replace(/^\/+/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  private endpoint(): { base: URL; pathStyle: boolean } {
    const pathStyle = this.options.forcePathStyle !== false;
    const rawEndpoint = this.options.endpoint ?? (pathStyle ? "https://s3.amazonaws.com" : undefined);
    if (rawEndpoint) {
      const url = new URL(rawEndpoint);
      return { base: url, pathStyle };
    }
    return { base: new URL(`https://${this.options.bucket}.s3.${this.region}.amazonaws.com`), pathStyle: false };
  }

  private fullKey(key: string): string {
    return `${this.prefix}${key.replace(/^\/+/, "")}`;
  }

  private buildUrl(key: string | null, query: Record<string, string> = {}): { url: URL; canonicalUri: string; canonicalQuery: string; host: string } {
    const { base, pathStyle } = this.endpoint();
    const encodedBucket = encodeRfc3986(this.options.bucket);
    const keyPath = key === null ? "" : encodeKeyPath(this.fullKey(key));
    const basePath = base.pathname.replace(/\/+$/, "");
    const canonicalUri = pathStyle
      ? `${basePath}/${encodedBucket}${key === null ? "" : `/${keyPath}`}`
      : `${basePath}/${key === null ? "" : keyPath}`;
    const url = new URL(base.toString());
    url.pathname = canonicalUri || "/";
    url.search = "";
    const sortedQuery = Object.keys(query).sort();
    const canonicalQuery = sortedQuery.map((name) => `${encodeRfc3986(name)}=${encodeRfc3986(query[name] ?? "")}`).join("&");
    url.search = canonicalQuery;
    return { url, canonicalUri: canonicalUri || "/", canonicalQuery, host: url.host };
  }

  private sign(method: string, url: URL, canonicalUri: string, canonicalQuery: string, payload: Uint8Array, extraHeaders: Record<string, string>): Record<string, string> {
    const now = this.now();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256Hex(payload);
    const headers: Record<string, string> = {
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...Object.fromEntries(Object.entries(extraHeaders).map(([key, value]) => [key.toLowerCase(), value])),
    };
    if (this.options.sessionToken) headers["x-amz-security-token"] = this.options.sessionToken;
    const sortedHeaderNames = Object.keys(headers).sort();
    const canonicalHeaders = sortedHeaderNames.map((name) => `${name}:${headers[name]!.trim().replace(/\s+/g, " ")}\n`).join("");
    const signedHeaders = sortedHeaderNames.join(";");
    const canonicalRequest = `${method}\n${canonicalUri}\n${canonicalQuery}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256Hex(canonicalRequest)}`;
    const kDate = hmac(`AWS4${this.options.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, this.region);
    const kService = hmac(kRegion, "s3");
    const kSigning = hmac(kService, "aws4_request");
    const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
    return {
      ...headers,
      authorization: `AWS4-HMAC-SHA256 Credential=${this.options.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  private async errorMessage(response: Response, action: string): Promise<string> {
    let text = "";
    try {
      text = await response.text();
    } catch {
      text = "";
    }
    const code = xmlTag(text, "Code") ?? (text ? text.slice(0, 180) : "");
    return `S3 ${action} failed (${response.status})${code ? `: ${code}` : ""}`;
  }

  async put(key: string, data: Uint8Array, contentType = "application/octet-stream"): Promise<void> {
    const { url, canonicalUri, canonicalQuery } = this.buildUrl(key);
    const headers = this.sign("PUT", url, canonicalUri, canonicalQuery, data, { "content-type": contentType });
    const response = await this.fetchImpl(url.toString(), {
      method: "PUT",
      headers,
      body: data as unknown as BodyInit,
    });
    if (!response.ok) throw new Error(await this.errorMessage(response, "PUT"));
  }

  async get(key: string): Promise<Uint8Array | null> {
    const { url, canonicalUri, canonicalQuery } = this.buildUrl(key);
    const headers = this.sign("GET", url, canonicalUri, canonicalQuery, new Uint8Array(), {});
    const response = await this.fetchImpl(url.toString(), { method: "GET", headers });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(await this.errorMessage(response, "GET"));
    return new Uint8Array(await response.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const { url, canonicalUri, canonicalQuery } = this.buildUrl(key);
    const headers = this.sign("DELETE", url, canonicalUri, canonicalQuery, new Uint8Array(), {});
    const response = await this.fetchImpl(url.toString(), { method: "DELETE", headers });
    if (response.ok || response.status === 404) return;
    throw new Error(await this.errorMessage(response, "DELETE"));
  }

  async list(prefix: string): Promise<UploadObjectSummary[]> {
    const results: UploadObjectSummary[] = [];
    let continuationToken: string | undefined;
    for (let page = 0; page < 100; page += 1) {
      const query: Record<string, string> = {
        "list-type": "2",
        prefix: this.fullKey(prefix),
      };
      if (continuationToken) query["continuation-token"] = continuationToken;
      const { url, canonicalUri, canonicalQuery } = this.buildUrl(null, query);
      const headers = this.sign("GET", url, canonicalUri, canonicalQuery, new Uint8Array(), {});
      const response = await this.fetchImpl(url.toString(), { method: "GET", headers });
      if (!response.ok) throw new Error(await this.errorMessage(response, "LIST"));
      const xml = await response.text();
      const contents = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? [];
      const stripPrefix = this.prefix;
      for (const block of contents) {
        const fullKey = xmlTag(block, "Key");
        if (!fullKey) continue;
        const size = Number(xmlTag(block, "Size"));
        results.push({
          key: stripPrefix && fullKey.startsWith(stripPrefix) ? fullKey.slice(stripPrefix.length) : fullKey,
          ...(Number.isFinite(size) ? { size } : {}),
          ...(xmlTag(block, "LastModified") ? { lastModified: xmlTag(block, "LastModified")! } : {}),
        });
      }
      if (xmlTag(xml, "IsTruncated") !== "true") break;
      continuationToken = xmlTag(xml, "NextContinuationToken");
      if (!continuationToken) break;
    }
    return results;
  }
}

export function createS3ObjectStore(options: S3ObjectStoreOptions): S3ObjectStore {
  return new S3ObjectStore(options);
}
