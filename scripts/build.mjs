// Assembles the browser extension (extension/dist, load it unpacked) and the Worker's static
// assets (worker/public): the overlay plus the join and privacy pages from worker/pages.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "extension/dist");
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync(path.join(root, "extension/src"), dist, { recursive: true, filter: (src) => !src.endsWith(".ts") });
await build({ entryPoints: [path.join(root, "extension/src/background.ts")], bundle: true, format: "esm", target: "chrome120", outfile: path.join(dist, "background.js"), logLevel: "silent", define: { __HOSTED_API__: JSON.stringify((process.env.COMMENTLAYER_API || "").replace(/\/$/, "")) } });
cpSync(path.join(root, "client"), dist, { recursive: true });

mkdirSync(path.join(root, "worker/public"), { recursive: true });
cpSync(path.join(root, "client"), path.join(root, "worker/public"), { recursive: true });
cpSync(path.join(root, "worker/pages"), path.join(root, "worker/public"), { recursive: true });
console.log("extension/dist and worker/public are ready");
