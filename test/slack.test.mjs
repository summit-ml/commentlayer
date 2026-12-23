import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker, { Layer } from "../worker/src/index.ts";
import { assignedMessage, directMessage, layersMessage, mineMessage, readState, roundMessage, settledMessage, signState, verifySlackRequest, welcomeMessage, whoMessage } from "../worker/src/slack.ts";

const SECRET = "signing-secret";
const CLIENT = { SLACK_CLIENT_ID: "111.222", SLACK_CLIENT_SECRET: "client-secret", SLACK_SIGNING_SECRET: SECRET };

// The Worker with Durable Objects stood in for, and a Slack that records what it is sent.
const boot = (extra = CLIENT) => {
  const env = { COMMENTS: { get: async () => null, put: async () => {}, delete: async () => {} }, STORE_URL: "https://store.test", ...extra };
  const objects = new Map();
  env.LAYERS = {
    idFromName: (n) => n,
    get: (name) => {
      if (!objects.has(name)) {
        const map = new Map();
        const storage = { map, get: async (k) => (map.has(k) ? structuredClone(map.get(k)) : undefined), put: async (k, v) => { map.set(k, structuredClone(v)); }, delete: async (k) => map.delete(k), deleteAll: async () => map.clear(), setAlarm: async () => {}, deleteAlarm: async () => {} };
        objects.set(name, { storage, layer: new Layer({ storage }, env) });
      }
      return { fetch: (req) => objects.get(name).layer.fetch(req) };
    },
  };
  const call = (method, path, { body, raw, key, token, admin, headers } = {}) =>
    worker.fetch(new Request(`https://cl.test${path}`, { method, redirect: "manual", headers: { "Content-Type": "application/json", ...(key ? { "X-Layer-Key": key } : {}), ...(token ? { "X-Comment-Token": token } : {}), ...(admin ? { "X-Comment-Admin": admin } : {}), ...headers }, body: raw !== undefined ? raw : body ? JSON.stringify(body) : undefined }), env);
  // A request the way Slack sends one: form-encoded (or JSON for events), signed over the exact bytes.
  const fromSlack = (path, raw, { secret = SECRET, at = Math.floor(Date.now() / 1000), type = "application/x-www-form-urlencoded", sign = raw } = {}) =>
    worker.fetch(new Request(`https://cl.test${path}`, { method: "POST", headers: { "Content-Type": type, "X-Slack-Request-Timestamp": String(at), "X-Slack-Signature": "v0=" + createHmac("sha256", secret).update(`v0:${at}:${sign}`).digest("hex") }, body: raw }), env);
  const command = (text, { team = "T0ACME", user = "U0JAKE", username = "" } = {}) => fromSlack("/slack/commands", new URLSearchParams({ team_id: team, user_id: user, user_name: username, command: "/commentlayer", text, response_url: "https://hooks.slack.com/commands/x" }).toString()).then((r) => r.json());
  const press = (action_id, value, { team = "T0ACME", user = "U0JAKE", username = "", response_url = "https://hooks.slack.com/actions/T0ACME/1/abc" } = {}) =>
    fromSlack("/slack/interact", new URLSearchParams({ payload: JSON.stringify({ type: "block_actions", team: { id: team }, user: { id: user, username }, response_url, actions: [{ action_id, value }] }) }).toString());
  return { env, call, objects, fromSlack, command, press };
};

const withSlack = async (run, opts = {}) => {
  const real = globalThis.fetch;
  const slack = { hooks: [], dms: [], posts: [], updates: [], member: false, oauth: [], responses: [], other: [], grant: { ok: true, access_token: "xoxb-SECRET-TOKEN", token_type: "bot", scope: "incoming-webhook,chat:write,commands,channels:join", bot_user_id: "U0BOT", app_id: "A0APP", team: { id: "T0ACME", name: "Acme" }, enterprise: null, is_enterprise_install: false, incoming_webhook: { channel: "#reviews", channel_id: "C0REV", configuration_url: "https://acme.slack.com/services/B0", url: "https://hooks.slack.com/services/T0ACME/B0/webhooksecret" } }, dmError: "", hookStatus: 200, ...opts };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url === "https://slack.com/api/oauth.v2.access") { slack.oauth.push({ auth: init.headers.Authorization, body: Object.fromEntries(new URLSearchParams(String(init.body))) }); return Response.json(slack.grant); }
    if (url === "https://slack.com/api/chat.postMessage") {
      const m = { auth: init.headers.Authorization, ...JSON.parse(init.body) };
      // A channel takes the bot's messages only once the bot has been added to it; a person always can be messaged.
      if (m.channel.startsWith("C")) { if (!slack.member) return Response.json({ ok: false, error: "not_in_channel" }); slack.posts.push(m); return Response.json({ ok: true, channel: m.channel, ts: `9.${slack.posts.length}` }); }
      slack.dms.push(m);
      return Response.json(slack.dmError ? { ok: false, error: slack.dmError } : { ok: true, channel: "D" + m.channel.slice(1), ts: `1.${slack.dms.length}` });
    }
    // Only a public channel lets the bot add itself; the stand-in's channel is private unless a test says otherwise.
    if (url === "https://slack.com/api/conversations.join") { const m = JSON.parse(init.body); slack.joins = [...(slack.joins ?? []), { auth: init.headers.Authorization, ...m }]; if (!slack.public) return Response.json({ ok: false, error: slack.joinError || "method_not_supported_for_channel_type" }); const was = slack.member; slack.member = true; return Response.json({ ok: true, channel: { id: m.channel, is_member: true }, ...(was ? { warning: "already_in_channel" } : {}) }); }
    if (url === "https://slack.com/api/chat.update") { slack.updates.push({ auth: init.headers.Authorization, ...JSON.parse(init.body) }); return Response.json({ ok: true }); }
    if (url.startsWith("https://hooks.slack.com/services/")) { slack.hooks.push({ url, ...JSON.parse(init.body) }); return new Response(slack.hookStatus === 200 ? "ok" : "no_service", { status: slack.hookStatus }); }
    if (url.startsWith("https://hooks.slack.com/")) { slack.responses.push({ url, ...JSON.parse(init.body) }); return new Response("ok"); }
    slack.other.push(url);
    return new Response("unexpected", { status: 500 });
  };
  try { return await run(slack); } finally { globalThis.fetch = real; }
};

