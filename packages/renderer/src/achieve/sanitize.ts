import sanitizeHtml from "sanitize-html";

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    ...sanitizeHtml.defaults.allowedTags,
    "img",
    "figure",
    "figcaption",
    "details",
    "summary",
    "span",
    "div",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
    "caption",
    "colgroup",
    "col",
    "h1",
    "h2",
  ],
  allowedAttributes: {
    a: ["href", "title", "target", "rel"],
    img: ["src", "alt", "title", "width", "height"],
    th: ["scope", "colspan", "rowspan"],
    td: ["colspan", "rowspan"],
    col: ["span"],
    colgroup: ["span"],
  },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowProtocolRelative: false,
  transformTags: {
    a: (tagName, attribs) => {
      const next = { ...attribs };
      if (next.target && next.target !== "_self") next.rel = "noopener noreferrer";
      return { tagName, attribs: next };
    },
  },
};

export function sanitizeFormHtml(html: unknown): string {
  if (typeof html !== "string" || html.trim() === "") return "";
  return sanitizeHtml(html, SANITIZE_OPTIONS);
}

/** True when static content contains HTML markup rather than plain text. */
export function hasHtmlMarkup(value: unknown): boolean {
  return typeof value === "string" && /<\/?[a-z][^>]*>/i.test(value);
}
