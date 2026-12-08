// A link to one note, as "Open the page" in Slack sends it, for three people: already on the layer,
// has the extension but not the layer, and no extension at all.
import { persona, check, eq, done, api, start, addNote, API, SITE, SHOTS } from "./lib.mjs";
const ann = await persona("ann5");
const bob = await persona("bob5");
const cara = await persona("cara5", { extension: false, viewport: { width: 390, height: 800 }, mobile: true });
try {
  const opts = await ann.ctx.newPage();
  await opts.goto(`chrome-extension://${ann.id}/options.html`);
  await opts.fill("#new-name", "Open links");
  await opts.click("#create-layer");
  await opts.waitForSelector(".card.layer");
  const L = (await ann.store()).layers[0];
  await ann.sw.evaluate(async () => { const s = await chrome.storage.local.get("layers"); s.layers[0].sites["localhost:8791"] = true; await chrome.storage.local.set(s); });
  const page = await ann.ctx.newPage();
  await page.goto(`${SITE}/pricing`);
  await start(page, "Ann");
  await addNote(page, "#headline", "@bob the headline note");
  await addNote(page, "#fine", "another note");
  const note = (await api(L, "GET", "/comments")).body.find((c) => c.text.includes("headline note"));
  // a newer round exists, so the list page has to find the note's own round
  await api(L, "POST", "/versions", { label: "Round 2" }, { "X-Comment-Admin": L.adminKey });
  // The Worker writes https links; the sample site is http, so the same link is built here with the local address.
  const link = (as = "") => `${API}/join#layer=${L.layerId}&key=${encodeURIComponent(L.key)}&name=${encodeURIComponent("Open links")}${as ? "&as=" + as : ""}&to=${encodeURIComponent(`${SITE}/pricing#cl-${note.id}`)}&note=${note.id}`;

  // ── Ann is already on the layer: no click, straight to the pin ──
  const a = await ann.ctx.newPage();
  await a.goto(link());
  await a.waitForURL(/localhost:8791\/pricing/, { timeout: 8000 });
  await a.waitForSelector(".cl-pop");
  check("someone already on the layer lands on the note with no click", (await a.textContent(".cl-pop")).includes("the headline note"));
  await a.screenshot({ path: SHOTS + "50-member-lands-on-pin.png" });
  await a.goBack().catch(() => {});
  check("the invite page is not left in history to bounce back through", !/\/join/.test(a.url()), a.url());

  // ── Bob has the extension but not the layer: one click ──
  const b = await bob.ctx.newPage();
  await b.goto(link("bob"));
  await b.waitForSelector("#st-ready:not([hidden])");
  check("the invite says it opens one note on that site", /opens one note on localhost:8791/.test(await b.textContent("#invite-note")) && !(await b.$eval("#invite-note", (n) => n.hidden)));
  check("nothing was joined just by opening the link", ((await bob.store()).layers || []).length === 0);
  await b.screenshot({ path: SHOTS + "51-not-on-layer.png" });
  await b.click("#join-btn");
  await b.waitForURL(/localhost:8791\/pricing/, { timeout: 8000 });
  await b.waitForSelector(".cl-pop");
  check("one Join click, then the note is open on the page", (await b.textContent(".cl-pop")).includes("the headline note"));
  const bs = await bob.store();
  eq("and Bob is on the layer, as @bob, with the site turned on", [bs.layers.length, bs.layers[0].handle, bs.layers[0].sites["localhost:8791"]], [1, "bob", true]);

  // ── Cara has no extension ──
  const c = await cara.ctx.newPage();
  await c.goto(link());
  await c.waitForSelector("#st-install:not([hidden])");
  const steps = await c.textContent("#st-install");
  check("without the extension: install, then reopen the link to see the note in place", /Install the CommentLayer extension/.test(steps) && /Reopen this link\./.test(steps) && /take you to the note, pinned in place on the page/.test(steps), steps.replace(/\s+/g, " "));
  eq("the install button goes to the store redirect", await c.getAttribute('#st-install a[href="/install"]', "href"), "/install");
  eq("and the fallback offers this note as a plain list", await c.textContent("#list-link"), "Read this note in a plain list");
  check("she is still on the invite page, not dropped on the bare site", /\/join#/.test(c.url()));
  await c.screenshot({ path: SHOTS + "52-no-extension.png", fullPage: true });
  await c.click("#list-link");
  await c.waitForSelector(".cll-note.is-target");
  check("the list opens on that note, in its own round, highlighted", (await c.textContent(".cll-note.is-target")).includes("the headline note") && (await c.$eval("#round", (s) => s.selectedOptions[0].textContent)).startsWith("Round 1"));
  check("and it is scrolled into view", await c.$eval(".cll-note.is-target", (n) => { const r = n.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
  await c.screenshot({ path: SHOTS + "53-list-on-note.png" });
  await c.selectOption("#round", { index: 0 });
  await c.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await c.waitForTimeout(500);
  check("after that the list leaves her round choice alone", (await c.$eval("#round", (s) => s.selectedOptions[0].textContent)).startsWith("Round 2"));

  // ── the store's first version of the extension, which cannot say whether it is on a layer ──
  // Stood in for by a script that answers the page exactly as version 0.1.0 did.
  const old = await persona("old5", { extension: false });
  try {
    let joins = 0;
    await old.ctx.exposeFunction("countJoin", () => { joins++; });
    await old.ctx.addInitScript(() => {
      if (!location.pathname.startsWith("/join")) return;
      window.postMessage({ source: "commentlayer", type: "present" }, "*");
      window.addEventListener("message", (e) => {
        if (e.source !== window || !e.data || e.data.source !== "commentlayer-page") return;
        if (e.data.type === "hello") window.postMessage({ source: "commentlayer", type: "present" }, "*");
        if (e.data.type === "join") { window.countJoin(); window.postMessage({ source: "commentlayer", type: "joined", ok: true, layer: { name: "x" } }, "*"); }
      });
    });
    const o = await old.ctx.newPage();
    await o.goto(link());
    await o.waitForSelector("#st-ready:not([hidden])");
    await o.waitForTimeout(1500);
    check("version 0.1.0, first time on a layer: the Join button, and nothing joined on its own", joins === 0 && /\/join#/.test(o.url()), `joins=${joins} ${o.url()}`);
    await o.click("#join-btn");
    await o.waitForURL(/localhost:8791\/pricing/, { timeout: 8000 });
    const o2 = await old.ctx.newPage();
    await o2.goto(link());
    await o2.waitForURL(/localhost:8791\/pricing/, { timeout: 8000 });
    check("version 0.1.0, after that: straight to the page, no click", joins === 2, `joins=${joins}`);
    const o3 = await old.ctx.newPage();
    await o3.goto(`${API}/join#layer=${L.layerId}&key=${encodeURIComponent(L.key)}&name=x`);
    await o3.waitForSelector("#st-ready:not([hidden])");
    await o3.waitForTimeout(800);
    check("a plain invite (no note) still waits for a click", joins === 2);
    eq("the page remembers layer ids only, never a key", await o3.evaluate(() => localStorage.getItem("cl-joined")), JSON.stringify([L.layerId]));
  } finally { await old.close(); }

  // ── the updated extension says when a browser has left a layer, and the page stops assuming ──
  await bob.sw.evaluate(async () => { await chrome.storage.local.set({ layers: [] }); });
  const left = await bob.ctx.newPage();
  await left.goto(link("bob"));
  await left.waitForSelector("#st-ready:not([hidden])");
  await left.waitForTimeout(1200);
  check("someone who removed the layer is asked again, not re-joined silently", /\/join#/.test(left.url()) && ((await bob.store()).layers || []).length === 0 && (await left.evaluate(() => localStorage.getItem("cl-joined"))) === "[]", left.url());

  // ── the lower half of the invite page fades in as it is scrolled to ──
  await c.goto(link());
  await c.waitForSelector("#st-install:not([hidden])");
  await c.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await c.waitForTimeout(1200);
  check("the how-it-works section below the card appears on scroll", (await c.$$eval(".clj-step", (n) => n.filter((x) => x.classList.contains("is-in") && getComputedStyle(x).opacity === "1").length)) === 3);
  await c.screenshot({ path: SHOTS + "54-invite-lower-half.png" });

  // ── links that are not what they claim ──
  const bad = await bob.ctx.newPage();
  await bad.goto(`${API}/join#layer=${L.layerId}&key=wrongkey&name=x&to=${encodeURIComponent("javascript:alert(1)")}&note=${note.id}`);
  await bad.waitForSelector("#st-ready:not([hidden])");
  check("a link whose destination is not a web address is treated as a plain invite", await bad.$eval("#invite-note", (n) => n.hidden));
  for (const p of [ann, bob, cara]) check(`no page errors (${p.name})`, p.errors.length === 0, p.errors.join(" | "));
} catch (e) { check("run completed", false, e.stack.split("\n").slice(0, 4).join(" / ")); } finally { await ann.close(); await bob.close(); await cara.close(); }
done();
