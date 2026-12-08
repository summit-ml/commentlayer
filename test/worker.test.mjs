import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { Layer } from "../worker/src/index.ts";

const fakeKV = () => {
  const map = new Map();
  const kv = {
    puts: [],
    get: async (k, type) => (map.has(k) ? (type === "json" ? JSON.parse(map.get(k)) : map.get(k)) : null),
    put: async (k, v, opts) => { map.set(k, v); kv.puts.push({ k, opts }); },
    delete: async (k) => { map.delete(k); },
  };
  return kv;
};

// Stands in for the Durable Object runtime: one Layer per name, each with its own storage and alarm.
const fakeObjects = (env) => {
  const objects = new Map();
  return {
    objects,
    idFromName: (name) => name,
    get: (name) => {
      if (!objects.has(name)) {
        const map = new Map();
        const storage = {
          map,
          alarm: null,
          get: async (k) => (map.has(k) ? structuredClone(map.get(k)) : undefined),
          put: async (k, v) => { map.set(k, structuredClone(v)); },
          delete: async (k) => map.delete(k),
          deleteAll: async () => { map.clear(); },
          setAlarm: async (t) => { storage.alarm = t; },
          deleteAlarm: async () => { storage.alarm = null; },
        };
        objects.set(name, { storage, layer: new Layer({ storage }, env) });
      }
      return { fetch: (req) => objects.get(name).layer.fetch(req) };
    },
  };
};

const boot = () => {
  const kv = fakeKV();
  const env = { COMMENTS: kv, STORE_URL: "https://store.test/commentlayer" };
  env.LAYERS = fakeObjects(env);
  const call = (method, path, { body, key, token, admin } = {}) =>
    worker.fetch(new Request(`https://cl.test${path}`, { method, headers: { "Content-Type": "application/json", ...(key ? { "X-Layer-Key": key } : {}), ...(token ? { "X-Comment-Token": token } : {}), ...(admin ? { "X-Comment-Admin": admin } : {}) }, body: body ? JSON.stringify(body) : undefined }), env);
  call.env = env;
  return { kv, call, objects: env.LAYERS.objects };
};
const objectsEnv = (call) => call.env;

test("mints a layer with an invite key and an admin key, and a sliding 30-day TTL", async () => {
  const { call, objects } = boot();
  const before = Date.now();
  const res = await call("POST", "/api/layers", { body: { name: "Website redesign" } });
  assert.equal(res.status, 201);
  const layer = await res.json();
  assert.equal(layer.name, "Website redesign");
  assert.match(layer.id, /^[A-Za-z0-9_-]{12}$/);
  assert.ok(layer.key.length >= 20 && layer.adminKey.length >= 20 && layer.key !== layer.adminKey);
  assert.equal(layer.ttlDays, 30);
  const { storage } = objects.get(layer.id);
  assert.ok(Math.abs(storage.alarm - (before + 30 * 86_400_000)) < 5000);
  assert.equal(storage.map.get("rec").versions.length, 1);
});

test("the invite key gates reads and writes; the admin key gates rounds and deletion", async () => {
  const { call } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Staging" } })).json();
  const base = `/api/l/${layer.id}`;

  assert.equal((await call("GET", `${base}/comments`)).status, 403);
  assert.equal((await call("GET", `${base}/comments`, { key: "wrong" })).status, 403);
  assert.equal((await call("GET", `/api/layers/${layer.id}`, { key: layer.key })).status, 200);

  const created = await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: { page: "/", selector: "h1", x: 0.5, y: 0.2, author: "Ann", text: "Tighter headline" } });
  assert.equal(created.status, 201);
  const list = await (await call("GET", `${base}/comments?page=/`, { key: layer.key, token: "bob" })).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].mine, false);

  assert.equal((await call("POST", `${base}/versions`, { key: layer.key, admin: "nope", body: {} })).status, 403);
  assert.equal((await call("POST", `${base}/versions`, { key: layer.key, admin: layer.adminKey, body: { label: "Round 2" } })).status, 201);

  assert.equal((await call("DELETE", `/api/layers/${layer.id}`, { admin: layer.key })).status, 403);
  assert.equal((await call("DELETE", `/api/layers/${layer.id}`, { admin: layer.adminKey })).status, 204);
  assert.equal((await call("GET", `/api/layers/${layer.id}`, { key: layer.key })).status, 404);
  assert.equal((await call("GET", `${base}/comments`, { key: layer.key })).status, 404);
});

