import { persona, check, eq, done, api, slack, clip, start, addNote, openDrawer, API, SITE, SHOTS } from "./lib.mjs";
const ann = await persona("ann");
try {
  // ── Ann creates a layer and turns it on for the site ──
  const opts = await ann.ctx.newPage();
  await opts.goto(`chrome-extension://${ann.id}/options.html`);
  await opts.fill("#new-name", "Website redesign");
  await opts.click("#create-layer");
  await opts.waitForSelector(".card.layer");
  let st = await ann.store();
  const L = st.layers[0];
  check("layer minted against the local worker", L && L.api.startsWith(API) && L.adminKey, JSON.stringify(L));
  await ann.sw.evaluate(async () => { const s = await chrome.storage.local.get("layers"); s.layers[0].sites["localhost:8791"] = true; await chrome.storage.local.set(s); });

  const page = await ann.ctx.newPage();
  await page.goto(`${SITE}/pricing`);
  await start(page, "Ann");

  // ── the @ picker ──
  await page.click("#headline", { position: { x: 12, y: 12 } });
  await page.waitForSelector(".cl-pop textarea");
  await page.type(".cl-pop textarea", "@");
  eq("typing @ suggests the people known so far (just Ann)", await page.$$eval(".cl-suggest:not([hidden]) .cl-suggest-item", (n) => n.map((x) => x.textContent)), ["@ann"]);
  await page.type(".cl-pop textarea", "jake please tighten this headline");
  check("suggestions close once the handle stops matching", await page.$eval(".cl-suggest", (n) => n.hidden));
  eq("the draft shows who it assigns", await page.$$eval(".cl-assign-draft .cl-chip", (n) => n.map((x) => x.textContent)), ["@jake"]);
  await page.screenshot({ path: SHOTS + "01-new-note.png" });
  await page.click(".cl-pop .cl-primary");
  await page.waitForSelector(".cl-pop", { state: "detached" });
  let list = (await api(L, "GET", "/comments")).body;
  eq("the note is stored assigned to jake", list.map((c) => c.assignees), [["jake"]]);

  // keyboard pick: "@ja" + Enter completes to "@jake " and does not post
  await page.click("#plan-b h3", { position: { x: 5, y: 5 } });
  await page.waitForSelector(".cl-pop textarea");
  await page.type(".cl-pop textarea", "Price looks off @ja");
  eq("@ja suggests jake", await page.$$eval(".cl-suggest:not([hidden]) .cl-suggest-item", (n) => n.map((x) => x.textContent)), ["@jake"]);
  await page.keyboard.press("Enter");
  eq("Enter completes the handle", await page.$eval(".cl-pop textarea", (t) => t.value), "Price looks off @jake ");
  check("Enter on a suggestion does not post", !!(await page.$(".cl-pop textarea")));
  await page.type(".cl-pop textarea", "and @a");
  check("a suggestion is showing before Escape", !(await page.$eval(".cl-suggest", (n) => n.hidden)));
  await page.keyboard.press("Escape");
  check("Escape closes the suggestions but keeps the note open", !!(await page.$(".cl-pop textarea")) && (await page.$eval(".cl-suggest", (n) => n.hidden)));
  await page.keyboard.press("Backspace");
  await page.type(".cl-pop textarea", "design, mail me at ann@example.com");
  eq("an email address in the text is not a mention", await page.$$eval(".cl-assign-draft .cl-chip", (n) => n.map((x) => x.textContent)), ["@jake", "@design"]);
  await page.keyboard.press("Meta+Enter");
  await page.waitForSelector(".cl-pop", { state: "detached" });
  await addNote(page, "#fine", "Nobody in particular: check the currency");
  await page.goto(`${SITE}/`);
  await page.waitForSelector(".cl-tab");
  await addNote(page, "#lede", "@jake hero image crops badly\n<img src=x onerror=alert(1)>");
  await addNote(page, "#buy-c", "@Design button color");
  list = (await api(L, "GET", "/comments")).body;
  eq("five notes with the right assignees", list.map((c) => c.assignees), [["jake"], ["jake", "design"], [], ["jake"], ["design"]]);

  // ── dock ──
  await page.hover(".cl-tab");
  check("no 'for you' badge for Ann (nothing assigned to @ann)", !(await page.$(".cl-tab .cl-mine")));
  eq("peek list shows assignee chips", await page.$$eval(".cl-peek .cl-chip", (n) => n.map((x) => x.textContent)), ["@jake", "@design"]);

  // ── drawer: filters and Send to team ──
  await openDrawer(page);
  eq("filters with open counts", await page.$$eval(".cl-filter", (n) => n.map((x) => x.textContent)), ["Everyone 5", "For you 0", "Unassigned 1"]);
  eq("team rows", await page.$$eval(".cl-team-row", (n) => n.map((r) => [...r.children].map((c) => c.textContent).join("|"))), ["@jake|3 open · not sent|Copy link", "@design|2 open · not sent|Copy link"]);
  eq("says who you are", await page.$eval(".cl-team-you", (n) => n.textContent), "You are @ann · change");
  await page.screenshot({ path: SHOTS + "02-drawer.png" });
  check("no script ran from a note", (await page.evaluate(() => document.querySelectorAll(".cl-drawer img").length)) === 0);

  await page.click('.cl-team-row:has-text("@jake") .cl-team-copy');
  const jakeLink = await clip(page);
  const u = new URL(jakeLink);
  const hp = new URLSearchParams(u.hash.slice(1));
  check("Copy link gives a join link on the local worker", u.origin === API && u.pathname === "/join", jakeLink);
  eq("…carrying layer, key, name, handle and the page of his first open note", [hp.get("layer"), hp.get("key"), hp.get("name"), hp.get("as"), hp.get("to")], [L.layerId, L.key, "Website redesign", "jake", `${SITE}/pricing#cl-as=jake`]);

  // filter by person
  await page.click('.cl-team-who:has-text("@jake")');
  await page.waitForSelector('.cl-filter.is-active:has-text("@jake")');
  eq("clicking @jake filters to his notes, numbers kept from the pins", await page.$$eval(".cl-drawer .cl-item", (n) => n.map((x) => x.querySelector(".cl-peek-n").textContent + ":" + x.querySelector(".cl-item-text").textContent.slice(0, 12))), ["1:@jake hero i", "1:@jake please", "2:Price looks "]);
  await page.click('.cl-filter:has-text("Unassigned")');
  await page.waitForSelector('.cl-filter.is-active:has-text("Unassigned")');
  eq("Unassigned shows the loose note with its pin number", await page.$$eval(".cl-drawer .cl-item", (n) => n.map((x) => x.querySelector(".cl-peek-n").textContent + ":" + x.querySelector(".cl-item-text").textContent.slice(0, 6))), ["3:Nobody"]);
  await page.click('.cl-filter:has-text("For you")');
  await page.waitForSelector('.cl-filter.is-active:has-text("For you")');
  eq("For you is empty for Ann, with a plain explanation", await page.$eval(".cl-drawer .cl-empty", (n) => n.textContent), "Nothing in this round is assigned to @ann.");
  await page.click('.cl-filter:has-text("Everyone")');
  await page.waitForSelector('.cl-filter.is-active:has-text("Everyone")');

  // ── Send review ──
  await page.click(".cl-send");
  eq("Send review menu (Slack not connected yet, Ann is admin)", await page.$$eval(".cl-team .cl-menu .cl-menu-item b", (n) => n.map((x) => x.textContent)), ["Copy message for @jake", "Copy message for @design", "Copy summary for everyone", "Connect Slack"]);
  await page.screenshot({ path: SHOTS + "03-send-review.png" });
  await page.click('.cl-menu-item:has-text("Copy message for @jake")');
  const msg = await clip(page);
  console.log("--- message for jake ---\n" + msg + "\n---");
  check("message names the count, round and layer", msg.startsWith("@jake: 3 open notes for you in Round 1 of Website redesign."), msg.split("\n")[0]);
  check("message lists his notes and ends with his link", /1\. localhost:8791\/pricing: "@jake please tighten this headline" \(Ann\)/.test(msg) && msg.trim().endsWith("Your list: " + jakeLink), msg);
  await page.click(".cl-send");
  await page.click('.cl-menu-item:has-text("Copy summary for everyone")');
  const sum = await clip(page);
  console.log("--- summary ---\n" + sum + "\n---");
  check("summary has totals, each person with a link, and unassigned", sum.startsWith("Website redesign · Round 1: 5 open notes.") && sum.includes("@jake: 3 open\n" + jakeLink) && sum.includes("@design: 2 open\n") && sum.trim().endsWith("Unassigned: 1 open"), sum);

  // ── Slack ──
  await slack({ clear: true });
  page.once("dialog", (d) => d.accept("https://example.com/not-slack"));
  await page.click(".cl-send"); await page.click('.cl-menu-item:has-text("Connect Slack")');
  await page.waitForSelector(".cl-toast");
  check("a non-Slack URL is refused with a reason", /doesn't look like a Slack incoming webhook/.test(await page.$eval(".cl-toast", (n) => n.textContent)), await page.$eval(".cl-toast", (n) => n.textContent));
  page.once("dialog", (d) => d.accept("https://hooks.slack.com/services/T000/B000/abcdefghijklmnop"));
  await page.click(".cl-send"); await page.click('.cl-menu-item:has-text("Connect Slack")');
  await page.waitForFunction(() => /Slack connected/.test(document.querySelector(".cl-toast")?.textContent || ""));
  let sl = await slack();
  check("connecting posts one test message", sl.sent.length === 1 && /connected to \*Website redesign\*/.test(sl.sent[0].text), JSON.stringify(sl.sent));
  await page.waitForSelector(".cl-drawer.is-in");
  await page.click(".cl-send");
  eq("menu now offers posting the summary", await page.$$eval(".cl-team .cl-menu .cl-menu-item b", (n) => n.map((x) => x.textContent).slice(-2)), ["Post summary to Slack", "Change or disconnect Slack"]);
  await page.click('.cl-menu-item:has-text("Post summary to Slack")');
  await page.waitForFunction(() => /Summary posted/.test(document.querySelector(".cl-toast")?.textContent || ""));
  sl = await slack();
  console.log("--- slack summary ---\n" + sl.sent[1].text + "\n---");
  check("summary reached Slack", sl.sent.length === 2 && sl.sent[1].text.startsWith("*Website redesign* · Round 1: 5 open notes") && sl.sent[1].text.includes("• *@jake*: 3 open"), sl.sent[1]?.text);

  // a new assignment from the overlay posts to Slack
  await page.keyboard.press("Escape");
  await addNote(page, "#plan-a", "@bill can you confirm the Starter price?");
  sl = await slack();
  console.log("--- slack assignment ---\n" + sl.sent[2]?.text + "\n---");
  check("a new assignment posts to Slack with author, handle and page link", sl.sent.length === 3 && /Ann assigned \*@bill\*/.test(sl.sent[2].text) && sl.sent[2].text.includes(`<${API}/join#layer=`) && sl.sent[2].text.includes(encodeURIComponent("https://localhost:8791/#cl-")) && sl.sent[2].text.includes("|localhost:8791/>"), sl.sent[2]?.text);

  // ── assign and unassign from an existing note ──
  await page.click('.cl-pin:not(.cl-draft) >> nth=0');
  await page.waitForSelector(".cl-pop .cl-assign");
  eq("pop shows who the note is for", await page.$$eval(".cl-pop .cl-assign .cl-chip:not(.cl-chip-add)", (n) => n.map((x) => x.firstChild.textContent)), ["@jake"]);
  await page.click(".cl-pop .cl-chip-add");
  await page.fill(".cl-pop .cl-assign-input", "Jane Doe");
  await page.press(".cl-pop .cl-assign-input", "Enter");
  check("an invalid handle is refused and the input stays", !!(await page.$(".cl-pop .cl-assign-input")) && /handle is letters/.test(await page.$eval(".cl-toast", (n) => n.textContent)));
  await page.fill(".cl-pop .cl-assign-input", "@Jane");
  await page.press(".cl-pop .cl-assign-input", "Enter");
  await page.waitForFunction(() => [...document.querySelectorAll(".cl-pop .cl-assign .cl-chip")].some((c) => c.textContent.startsWith("@jane")));
  sl = await slack();
  check("assigning from the chip posts to Slack, naming who did it", sl.sent.length === 4 && /Ann assigned \*@jane\*/.test(sl.sent[3].text), sl.sent[3]?.text);
  await page.click('.cl-pop .cl-chip:has-text("@jake") .cl-chip-x');
  await page.waitForFunction(() => ![...document.querySelectorAll(".cl-pop .cl-assign .cl-chip")].some((c) => c.textContent.startsWith("@jake")));
  list = (await api(L, "GET", "/comments?page=localhost:8791/")).body;
  eq("server has the new assignees", list[0].assignees, ["jane"]);
  eq("unassigning is quiet in Slack", (await slack()).sent.length, 4);
  await page.screenshot({ path: SHOTS + "04-pop-assign.png" });
  // put jake back for the next act
  await api(L, "PATCH", `/comments/${list[0].id}`, { assignees: ["jake", "jane"] });

  // edit: adding a mention assigns
  await page.keyboard.press("Escape");
  await page.click('.cl-pin:not(.cl-draft) >> nth=1');
  await page.click('.cl-pop button:has-text("Edit")');
  await page.fill(".cl-pop textarea", "@Design button color, cc @qa");
  await page.click('.cl-pop button:has-text("Save")');
  await page.waitForFunction(() => [...document.querySelectorAll(".cl-pop .cl-assign .cl-chip")].some((c) => c.textContent.startsWith("@qa")));
  check("editing in a mention assigns it", true);

  // handle change
  await page.keyboard.press("Escape");
  await openDrawer(page);
  page.once("dialog", (d) => d.accept("design"));
  await page.click(".cl-team-you button");
  await page.waitForFunction(() => document.querySelector(".cl-team-you")?.textContent.includes("@design"));
  st = await ann.store();
  eq("the handle is saved on the layer, not globally", [st.layers[0].handle, st["cl-handle"]], ["design", undefined]);
  eq("For you now counts @design's open notes", await page.$eval('.cl-filter:has-text("For you")', (n) => n.textContent), "For you 2");
  check("a For you group leads the list", (await page.$eval(".cl-drawer-body .cl-group", (n) => n.textContent)).startsWith("For you · @design"));
  await page.screenshot({ path: SHOTS + "05-drawer-mine.png" });
  await page.keyboard.press("Escape");
  await page.waitForSelector(".cl-tab .cl-mine");
  eq("the pill says how many are for you", await page.$eval(".cl-tab .cl-mine", (n) => n.textContent), "2 for you");
  await page.hover(".cl-tab");
  check("your open note is first in the peek list", await page.$eval(".cl-peek", (n) => n.classList.contains("cl-peek-mine")));
  await page.screenshot({ path: SHOTS + "06-dock.png" });

  eq("no page or console errors for Ann", ann.errors, []);
  console.log("JAKE_LINK=" + jakeLink);
  (await import("node:fs")).writeFileSync(new URL("./state.json", import.meta.url), JSON.stringify({ jakeLink, layer: L }));
} catch (e) { check("script ran to the end", false, e.stack); try { for (const p of ann.ctx.pages()) if (p.url().startsWith(SITE)) await p.screenshot({ path: SHOTS + "fail-t1.png" }); } catch {} }
await ann.close();
done();