const note = (text, extra = {}) => ({ page: "example.com/pricing", selector: "h1", x: 0.1, y: 0.1, author: "Ann", text, ...extra });
const mint = async (call, name = "Redesign") => (await call("POST", "/api/layers", { body: { name } })).json();
// The whole install, the way a browser goes through it: start (admin), out to Slack with a cookie, back with a code.
const install = async (call, layer) => {
  const { url } = await (await call("POST", `/api/l/${layer.id}/slack/start`, { key: layer.key, admin: layer.adminKey })).json();
  const out = await call("GET", new URL(url).pathname + new URL(url).search);
  const cookie = out.headers.get("set-cookie").split(";")[0];
  const state = new URL(out.headers.get("location")).searchParams.get("state");
  return { url, out, cookie, state, back: await call("GET", `/slack/oauth?code=CODE1&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie } }) };
};
// Where an "Open the page" link leads, taken apart.
const opens = (url) => { const u = new URL(url); const q = new URLSearchParams(u.hash.slice(1)); return { page: u.origin + u.pathname, layer: q.get("layer"), key: q.get("key"), as: q.get("as"), to: q.get("to"), note: q.get("note") }; };
const buttons = (message) => message.blocks.find((b) => b.type === "actions").elements;

test("a request is Slack's only with the right signature over the exact body, within five minutes", async () => {
  const at = 1_800_000_000;
  const raw = "token=x&team_id=T1&text=hello+world";
  const sig = "v0=" + createHmac("sha256", SECRET).update(`v0:${at}:${raw}`).digest("hex");
  const headers = (s = sig, t = at) => new Headers({ "X-Slack-Signature": s, "X-Slack-Request-Timestamp": String(t) });
  assert.equal(await verifySlackRequest(SECRET, headers(), raw, at * 1000), true);
  assert.equal(await verifySlackRequest(SECRET, headers(), raw, (at + 299) * 1000), true);
  assert.equal(await verifySlackRequest(SECRET, headers(), raw, (at + 301) * 1000), false, "too old");
  assert.equal(await verifySlackRequest(SECRET, headers(), raw, (at - 301) * 1000), false, "from the future");
  assert.equal(await verifySlackRequest(SECRET, headers(), raw + "&x=1", at * 1000), false, "body changed");
  assert.equal(await verifySlackRequest("other", headers(), raw, at * 1000), false, "wrong secret");
  assert.equal(await verifySlackRequest(SECRET, headers(sig.slice(0, -1) + (sig.endsWith("0") ? "1" : "0")), raw, at * 1000), false);
  assert.equal(await verifySlackRequest(SECRET, headers(sig.slice(3)), raw, at * 1000), false, "no v0= prefix");
  assert.equal(await verifySlackRequest(SECRET, new Headers(), raw, at * 1000), false, "no headers");
  assert.equal(await verifySlackRequest("", headers(), raw, at * 1000), false, "no secret configured");
  assert.equal(await verifySlackRequest(SECRET, headers(sig, "abc"), raw, at * 1000), false);
});

test("an install state names its layer, lasts ten minutes, and cannot be altered or reused under another secret", async () => {
  const now = 1_800_000_000_000;
  const state = await signState("s3cret", "layer123456", "nonce", now);
  assert.deepEqual(await readState("s3cret", state, now + 599_000), { layerId: "layer123456", nonce: "nonce" });
  assert.equal(await readState("s3cret", state, now + 601_000), null, "expired");
  assert.equal(await readState("other", state, now), null);
  const [payload, sig] = state.split(".");
  const forged = btoa(JSON.stringify({ l: "otherlayer01", n: "nonce", e: now + 600_000 })).replace(/=+$/, "");
  assert.equal(await readState("s3cret", `${forged}.${sig}`, now), null, "payload swapped");
  assert.equal(await readState("s3cret", `${payload}.${sig}.x`, now), null);
  for (const junk of ["", ".", "a.b", payload, `${payload}.`]) assert.equal(await readState("s3cret", junk, now), null, junk);
});

test("only the admin can start an install, and it goes to Slack with the three scopes and a cookie", async () => {
  const { call } = boot();
  const layer = await mint(call);
  assert.equal((await call("POST", `/api/l/${layer.id}/slack/start`, { key: layer.key })).status, 403);
  assert.equal((await call("POST", `/api/l/${layer.id}/slack/start`, { admin: layer.adminKey })).status, 403, "the invite key is still needed");
  assert.deepEqual(await (await call("GET", `/api/l/${layer.id}/hook`, { key: layer.key })).json(), { configured: false, kind: null, app: true, channel: null, team: null });
  await withSlack(async (slack) => {
    const { url, out } = await install(call, layer);
    assert.match(url, /^https:\/\/cl\.test\/slack\/install\?state=/);
    assert.equal(out.status, 302);
    const to = new URL(out.headers.get("location"));
    assert.equal(to.origin + to.pathname, "https://slack.com/oauth/v2/authorize");
    assert.equal(to.searchParams.get("client_id"), "111.222");
    assert.equal(to.searchParams.get("scope"), "incoming-webhook,chat:write,commands,channels:join");
    assert.equal(to.searchParams.get("redirect_uri"), "https://cl.test/slack/oauth");
    assert.match(out.headers.get("set-cookie"), /^cl_slack=[A-Za-z0-9_-]+; Path=\/slack; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
    assert.equal((await call("GET", "/slack/install?state=nonsense")).status, 400);
    assert.equal(slack.other.length, 0);
  });
});

test("the install finishes only for the browser that started it, and the bot token never leaves the Worker", async () => {
  const { call, objects } = boot();
  const layer = await mint(call);
  await withSlack(async (slack) => {
    await call("POST", `/api/l/${layer.id}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: "https://hooks.slack.com/services/T000/B000/abcdefghijklmnop" } });
    slack.hooks.length = 0;
    const { state, cookie } = await install(call, layer);
    // (install() already came back once, successfully; these check the refusals on fresh attempts)
    assert.equal((await call("GET", `/slack/oauth?code=C&state=${encodeURIComponent(state)}`)).status, 400, "no cookie");
    assert.equal((await call("GET", `/slack/oauth?code=C&state=${encodeURIComponent(state)}`, { headers: { Cookie: "cl_slack=someoneelse" } })).status, 400, "another browser's cookie");
    assert.equal((await call("GET", `/slack/oauth?code=C&state=${encodeURIComponent(state + "x")}`, { headers: { Cookie: cookie } })).status, 400, "state altered");
    assert.equal((await call("GET", `/slack/oauth?state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie } })).status, 400, "no code");
    const denied = await call("GET", `/slack/oauth?error=access_denied&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie } });
    assert.match(await denied.text(), /cancelled in Slack/);
    assert.equal(slack.oauth.length, 1, "only the genuine return reached Slack");
    assert.equal(slack.oauth[0].auth, "Basic " + btoa("111.222:client-secret"));
    assert.deepEqual(slack.oauth[0].body, { code: "CODE1", redirect_uri: "https://cl.test/slack/oauth" });
    assert.equal(slack.hooks.length, 1, "one welcome message, to the channel picked in Slack");
    assert.equal(slack.hooks[0].url, "https://hooks.slack.com/services/T0ACME/B0/webhooksecret");

    const status = await (await call("GET", `/api/l/${layer.id}/hook`, { key: layer.key })).json();
    assert.deepEqual(status, { configured: true, kind: "app", app: true, channel: "#reviews", team: "Acme" });
    assert.equal(objects.get(layer.id).storage.map.get("hook"), undefined, "the pasted webhook is replaced");
    assert.equal(objects.get("slack-team:T0ACME").storage.map.get("team").token, "xoxb-SECRET-TOKEN");
    assert.equal(objects.get(layer.id).storage.map.get("slack").token, undefined, "the layer does not hold the token");
    for (const path of [`/api/l/${layer.id}/hook`, `/api/l/${layer.id}/comments`, `/api/l/${layer.id}/versions`, `/api/layers/${layer.id}`]) {
      const text = await (await call("GET", path, { key: layer.key, admin: layer.adminKey })).text();
      assert.ok(!/xoxb|webhooksecret/.test(text), path);
    }
    assert.equal((await call("POST", `/api/l/${layer.id}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: "https://hooks.slack.com/services/T000/B000/abcdefghijklmnop" } })).status, 409, "no webhook on top of the app");
  });
});

test("install results a person can act on: page text, org installs refused, Slack errors explained", async () => {
  for (const [grant, expected] of [
    [{ ok: false, error: "invalid_code" }, /install link expired/],
    [{ ok: false, error: "bad_redirect_uri" }, /Slack refused the install \(bad_redirect_uri\)/],
    [{ ok: true, access_token: "xoxb-1", is_enterprise_install: true, team: null, enterprise: { id: "E1" }, incoming_webhook: { url: "https://hooks.slack.com/services/a/b/c", channel_id: "C1" } }, /one workspace at a time/],
    [{ ok: true, access_token: "xoxb-1", team: { id: "T1", name: "<script>alert(1)</script>" } }, /didn't return a channel/],
  ]) {
    const { call, objects } = boot();
    const layer = await mint(call);
    await withSlack(async () => {
      const { back } = await install(call, layer);
      assert.equal(back.status, 400);
      const html = await back.text();
      assert.match(html, expected);
      assert.ok(!html.includes("<script>"));
      assert.equal(objects.get(layer.id).storage.map.get("slack"), undefined);
      assert.equal((await (await call("GET", `/api/l/${layer.id}/hook`, { key: layer.key })).json()).configured, false);
    }, { grant });
  }
  // the success page escapes names that came from Slack and from the layer
  const { call } = boot();
  const layer = await mint(call, "Site <b>v2</b>");
  await withSlack(async (slack) => {
    const { back } = await install(call, layer);
    assert.equal(back.status, 200);
    const html = await back.text();
    assert.match(html, /Site &lt;b&gt;v2&lt;\/b&gt; now posts new assignments to #reviews in A&amp;B &lt;i&gt;/);
    assert.match(back.headers.get("set-cookie"), /cl_slack=; Path=\/slack; Max-Age=0/);
    assert.equal(slack.hooks.length, 1);
  }, { grant: { ok: true, access_token: "xoxb-1", bot_user_id: "U0BOT", team: { id: "T0ACME", name: "A&B <i>" }, incoming_webhook: { channel: "#reviews", channel_id: "C0REV", url: "https://hooks.slack.com/services/T0ACME/B0/x" } } });
});

test("a channel Slack no longer accepts is not connected", async () => {
  const { call, objects } = boot();
  const layer = await mint(call);
  await withSlack(async () => {
    const { back } = await install(call, layer);
    assert.equal(back.status, 400);
    assert.equal(objects.get("slack-team:T0ACME"), undefined, "nothing was stored for the workspace");
  }, { hookStatus: 404 });
});

test("an assignment posts to the channel with buttons, and messages only the people who linked their handle", async () => {
  const { call, command } = boot();
  const layer = await mint(call, "Redesign <v2>");
  const base = `/api/l/${layer.id}`;
  await withSlack(async (slack) => {
    await install(call, layer);
    slack.hooks.length = 0;
    const made = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake and @design: the <b>button</b> wraps") })).json();
    assert.equal(slack.hooks.length, 1);
    const m = slack.hooks[0];
    assert.equal(m.unfurl_links, false);
    assert.equal(m.unfurl_media, false);
    assert.match(m.text, /^\*Redesign &lt;v2&gt;\* · Ann assigned \*@jake\*, \*@design\*/);
    assert.ok(m.blocks[0].text.text.includes("> @jake and @design: the &lt;b&gt;button&lt;/b&gt; wraps"));
    assert.deepEqual(buttons(m).map((b) => [b.action_id, b.value ?? opens(b.url)]), [["cl_open", { page: "https://cl.test/join", layer: layer.id, key: layer.key, as: null, to: `https://example.com/pricing#cl-${made.id}`, note: made.id }], ["cl_resolve", `${layer.id}:${made.id}`]]);
    assert.equal(slack.dms.length, 0, "nobody has said which handle is theirs");

    assert.match((await command("iam jake")).text, /You are \*@jake\*/);
    const second = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake @design second") })).json();
    assert.equal(slack.dms.length, 1, "jake is linked, design is not");
    const dm = slack.dms[0];
    assert.equal(dm.channel, "U0JAKE");
    assert.equal(dm.auth, "Bearer xoxb-SECRET-TOKEN");
    assert.equal(dm.unfurl_links, false);
    assert.match(dm.text, /^\*Ann\* assigned you \(\*@jake\*\) a note on \*Redesign &lt;v2&gt;\*/);
    assert.deepEqual(buttons(dm).map((b) => b.action_id), ["cl_open", "cl_resolve"]);
    const link = new URL(dm.blocks.at(-1).elements[0].text.match(/<([^|]+)\|/)[1]);
    const p = new URLSearchParams(link.hash.slice(1));
    assert.deepEqual([link.origin + link.pathname, p.get("layer"), p.get("key"), p.get("as"), p.get("to")], ["https://cl.test/join", layer.id, layer.key, "jake", "https://example.com/pricing#cl-as=jake"]);

    // reassigning from a note: only the person newly added hears about it
    await command("link design <@U0DANA|dana>");
    await call("PATCH", `${base}/comments/${second.id}`, { key: layer.key, token: "bob", body: { assignees: ["jake", "design", "qa"], by: "Bob" } });
    assert.equal(slack.dms.length, 1, "jake and design were already on it; qa is not linked");
    await call("PATCH", `${base}/comments/${made.id}`, { key: layer.key, token: "bob", body: { assignees: ["design"], by: "Bob" } });
    assert.equal(slack.dms.length, 1, "nobody new");
    const third = await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@design third") });
    assert.equal(third.status, 201);
    assert.equal(slack.dms.at(-1).channel, "U0DANA");
    assert.equal(slack.other.length, 0);
  });
});