test("layers are isolated from each other and from the single-tenant backend", async () => {
  const { call } = boot();
  const a = await (await call("POST", "/api/layers", { body: { name: "A" } })).json();
  const b = await (await call("POST", "/api/layers", { body: { name: "B" } })).json();
  await call("POST", `/api/l/${a.id}/comments`, { key: a.key, token: "ann", body: { page: "/", selector: "h1", x: 0.1, y: 0.1, author: "Ann", text: "Only in A" } });
  assert.equal((await (await call("GET", `/api/l/${b.id}/comments`, { key: b.key })).json()).length, 0);
  assert.equal((await (await call("GET", `/api/commentlayer/comments`)).json()).length, 0);
  assert.equal((await call("GET", `/api/l/${a.id}/comments`, { key: b.key })).status, 403);
});

test("/install sends the invite page's visitors to wherever the extension is installed from", async () => {
  const { call } = boot();
  const res = await call("GET", "/install");
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "https://store.test/commentlayer");
});

test("the bare hostname lands on the join page's introduction", async () => {
  const { call } = boot();
  const res = await call("GET", "/");
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "https://cl.test/join?from=site");
});

test("reading a new layer does not write to it, and a change moves its expiry", async () => {
  const { call, objects } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Quiet" } })).json();
  const { storage } = objects.get(layer.id);
  const minted = structuredClone(storage.map.get("rec"));
  storage.alarm = 1;
  assert.equal((await call("GET", `/api/l/${layer.id}/comments`, { key: layer.key })).status, 200);
  assert.equal((await call("GET", `/api/l/${layer.id}/versions`, { key: layer.key })).status, 200);
  assert.deepEqual(storage.map.get("rec"), minted);
  assert.equal(storage.alarm, 1);
  await call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: "ann", body: { page: "/", selector: "h1", x: 0.1, y: 0.1, author: "Ann", text: "First" } });
  assert.ok(storage.alarm > Date.now());
});

test("overlapping writes to one layer all land", async () => {
  const { call } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Busy" } })).json();
  const post = (n) => call("POST", `/api/l/${layer.id}/comments`, { key: layer.key, token: `t${n}`, body: { page: "/", selector: "h1", x: 0.1, y: 0.1, author: `P${n}`, text: `Note ${n}` } });
  const results = await Promise.all(Array.from({ length: 12 }, (_, n) => post(n)));
  assert.ok(results.every((r) => r.status === 201));
  const list = await (await call("GET", `/api/l/${layer.id}/comments`, { key: layer.key })).json();
  assert.equal(list.length, 12);
});

test("a layer an earlier version kept in KV is picked up once, and deleting it removes both copies", async () => {
  const { kv, call } = boot();
  const sha = async (v) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))).map((b) => b.toString(16).padStart(2, "0")).join("");
  const now = new Date().toISOString();
  await kv.put("layer:oldlayer0001", JSON.stringify({ name: "From KV", keyHash: await sha("k"), adminHash: await sha("a"), createdAt: now, touchedAt: now, comments: [], versions: [] }));
  assert.equal((await (await call("GET", "/api/layers/oldlayer0001", { key: "k" })).json()).name, "From KV");
  assert.equal((await call("POST", "/api/l/oldlayer0001/comments", { key: "k", token: "ann", body: { page: "/", selector: "h1", x: 0.1, y: 0.1, author: "Ann", text: "Kept" } })).status, 201);
  assert.equal((await (await call("GET", "/api/l/oldlayer0001/comments", { key: "k" })).json()).length, 1);
  assert.equal((await call("DELETE", "/api/layers/oldlayer0001", { admin: "a" })).status, 204);
  assert.equal((await call("GET", "/api/layers/oldlayer0001", { key: "k" })).status, 404);
});

test("the single-tenant backend keeps its notes", async () => {
  const { call } = boot();
  assert.equal((await call("POST", "/api/commentlayer/comments", { token: "ann", body: { page: "/", selector: "h1", x: 0.1, y: 0.1, author: "Ann", text: "Embed note" } })).status, 201);
  const list = await (await call("GET", "/api/commentlayer/comments?page=/")).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].text, "Embed note");
});

// ── Slack ────────────────────────────────────────────────────────────────────
const HOOK = "https://hooks.slack.com/services/T000/B000/abcdefghijklmnop";
// Swaps the global fetch for one that records what was sent to Slack and answers with `status`.
const withSlack = async (status, run) => {
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push({ url: String(url), text: JSON.parse(init.body).text }); return new Response(status === 200 ? "ok" : "no_service", { status }); };
  try { return await run(sent); } finally { globalThis.fetch = real; }
};
const note = (text, extra = {}) => ({ page: "example.com/pricing", selector: "h1", x: 0.1, y: 0.1, author: "Ann", text, ...extra });

