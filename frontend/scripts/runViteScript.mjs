// Execute a repository script through Vite's supported SSR module runner.
// This is an in-process tool, not a development HTTP server.
import { createServer, isRunnableDevEnvironment } from "vite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { statSync } from "node:fs";

const root = fileURLToPath(new URL("../", import.meta.url));
const [entry, ...args] = process.argv.slice(2);
if (!entry || !/^scripts\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.mjs$/.test(entry) ||
    entry === "scripts/runViteScript.mjs") {
  throw Error("Usage: node scripts/runViteScript.mjs scripts/<entry>.mjs [arguments...]");
}
const filename = resolve(root, entry);
if (!statSync(filename).isFile()) throw Error("Not a script: " + entry);
process.chdir(root);
process.argv = [process.execPath, filename, ...args];

const server = await createServer({
  root,
  appType: "custom",
  server: { middlewareMode: true, hmr: false, watch: null },
});
try {
  const environment = server.environments.ssr;
  if (!isRunnableDevEnvironment(environment)) throw Error("Vite SSR runner is unavailable");
  await environment.runner.import("/" + entry);
} finally {
  await server.close();
}
