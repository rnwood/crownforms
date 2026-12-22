import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { resolvePublicForm } from "@crownforms/core/source";

function resolvePublicFormMiddleware(): Plugin {
  const handler = async (req: { url?: string }, res: import("node:http").ServerResponse, next: () => void) => {
    if (!req.url || !req.url.startsWith("/api/resolve-public")) {
      next();
      return;
    }
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    try {
      const target = new URL(req.url, "http://localhost").searchParams.get("url");
      if (!target) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Enter a public AchieveForms page URL." }));
        return;
      }
      const resolved = await resolvePublicForm(target);
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          root: resolved.root,
          subforms: resolved.subforms,
          warnings: resolved.warnings,
          provenance: resolved.provenance,
        }),
      );
    } catch (error) {
      res.statusCode = 422;
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  };
  return {
    name: "crownforms-resolve-public-form",
    configureServer(server) {
      server.middlewares.use((req, res, next) => void handler(req, res, next));
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => void handler(req, res, next));
    },
  };
}

export default defineConfig({
  plugins: [react(), resolvePublicFormMiddleware()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/server-api": {
        target: process.env.AUTHORITY_ORIGIN ?? "http://127.0.0.1:3100",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/server-api/, ""),
      },
    },
    fs: {
      allow: [path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")],
    },
  },
  preview: {
    port: 4173,
    strictPort: true,
    proxy: {
      "/server-api": {
        target: process.env.AUTHORITY_ORIGIN ?? "http://127.0.0.1:3100",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/server-api/, ""),
      },
    },
  },
  build: {
    target: "es2022",
    sourcemap: true,
    chunkSizeWarningLimit: 900,
    // GOV.UK Frontend's official CSS includes legacy IE `@media ... \0` hacks
    // that Lightning CSS rejects. Keep the vendor CSS unminified.
    cssMinify: false,
  },
});