test("Slack failing never fails or loses a note", async () => {
  const { call, command } = boot();
  const layer = await mint(call);
  await withSlack(async (slack) => {
    await install(call, layer);
    await command("iam jake");
    await command("link design <@U0DANA>");
    slack.dmError = "token_revoked";
    slack.hookStatus = 404;
    const res = await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note("@design @jake while Slack is gone") });
    assert.equal(res.status, 201);
    assert.equal(slack.dms.length, 1, "stops at the first sign the token is dead");
  });
  const real = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("network down"); };
  try { assert.equal((await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note("@jake offline") })).status, 201); } finally { globalThis.fetch = real; }
  assert.equal((await (await call("GET", `/api/l/${layer.id}/comments`, { key: layer.key })).json()).length, 2);
});

test("Slack's routes refuse anything unsigned, stale, or signed with another secret", async () => {
  const { call, fromSlack, objects } = boot();
  const layer = await mint(call);
  await withSlack(async (slack) => {
    await install(call, layer);
    const made = await (await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note("@jake one") })).json();
    const press = new URLSearchParams({ payload: JSON.stringify({ type: "block_actions", team: { id: "T0ACME" }, user: { id: "U0JAKE" }, response_url: "https://hooks.slack.com/actions/1", actions: [{ action_id: "cl_resolve", value: `${layer.id}:${made.id}` }] }) }).toString();
    const uninstall = JSON.stringify({ type: "event_callback", team_id: "T0ACME", event: { type: "app_uninstalled" } });
    for (const path of ["/slack/commands", "/slack/interact", "/slack/events"]) {
      const raw = path === "/slack/events" ? uninstall : path === "/slack/interact" ? press : "team_id=T0ACME&user_id=U0JAKE&text=iam+mallory";
      assert.equal((await call("POST", path, { headers: { "Content-Type": "text/plain" }, body: undefined })).status, 401, path + " unsigned");
      assert.equal((await fromSlack(path, raw, { secret: "guess" })).status, 401, path + " wrong secret");
      assert.equal((await fromSlack(path, raw, { at: Math.floor(Date.now() / 1000) - 400 })).status, 401, path + " replayed later");
      assert.equal((await fromSlack(path, raw, { sign: raw + " " })).status, 401, path + " body differs from what was signed");
    }
    assert.equal((await (await call("GET", `/api/l/${layer.id}/comments`, { key: layer.key })).json())[0].resolved, false);
    assert.deepEqual(objects.get("slack-team:T0ACME").storage.map.get("team").people, {});
    assert.equal(objects.get(layer.id).storage.map.get("slack").teamId, "T0ACME");
    assert.equal(slack.responses.length, 0);
  });
});

test("/commentlayer: linking handles, and a person's open notes across the workspace's layers", async () => {
  const { call, command, fromSlack } = boot();
  const a = await mint(call, "Site A");
  const b = await mint(call, "Site B");
  await withSlack(async (slack) => {
    assert.match((await command("")).text, /No layer is connected to this workspace yet/);
    assert.match((await command("help")).text, /CommentLayer in Slack/);
    await install(call, a);
    await install(call, b);
    assert.equal((await fromSlack("/slack/commands", "ssl_check=1")).status, 200);

    assert.match((await command("")).text, /I don't know which handle is yours yet/);
    assert.match((await command("iam")).text, /A handle is letters/);
    assert.match((await command("iam jake smith!")).text, /You are \*@jake\*/, "extra words after the handle are ignored");
    assert.match((await command("iam not/valid")).text, /A handle is letters/);
    assert.match((await command("link dana")).text, /Mention the person to link/);
    assert.match((await command("link dana @dana")).text, /Mention the person to link/, "a plain @name is not a person Slack identified");
    assert.match((await command("link Design <@U0DANA|dana>")).text, /\*@design\* is now <@U0DANA>/);
    assert.match((await command("iam jk")).text, /You are \*@jk\*/);
    assert.equal((await command("who")).text, "*@design* is <@U0DANA>\n*@jake* is <@U0JAKE>\n*@jk* is <@U0JAKE>");
    assert.match((await command("unlink nobody")).text, /isn't linked to anyone/);
    assert.match((await command("unlink jk")).text, /no longer linked/);
    assert.match((await command("frobnicate")).text, /CommentLayer in Slack/);
    assert.match((await command("mine")).text, /Nothing open is assigned to \*@jake\*/);

    const one = await (await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: note("@jake fix A") })).json();
    await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: note("@design not jake's") });
    const done = await (await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: note("@jake already done") })).json();
    await call("PATCH", `/api/l/${a.id}/comments/${done.id}`, { key: a.key, token: "ann", body: { resolved: true } });
    const two = await (await call("POST", `/api/l/${b.id}/comments`, { key: b.key, token: "ann", body: note("@jake fix B", { page: "b.example/" }) })).json();
    const mine = await command("");
    assert.equal(mine.response_type, "ephemeral");
    assert.equal(mine.text, "2 open notes for @jake");
    const sections = mine.blocks.filter((x) => x.type === "section").map((x) => x.text.text);
    assert.equal(sections[0], "2 open notes for *@jake*");
    assert.ok(sections[1].startsWith("*Site A* · Ann\n") && sections[1].includes("> @jake fix A"));
    assert.ok(sections[2].startsWith("*Site B* · Ann\n") && sections[2].includes(encodeURIComponent(`https://b.example/#cl-${two.id}`)) && sections[2].includes("|b.example/>"));
    assert.deepEqual(mine.blocks.filter((x) => x.type === "actions").map((x) => x.elements.at(-1).value), [`${a.id}:${one.id}`, `${b.id}:${two.id}`]);
    assert.match((await command("", { user: "U0DANA" })).text, /1 open note for @design/);
    assert.match((await command("", { user: "U0NEW" })).text, /I don't know which handle is yours/);
    assert.match((await command("", { team: "T0OTHER" })).text, /No layer is connected/);
    assert.match((await command("iam jake", { team: "T0OTHER", user: "U0EVE" })).text, /No layer is connected/, "another workspace cannot claim a handle here");

    // a new round: last round's notes are no longer "open for you"
    await call("POST", `/api/l/${a.id}/versions`, { key: a.key, admin: a.adminKey, body: { label: "Round 2" } });
    assert.equal((await command("")).text, "1 open note for @jake");
    assert.equal(slack.other.length, 0);
  });
});

test("more notes than fit in one Slack message are counted, not dropped silently", async () => {
  const { call, command } = boot();
  const layer = await mint(call);
  await withSlack(async () => {
    await install(call, layer);
    await command("iam jake");
    for (let n = 0; n < 24; n++) await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note(`@jake note ${n}`) });
    const mine = await command("");
    assert.equal(mine.text, "24 open notes for @jake");
    assert.ok(mine.blocks.length <= 50, String(mine.blocks.length));
    assert.equal(mine.blocks.filter((x) => x.type === "actions").length, 20);
    assert.match(mine.blocks.at(-1).elements[0].text, /and 4 more/);
  });
});

