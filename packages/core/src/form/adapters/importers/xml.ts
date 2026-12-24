/**
 * Small tolerant XML reader shared by XML-based importers (LimeSurvey LSS,
 * ODK XForm helpers). It intentionally only supports the subset needed for
 * import: elements, attributes, text, CDATA, comments and processing
 * instructions. It never evaluates scripts or external entities.
 */
export interface XmlNode {
  name: string;
  local: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
}

export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(dec, 10));
      } catch {
        return "";
      }
    });
}

export function localXmlName(name: string): string {
  const index = name.lastIndexOf(":");
  return (index >= 0 ? name.slice(index + 1) : name).toLowerCase();
}

function parseXmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    attrs[match[1]!] = decodeXmlEntities(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

export function parseXmlDocument(xml: string): XmlNode {
  const root: XmlNode = { name: "#document", local: "#document", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  const source = xml.replace(/^\uFEFF/, "");
  let index = 0;
  const pushText = (value: string): void => {
    const decoded = decodeXmlEntities(value);
    if (decoded.trim() === "") return;
    stack[stack.length - 1]!.children.push(decoded);
  };
  while (index < source.length) {
    const lt = source.indexOf("<", index);
    if (lt < 0) {
      pushText(source.slice(index));
      break;
    }
    if (lt > index) pushText(source.slice(index, lt));
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      const raw = source.slice(lt + 9, end < 0 ? source.length : end);
      stack[stack.length - 1]!.children.push(raw);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<?", lt) || source.startsWith("<!", lt)) {
      // Skip DOCTYPE/processing instructions; external entity expansion is not
      // attempted, which also avoids XXE-style attacks on untrusted uploads.
      const end = source.indexOf(">", lt + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    let gt = lt + 1;
    let quote: string | null = null;
    while (gt < source.length) {
      const char = source[gt]!;
      if (quote) {
        if (char === quote) quote = null;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        break;
      }
      gt += 1;
    }
    if (gt >= source.length) break;
    const tag = source.slice(lt + 1, gt).trim();
    index = gt + 1;
    if (!tag) continue;
    if (tag.startsWith("/")) {
      const closing = localXmlName(tag.slice(1).trim().split(/\s+/)[0] ?? "");
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth]!.local === closing) {
          stack.length = depth;
          break;
        }
      }
      continue;
    }
    const selfClosing = tag.endsWith("/");
    const content = selfClosing ? tag.slice(0, -1).trim() : tag;
    const nameMatch = /^([^\s/>]+)([\s\S]*)$/.exec(content);
    if (!nameMatch) continue;
    const name = nameMatch[1]!;
    const node: XmlNode = {
      name,
      local: localXmlName(name),
      attrs: parseXmlAttributes(nameMatch[2] ?? ""),
      children: [],
    };
    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

export function xmlChildElements(node: XmlNode | undefined, local?: string): XmlNode[] {
  if (!node) return [];
  const wanted = local?.toLowerCase();
  return node.children.filter(
    (child): child is XmlNode => typeof child !== "string" && (!wanted || child.local === wanted),
  );
}

export function xmlChildren(node: XmlNode | undefined, local: string): XmlNode[] {
  return xmlChildElements(node, local);
}

export function xmlFindFirst(node: XmlNode | undefined, local: string): XmlNode | undefined {
  if (!node) return undefined;
  const wanted = local.toLowerCase();
  for (const child of xmlChildElements(node)) {
    if (child.local === wanted) return child;
    const nested = xmlFindFirst(child, wanted);
    if (nested) return nested;
  }
  return undefined;
}

export function xmlFindAll(node: XmlNode | undefined, local: string): XmlNode[] {
  if (!node) return [];
  const wanted = local.toLowerCase();
  const found: XmlNode[] = [];
  const visit = (current: XmlNode): void => {
    for (const child of xmlChildElements(current)) {
      if (child.local === wanted) found.push(child);
      visit(child);
    }
  };
  visit(node);
  return found;
}

export function xmlAttr(node: XmlNode | undefined, ...names: string[]): string {
  if (!node) return "";
  for (const name of names) {
    if (node.attrs[name] !== undefined) return node.attrs[name]!;
    const found = Object.entries(node.attrs).find(([key]) => key.toLowerCase() === name.toLowerCase());
    if (found) return found[1];
    const localFound = Object.entries(node.attrs).find(([key]) => localXmlName(key) === localXmlName(name));
    if (localFound) return localFound[1];
  }
  return "";
}

/** Concatenate all text/CDATA descendants (whitespace collapsed). */
export function xmlText(node: XmlNode | undefined): string {
  if (!node) return "";
  const parts: string[] = [];
  const visit = (current: XmlNode | string): void => {
    if (typeof current === "string") {
      parts.push(current);
      return;
    }
    for (const child of current.children) visit(child);
  };
  for (const child of node.children) visit(child);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** Raw text/CDATA content without collapsing internal whitespace. */
export function xmlRawText(node: XmlNode | undefined): string {
  if (!node) return "";
  const parts: string[] = [];
  const visit = (current: XmlNode | string): void => {
    if (typeof current === "string") {
      parts.push(current);
      return;
    }
    for (const child of current.children) visit(child);
  };
  for (const child of node.children) visit(child);
  return parts.join("").trim();
}
