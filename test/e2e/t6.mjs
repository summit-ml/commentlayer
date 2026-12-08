// "not sent": a note you wrote for someone who has not been sent it, and the quick way to Send review.
import { persona, check, eq, done, api, slack, start, addNote, API, SITE, SHOTS } from "./lib.mjs";
const ann = await persona("ann6");
try {
  const opts = await ann.ctx.newPage();
  await opts.goto(`chrome-extension://${ann.id}/options.html`);
  await opts.fill("#new-name", "Not sent");
  await opts.click("#create-layer");
  await opts.waitForSelector(".card.layer");
  const L = (await ann.store()).layers[0];
  await ann.sw.evaluate(async () => { const s = await chrome.storage.local.get("layers"); s.layers[0].sites["localhost:8791"] = true; await chrome.storage.local.set(s); });
  const page = await ann.ctx.newPage();
  await page.goto(`${SITE}/pricing`);
  await start(page, "Ann");
  const peek = async () => { await page.hover(".cl-tab"); await page.waitForSelector(".cl-peek-list"); };
  const tags = () => page.$$eval(".cl-peek .cl-chips", (rows) => rows.map((r) => [...r.children].map((x) => x.textContent)));
  const dot = () => page.$(".cl-foot .cl-dot");

  await addNote(page, "#headline", "plain note, nobody assigned");
  await addNote(page, "#lede", "@ann a note for myself");
  await peek();
  eq("nothing to send: no tags", await tags(), [["@ann"]]);
  check("and no dot on All comments", !(await dot()));

  await addNote(page, "#buy-a", "@jake @ann fix this button");
  await peek();
  eq("a note for someone else is marked not sent, beside their name only", await tags(), [["@ann"], ["@jake", "not sent", "@ann"]]);
  check("All comments gets a dot", !!(await dot()));
  eq("the dot says who is waiting", await page.getAttribute(".cl-foot .cl-has-unsent", "title"), "@jake hasn't been sent their notes yet");
  await page.waitForTimeout(700); await (await page.$(".cl-bar")).screenshot({ path: SHOTS + "60-not-sent-panel.png" });

  // a note someone else wrote for jake is theirs to send, not Ann's
  await api(L, "POST", "/comments", { page: "localhost:8791/pricing", selector: "#fine", x: 0.1, y: 0.1, author: "Bill", text: "@jake from bill" }, { "X-Comment-Token": "bill" });
  await page.reload(); await page.waitForSelector(".cl-tab"); await peek();
  eq("someone else's note is not yours to send", (await tags()).filter((r) => r.includes("not sent")).length, 1);

  // the tag opens the drawer on Send review
  await page.click(".cl-peek .cl-unsent");
  await page.waitForSelector(".cl-drawer.is-in");
  check("pressing not sent opens the full panel with Send review in focus", await page.evaluate(() => document.activeElement && document.activeElement.classList.contains("cl-send")));
  check("the note was not opened instead", !(await page.$(".cl-pop")));
  eq("the team list shows who is waiting", await page.$$eval(".cl-team-row", (rows) => rows.map((r) => [r.querySelector(".cl-team-who").textContent, r.querySelector(".cl-team-count").textContent])), [["@ann", "2 open"], ["@jake", "2 open · not sent"]]);
  await page.waitForTimeout(900); await (await page.$(".cl-drawer")).screenshot({ path: SHOTS + "61-drawer-send-review.png" });

  // copying jake his link counts as sending
  await page.click('.cl-team-row:has-text("@jake") .cl-team-copy');
  await page.waitForFunction(() => !document.querySelector(".cl-team .cl-unsent"));
  check("after Copy link the team list no longer says not sent", true);
  await page.keyboard.press("Escape");
  await peek();
  check("and the tag and the dot are gone", !(await page.$(".cl-peek .cl-unsent")) && !(await dot()));
  await page.reload(); await page.waitForSelector(".cl-tab"); await peek();
  check("it stays sent after a reload", !(await page.$(".cl-peek .cl-unsent")) && !(await dot()));

  // a newer note for jake needs sending again; the dot opens the drawer too; Send review's message clears it
  await addNote(page, "#buy-b", "@jake @dana one more");
  await peek();
  eq("a newer note is not sent, for both people on it", (await tags()).at(-1), ["@jake", "not sent", "@dana", "not sent"]);
  eq("the dot names both", await page.getAttribute(".cl-foot .cl-has-unsent", "title"), "@jake, @dana haven't been sent their notes yet");
  await page.click(".cl-foot .cl-has-unsent");
  await page.waitForSelector(".cl-drawer.is-in");
  check("the dotted All comments also lands on Send review", await page.evaluate(() => document.activeElement.classList.contains("cl-send")));
  await page.click(".cl-send");
  await page.click('.cl-menu-item:has-text("Copy message for @jake")');
  await page.waitForFunction(() => document.querySelectorAll(".cl-team .cl-unsent").length === 1);
  eq("sending jake his message leaves only dana waiting", await page.$$eval(".cl-team-row", (rows) => rows.filter((r) => r.querySelector(".cl-unsent")).map((r) => r.querySelector(".cl-team-who").textContent)), ["@dana"]);
  await page.click(".cl-send");
  await page.click('.cl-menu-item:has-text("Copy summary for everyone")');
  await page.waitForFunction(() => !document.querySelector(".cl-team .cl-unsent"));
  check("the summary for everyone clears the rest", true);

  // adding someone to an old note from its popover
  await page.keyboard.press("Escape");
  const first = (await api(L, "GET", "/comments")).body.find((c) => c.text.includes("fix this button"));
  await page.click(`.cl-pin[data-id="${first.id}"]`);
  await page.click(".cl-chip-add");
  await page.fill(".cl-assign-input", "qa");
  await page.press(".cl-assign-input", "Enter");
  await page.waitForFunction(() => [...document.querySelectorAll(".cl-pop .cl-chip")].some((n) => n.textContent.includes("@qa")));
  await page.keyboard.press("Escape");
  await peek();
  check("someone added to an older note shows as not sent", (await tags()).some((r) => r.join(" ").includes("@qa not sent")), JSON.stringify(await tags()));

  // resolved notes and Slack-connected layers have nothing to send
  await api(L, "PATCH", `/comments/${first.id}`, { resolved: true });
  await page.reload(); await page.waitForSelector(".cl-tab"); await peek();
  check("a resolved note is not waiting to be sent", !(await page.$(".cl-peek .cl-unsent")) && !(await dot()));
  await api(L, "PATCH", `/comments/${first.id}`, { resolved: false });
  await page.reload(); await page.waitForSelector(".cl-tab"); await peek();
  check("reopened, it is again", !!(await page.$(".cl-peek .cl-unsent")));
  // the tag works from the keyboard
  await page.focus(".cl-peek .cl-unsent");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".cl-drawer.is-in");
  check("Enter on the tag opens Send review too", await page.evaluate(() => document.activeElement.classList.contains("cl-send")));
  await page.keyboard.press("Escape");
  await api(L, "POST", "/hook", { url: "https://hooks.slack.com/services/T000/B000/abcdefghijklmnop" }, { "X-Comment-Admin": L.adminKey });
  await page.reload(); await page.waitForSelector(".cl-tab"); await peek();
  await page.waitForTimeout(600);
  check("a layer connected to Slack tells people itself, so nothing is marked", !(await page.$(".cl-peek .cl-unsent")) && !(await dot()));
  check("no page errors", ann.errors.length === 0, ann.errors.join(" | "));
} catch (e) { check("run completed", false, e.stack.split("\n").slice(0, 4).join(" / ")); } finally { await ann.close(); await slack({ clear: true }); }
done();