test("Mark resolved and Reopen in Slack change the note and rewrite the message", async () => {
  const { call, press, command } = boot();
  const layer = await mint(call);
  const other = await mint(call, "Not connected");
  await withSlack(async (slack) => {
    await install(call, layer);
    // both people here have said who they are, so this test sees only the note's own messages
    await command("iam jake");
    await command("iam dana", { user: "U0DANA" });
    slack.dms.length = 0;
    const made = await (await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note("@jake fix <this>") })).json();
    const stray = await (await call("POST", `/api/l/${other.id}/comments`, { key: other.key, token: "ann", body: note("@jake elsewhere") })).json();
    const read = async (l = layer) => (await (await call("GET", `/api/l/${l.id}/comments`, { key: l.key })).json())[0];

    assert.equal((await press("cl_resolve", `${layer.id}:${made.id}`)).status, 200);
    assert.equal((await read()).resolved, true);
    const r = slack.responses.at(-1);
    assert.equal(r.url, "https://hooks.slack.com/actions/T0ACME/1/abc");
    assert.equal(r.replace_original, true);
    assert.equal(r.blocks[1].elements[0].text, "Resolved by <@U0JAKE>");
    assert.ok(r.blocks[0].text.text.includes("for *@jake*") && r.blocks[0].text.text.includes("> @jake fix &lt;this&gt;"));
    assert.deepEqual(buttons(r).map((b) => b.action_id), ["cl_open", "cl_reopen"]);

    await press("cl_resolve", `${layer.id}:${made.id}`);
    assert.equal((await read()).resolved, true, "pressing twice is harmless");
    await press("cl_reopen", `${layer.id}:${made.id}`, { user: "U0DANA" });
    assert.equal((await read()).resolved, false);
    assert.equal(slack.responses.at(-1).blocks[1].elements[0].text, "Reopened by <@U0DANA>");
    assert.deepEqual(buttons(slack.responses.at(-1)).map((b) => b.action_id), ["cl_open", "cl_resolve"]);

    // presses that must change nothing
    const before = slack.responses.length;
    await press("cl_resolve", `${layer.id}:${made.id}`, { team: "T0OTHER" });
    assert.match(slack.responses.at(-1).text, /no longer connected to this Slack workspace/);
    assert.equal(slack.responses.at(-1).replace_original, false);
    await press("cl_resolve", `${other.id}:${stray.id}`);
    assert.match(slack.responses.at(-1).text, /no longer connected/, "a layer this workspace was never given");
    await press("cl_resolve", `${layer.id}:00000000-0000-0000-0000-000000000000`);
    assert.match(slack.responses.at(-1).text, /deleted in CommentLayer/);
    assert.equal(slack.responses.length, before + 3);
    // names of objects that are not layers: answered like any layer that does not exist, and nothing in them changes
    for (const value of [`slack-team:T0ACME:${made.id}`, `single-tenant:${made.id}`]) {
      await press("cl_resolve", value);
      assert.match(slack.responses.pop().text, /doesn't exist or has expired/, value);
    }
    for (const value of ["", "nolayer", `../etc:${made.id}`, `${layer.id}`]) await press("cl_resolve", value);
    await press("cl_open", `${layer.id}:${made.id}`);
    await press("cl_delete_everything", `${layer.id}:${made.id}`);
    await press("cl_resolve", `${layer.id}:${made.id}`, { response_url: "https://evil.test/collect" });
    assert.equal((await read()).resolved, true, "the press itself was genuine, so the note is resolved");
    assert.equal(slack.responses.length, before + 3, "nothing was posted for junk values, link buttons, unknown actions, or to a host that isn't Slack");
    assert.equal(slack.other.length, 0);
    assert.equal((await read(other)).resolved, false);
  });
});

test("removing the app from Slack forgets the workspace and quiets its layers", async () => {
  const { call, fromSlack, command, objects } = boot();
  const a = await mint(call, "Site A");
  const b = await mint(call, "Site B");
  await withSlack(async (slack) => {
    await install(call, a);
    await install(call, b);
    await command("iam jake");
    const event = (body) => fromSlack("/slack/events", JSON.stringify(body), { type: "application/json" });
    const hello = await event({ type: "url_verification", challenge: "abc123", token: "x" });
    assert.equal(await hello.text(), "abc123");
    assert.equal((await event({ type: "event_callback", team_id: "T0ACME", event: { type: "tokens_revoked", tokens: { oauth: ["U1"], bot: [] } } })).status, 200);
    assert.equal((await event({ type: "event_callback", team_id: "T0ACME", event: { type: "message" } })).status, 200);
    assert.equal((await event({ type: "event_callback", team_id: "../x", event: { type: "app_uninstalled" } })).status, 200);
    assert.equal((await (await call("GET", `/api/l/${a.id}/hook`, { key: a.key })).json()).kind, "app", "a user token being revoked, or another event, changes nothing");

    assert.equal((await event({ type: "event_callback", team_id: "T0ACME", event: { type: "app_uninstalled" } })).status, 200);
    assert.equal(objects.get("slack-team:T0ACME").storage.map.size, 0, "token and links are gone");
    for (const l of [a, b]) assert.deepEqual(await (await call("GET", `/api/l/${l.id}/hook`, { key: l.key })).json(), { configured: false, kind: null, app: true, channel: null, team: null });
    slack.hooks.length = 0;
    assert.equal((await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: note("@jake after uninstall") })).status, 201);
    assert.equal(slack.hooks.length + slack.dms.length, 0);
    assert.match((await command("")).text, /No layer is connected/);
    assert.equal((await event({ type: "event_callback", team_id: "T0ACME", event: { type: "tokens_revoked", tokens: { bot: ["U0BOT"] } } })).status, 200, "the second event for the same removal is harmless");
  });
});

test("a layer can leave Slack, move workspace, or be deleted without leaving traces in the workspace", async () => {
  const { call, command, objects } = boot();
  const a = await mint(call, "Site A");
  const b = await mint(call, "Site B");
  const team = (id = "T0ACME") => objects.get(`slack-team:${id}`).storage.map.get("team");
  await withSlack(async (slack) => {
    await install(call, a);
    await install(call, b);
    await command("iam jake");
    assert.deepEqual(Object.keys(team().layers).sort(), [a.id, b.id].sort());

    assert.equal((await call("POST", `/api/l/${a.id}/hook`, { key: a.key, body: { url: "" } })).status, 403, "only the admin disconnects");
    assert.equal((await (await call("POST", `/api/l/${a.id}/hook`, { key: a.key, admin: a.adminKey, body: { url: "" } })).json()).configured, false);
    assert.deepEqual(Object.keys(team().layers), [b.id]);
    assert.deepEqual(team().people, { jake: "U0JAKE" }, "the workspace keeps its links for its other layers");
    slack.hooks.length = 0;
    await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: note("@jake quiet") });
    assert.equal(slack.hooks.length + slack.dms.length, 0);

    // B moves to another workspace
    slack.grant = { ...slack.grant, team: { id: "T0BETA", name: "Beta" }, access_token: "xoxb-BETA", incoming_webhook: { channel: "#beta", channel_id: "C0B", url: "https://hooks.slack.com/services/T0BETA/B1/betasecret" } };
    await install(call, b);
    assert.deepEqual(Object.keys(team().layers), []);
    assert.deepEqual(Object.keys(team("T0BETA").layers), [b.id]);
    assert.deepEqual(await (await call("GET", `/api/l/${b.id}/hook`, { key: b.key })).json(), { configured: true, kind: "app", app: true, channel: "#beta", team: "Beta" });
    const made = await (await call("POST", `/api/l/${b.id}/comments`, { key: b.key, token: "ann", body: note("@jake in beta") })).json();
    assert.equal(slack.hooks.at(-1).url, "https://hooks.slack.com/services/T0BETA/B1/betasecret");
    assert.equal(slack.dms.length, 0, "jake linked himself in Acme, not in Beta");
    assert.equal((await call("DELETE", `/api/layers/${b.id}`, { admin: b.adminKey })).status, 204);
    assert.deepEqual(Object.keys(team("T0BETA").layers), []);
    assert.ok(made.id);
  });
});

test("the round summary goes to the app's channel, and the hourly cap still holds", async () => {
  const { call } = boot();
  const layer = await mint(call);
  await withSlack(async (slack) => {
    await install(call, layer);
    await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note("@jake one") });
    slack.hooks.length = 0;
    assert.deepEqual(await (await call("POST", `/api/l/${layer.id}/hook/summary`, { key: layer.key, body: {} })).json(), { ok: true, people: 1, open: 1 });
    assert.equal(slack.hooks[0].url, "https://hooks.slack.com/services/T0ACME/B0/webhooksecret");
    assert.match(slack.hooks[0].text, /^\*Redesign\* · Round 1: 1 open note\n• \*@jake\*: 1 open · <https:\/\/cl\.test\/join#layer=/);
    slack.hooks.length = 0;
    for (let n = 0; n < 62; n++) await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note(`@jake ${n}`) });
    assert.equal(slack.hooks.length, 58, "60 an hour, less the first note and the summary");
    assert.equal((await call("POST", `/api/l/${layer.id}/hook/summary`, { key: layer.key, body: {} })).status, 429);
  });
});