test("only the layer's admin can connect Slack, only to a Slack webhook, and the URL is never given back", async () => {
  const { call, objects } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Redesign" } })).json();
  const base = `/api/l/${layer.id}`;
  await withSlack(200, async (sent) => {
    assert.deepEqual(await (await call("GET", `${base}/hook`, { key: layer.key })).json(), { configured: false, kind: null, app: false, channel: null, team: null });
    assert.equal((await call("GET", `${base}/hook`)).status, 403);
    assert.equal((await call("POST", `${base}/hook`, { key: layer.key, body: { url: HOOK } })).status, 403);
    for (const url of ["https://evil.test/services/T/B/abcdefghijklmnop", "http://hooks.slack.com/services/T000/B000/abcdefghijklmnop", "https://hooks.slack.com.evil.test/services/T000/B000/abcdefghijklmnop", "https://hooks.slack.com/services/T000/B000/abc?x=https://evil.test", "https://user@hooks.slack.com/services/T000/B000/abcdefghijklmnop"]) {
      assert.equal((await call("POST", `${base}/hook`, { key: layer.key, admin: layer.adminKey, body: { url } })).status, 400, url);
    }
    assert.equal(sent.length, 0);
    const res = await call("POST", `${base}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: HOOK } });
    assert.equal((await res.json()).kind, "webhook");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, HOOK);
    assert.match(sent[0].text, /connected to \*Redesign\*/);
    assert.equal((await (await call("GET", `${base}/hook`, { key: layer.key })).json()).configured, true);
    assert.ok(!JSON.stringify(await (await call("GET", `/api/layers/${layer.id}`, { key: layer.key })).json()).includes("hooks.slack.com"));
    assert.equal(objects.get(layer.id).storage.map.get("rec").hook, undefined);
    assert.equal((await (await call("POST", `${base}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: "" } })).json()).configured, false);
    assert.equal((await (await call("GET", `${base}/hook`, { key: layer.key })).json()).configured, false);
    assert.equal((await call("POST", `${base}/slack/start`, { key: layer.key, admin: layer.adminKey })).status, 409, "no Slack app on this Worker");
    assert.equal((await call("GET", "/slack/install?state=x")).status, 404);
  });
});

test("a webhook Slack rejects is not saved", async () => {
  const { call } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Redesign" } })).json();
  await withSlack(404, async () => {
    const res = await call("POST", `/api/l/${layer.id}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: HOOK } });
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /no longer exists/);
    assert.equal((await (await call("GET", `/api/l/${layer.id}/hook`, { key: layer.key })).json()).configured, false);
  });
});

test("a new assignment posts to Slack once, with the page link and the note; other changes stay quiet", async () => {
  const { call } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Redesign <v2> & co" } })).json();
  const base = `/api/l/${layer.id}`;
  await withSlack(200, async (sent) => {
    await call("POST", `${base}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: HOOK } });
    sent.length = 0;
    const made = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake the <b>button</b> wraps & breaks") })).json();
    assert.deepEqual(made.assignees, ["jake"]);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /^\*Redesign &lt;v2&gt; &amp; co\* · Ann assigned \*@jake\*/);
    // the link goes by way of the invite page, which forwards to the pin or explains how to get the extension
    const href = new URL(sent[0].text.match(/<(https:[^|>]+)\|example\.com\/pricing>/)[1]);
    const q = new URLSearchParams(href.hash.slice(1));
    assert.deepEqual([href.origin + href.pathname, q.get("layer"), q.get("key"), q.get("to"), q.get("note"), q.get("as")], ["https://cl.test/join", layer.id, layer.key, `https://example.com/pricing#cl-${made.id}`, made.id, null]);
    assert.ok(sent[0].text.includes("> @jake the &lt;b&gt;button&lt;/b&gt; wraps &amp; breaks"));

    await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("Nobody in particular") });
    await call("PATCH", `${base}/comments/${made.id}`, { key: layer.key, token: "bob", body: { resolved: true } });
    await call("POST", `${base}/comments/${made.id}/vote`, { key: layer.key, token: "bob", body: { vote: "up" } });
    await call("PATCH", `${base}/comments/${made.id}`, { key: layer.key, token: "ann", body: { text: "@jake reworded" } });
    assert.equal(sent.length, 1, "no message for an unassigned note, a resolve, a vote, or an edit that assigns nobody new");

    await call("PATCH", `${base}/comments/${made.id}`, { key: layer.key, token: "bob", body: { assignees: ["jake", "design"], by: "Bob" } });
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /Bob assigned \*@design\*/);
    assert.ok(!sent[1].text.includes("*@jake*"));
    await call("PATCH", `${base}/comments/${made.id}`, { key: layer.key, token: "bob", body: { assignees: ["design"] } });
    assert.equal(sent.length, 2, "unassigning is quiet");
  });
});

