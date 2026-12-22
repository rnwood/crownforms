import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const directory = path.dirname(fileURLToPath(import.meta.url));
const outdir = path.resolve(directory, "../dist/client");
fs.mkdirSync(outdir, { recursive: true });

const require = createRequire(import.meta.url);
const govukRoot = path.dirname(require.resolve("govuk-frontend/package.json"));
const govukAssets = path.join(govukRoot, "dist", "govuk", "assets");

await build({
  entryPoints: [path.resolve(directory, "../src/client/main.tsx")],
  outfile: path.resolve(outdir, "host-client.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  jsx: "automatic",
  minify: true,
  sourcemap: true,
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      // GOV.UK Frontend CSS references /assets/fonts and /assets/images.
      // Keep them relative to the served /assets directory instead of trying
      // to resolve absolute filesystem paths at build time.
      name: "govuk-relative-assets",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^\/assets\// }, (args) => ({
          path: `./${args.path.slice("/assets/".length)}`,
          external: true,
        }));
      },
    },
  ],
  logLevel: "info",
});

for (const directoryName of ["fonts", "images"]) {
  const source = path.join(govukAssets, directoryName);
  if (fs.existsSync(source)) {
    fs.cpSync(source, path.join(outdir, directoryName), { recursive: true });
  }
}