test("the operations this Worker keeps for itself cannot be reached from outside", async () => {
  const { call, objects } = boot();
  const layer = await mint(call);
  await withSlack(async () => {
    await install(call, layer);
    for (const path of ["/team/slack-team:T0ACME", "/slack/team", `/api/l/slack-team:T0ACME/comments`, `/api/layers/slack-team:T0ACME`, `/api/l/${layer.id}/team`, `/api/l/${layer.id}/slack`, `/api/l/${layer.id}/slack/attach`]) {
      const res = await call("POST", path, { key: layer.key, admin: layer.adminKey, body: { do: "uninstall" } });
      assert.ok([401, 404].includes(res.status), `${path} → ${res.status}`);
    }
    assert.equal(objects.get("slack-team:T0ACME").storage.map.get("team").token, "xoxb-SECRET-TOKEN");
    assert.equal(objects.get(layer.id).storage.map.get("slack").teamId, "T0ACME");
  });
});

test("the welcome card is short, says how to use the channel, and is not repeated for the same channel", async () => {
  const { call } = boot();
  const layer = await mint(call, "Site <v2>");
  await withSlack(async (slack) => {
    await install(call, layer);
    const card = slack.hooks[0];
    assert.equal(card.blocks.length, 3);
    assert.equal(card.unfurl_links, false);
    const text = card.blocks.map((b) => b.text?.text ?? b.elements[0].text).join("\n");
    assert.match(text, /CommentLayer is connected to Site &lt;v2&gt;/);
    for (const part of ["*Open the page*", "*Mark resolved*", "`/commentlayer`", "`/commentlayer layers`", "asks which name is yours", "`/commentlayer help`", "Add <@U0BOT> to this channel"]) assert.ok(text.includes(part), part);
    assert.ok(text.length < 900, `the whole card is ${text.length} characters`);
    assert.ok(!card.text.includes("<v2>"), "the notification text is escaped too");

    await install(call, layer);
    assert.equal(slack.hooks[1].blocks, undefined, "same channel again: one line, no card");
    assert.match(slack.hooks[1].text, /connected to \*Site &lt;v2&gt;\* again/);

    slack.grant = { ...slack.grant, incoming_webhook: { channel: "#design", channel_id: "C0DES", url: "https://hooks.slack.com/services/T0ACME/B1/designsecret" } };
    await install(call, layer);
    assert.equal(slack.hooks[2].url, "https://hooks.slack.com/services/T0ACME/B1/designsecret");
    assert.equal(slack.hooks[2].blocks.length, 3, "a new channel gets the card");
  });
});

test("/commentlayer layers lists what the workspace has connected, and nothing from anywhere else", async () => {
  const { call, command } = boot();
  const a = await mint(call, "Zeta & co");
  const b = await mint(call, "Alpha");
  const c = await mint(call, "Not connected");
  await withSlack(async () => {
    await install(call, a);
    await install(call, b);
    await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: note("@jake one") });
    await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: note("nobody's") });
    await call("POST", `/api/l/${c.id}/comments`, { key: c.key, token: "ann", body: note("@jake elsewhere") });
    await call("POST", `/api/l/${b.id}/versions`, { key: b.key, admin: b.adminKey, body: { label: "Round 2" } });
    const r = await command("layers");
    assert.equal(r.response_type, "ephemeral");
    assert.equal(r.text, "2 layers are connected to this workspace:\n• *Alpha* posts to #reviews · Round 2: 0 open\n• *Zeta &amp; co* posts to #reviews · Round 1: 2 open, 1 of them unassigned");
    assert.ok(!/[A-Za-z0-9_-]{20,}/.test(r.text.replace(/connected|workspace/g, "")), "no layer ids or keys");
    assert.match((await command("layers", { team: "T0OTHER" })).text, /No layer is connected/);
    assert.match((await command("help")).text, /layers/);
  });
});

test("a new round posts one line to the channel, with what is still open", async () => {
  const { call } = boot();
  const layer = await mint(call, "Redesign");
  await withSlack(async (slack) => {
    await install(call, layer);
    const made = await (await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note("@jake one") })).json();
    await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note("two") });
    slack.hooks.length = 0;
    assert.equal((await call("POST", `/api/l/${layer.id}/versions`, { key: layer.key, body: { label: "Nope" } })).status, 403);
    assert.equal(slack.hooks.length, 0, "a refused round posts nothing");
    await call("POST", `/api/l/${layer.id}/versions`, { key: layer.key, admin: layer.adminKey, body: { label: "Round <2>" } });
    assert.deepEqual(slack.hooks.map((m) => [m.text, m.blocks]), [["*Redesign* · *Round &lt;2&gt;* has started. 2 notes are still open from Round 1.", undefined]]);
    await call("PATCH", `/api/l/${layer.id}/versions/r2`, { key: layer.key, admin: layer.adminKey, body: { label: "Renamed" } });
    assert.equal(slack.hooks.length, 1, "renaming a round is quiet");
    await call("POST", `/api/l/${layer.id}/versions`, { key: layer.key, admin: layer.adminKey, body: {} });
    assert.equal(slack.hooks[1].text, "*Redesign* · *Round 3* has started.");
    assert.ok(made.id);
  });
  // a pasted webhook gets the same line
  const plain = boot({});
  const other = await mint(plain.call, "Plain");
  await withSlack(async (slack) => {
    await plain.call("POST", `/api/l/${other.id}/hook`, { key: other.key, admin: other.adminKey, body: { url: "https://hooks.slack.com/services/T000/B000/abcdefghijklmnop" } });
    await plain.call("POST", `/api/l/${other.id}/versions`, { key: other.key, admin: other.adminKey, body: {} });
    assert.equal(slack.hooks.at(-1).text, "*Plain* · *Round 2* has started.");
  });
});

