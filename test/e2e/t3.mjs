import fs from "node:fs";
import { persona, check, eq, done, api, clip, start, addNote, openDrawer, API, SITE, SHOTS } from "./lib.mjs";
const { jakeLink, layer: L } = JSON.parse(fs.readFileSync(new URL("./state.json", import.meta.url)));
const hash = new URL(jakeLink).hash;

// ── the plain list, on a phone, with no extension ──
const phone = await persona("phone", { extension: false, viewport: { width: 390, height: 844 }, mobile: true });
try {
  const before = (await api(L, "GET", "/comments")).body;
  const page = await phone.ctx.newPage();
  await page.goto(`${API}/list${hash}`);
  await page.waitForSelector(".cll-note");
  eq("title is the layer's name", await page.$eval("#title", (n) => n.textContent), "Website redesign");
  check("lede says whose notes come first", (await page.$eval("#lede", (n) => n.textContent)).startsWith("Notes for @jake come first."));
  const jakeOpen = before.filter((c) => c.assignees.includes("jake") && !c.resolved).length;
  const jakeAll = before.filter((c) => c.assignees.includes("jake")).length;
  eq("filters: his first and selected", await page.$$eval(".cll-filter", (n) => n.map((x) => x.textContent + (x.getAttribute("aria-pressed") === "true" ? "*" : ""))), [`For @jake${jakeOpen}*`, `Everyone${before.filter((c) => !c.resolved).length}`, `Unassigned${before.filter((c) => !c.assignees.length && !c.resolved).length}`]);
  eq("shows only his notes", await page.$$eval(".cll-note", (n) => n.length), jakeAll);
  check("open notes are marked as his, with what they are about", (await page.$$eval(".cll-note.is-mine", (n) => n.length)) === jakeOpen && (await page.$eval(".cll-on", (n) => n.textContent)).startsWith("About <"), await page.$eval(".cll-on", (n) => n.textContent));
  eq("each page heading links to the page", await page.$$eval(".cll-page a", (n) => n.map((a) => a.href)), ["https://localhost:8791/pricing", "https://localhost:8791/"]);
  check("no markup from a note is rendered", (await page.$$eval("#list img, #list script", (n) => n.length)) === 0 && (await page.$eval("#list", (n) => n.textContent)).includes("<img src=x onerror=alert(1)>"));
  check("nothing overflows the phone's width", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), String(await page.evaluate(() => document.documentElement.scrollWidth)));
  await page.screenshot({ path: SHOTS + "20-list-phone.png", fullPage: true });

  // mark one resolved from the list
  const target = await page.$eval(".cll-note.is-mine .cll-text", (n) => n.textContent);
  await page.click(".cll-note.is-mine button");
  await page.waitForFunction((n) => document.querySelectorAll(".cll-note.is-mine").length === n, jakeOpen - 1);
  const after = (await api(L, "GET", "/comments")).body;
  eq("Mark resolved is saved on the layer", after.find((c) => c.text === target).resolved, true);
  eq("the count on the filter follows", await page.$eval(".cll-filter", (n) => n.textContent), `For @jake${jakeOpen - 1}`);
  await page.click('.cll-note.is-done button:has-text("Reopen") >> nth=-1');
  await page.waitForFunction((n) => document.querySelectorAll(".cll-note.is-mine").length === n, jakeOpen);
  check("Reopen undoes it", true);

  await page.click('.cll-filter:has-text("Everyone")');
  eq("Everyone shows every note in the round", await page.$$eval(".cll-note", (n) => n.length), before.length);
  await page.click('.cll-filter:has-text("Unassigned")');
  eq("Unassigned shows the loose one", await page.$$eval(".cll-note .cll-text", (n) => n.map((x) => x.textContent)), ["Nobody in particular: check the currency"]);
  await page.selectOption("#me", "design");
  eq("switching who you are refilters", [await page.$eval(".cll-filter[aria-pressed=true]", (n) => n.textContent.replace(/\d+$/, "")), await page.$$eval(".cll-note .cll-chip.is-me", (n) => [...new Set(n.map((x) => x.textContent))])], ["For @design", ["@design"]]);
  eq("the footer offers the extension with the same invite", await page.$eval("#join-link", (n) => n.getAttribute("href")), "/join" + hash);

  // a second round, from the API, shows in the picker
  await api(L, "POST", "/versions", { label: "Round 2" }, { "X-Comment-Admin": L.adminKey });
  await page.reload();
  await page.waitForSelector("#controls:not([hidden])");
  eq("a new round is selected and empty", [await page.$eval("#round", (n) => n.selectedOptions[0].textContent), await page.$eval(".cll-empty", (n) => n.textContent)], ["Round 2 (0)", "Nothing in this round is assigned to @jake. Try Everyone."]);
  await page.selectOption("#round", "r1");
  check("the earlier round is still there to read", (await page.$$eval(".cll-note", (n) => n.length)) === jakeAll);

  // bad links
  await page.goto(`${API}/list#layer=${L.layerId}&key=wrongkey&name=X`);
  await page.reload();
  await page.waitForSelector("#state:not([hidden]) b");
  eq("a wrong key gets a plain explanation", await page.$eval("#state b", (n) => n.textContent), "This link no longer opens a layer.");
  await page.goto(`${API}/list`);
  await page.reload();
  eq("no fragment gets a plain explanation", await page.$eval("#state b", (n) => n.textContent), "This link is missing its layer.");
  await page.goto(`${API}/list#layer=${L.layerId}&key=${L.key}&name=${encodeURIComponent("<b>x</b>")}&as=${encodeURIComponent("<i>")}`);
  await page.reload();
  await page.waitForSelector("#controls:not([hidden])");
  eq("a hostile name is text and a hostile handle is dropped", [await page.$eval("#title", (n) => n.innerHTML), await page.$$eval(".cll-filter", (n) => n.length)], ["&lt;b&gt;x&lt;/b&gt;", 2]);
  // join page without the extension points at the list
  await page.goto(jakeLink);
  await page.reload();
  await page.waitForSelector("#st-install:not([hidden])");
  check("without the extension, the join page still offers the plain list", !(await page.$eval("#list-alt", (n) => n.hidden)));
  await page.screenshot({ path: SHOTS + "21-join-phone.png", fullPage: false });
  eq("no page or console errors on the phone", phone.errors, []);
} catch (e) { check("list script ran to the end", false, e.stack); try { await phone.ctx.pages()[0].screenshot({ path: SHOTS + "fail-t3.png" }); } catch {} }
await phone.close();

