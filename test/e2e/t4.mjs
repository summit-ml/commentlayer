// The Slack app, end to end in a browser: install from the overlay, channel messages, direct messages,
// the command, the Resolve button, changing channel, disconnecting, and uninstalling from Slack.
import { createHmac } from "node:crypto";
import { persona, check, eq, done, api, slack, start, addNote, openDrawer, API, SITE, SHOTS } from "./lib.mjs";
const signed = (path, raw, type = "application/x-www-form-urlencoded") => { const at = Math.floor(Date.now() / 1000); return fetch(API + path, { method: "POST", headers: { "Content-Type": type, "X-Slack-Request-Timestamp": String(at), "X-Slack-Signature": "v0=" + createHmac("sha256", "signing-secret").update(`v0:${at}:${raw}`).digest("hex") }, body: raw }); };
const command = async (text, user = "U0JAKE", username = "") => (await signed("/slack/commands", new URLSearchParams({ team_id: "T0ACME", user_id: user, user_name: username, command: "/commentlayer", text }).toString())).json();
const press = (action_id, value, user = "U0JAKE") => signed("/slack/interact", new URLSearchParams({ payload: JSON.stringify({ type: "block_actions", team: { id: "T0ACME" }, user: { id: user }, response_url: "https://hooks.slack.com/actions/T0ACME/1/x", actions: [{ action_id, value }] }) }).toString());
const menu = async (page) => { await openDrawer(page); await page.click(".cl-send"); await page.waitForSelector(".cl-menu"); return page.$$eval(".cl-menu .cl-menu-item b", (n) => n.map((x) => x.textContent)); };
const back = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