test("resolving in CommentLayer rewrites the bot's messages instead of posting new ones", async () => {
  const { call, command, press, objects } = boot();
  const layer = await mint(call, "Redesign");
  const base = `/api/l/${layer.id}`;
  await withSlack(async (slack) => {
    await install(call, layer);
    await command("iam jake");
    // the bot is not in the channel: the channel message goes by webhook and only the direct message can be rewritten
    const one = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake first") })).json();
    assert.equal(slack.hooks.length, 2, "welcome, then the assignment by webhook");
    assert.equal(slack.posts.length, 0);
    assert.equal(slack.dms.length, 1);
    slack.hooks.length = 0;
    await call("PATCH", `${base}/comments/${one.id}`, { key: layer.key, token: "bob", body: { resolved: true, by: "Bob <b>" } });
    assert.deepEqual(slack.updates.map((u) => [u.channel, u.ts]), [["D0JAKE", "1.1"]]);
    assert.equal(slack.updates[0].auth, "Bearer xoxb-SECRET-TOKEN");
    assert.equal(slack.updates[0].blocks[1].elements[0].text, "Resolved in CommentLayer by Bob &lt;b&gt;");
    assert.deepEqual(buttons(slack.updates[0]).map((b) => b.action_id), ["cl_open", "cl_reopen"]);
    // the channel's message went by webhook and can't be rewritten, so the channel gets one line instead
    assert.equal(slack.posts.length, 0);
    assert.equal(slack.hooks.length, 1);
    assert.equal(slack.hooks[0].blocks.length, 1);
    assert.match(slack.hooks[0].text, /^:white_check_mark: Resolved in CommentLayer by Bob &lt;b&gt; · \*Redesign\* · <https:\/\/[^|>]+\/join#[^|>]+\|example\.com\/pricing>: “@jake first”$/);
    assert.equal(opens(slack.hooks[0].text.match(/<([^|>]+)\|/)[1]).note, one.id);
    await call("PATCH", `${base}/comments/${one.id}`, { key: layer.key, token: "bob", body: { resolved: false, by: "Bob" } });
    assert.match(slack.hooks[1].text, /^:leftwards_arrow_with_hook: Reopened in CommentLayer by Bob · /);
    await call("PATCH", `${base}/comments/${one.id}`, { key: layer.key, token: "bob", body: { text: "@jake first, edited" } });
    assert.equal(slack.hooks.length, 2, "an edit that changes nothing about resolved posts nothing");
    slack.hooks.length = 0;

    // once the bot is in the channel, the channel message is the bot's own and is rewritten too
    slack.member = true;
    slack.updates.length = 0;
    const two = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake second") })).json();
    assert.deepEqual(slack.posts.map((m) => m.channel), ["C0REV"]);
    assert.equal(slack.hooks.length, 0, "not sent twice");
    assert.deepEqual(buttons(slack.posts[0]).map((b) => b.action_id), ["cl_open", "cl_resolve"]);
    await call("PATCH", `${base}/comments/${two.id}`, { key: layer.key, token: "ann", body: { resolved: true } });
    assert.deepEqual(slack.updates.map((u) => [u.channel, u.ts]), [["C0REV", "9.1"], ["D0JAKE", "1.2"]]);
    assert.equal(slack.updates[0].blocks[1].elements[0].text, "Resolved in CommentLayer");
    await call("PATCH", `${base}/comments/${two.id}`, { key: layer.key, token: "ann", body: { resolved: false, by: "Ann" } });
    assert.equal(slack.updates.at(-1).blocks[1].elements[0].text, "Reopened in CommentLayer by Ann");
    assert.deepEqual(buttons(slack.updates.at(-1)).map((b) => b.action_id), ["cl_open", "cl_resolve"]);

    // quiet changes: a vote, an edit, an unassign, a resolve that changes nothing
    slack.updates.length = 0;
    await call("POST", `${base}/comments/${two.id}/vote`, { key: layer.key, token: "bob" });
    await call("PATCH", `${base}/comments/${two.id}`, { key: layer.key, token: "ann", body: { text: "@jake second, reworded" } });
    await call("PATCH", `${base}/comments/${two.id}`, { key: layer.key, token: "ann", body: { resolved: false } });
    assert.equal(slack.updates.length + slack.hooks.length, 0);
    assert.equal(slack.posts.length, 1);

    // pressing the button on one message brings the note's other message into line
    await press("cl_resolve", `${layer.id}:${two.id}`, { user: "U0DANA" });
    assert.deepEqual(slack.updates.map((u) => [u.channel, u.blocks[1].elements[0].text]), [["C0REV", "Resolved by <@U0DANA>"], ["D0JAKE", "Resolved by <@U0DANA>"]]);
    assert.equal(slack.responses.at(-1).blocks[1].elements[0].text, "Resolved by <@U0DANA>");

    // a deleted note's message locations are dropped the next time one is recorded; disconnecting drops them all
    await call("DELETE", `${base}/comments/${one.id}`, { key: layer.key, token: "ann" });
    await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake third") });
    assert.equal(objects.get(layer.id).storage.map.get("refs")[one.id], undefined);
    assert.equal(Object.keys(objects.get(layer.id).storage.map.get("refs")).length, 2);
    await call("POST", `${base}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: "" } });
    assert.equal(objects.get(layer.id).storage.map.get("refs"), undefined);
    slack.updates.length = 0;
    await call("PATCH", `${base}/comments/${two.id}`, { key: layer.key, token: "ann", body: { resolved: false } });
    assert.equal(slack.updates.length, 0, "a disconnected layer rewrites nothing");
    assert.equal(slack.other.length, 0);
  });
});

test("Which one is you? offers the unclaimed handles with open notes, and one press links you", async () => {
  const { call, command, press, objects } = boot();
  const a = await mint(call, "Site A");
  const b = await mint(call, "Site B");
  const people = () => objects.get("slack-team:T0ACME").storage.map.get("team").people;
  const offered = (m) => m.blocks.find((x) => x.type === "actions").elements.map((e) => [e.action_id, e.value, e.text.text, e.style ?? ""]);
  await withSlack(async (slack) => {
    await install(call, a);
    await install(call, b);
    assert.match((await command("")).text, /Tell me with `\/commentlayer iam yourname`/, "nothing to offer yet");
    await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: note("@jake @design one") });
    await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: note("@design two") });
    await call("POST", `/api/l/${b.id}/comments`, { key: b.key, token: "ann", body: note("@design @qa three") });
    const done = await (await call("POST", `/api/l/${b.id}/comments`, { key: b.key, token: "ann", body: note("@old resolved already") })).json();
    await call("PATCH", `/api/l/${b.id}/comments/${done.id}`, { key: b.key, token: "ann", body: { resolved: true } });

    let ask = await command("", { username: "jake.smith" });
    assert.equal(ask.response_type, "ephemeral");
    assert.deepEqual(offered(ask), [["cl_iam:jake", "jake", "@jake", "primary"], ["cl_iam:design", "design", "@design", ""], ["cl_iam:qa", "qa", "@qa", ""], ["cl_iam:old", "old", "@old", ""]], "the Slack username's match first, then by open notes, with nothing-open names last");
    assert.deepEqual(offered(await command("", { username: "someone_else" })).map((x) => [x[1], x[3]]), [["design", ""], ["jake", ""], ["qa", ""], ["old", ""]]);
    assert.match(ask.blocks.at(-1).elements[0].text, /Not listed\? Type `\/commentlayer iam yourname`/);

    // dana takes @design; it is then not offered to anyone else, and cannot be taken by a later press
    await press("cl_iam:design", "design", { user: "U0DANA" });
    assert.deepEqual(people(), { design: "U0DANA" });
    assert.deepEqual([slack.responses.at(-1).replace_original, slack.responses.at(-1).response_type], [true, "ephemeral"]);
    assert.match(slack.responses.at(-1).text, /^You are \*@design\*/);
    assert.deepEqual(offered(await command("")).map((x) => x[1]), ["jake", "qa", "old"]);
    await press("cl_iam:design", "design", { user: "U0JAKE" });
    assert.match(slack.responses.at(-1).text, /\*@design\* is already <@U0DANA>/);
    assert.deepEqual(people(), { design: "U0DANA" });
    await press("cl_iam:design", "design", { user: "U0DANA" });
    assert.match(slack.responses.at(-1).text, /^You are \*@design\*/, "pressing your own again is fine");

    // presses that must link nothing
    const before = slack.responses.length;
    for (const value of ["", "not/valid", "<@U0EVE>"]) await press("cl_iam:x", value, { user: "U0EVE" });
    await press("cl_iam:jake", "jake", { team: "T0OTHER", user: "U0EVE" });
    assert.match(slack.responses.at(-1).text, /isn't connected to CommentLayer/);
    assert.equal(slack.responses.length, before + 1);
    assert.deepEqual(people(), { design: "U0DANA" });

    await press("cl_iam:jake", "jake");
    assert.equal((await command("")).text, "1 open note for @jake");
    slack.dms.length = 0;
    await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: note("@jake @design now linked") });
    assert.deepEqual(slack.dms.map((d) => d.channel).sort(), ["U0DANA", "U0JAKE"]);
  });
});

test("someone who uses a button without a handle is asked who they are once, and never again", async () => {
  const { call, command, press } = boot();
  const layer = await mint(call);
  await withSlack(async (slack) => {
    await install(call, layer);
    const one = await (await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note("@jake one") })).json();
    await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: note("@dana two") });
    const value = `${layer.id}:${one.id}`;

    await press("cl_resolve", value, { user: "U0JAKE", username: "jake" });
    assert.equal(slack.responses.length, 2);
    assert.equal(slack.responses[0].replace_original, true, "first the note's message is rewritten");
    assert.deepEqual([slack.responses[1].replace_original, slack.responses[1].response_type], [false, "ephemeral"]);
    assert.deepEqual(slack.responses[1].blocks[1].elements.map((e) => e.value), ["jake", "dana"], "the name that matches their Slack username first, even though its only note was just resolved");

    await press("cl_reopen", value, { user: "U0JAKE", username: "jake" });
    assert.equal(slack.responses.length, 3, "not asked a second time");
    assert.deepEqual(slack.responses[2].replace_original, true);

    // someone already linked is never asked; someone new is asked when there is something to offer
    await command("iam dana", { user: "U0DANA" });
    await press("cl_resolve", value, { user: "U0DANA" });
    assert.equal(slack.responses.length, 4);
    await press("cl_reopen", value, { user: "U0NEW", username: "jake" });
    assert.equal(slack.responses.length, 6);
    assert.deepEqual(slack.responses[5].blocks[1].elements.map((e) => [e.value, e.style ?? ""]), [["jake", "primary"]]);
    // nothing unclaimed is open: nobody is asked
    await press("cl_iam:jake", "jake", { user: "U0NEW" });
    const n = slack.responses.length;
    await press("cl_resolve", value, { user: "U0LAST" });
    assert.equal(slack.responses.length, n + 1);
  });
});

test("every message stays inside Slack's limits, even with the longest and most awkward input allowed", () => {
  // Limits from Slack's Block Kit reference: 50 blocks; section text 3000; button text 75, value 2000, url 3000;
  // action_id and block_id 255; 25 elements in an actions block; action_ids unique within a block.
  const valid = (m, name) => {
    assert.ok(m.text.length > 0 && m.text.length <= 4000, `${name}: text is ${m.text.length}`);
    assert.ok((m.blocks ?? []).length <= 50, `${name}: ${m.blocks?.length} blocks`);
    for (const b of m.blocks ?? []) {
      assert.ok((b.block_id ?? "").length <= 255, name);
      if (b.type === "section") assert.ok(b.text.text.length >= 1 && b.text.text.length <= 3000, `${name}: section ${b.text.text.length}`);
      if (b.type === "context") { assert.ok(b.elements.length <= 10); for (const e of b.elements) assert.ok(e.text.length <= 3000, name); }
      if (b.type === "actions") {
        assert.ok(b.elements.length >= 1 && b.elements.length <= 25, name);
        assert.equal(new Set(b.elements.map((e) => e.action_id)).size, b.elements.length, `${name}: action ids repeat`);
        for (const e of b.elements) {
          assert.ok(e.text.text.length <= 75 && e.action_id.length <= 255 && (e.value ?? "").length <= 2000 && (e.url ?? "").length <= 3000, name);
          if (e.url) assert.ok(/^https:\/\/[^<>|\s]+$/.test(e.url), `${name}: ${e.url}`);
        }
      }
    }
  };
  const id = "L".repeat(40);
  const handles = Array.from({ length: 10 }, (_, i) => "h".repeat(29) + i);
  const nasty = { id: "00000000-0000-0000-0000-000000000000", page: ("example.com/a|b>c <d&" + "&".repeat(200)).slice(0, 200), text: "&<>".repeat(1333) + "\n".repeat(1), author: "&".repeat(80), resolved: false, assignees: handles };
  const name = "<&>".repeat(26) + "&&";
  valid(assignedMessage(id, name, nasty, handles, "&".repeat(80)), "assigned");
  valid(directMessage(id, name, nasty, handles[0], "&".repeat(80), "https://cl.test/join#" + "k".repeat(600)), "direct");
  valid(settledMessage(id, name, { ...nasty, resolved: true }, "Resolved in CommentLayer by " + "&amp;".repeat(80)), "settled");
  valid(mineMessage(handles, [{ layerId: id, layerName: name, notes: Array.from({ length: 60 }, () => nasty) }]), "mine");
  valid(whoMessage(handles.slice(0, 8).map((handle) => ({ handle, open: 3 })), handles[0]), "who");
  valid(welcomeMessage(name, "U0BOT", false), "welcome");
  valid(welcomeMessage(name, "not an id", true), "welcome again");
  valid(roundMessage(name, "&".repeat(80), "&".repeat(80), 999), "round");
  valid(layersMessage(Array.from({ length: 20 }, () => ({ name, channel: "#" + "c".repeat(80), round: "&".repeat(80), open: 999, unassigned: 999 }))), "layers");
  // a page address with characters that would end a Slack link early still makes one whole link
  const m = assignedMessage(id, "Site", { ...nasty, page: "example.com/a|b>c d", text: "x" }, ["jake"], "Ann");
  assert.ok(m.text.includes("<https://example.com/a%7Cb%3Ec%20d#cl-00000000-0000-0000-0000-000000000000|example.com/a|b&gt;c d>"), m.text);
});

test("every link to a note from Slack goes by way of the invite page, wherever the message came from", async () => {
  const { call, command, press, objects } = boot();
  const layer = await mint(call, "Site & co");
  const base = `/api/l/${layer.id}`;
  await withSlack(async (slack) => {
    assert.equal(objects.get(layer.id).storage.map.get("slackStart"), undefined, "the invite key is not kept for a layer that has nothing to do with Slack");
    await install(call, layer);
    const kept = objects.get(layer.id).storage.map.get("slack");
    assert.deepEqual([kept.key, kept.origin], [layer.key, "https://cl.test"]);
    assert.equal(objects.get(layer.id).storage.map.get("slackStart"), undefined, "moved into the connection once it is made");
    await command("iam jake");
    slack.member = true;
    const made = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake one") })).json();
    const want = (as = null) => ({ page: "https://cl.test/join", layer: layer.id, key: layer.key, as, to: `https://example.com/pricing#cl-${made.id}`, note: made.id });
    const open = (m) => opens(buttons(m)[0].url);

    assert.deepEqual(open(slack.posts[0]), want(), "the channel message");
    assert.deepEqual(open(slack.dms[0]), want("jake"), "the direct message also says who it is for");
    assert.ok(slack.posts[0].blocks[0].text.text.includes(`<${buttons(slack.posts[0])[0].url}|example.com/pricing>`), "the page name in the text is the same link");
    // messages made later, from Slack's side, with no invite key in the request
    assert.deepEqual(open((await command("")) ), want("jake"), "/commentlayer");
    await press("cl_resolve", `${layer.id}:${made.id}`);
    assert.deepEqual(open(slack.responses.at(-1)), want(), "the message rewritten after a press");
    assert.deepEqual(open(slack.updates.at(-1)), want(), "and the note's other messages");
    await call("PATCH", `${base}/comments/${made.id}`, { key: layer.key, token: "ann", body: { resolved: false } });
    assert.deepEqual(open(slack.updates.at(-1)), want(), "a rewrite after a change made in CommentLayer");

    // changing channel keeps the key; disconnecting forgets it
    await install(call, layer);
    assert.equal(objects.get(layer.id).storage.map.get("slack").key, layer.key);
    await call("POST", `${base}/slack/start`, { key: layer.key, admin: layer.adminKey });
    await call("POST", `${base}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: "" } });
    assert.equal(objects.get(layer.id).storage.map.get("slack"), undefined);
    assert.equal(objects.get(layer.id).storage.map.get("slackStart"), undefined, "an install that was started and never finished leaves nothing behind either");
    for (const path of [`${base}/hook`, `/api/layers/${layer.id}`]) assert.ok(!(await (await call("GET", path, { key: layer.key })).text()).includes(layer.key), path);
  });
  // an embed's page has no host to link to, so there is nothing to open
  const { noteLink } = await import("../worker/src/slack.ts");
  assert.equal(noteLink("https://cl.test", "k", "layer123", "x", { id: "n1", page: "/pricing" }), "");
  assert.equal(noteLink("", "k", "layer123", "x", { id: "n1", page: "a.test/" }), "");
  assert.equal(noteLink("https://cl.test", "", "layer123", "x", { id: "n1", page: "a.test/" }), "");
});

test("/commentlayer help describes every command there is, and nothing that isn't there", async () => {
  const { call, command } = boot();
  const layer = await mint(call);
  await withSlack(async () => {
    const before = await command("help");
    assert.equal(before.response_type, "ephemeral");
    assert.match(before.text, /^\*CommentLayer in Slack\*/, "help works before anything is connected");
    await install(call, layer);
    const help = (await command("help")).text;
    assert.equal(help, before.text);
    assert.equal((await command("HELP")).text, help);
    assert.equal((await command("something-else")).text, help, "an unknown word gets the help, not an error");
    assert.ok(help.length < 3000, String(help.length));
    // every subcommand the help names is one the app answers as itself, not with the help again
    const named = [...help.matchAll(/`\/commentlayer ?([a-z]*)/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(named)].sort(), ["", "iam", "layers", "link", "unlink", "who"]);
    for (const word of ["", "iam jake", "layers", "link dana <@U0DANA>", "unlink dana", "who"]) assert.notEqual((await command(word)).text, help, word);
    for (const part of ["current round", "The first time, it asks which name is yours", "*Open the page*", "browser extension", "plain list", "*Mark resolved*", "*Reopen*", "visible only to you"]) assert.ok(help.includes(part), part);
  });
  const manifest = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../slack/manifest.json", import.meta.url), "utf8"));
  const hint = manifest.features.slash_commands[0].usage_hint;
  for (const word of ["layers", "who", "iam", "link", "unlink", "help"]) assert.ok(hint.includes(word), `usage hint is missing ${word}`);
});

test("connecting to a public channel adds the bot to it, so nobody has to invite it", async () => {
  const { call, command } = boot();
  const layer = await mint(call, "Redesign");
  const base = `/api/l/${layer.id}`;
  await withSlack(async (slack) => {
    slack.public = true;
    const { out } = await install(call, layer);
    assert.equal(new URL(out.headers.get("location")).searchParams.get("scope"), "incoming-webhook,chat:write,commands,channels:join");
    assert.deepEqual(slack.joins, [{ auth: "Bearer xoxb-SECRET-TOKEN", channel: "C0REV" }], "joins the channel that was picked, and only that one");
    const fine = slack.hooks[0].blocks.at(-1).elements[0].text;
    assert.match(fine, /A message updates in place when its note is resolved\./);
    assert.doesNotMatch(fine, /invite|Add </, "nothing left for anyone to set up");
    await command("iam jake");
    const one = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake first") })).json();
    assert.deepEqual(slack.posts.map((m) => m.channel), ["C0REV"], "posted as the bot from the first note");
    assert.equal(slack.hooks.length, 1, "only the welcome went by webhook");
    await call("PATCH", `${base}/comments/${one.id}`, { key: layer.key, token: "ann", body: { resolved: true, by: "Ann" } });
    assert.deepEqual(slack.updates.map((u) => u.channel), ["C0REV", "D0JAKE"], "rewritten in place");
    assert.equal(slack.hooks.length, 1, "and no extra line");
    // connecting again finds the bot already there
    await install(call, layer);
    assert.equal(slack.joins.length, 2);
    assert.match(slack.hooks.at(-1).text, /connected to \*Redesign\* again/);
  });
});

test("a channel the bot can't add itself to still works, and says how to get updates in place", async () => {
  for (const joinError of ["method_not_supported_for_channel_type", "missing_scope", "is_archived"]) {
    const { call } = boot();
    const layer = await mint(call, "Redesign");
    await withSlack(async (slack) => {
      slack.joinError = joinError;
      const { back } = await install(call, layer);
      assert.equal(back.status, 200, joinError);
      assert.match(await back.text(), /connected/i);
      const fine = slack.hooks[0].blocks.at(-1).elements[0].text;
      assert.match(fine, /Add <@U0BOT> to this channel \(`\/invite`\)/);
      assert.match(fine, /until then a resolved note gets a one-line reply here/);
    });
  }
});

test("the one-line reply counts against the layer's hourly allowance and never repeats for bot-posted notes", async () => {
  const { call } = boot();
  const layer = await mint(call, "Redesign");
  const base = `/api/l/${layer.id}`;
  await withSlack(async (slack) => {
    await install(call, layer);
    const one = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake by webhook") })).json();
    // an unassigned note was never announced, so resolving it says nothing
    const quiet = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("nobody") })).json();
    slack.hooks.length = 0;
    await call("PATCH", `${base}/comments/${quiet.id}`, { key: layer.key, token: "ann", body: { resolved: true } });
    assert.equal(slack.hooks.length, 0);
    for (let i = 0; i < 70; i++) await call("PATCH", `${base}/comments/${one.id}`, { key: layer.key, token: "ann", body: { resolved: i % 2 === 0 } });
    assert.ok(slack.hooks.length > 0 && slack.hooks.length <= 60, `capped: ${slack.hooks.length}`);
  });
});