test("Slack being down never fails the note, and a layer without Slack sends nothing", async () => {
  const { call } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Redesign" } })).json();
  const base = `/api/l/${layer.id}`;
  await withSlack(200, async (sent) => {
    assert.equal((await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake before Slack") })).status, 201);
    assert.equal(sent.length, 0);
    await call("POST", `${base}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: HOOK } });
  });
  const real = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("network down"); };
  try {
    assert.equal((await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake while Slack is down") })).status, 201);
  } finally { globalThis.fetch = real; }
  assert.equal((await (await call("GET", `${base}/comments`, { key: layer.key })).json()).length, 2);
});

test("the round summary lists who has what open, with a personal link each, and needs Slack connected", async () => {
  const { call } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Redesign" } })).json();
  const base = `/api/l/${layer.id}`;
  await withSlack(200, async (sent) => {
    assert.equal((await call("POST", `${base}/hook/summary`, { key: layer.key, body: {} })).status, 409);
    await call("POST", `${base}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: HOOK } });
    await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake one") });
    await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake @design two", { page: "example.com/about" }) });
    const done = await (await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@design done already") })).json();
    await call("PATCH", `${base}/comments/${done.id}`, { key: layer.key, token: "ann", body: { resolved: true } });
    await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("loose") });
    sent.length = 0;
    assert.equal((await call("POST", `${base}/hook/summary`)).status, 403);
    const res = await call("POST", `${base}/hook/summary`, { key: layer.key, body: {} });
    assert.deepEqual(await res.json(), { ok: true, people: 2, open: 3 });
    const lines = sent[0].text.split("\n");
    assert.equal(lines[0], "*Redesign* · Round 1: 3 open notes");
    assert.match(lines[1], /^• \*@jake\*: 2 open · <https:\/\/cl\.test\/join#layer=/);
    assert.match(lines[2], /^• \*@design\*: 1 open/);
    assert.equal(lines[3], "• Unassigned: 1 open");
    const link = new URL(lines[1].match(/<([^|]+)\|/)[1]);
    const p = new URLSearchParams(link.hash.slice(1));
    assert.equal(p.get("layer"), layer.id);
    assert.equal(p.get("key"), layer.key);
    assert.equal(p.get("as"), "jake");
    assert.equal(p.get("to"), "https://example.com/pricing#cl-as=jake");
  });
});

test("a caller cannot choose where the summary's links point", async () => {
  const { call } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Redesign" } })).json();
  const base = `/api/l/${layer.id}`;
  await withSlack(200, async (sent) => {
    await call("POST", `${base}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: HOOK } });
    await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note("@jake one") });
    sent.length = 0;
    await worker.fetch(new Request(`https://cl.test${base}/hook/summary`, { method: "POST", headers: { "Content-Type": "application/json", "X-Layer-Key": layer.key, "X-Layer-Origin": "https://evil.test" }, body: "{}" }), objectsEnv(call));
    assert.ok(sent[0].text.includes("<https://cl.test/join#"));
    assert.ok(!sent[0].text.includes("evil.test"));
  });
});

test("Slack messages from one layer are capped per hour", async () => {
  const { call } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Redesign" } })).json();
  const base = `/api/l/${layer.id}`;
  await withSlack(200, async (sent) => {
    await call("POST", `${base}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: HOOK } });
    sent.length = 0;
    for (let n = 0; n < 62; n++) assert.equal((await call("POST", `${base}/comments`, { key: layer.key, token: "ann", body: note(`@jake note ${n}`) })).status, 201);
    assert.equal(sent.length, 60);
    assert.equal((await call("POST", `${base}/hook/summary`, { key: layer.key, body: {} })).status, 429);
  });
});

test("deleting a layer forgets its Slack webhook", async () => {
  const { call, objects } = boot();
  const layer = await (await call("POST", "/api/layers", { body: { name: "Redesign" } })).json();
  await withSlack(200, async () => {
    await call("POST", `/api/l/${layer.id}/hook`, { key: layer.key, admin: layer.adminKey, body: { url: HOOK } });
  });
  assert.equal(objects.get(layer.id).storage.map.get("hook"), HOOK);
  assert.equal((await call("DELETE", `/api/layers/${layer.id}`, { admin: layer.adminKey })).status, 204);
  assert.equal(objects.get(layer.id).storage.map.size, 0);
});
