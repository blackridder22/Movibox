import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const directory = path.dirname(fileURLToPath(import.meta.url));
const output = path.resolve(directory, "../release-output/movibox-landing/MoviBox.html");
const mimeTypes = { ".webp": "image/webp", ".png": "image/png", ".woff2": "font/woff2" };
const embedded = new Map();

async function embedAsset(asset) {
  if (!embedded.has(asset)) {
    const buffer = await readFile(path.join(directory, asset));
    embedded.set(
      asset,
      `data:${mimeTypes[path.extname(asset)]};base64,${buffer.toString("base64")}`,
    );
  }
  return embedded.get(asset);
}

function read(name) {
  return readFile(path.join(directory, name), "utf8");
}

// A function as the replacement, so "$" in the inserted text is never read as a pattern.
function swap(text, pattern, replacement) {
  if (!pattern.test(text)) throw new Error(`Nothing in the page matches ${pattern}`);
  return text.replace(pattern, () => replacement);
}

let html = await read("index.html");
let css = await read("styles.css");
const icons = await read("assets/icons.svg");
const licenses = await Promise.all(
  ["geist-OFL.txt", "geist-mono-OFL.txt", "lucide-LICENSE.txt", "gsap-LICENSE.txt"].map((name) =>
    read(`assets/${name}`),
  ),
);
html = swap(
  html,
  /<\/head>/,
  `<!-- Bundled font, icon and animation library licenses:\n${licenses.join("\n\n")} -->\n</head>`,
);

for (const asset of new Set(
  Array.from(css.matchAll(/url\("(assets\/[^"]+)"\)/g), (match) => match[1]),
)) {
  css = css.replaceAll(`url("${asset}")`, `url("${await embedAsset(asset)}")`);
}
html = swap(html, /<link\s+rel="stylesheet"\s+href="styles.css"\s*\/>/, `<style>${css}</style>`);
// Nothing is left to fetch early once every file is inside the page.
html = html.replace(/\s*<link\s+rel="preload"[^>]*>/g, "");

// The three scripts run in the same order, after the page, as they do when loaded with "defer".
const scripts = [];
for (const name of ["assets/gsap.min.js", "assets/ScrollTrigger.min.js", "script.js"]) {
  const tag = new RegExp(`\\s*<script\\s+src="${name.replaceAll(".", "\\.")}"[^>]*></script>`);
  html = swap(html, tag, "");
  scripts.push(`<script>${(await read(name)).replaceAll("</script", "<\\/script")}</script>`);
}

html = swap(
  html,
  /<body>/,
  `<body>\n${icons.replace("<svg ", '<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden" ')}`,
);
html = html.replaceAll("assets/icons.svg#", "#");

const assets = [...new Set(html.match(/(?<=["\s])assets\/[a-z0-9.-]+\.(?:webp|png|woff2)/g) ?? [])];
for (const asset of assets) {
  const dataUrl = await embedAsset(asset);
  html = html.replaceAll(`"${asset}`, `"${dataUrl}`).replaceAll(` ${asset}`, ` ${dataUrl}`);
}
html = swap(html, /<\/body>/, `${scripts.join("\n")}\n</body>`);
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, html);
console.log(`Standalone HTML exported: ${output}`);