test("the name buttons are offered even when every note is already resolved", async () => {
  const { call, command } = boot();
  const layer = await mint(call, "Redesign");
  const base = `/api/l/${layer.id}`;
  await withSlack(async () => {
    await install(call, layer);
    const one = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake @bill done already") })).json();
    await call("PATCH", `${base}/comments/${one.id}`, { key: layer.key, token: "ann", body: { resolved: true } });
    const asked = await command("");
    assert.match(asked.text, /^Which one is you\?/);
    assert.deepEqual(asked.blocks[1].elements.map((b) => b.text.text), ["@bill", "@jake"]);
  });
});

test("feedback: the form's endpoint posts to the operator's Slack, keeps nothing, and is off unless a webhook is set", async () => {
  const HOOK = "https://hooks.slack.com/services/T0OPS/B0OPS/feedbacksecret";
  const post = (call, body, raw) => call("POST", "/api/feedback", raw === undefined ? { body } : { raw });
  // off: no webhook, or something that isn't Slack's
  for (const extra of [CLIENT, { ...CLIENT, FEEDBACK_WEBHOOK: "https://evil.example/services/x" }]) {
    const { call, command } = boot(extra);
    await withSlack(async (slack) => {
      assert.deepEqual(await (await call("GET", "/api/feedback")).json(), { available: false });
      assert.equal((await post(call, { message: "hello" })).status, 404);
      assert.equal(slack.hooks.length + slack.other.length, 0);
      const layer = await mint(call);
      await install(call, layer);
      assert.doesNotMatch((await command("help")).text, /feedback/i, "no link to a form that isn't there");
    });
  }
  const { call, command, objects } = boot({ ...CLIENT, FEEDBACK_WEBHOOK: HOOK });
  await withSlack(async (slack) => {
    assert.deepEqual(await (await call("GET", "/api/feedback")).json(), { available: true });
    const ok = await post(call, { message: "  The pin <b>moved</b> & then\nvanished <!channel> <@U123>  ", email: "ann@example.com", from: "slack" });
    assert.deepEqual([ok.status, await ok.json()], [200, { ok: true }]);
    assert.equal(slack.hooks.length, 1);
    assert.equal(slack.hooks[0].url, HOOK);
    const sent = JSON.stringify(slack.hooks[0]);
    assert.match(slack.hooks[0].blocks[0].text.text, /^:speech_balloon: \*CommentLayer feedback\*\n> The pin &lt;b&gt;moved&lt;\/b&gt; &amp; then\n> vanished &lt;!channel&gt; &lt;@U123&gt;$/);
    assert.equal(slack.hooks[0].blocks[1].elements[0].text, "Reply to: ann@example.com · From: slack");
    assert.doesNotMatch(sent, /<!channel>|<@U123>/, "nothing typed can ping the channel");
    // refused, each with a reason, and nothing sent
    slack.hooks.length = 0;
    for (const [body, status, why] of [[{}, 400, /few words/], [{ message: "   " }, 400, /few words/], [{ message: 5 }, 400, /few words/], [{ message: "x".repeat(2001) }, 400, /2,000/], [{ message: "hi", email: "not an email" }, 400, /email/], [{ message: "hi", email: "a@b" }, 400, /email/], [{ message: "hi", email: "<!channel>@x.com" }, 400, /email/]]) {
      const r = await post(call, body);
      assert.equal(r.status, status, JSON.stringify(body).slice(0, 40));
      assert.match((await r.json()).error, why);
    }
    assert.equal((await post(call, undefined, "not json")).status, 400);
    assert.equal((await post(call, undefined, JSON.stringify({ message: "x".repeat(9000) }))).status, 400);
    assert.equal(slack.hooks.length, 0);
    // the hidden field: told it worked, nothing sent
    assert.deepEqual(await (await post(call, { message: "buy pills", website: "http://spam.example" })).json(), { ok: true });
    assert.equal(slack.hooks.length, 0);
    // no email, odd `from`
    await post(call, { message: "short", from: "<script>" });
    assert.equal(slack.hooks[0].blocks[1].elements[0].text, "No reply address · From: script");
    // Slack down: the person is told, not thanked
    slack.hookStatus = 500;
    assert.equal((await post(call, { message: "lost?" })).status, 502);
    slack.hookStatus = 200;
    // capped per hour, for everyone together
    slack.hooks.length = 0;
    let last;
    for (let i = 0; i < 40; i++) last = await post(call, { message: `flood ${i}` });
    assert.equal(last.status, 429);
    assert.ok(slack.hooks.length <= 30 && slack.hooks.length >= 25, String(slack.hooks.length));
    // nothing of the feedback is stored
    for (const [name, o] of objects) for (const [k, v] of o.storage.map) assert.doesNotMatch(JSON.stringify(v), /flood|ann@example|pin/, `${name}/${k}`);
    // the help in Slack points at the form
    const layer = await mint(call);
    await install(call, layer);
    const help = (await command("help")).text;
    assert.match(help, /Something broken, confusing or missing\? <https:\/\/[^|>]+\/feedback\?from=slack\|Tell us>\.$/);
    assert.equal((await command("banana")).text, help);
    assert.equal((await call("PUT", "/api/feedback")).status, 404);
  });
});

