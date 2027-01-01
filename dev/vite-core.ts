import { mkdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Connect, Plugin } from "vite";
import { buildCore, CoreProcess } from "./core-process";

const ROOT = path.resolve(import.meta.dirname, "..");
/** One folder per browser profile, each with its database and backups. */
export const BROWSER_DATA = path.join(ROOT, "node_modules/.cache/voidsteps");
const SCRIPT = `<script src="/__core/browser-core.js"></script>`;

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString());
}

/** Lets the browser build use the real core, for `pnpm dev` and `pnpm preview`. */
export function browserCore(previewHeaders: Record<string, string>): Plugin {
  let core: CoreProcess | undefined;
  const changed = new Map<string, Set<string>>();

  const start = () => {
    buildCore();
    core = new CoreProcess((db, tables) => {
      const waiting = changed.get(db) ?? new Set();
      tables.forEach((t) => waiting.add(t));
      changed.set(db, waiting);
    });
    process.once("exit", () => core?.stop());
  };

  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === "/browser-core.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(readFileSync(path.join(ROOT, "dev/browser-core.js")));
    }
    res.setHeader("Content-Type", "application/json");
    const ask = await body(req);
    if (!/^[\w-]+$/.test(String(ask.db))) return res.writeHead(400).end();
    const dir = path.join(BROWSER_DATA, String(ask.db));
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "voidsteps.db");
    if (req.url === "/changes") {
      const tables = [...(changed.get(file) ?? [])];
      changed.delete(file);
      return res.end(JSON.stringify({ tables }));
    }
    try {
      res.end(JSON.stringify(await core!.request(file, String(ask.name), ask.args)));
    } catch (error) {
      res.end(JSON.stringify({ error }));
    }
  };

  const serve = (middlewares: Connect.Server) => {
    start();
    middlewares.use("/__core", (req, res, next) => void answer(req, res).catch(next));
  };

  return {
    name: "voidsteps-browser-core",
    apply: (_, env) => env.command === "serve" && !process.env.VITEST,
    transformIndexHtml: (html) => html.replace("<head>", `<head>${SCRIPT}`),
    configureServer: (server) => serve(server.middlewares),
    configurePreviewServer(server) {
      serve(server.middlewares);
      // The built page has no trace of this, so it is added on the way out.
      server.middlewares.use((req, res, next) => {
        const page = req.method === "GET" && !path.extname(req.url?.split("?")[0] ?? "");
        if (!page) return next();
        const html = readFileSync(path.join(ROOT, "dist/index.html"), "utf8");
        res.writeHead(200, { "Content-Type": "text/html", ...previewHeaders });
        res.end(html.replace("<head>", `<head>${SCRIPT}`));
      });
    },
  };
}
