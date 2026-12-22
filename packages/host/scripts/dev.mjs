import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build, context } from "esbuild";

const directory = path.dirname(fileURLToPath(import.meta.url));
const HOST_DIR = path.resolve(directory, "..");
const ROOT = path.resolve(HOST_DIR, "../..");
const DIST_DIR = path.join(HOST_DIR, "dist");
const CLIENT_DIR = path.join(DIST_DIR, "client");
const TOKEN_FILE = path.join(CLIENT_DIR, ".dev-reload");
const CLI_ARGS = process.argv.slice(2);

fs.mkdirSync(CLIENT_DIR, { recursive: true });

// Copy the embed web component and GOV.UK static assets (same layout as build-client.mjs).
const require = createRequire(import.meta.url);
const govukRoot = path.dirname(require.resolve("govuk-frontend/package.json"));
const govukAssets = path.join(govukRoot, "dist", "govuk", "assets");
for (const directoryName of ["fonts", "images"]) {
  const source = path.join(govukAssets, directoryName);
  if (fs.existsSync(source)) {
    fs.cpSync(source, path.join(CLIENT_DIR, directoryName), { recursive: true });
  }
}
fs.copyFileSync(
  path.join(HOST_DIR, "src/embed/crownforms-form.js"),
  path.join(CLIENT_DIR, "crownforms-form.js"),
);
for (const asset of ["crownforms-logo.png", "crownforms-mark.png"]) {
  fs.copyFileSync(
    path.join(HOST_DIR, "src/client/assets", asset),
    path.join(CLIENT_DIR, asset),
  );
}

let reloadCounter = 0;
function bumpReload(reason) {
  reloadCounter += 1;
  fs.writeFileSync(TOKEN_FILE, `${Date.now()}-${reloadCounter}`);
  console.log(`[dev] reload token bumped (${reason})`);
}

// Watch the standalone embed script as well.
try {
  fs.watch(path.join(HOST_DIR, "src/embed/crownforms-form.js"), () => {
    try {
      fs.copyFileSync(
        path.join(HOST_DIR, "src/embed/crownforms-form.js"),
        path.join(CLIENT_DIR, "crownforms-form.js"),
      );
      bumpReload("embed script");
    } catch (error) {
      console.error("[dev] could not copy embed script", error);
    }
  });
} catch {
  // Watching is best effort.
}

let child = null;
let restarting = false;
let pendingRestart = false;

async function stopChild() {
  if (!child) return;
  const current = child;
  child = null;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    current.once("exit", finish);
    try {
      current.kill();
    } catch {
      finish();
    }
    setTimeout(() => {
      if (!settled) {
        try {
          current.kill("SIGKILL");
        } catch {
          // Ignore.
        }
        finish();
      }
    }, 2000).unref();
  });
}

function spawnServer() {
  const cli = path.join(DIST_DIR, "cli.js");
  if (!fs.existsSync(cli)) {
    console.error("[dev] dist/cli.js is not built yet");
    return;
  }
  child = spawn(process.execPath, [cli, ...CLI_ARGS], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, CROWN_FORMS_DEV_RELOAD: "1" },
  });
  child.on("exit", (code, signal) => {
    if (child && !restarting) {
      console.log(`[dev] host exited (${signal ?? code})`);
    }
  });
}

async function restartServer() {
  if (restarting) {
    pendingRestart = true;
    return;
  }
  restarting = true;
  do {
    pendingRestart = false;
    await stopChild();
    spawnServer();
  } while (pendingRestart);
  restarting = false;
}

let clientContext;
let serverContext;
let shuttingDown = false;

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await clientContext?.dispose();
  } catch {
    // Ignore.
  }
  try {
    await serverContext?.dispose();
  } catch {
    // Ignore.
  }
  await stopChild();
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

const govukRelativeAssets = {
  name: "govuk-relative-assets",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^\/assets\// }, (args) => ({
      path: `./${args.path.slice("/assets/".length)}`,
      external: true,
    }));
  },
};

const clientPlugin = {
  name: "dev-client-reload",
  setup(pluginBuild) {
    pluginBuild.onEnd((result) => {
      if (result.errors.length > 0) {
        console.error("[dev] client build failed");
        return;
      }
      const now = new Date().toLocaleTimeString();
      console.log(`[dev] client built at ${now}`);
      bumpReload("client");
    });
  },
};

const serverPlugin = {
  name: "dev-server-restart",
  setup(pluginBuild) {
    pluginBuild.onEnd((result) => {
      if (result.errors.length > 0) {
        console.error("[dev] server build failed");
        return;
      }
      console.log(`[dev] server built at ${new Date().toLocaleTimeString()}`);
      void restartServer();
    });
  },
};

try {
  clientContext = await context({
    entryPoints: [path.join(HOST_DIR, "src/client/main.tsx")],
    outfile: path.join(CLIENT_DIR, "host-client.js"),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    jsx: "automatic",
    minify: false,
    sourcemap: true,
    legalComments: "none",
    define: { "process.env.NODE_ENV": '"development"' },
    alias: {
      "@crownforms/designer": path.join(ROOT, "packages/designer/src/index.ts"),
    },
    plugins: [govukRelativeAssets, clientPlugin],
    logLevel: "info",
  });

  serverContext = await context({
    entryPoints: [path.join(HOST_DIR, "src/index.ts"), path.join(HOST_DIR, "src/cli.ts")],
    outdir: DIST_DIR,
    bundle: true,
    format: "esm",
    platform: "node",
    target: ["node24"],
    sourcemap: true,
    packages: "external",
    plugins: [serverPlugin],
    logLevel: "info",
  });

  await Promise.all([clientContext.watch(), serverContext.watch()]);
  console.log("[dev] watching host client, host server and designer sources…");
} catch (error) {
  console.error("[dev] failed to start watcher", error);
  await shutdown(1);
}