await slack({ app: true, clear: true });
const ann = await persona("ann4");
try {
  const opts = await ann.ctx.newPage();
  await opts.goto(`chrome-extension://${ann.id}/options.html`);
  await opts.fill("#new-name", "Slack <app> test");
  await opts.click("#create-layer");
  await opts.waitForSelector(".card.layer");
  const L = (await ann.store()).layers[0];
  await ann.sw.evaluate(async () => { const s = await chrome.storage.local.get("layers"); s.layers[0].sites["localhost:8791"] = true; await chrome.storage.local.set(s); });
  const page = await ann.ctx.newPage();
  await page.goto(`${SITE}/pricing`);
  await start(page, "Ann");
  await addNote(page, "#headline", "@jake tighten this <headline>");
  eq("nothing goes to Slack before it is connected", (await slack()).sent.length, 0);

  // ── install: cancel first, then for real ──
  let items = await menu(page);
  check("the admin is offered Add to Slack, not the webhook prompt", items.includes("Add to Slack") && !items.includes("Connect Slack"), JSON.stringify(items));
  await page.screenshot({ path: SHOTS + "40-menu-add-to-slack.png" });
  let [tab] = await Promise.all([ann.ctx.waitForEvent("page"), page.click('.cl-menu-item:has-text("Add to Slack")')]);
  await tab.waitForURL(/__slack\/authorize/);
  eq("Slack is asked for exactly four permissions", await tab.textContent("#scopes"), "incoming-webhook,chat:write,commands,channels:join");
  check("the overlay says to finish in the Slack tab", /Finish in the Slack tab/.test(await page.textContent(".cl-toast")));
  await tab.click("#cancel");
  await tab.waitForSelector("h1");
  eq("cancelling in Slack says so", await tab.textContent("h1"), "Slack wasn't connected");
  await tab.close();
  await back(page);
  await page.waitForTimeout(300);
  eq("and the layer is still not connected", (await api(L, "GET", "/hook")).body.configured, false);

  await page.keyboard.press("Escape");
  items = await menu(page);
  [tab] = await Promise.all([ann.ctx.waitForEvent("page"), page.click('.cl-menu-item:has-text("Add to Slack")')]);
  await tab.waitForURL(/__slack\/authorize/);
  await tab.click("#allow");
  await tab.waitForSelector("h1");
  eq("allowing lands on a plain confirmation", await tab.textContent("h1"), "Slack is connected");
  check("which names the layer, channel and workspace as text", (await tab.textContent(".doc-card")).includes("Slack <app> test now posts new assignments to #reviews in Acme"), await tab.textContent(".doc-card"));
  await tab.screenshot({ path: SHOTS + "41-slack-connected.png" });
  const replay = await tab.goto(tab.url());
  eq("reloading the confirmation cannot install twice", replay.status(), 400);
  await tab.close();
  await back(page);
  await page.waitForSelector('.cl-toast:has-text("Slack connected: new assignments post to #reviews in Acme")');
  let s = await slack();
  eq("the channel got one welcome message", s.sent.map((m) => m.url), ["https://hooks.slack.com/services/T0ACME/B0/reviewssecret"]);
  const card = s.sent[0].blocks.map((b) => b.text?.text ?? b.elements[0].text).join("\n");
  check("the welcome is a three-part card that says how to use the channel", s.sent[0].blocks.length === 3 && ["Slack &lt;app&gt; test", "*Mark resolved*", "asks which name is yours", "/commentlayer layers"].every((t) => card.includes(t)) && card.length < 900, card);
  eq("the status a browser can read has names only", (await api(L, "GET", "/hook")).body, { configured: true, kind: "app", app: true, channel: "#reviews", team: "Acme" });
  const store = JSON.stringify(await ann.store());
  check("no token or webhook reached the extension", !/xoxb|reviewssecret/.test(store));

  await page.keyboard.press("Escape");
  items = await menu(page);
  check("the menu now offers summary, change channel and disconnect", ["Post summary to Slack", "Change Slack channel", "Disconnect Slack"].every((t) => items.includes(t)) && !items.includes("Add to Slack"), JSON.stringify(items));
  check("and says where it posts", (await page.textContent(".cl-menu")).includes("To #reviews in Acme."));
  await page.screenshot({ path: SHOTS + "42-menu-connected.png" });
  await page.keyboard.press("Escape");

  // ── assignments ──
  await slack({ clear: true });
  await addNote(page, "#buy-b", "@jake @dana button color is off");
  s = await slack();
  eq("one channel message for the note", s.sent.length, 1);
  const list = (await api(L, "GET", "/comments")).body;
  const second = list.find((c) => c.text.includes("button color"));
  const first = list.find((c) => c.text.includes("tighten"));
  const acts = s.sent[0].blocks.find((b) => b.type === "actions").elements;
  const openHash = new URLSearchParams(new URL(acts[0].url).hash.slice(1));
  eq("with Open and Resolve buttons; Open goes by way of the invite page", [acts.map((b) => b.action_id), acts[0].url.split("#")[0], openHash.get("layer"), openHash.get("to"), openHash.get("note"), acts[1].value], [["cl_open", "cl_resolve"], `${API}/join`, L.layerId, `https://localhost:8791/pricing#cl-${second.id}`, second.id, `${L.layerId}:${second.id}`]);
  check("layer name escaped for Slack", s.sent[0].text.startsWith("*Slack &lt;app&gt; test* · Ann assigned *@jake*, *@dana*"), s.sent[0].text);
  eq("link previews are off", [s.sent[0].unfurl_links, s.sent[0].unfurl_media], [false, false]);
  eq("nobody is messaged until they say who they are", s.dms.length, 0);

  const ask = await command("", "U0JAKE", "jake.smith");
  eq("/commentlayer before linking asks Which one is you?, with the Slack username's match first", ask.blocks[1].elements.map((e) => [e.text.text, e.style || ""]), [["@jake", "primary"], ["@dana", ""]]);
  eq("pressing your name is acknowledged", (await press("cl_iam:jake", "jake")).status, 200);
  check("and links you", /You are \*@jake\*/.test((await slack()).responses.at(-1).text) && /\*@jake\* is <@U0JAKE>/.test((await command("who")).text));
  let mine = await command("");
  eq("/commentlayer lists both of jake's open notes", mine.text, "2 open notes for @jake");
  await addNote(page, "#fine", "@jake small print");
  s = await slack();
  eq("jake now gets a direct message, dana does not", s.dms.map((d) => d.channel), ["U0JAKE"]);
  const link = s.dms[0].blocks.at(-1).elements[0].text.match(/<([^|]+)\|/)[1];
  check("the message carries jake's own link", link.startsWith(`${API}/join#layer=${L.layerId}&key=`) && link.includes("&as=jake"), link);

  // jake opens that link in his own browser: it is the personal invite built earlier
  const jake = await persona("jake4");
  try {
    const jp = await jake.ctx.newPage();
    await jp.goto(link);
    await jp.waitForSelector("#invite-as");
    check("the link from Slack opens jake's invite", /@jake/.test(await jp.textContent("#invite-as")));
  } finally { await jake.close(); }

  // ── resolving on the page rewrites jake's message; nothing new is posted ──
  await slack({ clear: true });
  await page.click(`.cl-pin[data-id="${second.id}"]`);
  await page.click('.cl-actions button:has-text("Resolve")');
  await page.waitForSelector('.cl-toast:has-text("Marked resolved.")');
  s = await slack();
  eq("no new direct message or bot post for a resolve", s.dms.length + s.posts.length, 0);
  check("the channel, told by webhook, gets one line saying it was resolved and by whom", s.sent.length === 1 && /^:white_check_mark: Resolved in CommentLayer by Ann · /.test(s.sent[0].text) && /\/join#/.test(s.sent[0].text), JSON.stringify(s.sent.map((m) => m.text)));
  const small = (await api(L, "GET", "/comments")).body.find((c) => c.text.includes("small print"));
  eq("the note resolved had no direct message yet, so nothing to rewrite", s.updates.length, 0);
  await page.click(`.cl-pin[data-id="${small.id}"]`);
  await page.click('.cl-actions button:has-text("Resolve")');
  await page.waitForSelector(`.cl-pin.cl-resolved[data-id="${small.id}"]`);
  s = await slack();
  eq("jake's direct message is rewritten to say who resolved it", s.updates.map((u) => [u.channel, u.ts, u.blocks[1].elements[0].text]), [["D0JAKE", "1.1", "Resolved in CommentLayer by Ann"]]);
  await api(L, "PATCH", `/comments/${small.id}`, { resolved: false });
  await api(L, "PATCH", `/comments/${second.id}`, { resolved: false });
  check("/commentlayer layers shows the layer, its channel and counts", (await command("layers")).text === "1 layer is connected to this workspace:\n• *Slack &lt;app&gt; test* posts to #reviews · Round 1: 3 open", (await command("layers")).text);

  // ── with the bot added to the channel, the channel message updates too ──
  await slack({ clear: true, member: true });
  await addNote(page, "#buy-c", "@dana contact copy");
  s = await slack();
  eq("the bot posts the channel message itself, once", [s.posts.length, s.sent.length], [1, 0]);
  const third = (await api(L, "GET", "/comments")).body.find((c) => c.text.includes("contact copy"));
  await page.click(`.cl-pin[data-id="${third.id}"]`);
  await page.click('.cl-actions button:has-text("Resolve")');
  await page.waitForSelector(`.cl-pin.cl-resolved[data-id="${third.id}"]`);
  s = await slack();
  eq("and rewrites it when the note is resolved on the page", s.updates.map((u) => [u.channel, u.blocks[1].elements[0].text]), [["C0REVIEWS", "Resolved in CommentLayer by Ann"]]);
  await slack({ clear: true, member: false });

  // ── Resolve from Slack shows up on the page ──
  eq("pressing Mark resolved is acknowledged", (await press("cl_resolve", `${L.layerId}:${first.id}`)).status, 200);
  s = await slack();
  eq("the Slack message is rewritten with who resolved it", [s.responses.at(-1).replace_original, s.responses.at(-1).blocks[1].elements[0].text], [true, "Resolved by <@U0JAKE>"]);
  await page.reload();
  await page.waitForSelector(".cl-tab");
  await openDrawer(page);
  eq("the note is resolved in CommentLayer", (await api(L, "GET", "/comments")).body.find((c) => c.id === first.id).resolved, true);
  check("and the drawer shows it resolved", await page.$$eval(".cl-item", (n) => n.some((x) => /tighten/.test(x.textContent) && /is-resolved|resolved/i.test(x.className + x.textContent))));
  await page.screenshot({ path: SHOTS + "43-resolved-from-slack.png" });
  eq("/commentlayer drops it", (await command("")).text, "2 open notes for @jake");
  await press("cl_reopen", `${L.layerId}:${first.id}`, "U0DANA");
  eq("Reopen puts it back", (await command("")).text, "3 open notes for @jake");
  eq("a forged press changes nothing", (await fetch(API + "/slack/interact", { method: "POST", headers: { "X-Slack-Request-Timestamp": String(Math.floor(Date.now() / 1000)), "X-Slack-Signature": "v0=00" }, body: "payload=%7B%7D" })).status, 401);

  // ── summary, change channel, disconnect ──
  await slack({ clear: true });
  await menu(page);
  await page.click('.cl-menu-item:has-text("Post summary to Slack")');
  await page.waitForSelector('.cl-toast:has-text("Summary posted to Slack.")');
  s = await slack();
  check("the summary goes to the app's channel", s.sent.length === 1 && s.sent[0].url.endsWith("reviewssecret") && /3 open notes/.test(s.sent[0].text), JSON.stringify(s.sent));

  // ── a new round posts one line ──
  await slack({ clear: true });
  await page.keyboard.press("Escape");
  await openDrawer(page);
  page.once("dialog", (d) => d.accept("Round 2"));
  await page.click(".cl-round-new");
  await page.waitForFunction(() => /Round 2/.test(document.querySelector(".cl-drawer")?.textContent || ""));
  s = await slack();
  eq("starting a round tells the channel, in one line", s.sent.map((m) => [m.text, m.blocks]), [["*Slack &lt;app&gt; test* · *Round 2* has started. 3 notes are still open from Round 1.", null]].map(([t]) => [t, undefined]));
  await slack({ clear: true });

  await menu(page);
  [tab] = await Promise.all([ann.ctx.waitForEvent("page"), page.click('.cl-menu-item:has-text("Change Slack channel")')]);
  await tab.waitForURL(/__slack\/authorize/);
  await tab.selectOption("#channel", "design");
  await tab.click("#allow");
  await tab.waitForSelector("h1");
  await tab.close();
  await back(page);
  await page.waitForSelector('.cl-toast:has-text("#design in Acme")');
  eq("the layer now posts to the new channel", (await api(L, "GET", "/hook")).body.channel, "#design");
  check("handles stay linked across a channel change", /\*@jake\* is <@U0JAKE>/.test((await command("who")).text));

  await menu(page);
  page.once("dialog", (d) => d.dismiss());
  await page.click('.cl-menu-item:has-text("Disconnect Slack")');
  await page.waitForTimeout(300);
  eq("declining the confirmation keeps Slack connected", (await api(L, "GET", "/hook")).body.kind, "app");
  await menu(page);
  let asked = "";
  page.once("dialog", (d) => { asked = d.message(); d.accept(); });
  await page.click('.cl-menu-item:has-text("Disconnect Slack")');
  await page.waitForSelector('.cl-toast:has-text("Slack disconnected.")');
  check("the confirmation names the channel and says the app stays installed", /#design in Acme/.test(asked) && /stays in your Slack workspace/.test(asked), asked);
  await slack({ clear: true });
  await addNote(page, "#lede", "@jake after disconnect");
  s = await slack();
  eq("a disconnected layer sends Slack nothing", s.sent.length + s.dms.length, 0);
  check("and Slack can no longer list its notes", /No layer is connected/.test((await command("")).text));

  // ── reconnect, then the app is removed from Slack itself ──
  await menu(page);
  [tab] = await Promise.all([ann.ctx.waitForEvent("page"), page.click('.cl-menu-item:has-text("Add to Slack")')]);
  await tab.waitForURL(/__slack\/authorize/);
  await tab.click("#allow");
  await tab.waitForSelector("h1");
  await tab.close();
  await back(page);
  await page.waitForSelector('.cl-toast:has-text("#reviews in Acme")');
  eq("uninstall event accepted", (await signed("/slack/events", JSON.stringify({ type: "event_callback", team_id: "T0ACME", event: { type: "app_uninstalled" } }), "application/json")).status, 200);
  eq("the layer is disconnected by the uninstall", (await api(L, "GET", "/hook")).body.configured, false);
  await page.reload();
  await page.waitForSelector(".cl-tab");
  items = await menu(page);
  check("the overlay offers Add to Slack again", items.includes("Add to Slack") && !items.includes("Disconnect Slack"), JSON.stringify(items));

  // ── a reviewer who is not the admin ──
  const bob = await persona("bob4");
  try {
    const bj = await bob.ctx.newPage();
    await bj.goto(`${API}/join#layer=${L.layerId}&key=${L.key}&name=x&to=${encodeURIComponent(SITE + "/pricing")}`);
    await bj.click("#join-btn");
    await bj.waitForSelector("#joined-open:not([hidden])");
    const bp = await bob.ctx.newPage();
    await bp.goto(`${SITE}/pricing`);
    await start(bp, "Bob");
    const bi = await menu(bp);
    check("a reviewer is not offered any Slack setup", !bi.some((t) => /Slack/.test(t)), JSON.stringify(bi));
    eq("and the API refuses them", (await api(L, "POST", "/slack/start")).status, 403);
  } finally { check("no page errors (bob)", bob.errors.length === 0, bob.errors.join(" | ")); await bob.close(); }
  check("no page errors (ann)", ann.errors.length === 0, ann.errors.join(" | "));
} catch (e) { check("run completed", false, e.stack.split("\n").slice(0, 4).join(" / ")); } finally { await ann.close(); await slack({ app: false }); }
done();
