import { chromium } from "playwright";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
export const EXT = path.join(os.homedir(), ".local/share/opencode/repos/commentlayer/extension/dist");
export const API = "http://localhost:8790";
export const SITE = "http://localhost:8791";
export const SHOTS = new URL("./shots/", import.meta.url).pathname;
export const results = [];
export const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };
export const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
export const done = () => { const bad = results.filter((r) => !r.ok); console.log(`\n${results.length - bad.length}/${results.length} passed`); if (bad.length) { console.log("FAILED:"); bad.forEach((b) => console.log(" - " + b.name + " → " + b.detail)); } process.exitCode = bad.length ? 1 : 0; };

export async function persona(name, { extension = true, viewport = { width: 1280, height: 900 }, mobile = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cl-${name}-`));
  const ctx = await chromium.launchPersistentContext(dir, { channel: "chromium", headless: true, viewport, hasTouch: mobile, isMobile: mobile, permissions: ["clipboard-read", "clipboard-write"], args: extension ? [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] : [] });
  let sw = null, id = "";
  if (extension) { sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker")); id = sw.url().split("/")[2]; }
  const errors = [];
  ctx.on("page", (p) => { p.on("pageerror", (e) => errors.push(`${p.url()} :: ${e.message}`)); p.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(`${p.url()} :: console: ${m.text()}`); }); });
  const store = () => sw.evaluate(() => chrome.storage.local.get());
  return { name, ctx, sw, id, errors, store, close: () => ctx.close() };
}
export const api = async (layer, method, p, body, extra = {}) => { const r = await fetch(`${API}/api/l/${layer.layerId}${p}`, { method, headers: { "Content-Type": "application/json", "X-Layer-Key": layer.key, "X-Comment-Token": "e2e", ...extra }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
export const slack = async (set) => (await fetch(`${API}/__slack`, set ? { method: "POST", body: JSON.stringify(set) } : {})).json();
export const clip = (page) => page.evaluate(() => navigator.clipboard.readText());
// Turn commenting on and give a name, the way a reviewer does the first time.
export async function start(page, name) {
  await page.waitForSelector(".cl-tab");
  await page.click(".cl-tab");
  if (name) { await page.fill(".cl-name-form input", name); await page.press(".cl-name-form input", "Enter"); }
}
export async function addNote(page, selector, text, { how = "fill" } = {}) {
  await page.click(selector, { position: { x: 12, y: 12 } });
  await page.waitForSelector(".cl-pop textarea");
  if (how === "type") await page.type(".cl-pop textarea", text, { delay: 5 }); else await page.fill(".cl-pop textarea", text);
  await page.click(".cl-pop .cl-primary");
  await page.waitForSelector(".cl-pop", { state: "detached" });
}
export async function openDrawer(page) {
  if (await page.$(".cl-drawer")) return;
  await page.hover(".cl-tab");
  await page.click('.cl-foot button:has-text("All comments")');
  await page.waitForSelector(".cl-drawer.is-in");
}
