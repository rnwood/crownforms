import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS_DIR = path.join(ROOT, "docs", "screenshots");
const MANIFEST_PATH = path.join(SHOTS_DIR, "manifest.json");

function fail(message) {
  console.error(`[docs:gallery] ${message}`);
  process.exitCode = 1;
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
if (!manifest || !Array.isArray(manifest.groups)) {
  fail("manifest.json must contain a groups array.");
  process.exit(1);
}

const seen = new Map();
const missing = [];
for (const group of manifest.groups) {
  for (const shot of group.screenshots ?? []) {
    if (!shot.file || !shot.title || !shot.focus) {
      fail(`Screenshot entry in group "${group.id}" is missing file/title/focus.`);
      continue;
    }
    if (seen.has(shot.file)) fail(`Duplicate screenshot entry: ${shot.file}`);
    seen.set(shot.file, group.id);
    if (!fs.existsSync(path.join(SHOTS_DIR, shot.file))) missing.push(shot.file);
    for (const [index, rect] of (shot.highlights ?? []).entries()) {
      for (const key of ["x", "y", "w", "h"]) {
        if (typeof rect[key] !== "number" || rect[key] < 0 || rect[key] > 100) {
          fail(`Highlight ${index + 1} for ${shot.file} has an invalid ${key} (use 0-100 percentages).`);
        }
      }
      if (rect.x + rect.w > 100 || rect.y + rect.h > 100) {
        fail(`Highlight ${index + 1} for ${shot.file} extends outside the image.`);
      }
    }
  }
}
if (missing.length > 0) fail(`Missing screenshot files: ${missing.join(", ")}`);

const existing = fs
  .readdirSync(SHOTS_DIR)
  .filter((name) => /\.(png|jpe?g|webp)$/i.test(name))
  .sort();
const unlisted = existing.filter((name) => !seen.has(name));
if (unlisted.length > 0) {
  manifest.groups.push({
    id: "other",
    title: "Other captures",
    description: "Files found in docs/screenshots that are not yet annotated in manifest.json. Add an entry with title, focus and optional highlights.",
    screenshots: unlisted.map((file) => ({
      file,
      title: file.replace(/\.(png|jpe?g|webp)$/i, "").replace(/[-_]+/g, " "),
      focus: "Not yet annotated - add a title, focus description and optional highlight rectangles in manifest.json.",
      covers: [],
    })),
  });
  console.warn(`[docs:gallery] ${unlisted.length} unlisted screenshot(s) added to the Other captures group: ${unlisted.join(", ")}`);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const totalScreenshots = manifest.groups.reduce((sum, group) => sum + (group.screenshots?.length ?? 0), 0);
const totalHighlights = manifest.groups.reduce(
  (sum, group) => sum + (group.screenshots ?? []).reduce((inner, shot) => inner + (shot.highlights?.length ?? 0), 0),
  0,
);

function renderCard(shot, groupId) {
  const highlights = shot.highlights ?? [];
  const overlays = highlights
    .map(
      (rect, index) =>
        `<span class="hotspot" style="left:${rect.x}%;top:${rect.y}%;width:${rect.w}%;height:${rect.h}%" title="${escapeHtml(rect.label ?? `Area ${index + 1}`)}"><b>${index + 1}</b></span>`,
    )
    .join("");
  const legend =
    highlights.length > 0
      ? `<ol class="legend">${highlights.map((rect) => `<li>${escapeHtml(rect.label ?? "Area of interest")}</li>`).join("")}</ol>`
      : "";
  const covers = (shot.covers ?? []).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("");
  const search = [shot.title, shot.focus, shot.file, ...(shot.covers ?? [])].join(" ").toLowerCase();
  return `<article class="card" data-group="${escapeHtml(groupId)}" data-search="${escapeHtml(search)}">
  <div class="shot">
    <img src="${escapeHtml(shot.file)}" alt="${escapeHtml(shot.title)}" loading="lazy">
    ${overlays}
  </div>
  <div class="card-body">
    <h3>${escapeHtml(shot.title)}</h3>
    <p class="focus"><strong>Area of interest:</strong> ${escapeHtml(shot.focus)}</p>
    ${legend}
    ${covers ? `<div class="tags">${covers}</div>` : ""}
    <p class="file">${escapeHtml(shot.file)}</p>
  </div>
</article>`;
}

const nav = manifest.groups
  .map(
    (group) =>
      `<a href="#${escapeHtml(group.id)}">${escapeHtml(group.title)} <span>${group.screenshots?.length ?? 0}</span></a>`,
  )
  .join("");
const sections = manifest.groups
  .map(
    (group) => `<section id="${escapeHtml(group.id)}" class="group" data-group="${escapeHtml(group.id)}">
  <div class="group-head">
    <h2>${escapeHtml(group.title)}</h2>
    <p>${escapeHtml(group.description ?? "")}</p>
  </div>
  <div class="grid">
    ${(group.screenshots ?? []).map((shot) => renderCard(shot, group.id)).join("\n    ")}
  </div>
</section>`,
  )
  .join("\n");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CrownForms screenshot gallery</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f3f2f1; color: #0b0c0c; }
  header { background: #0b0c0c; color: #fff; padding: 24px clamp(16px, 4vw, 48px); }
  header h1 { margin: 0 0 6px; font-size: clamp(22px, 3vw, 32px); }
  header p { margin: 0; max-width: 960px; color: #d0d0d0; line-height: 1.5; }
  .meta { margin-top: 12px; display: flex; flex-wrap: wrap; gap: 8px; font-size: 13px; }
  .meta span { background: #1d70b8; color: #fff; padding: 3px 9px; border-radius: 999px; }
  .toolbar { position: sticky; top: 0; z-index: 20; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 12px clamp(16px, 4vw, 48px); background: #fff; border-bottom: 1px solid #b1b4b6; }
  .toolbar input { flex: 1 1 260px; max-width: 520px; padding: 8px 10px; border: 2px solid #0b0c0c; border-radius: 4px; font: inherit; }
  nav { display: flex; flex-wrap: wrap; gap: 6px; }
  nav a { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border: 1px solid #b1b4b6; border-radius: 999px; color: #1d70b8; text-decoration: none; font-size: 13px; background: #fff; }
  nav a span { background: #eef2f6; color: #0b0c0c; border-radius: 999px; padding: 0 6px; }
  nav a:hover { background: #e8f1f8; }
  main { padding: 20px clamp(16px, 4vw, 48px) 64px; display: grid; gap: 36px; }
  .group-head h2 { margin: 0 0 4px; font-size: 24px; }
  .group-head p { margin: 0 0 14px; color: #505a5f; max-width: 980px; line-height: 1.5; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 520px), 1fr)); gap: 20px; align-items: start; }
  .card { background: #fff; border: 1px solid #b1b4b6; border-radius: 8px; overflow: hidden; box-shadow: 0 1px 2px rgba(0,0,0,.06); }
  .shot { position: relative; background: #e5e7eb; border-bottom: 1px solid #d0d0d0; }
  .shot img { display: block; width: 100%; height: auto; }
  .hotspot { position: absolute; display: block; border: 3px solid #ffdd00; border-radius: 4px; box-shadow: 0 0 0 2px rgba(11,12,12,.75), inset 0 0 0 1px rgba(11,12,12,.35); background: rgba(255,221,0,.08); }
  .hotspot b { position: absolute; top: -12px; left: -12px; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: #0b0c0c; color: #ffdd00; font-size: 13px; border: 2px solid #ffdd00; }
  .card-body { padding: 14px 16px 16px; }
  .card h3 { margin: 0 0 6px; font-size: 17px; }
  .focus { margin: 0 0 8px; color: #0b0c0c; line-height: 1.45; font-size: 14px; }
  .legend { margin: 6px 0 10px; padding-left: 22px; color: #505a5f; font-size: 13px; line-height: 1.45; display: grid; gap: 3px; }
  .tags { display: flex; flex-wrap: wrap; gap: 5px; margin: 8px 0; }
  .tag { font-size: 11px; background: #eef2f6; color: #1d3c57; border: 1px solid #cfd8e1; border-radius: 999px; padding: 2px 7px; }
  .file { margin: 8px 0 0; color: #6b7280; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; }
  .empty { display: none; padding: 32px; background: #fff; border: 1px solid #b1b4b6; border-radius: 8px; }
  body.no-results .empty { display: block; }
  footer { padding: 18px clamp(16px, 4vw, 48px); border-top: 1px solid #b1b4b6; color: #505a5f; font-size: 13px; }
  code { background: #eef2f6; padding: 1px 4px; border-radius: 3px; }
</style>
</head>
<body>
<header>
  <h1>CrownForms screenshot gallery</h1>
  <p>User-facing captures for the form editor, default host admin, public journeys, presentation/theming and security features. Yellow numbered frames highlight the areas of interest in each capture. Generated from <code>manifest.json</code>; edit the manifest and run <code>pnpm docs:gallery</code>.</p>
  <div class="meta"><span>${totalScreenshots} captures</span><span>${manifest.groups.length} feature groups</span><span>${totalHighlights} highlighted hotspots</span><span>updated ${escapeHtml(manifest.updated ?? "")}</span></div>
</header>
<div class="toolbar">
  <input id="filter" type="search" placeholder="Filter captures by feature, title, tag or filename..." aria-label="Filter screenshots">
  <nav aria-label="Feature groups">${nav}</nav>
</div>
<main>
  ${sections}
  <p class="empty" id="empty">No screenshots match this filter. Clear the search to show all captures.</p>
</main>
<footer>
  <p>Maintainer notes: add or edit entries in <code>docs/screenshots/manifest.json</code>, then run <code>pnpm docs:gallery</code>. Capture scripts: <code>pnpm screenshots</code>, <code>pnpm screenshots:expression</code>, <code>pnpm screenshots:guide</code>. User documentation lives in <a href="../user-guide/README.md">docs/user-guide/</a>.</p>
</footer>
<script>
  const input = document.getElementById("filter");
  const cards = [...document.querySelectorAll(".card")];
  const groups = [...document.querySelectorAll(".group")];
  function applyFilter() {
    const query = input.value.trim().toLowerCase();
    let visible = 0;
    for (const card of cards) {
      const match = !query || card.dataset.search.includes(query);
      card.style.display = match ? "" : "none";
      if (match) visible += 1;
    }
    for (const group of groups) {
      const hasVisible = [...group.querySelectorAll(".card")].some((card) => card.style.display !== "none");
      group.style.display = hasVisible ? "" : "none";
    }
    document.body.classList.toggle("no-results", visible === 0);
  }
  input.addEventListener("input", applyFilter);
  applyFilter();
</script>
</body>
</html>
`;

fs.writeFileSync(path.join(SHOTS_DIR, "index.html"), html, "utf8");

const markdown = [
  "# Screenshot gallery",
  "",
  "Generated from [`manifest.json`](manifest.json) by `pnpm docs:gallery`. Open [`index.html`](index.html) for the interactive gallery with numbered highlight overlays and filtering.",
  "",
  `**${totalScreenshots} captures · ${manifest.groups.length} feature groups · ${totalHighlights} highlighted hotspots · updated ${manifest.updated}**`,
  "",
  "## How to refresh",
  "",
  manifest.howToRefresh,
  "",
  ...manifest.groups.flatMap((group) => [
    `## ${group.title}`,
    "",
    group.description ?? "",
    "",
    "| Screenshot | Area of interest | Covers |",
    "| --- | --- | --- |",
    ...(group.screenshots ?? []).map((shot) => {
      const highlights = (shot.highlights ?? [])
        .map((rect, index) => `${index + 1}. ${rect.label ?? "Area of interest"}`)
        .join("; ");
      const focus = highlights ? `${shot.focus} Highlights: ${highlights}` : shot.focus;
      const covers = (shot.covers ?? []).join(", ");
      return `| [${shot.title}](${shot.file}) | ${focus.replaceAll("|", "\\|")} | ${covers.replaceAll("|", "\\|")} |`;
    }),
    "",
  ]),
].join("\n");
fs.writeFileSync(path.join(SHOTS_DIR, "gallery.md"), markdown, "utf8");

console.log(
  `[docs:gallery] wrote docs/screenshots/index.html and gallery.md (${totalScreenshots} captures, ${totalHighlights} highlighted hotspots, ${unlisted.length} unlisted)`,
);
