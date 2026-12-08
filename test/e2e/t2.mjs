import fs from "node:fs";
import { persona, check, eq, done, api, clip, start, addNote, openDrawer, API, SITE, SHOTS } from "./lib.mjs";
const { jakeLink, layer: L } = JSON.parse(fs.readFileSync(new URL("./state.json", import.meta.url)));
const jake = await persona("jake");
try {
  // ── Jake opens his personal link ──
  const page = await jake.ctx.newPage();
  await page.goto(jakeLink);
  await page.waitForSelector("#st-ready:not([hidden])");
  eq("join page says who the link is for", await page.$eval("#invite-as", (n) => (n.hidden ? "" : n.textContent)), "This link is for @jake. Notes assigned to that name are listed first when you open the layer.");
  check("…and that joining turns the layer on for the site", (await page.$eval("#join-note", (n) => n.textContent)).endsWith("Joining also turns CommentLayer on for localhost:8791."), await page.$eval("#join-note", (n) => n.textContent));
  eq("…and offers the plain list with the same fragment", await page.$eval("#list-link", (n) => n.getAttribute("href")), "/list" + new URL(jakeLink).hash);
  eq("nothing is joined before the click", (await jake.store()).layers, undefined);
  await page.screenshot({ path: SHOTS + "10-join.png" });
  await page.click("#join-btn");
  await page.waitForSelector("#st-joined:not([hidden])");
  let st = await jake.store();
  eq("joined: one layer, his handle, the site on, no admin key", [st.layers.length, st.layers[0].handle, st.layers[0].sites, st.layers[0].adminKey, st.layers[0].key === L.key], [1, "jake", { "localhost:8791": true }, undefined, true]);
  eq("joined state offers his notes", [await page.$eval("#joined-open", (n) => n.hidden), await page.$eval("#joined-steps", (n) => n.hidden), await page.$eval("#open-notes", (n) => n.href)], [false, true, `${SITE}/pricing#cl-as=jake`]);
  await page.screenshot({ path: SHOTS + "11-joined.png" });
  await page.click("#open-notes");
  await page.waitForSelector(".cl-drawer.is-in");
  eq("lands on the page with the handle stripped from the address", page.url(), `${SITE}/pricing`);
  eq("his list is open, filtered to him", await page.$eval(".cl-filter.is-active", (n) => n.textContent), "For you 3");
  eq("…with his three open notes", await page.$$eval(".cl-drawer .cl-item .cl-item-text", (n) => n.map((x) => x.textContent.slice(0, 14))), ["@jake please t", "Price looks of", "@jake hero ima"]);
  eq("…and who he is", await page.$eval(".cl-team-you", (n) => n.textContent), "You are @jake · change");
  await page.screenshot({ path: SHOTS + "12-jake-list.png" });
  eq("the pill counts his notes", await page.$eval(".cl-tab .cl-mine", (n) => n.textContent), "3 for you");

  // a note on this page: click it in the list → its pin opens
  await page.click('.cl-drawer .cl-item:has-text("@jake please tighten")');
  await page.waitForSelector(".cl-pop .cl-text");
  eq("clicking his note opens its pin", await page.$eval(".cl-pop .cl-text", (n) => n.textContent), "@jake please tighten this headline");
  check("his chip is highlighted as his", await page.$eval('.cl-pop .cl-chip:has-text("@jake")', (n) => n.classList.contains("is-me")));
  eq("the name box is prefilled from the handle", await page.$eval(".cl-name-form input", (n) => n.value), "Jake");
  await page.click('.cl-pop button:has-text("Resolve")');
  await page.waitForSelector(".cl-pop", { state: "detached" });
  await page.waitForFunction(() => document.querySelector(".cl-tab .cl-mine")?.textContent === "2 for you");
  check("resolving drops his count to 2", true);
  eq("server agrees", (await api(L, "GET", "/comments?assignee=jake")).body.map((c) => c.resolved), [true, false, false]);
  await page.fill(".cl-name-form input", "Jake R.");
  await page.press(".cl-name-form input", "Enter");
  await page.hover(".cl-tab");
  eq("peek list: his open note first, pin numbers unchanged", await page.$$eval(".cl-peek", (n) => n.map((x) => x.querySelector(".cl-peek-n").textContent + (x.classList.contains("cl-peek-mine") ? "*" : ""))), ["2*", "1", "3"]);
  await page.screenshot({ path: SHOTS + "13-jake-dock.png" });

  // a note on another page: the list links to it
  await openDrawer(page);
  await page.click('.cl-filter:has-text("For you")');
  await page.waitForSelector('.cl-filter.is-active:has-text("For you")');
  eq("a note on another page links to that page and pin", await page.$eval('.cl-drawer .cl-item:has-text("hero image")', (n) => n.getAttribute("href").replace(/#cl-.*/, "#cl-…")), "//localhost:8791/#cl-…");
  await page.click('.cl-drawer .cl-item:has-text("hero image")');
  await page.waitForURL(/localhost:8791\/#cl-/);
  await page.waitForSelector(".cl-pop .cl-text");
  check("following it opens the pin on the other page", (await page.$eval(".cl-pop .cl-text", (n) => n.textContent)).startsWith("@jake hero image"));

  // ── already a member: the link updates the handle, never duplicates the layer ──
  const again = await jake.ctx.newPage();
  await again.goto(jakeLink.replace("as=jake", "as=Jakob").replace("cl-as%3Djake", "cl-as%3Djakob"));
  await again.waitForSelector("#st-ready:not([hidden])");
  await again.click("#join-btn");
  await again.waitForSelector("#st-joined:not([hidden])");
  st = await jake.store();
  eq("re-joining with another handle updates it on the same layer", [st.layers.length, st.layers[0].handle], [1, "jakob"]);
  await again.goto(`${API}/join#layer=${L.layerId}&key=${L.key}&name=Website%20redesign`);
  await again.reload();
  await again.waitForSelector("#st-ready:not([hidden])");
  eq("a plain invite shows no handle line", await again.$eval("#invite-as", (n) => n.hidden), true);
  check("…and promises nothing about a site", !(await again.$eval("#join-note", (n) => n.textContent)).includes("turns CommentLayer on"));
  await again.click("#join-btn");
  await again.waitForSelector("#st-joined:not([hidden])");
  st = await jake.store();
  eq("a plain invite leaves the handle and sites alone", [st.layers.length, st.layers[0].handle, st.layers[0].sites], [1, "jakob", { "localhost:8791": true }]);
  eq("…and shows the usual three steps", [await again.$eval("#joined-steps", (n) => n.hidden), await again.$eval("#joined-open", (n) => n.hidden)], [false, true]);

  // ── hostile links ──
  await again.goto(`${API}/join#layer=${L.layerId}&key=${L.key}&name=${encodeURIComponent("<img src=x onerror=alert(1)>")}&as=${encodeURIComponent("<script>alert(1)</script>")}&to=${encodeURIComponent("javascript:alert(1)")}`);
  await again.reload();
  await again.waitForSelector("#st-ready:not([hidden])");
  eq("a bad handle and a javascript: target are dropped; the name is shown as text", [await again.$eval("#invite-as", (n) => n.hidden), await again.$eval("#invite-name", (n) => n.textContent), await again.$$eval("#has-invite img, #has-invite script", (n) => n.length), await again.$eval("#open-notes", (n) => n.getAttribute("href"))], [true, "<img src=x onerror=alert(1)>", 0, null]);
  await again.goto(`${API}/join#layer=${L.layerId}&key=${L.key}&as=ok&to=${encodeURIComponent("https://evil.example/path?x=1#cl-as=ok")}`);
  await again.reload();
  await again.waitForSelector("#st-ready:not([hidden])");
  check("the site a link will turn on is named before joining", (await again.$eval("#join-note", (n) => n.textContent)).includes("turns CommentLayer on for evil.example."));

  // ── options page ──
  const opts = await jake.ctx.newPage();
  await opts.goto(`chrome-extension://${jake.id}/options.html`);
  await opts.waitForSelector(".card.layer");
  check("options shows the handle on the layer", (await opts.$eval(".card.layer .meta", (n) => n.textContent)).includes("you are @jakob"), await opts.$eval(".card.layer .meta", (n) => n.textContent));
  await opts.click('.card.layer button[data-act="invite"]');
  eq("Copy invite uses the local join page and has no handle", (await clip(opts)).split("\n")[1], `${API}/join#layer=${L.layerId}&key=${L.key}&name=Website%20redesign`);
  eq("no page or console errors for Jake", jake.errors, []);
} catch (e) { check("script ran to the end", false, e.stack); try { let i = 0; for (const p of jake.ctx.pages()) await p.screenshot({ path: SHOTS + `fail-t2-${i++}.png` }); } catch {} }
await jake.close();

// ── Bill pastes his link into the options page instead of opening it ──
const bill = await persona("bill");
try {
  const opts = await bill.ctx.newPage();
  await opts.goto(`chrome-extension://${bill.id}/options.html`);
  await opts.fill("#invite-link", jakeLink.replace("as=jake", "as=bill"));
  await opts.click("#join-link");
  await opts.waitForSelector(".card.layer");
  const st = await bill.store();
  eq("pasting a personal link in options sets handle and site too", [st.layers[0].handle, st.layers[0].sites], ["bill", { "localhost:8791": true }]);
  const page = await bill.ctx.newPage();
  await page.goto(`${SITE}/`);
  await page.waitForSelector(".cl-tab .cl-mine");
  eq("Bill sees his one note flagged without doing anything else", await page.$eval(".cl-tab .cl-mine", (n) => n.textContent), "1 for you");
  eq("no page or console errors for Bill", bill.errors, []);
} catch (e) { check("bill script ran to the end", false, e.stack); }
await bill.close();
done();