test("workspace count: the operator is told once when ten workspaces are connected, and an uninstall is taken out of the count", async () => {
  const HOOK = "https://hooks.slack.com/services/T0OPS/B0OPS/feedbacksecret";
  const { call, objects, fromSlack, command } = boot({ ...CLIENT, FEEDBACK_WEBHOOK: HOOK });
  await withSlack(async (slack) => {
    const told = () => slack.hooks.filter((h) => h.url === HOOK);
    const teams = () => objects.get("slack-tally:all")?.storage.map.get("teams") ?? [];
    const connect = async (id) => {
      slack.grant = { ...slack.grant, team: { id, name: id } };
      await install(call, await mint(call));
    };
    for (let i = 1; i <= 9; i++) await connect(`T0TEAM${i}`);
    await connect("T0TEAM9"); // the same workspace again, on another layer
    assert.equal(teams().length, 9);
    assert.equal(told().length, 0);
    // one leaves: the count goes down
    await fromSlack("/slack/events", JSON.stringify({ type: "event_callback", team_id: "T0TEAM1", event: { type: "app_uninstalled" } }), { type: "application/json" });
    assert.equal(teams().length, 8);
    await connect("T0TEAMA");
    assert.equal(told().length, 0);
    await connect("T0TEAMB");
    assert.equal(teams().length, 10);
    assert.equal(told().length, 1);
    assert.match(told()[0].text, /connected to 10 Slack workspaces/);
    await connect("T0TEAMC");
    assert.equal(told().length, 1, "said once");
    // a workspace connected before the count existed joins it on its first command
    const old = objects.get("slack-team:T0TEAM2").storage.map;
    old.set("team", { ...old.get("team"), counted: undefined });
    objects.get("slack-tally:all").storage.map.set("teams", teams().filter((t) => t !== "T0TEAM2"));
    await command("help", { team: "T0TEAM2" });
    assert.ok(teams().includes("T0TEAM2"));
  });
  // no webhook: counted all the same, nothing sent
  const quiet = boot();
  await withSlack(async (slack) => {
    await install(quiet.call, await mint(quiet.call));
    assert.deepEqual(quiet.objects.get("slack-tally:all").storage.map.get("teams"), ["T0ACME"]);
    assert.doesNotMatch(JSON.stringify(slack.hooks), /Slack workspaces/);
  });
});