// ── the embed: a site with the script tag and its own backend, no extension anywhere ──
const sam = await persona("sam", { extension: false });
try {
  const page = await sam.ctx.newPage();
  await page.goto(`${SITE}/embed`);
  await start(page, "Sam");
  await addNote(page, "#headline", "@pat tighten the embed headline");
  await addNote(page, "#fine", "no one");
  await openDrawer(page);
  eq("embed: team row for pat", await page.$$eval(".cl-team-row", (n) => n.map((r) => [...r.children].map((c) => c.textContent).join("|"))), ["@pat|1 open · not sent|Copy link"]);
  await page.click(".cl-team-copy");
  const link = await clip(page);
  eq("embed: the personal link is the page itself with the handle", link, `${SITE}/embed#cl-as=pat`);
  await page.click(".cl-send");
  eq("embed: Send review has no Slack entries", await page.$$eval(".cl-team .cl-menu .cl-menu-item b", (n) => n.map((x) => x.textContent)), ["Copy message for @pat", "Copy summary for everyone"]);
  await page.click('.cl-menu-item:has-text("Copy message for @pat")');
  const msg = await clip(page);
  check("embed: message uses the host as the layer name and the page path", msg.startsWith("@pat: 1 open note for you in Round 1 of localhost:8791.") && msg.includes('1. /embed: "@pat tighten the embed headline" (Sam)') && msg.endsWith("Your list: " + link), msg);
  eq("no page or console errors for Sam", sam.errors, []);
  await sam.close();

  const pat = await persona("pat", { extension: false });
  const p2 = await pat.ctx.newPage();
  await p2.goto(link);
  await p2.waitForSelector(".cl-drawer.is-in");
  eq("embed: Pat lands on her list, handle remembered, address cleaned", [await p2.$eval(".cl-filter.is-active", (n) => n.textContent), await p2.evaluate(() => localStorage.getItem("cl-handle")), p2.url()], ["For you 1", "pat", `${SITE}/embed`]);
  await p2.reload();
  await p2.waitForSelector(".cl-tab .cl-mine");
  eq("embed: the handle survives a reload", await p2.$eval(".cl-tab .cl-mine", (n) => n.textContent), "1 for you");
  eq("no page or console errors for Pat", pat.errors, []);
  await pat.close();
} catch (e) { check("embed script ran to the end", false, e.stack); try { await sam.ctx.pages().at(-1).screenshot({ path: SHOTS + "fail-embed.png" }); } catch {} await sam.close().catch(() => {}); }
done();
