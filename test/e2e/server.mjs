// Local stand-in for the deployed Worker (API + static pages) on :8790, a site to review on :8791,
// and a fake Slack that records what it is sent. In-memory only.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const R = process.env.CL_REPO;
const { default: worker, Layer } = await import(path.join(R, "worker/src/index.ts"));
const PUB = path.join(R, "worker/public");

const slack = { sent: [], dms: [], posts: [], updates: [], joins: [], public: false, member: false, responses: [], oauth: [], status: 200, team: { id: "T0ACME", name: "Acme" } };
const APP = { SLACK_CLIENT_ID: "111.222", SLACK_CLIENT_SECRET: "client-secret", SLACK_SIGNING_SECRET: "signing-secret", SLACK_AUTHORIZE_URL: "http://localhost:8790/__slack/authorize", SLACK_API_URL: "https://slack.com/api" };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith("https://hooks.slack.com/services/")) { slack.sent.push({ url: u, ...JSON.parse(init.body) }); return new Response(slack.status === 200 ? "ok" : "no", { status: slack.status }); }
  if (u.startsWith("https://hooks.slack.com/")) { slack.responses.push({ url: u, ...JSON.parse(init.body) }); return new Response("ok"); }
  if (u === "https://slack.com/api/oauth.v2.access") { const b = Object.fromEntries(new URLSearchParams(String(init.body))); slack.oauth.push(b); const [, channel] = b.code.split("~"); return Response.json(b.code.startsWith("good~") ? { ok: true, access_token: "xoxb-e2e-token", bot_user_id: "U0BOT", team: slack.team, incoming_webhook: { channel: "#" + channel, channel_id: "C0" + channel.toUpperCase(), url: `https://hooks.slack.com/services/${slack.team.id}/B0/${channel}secret` } } : { ok: false, error: "invalid_code" }); }
  if (u === "https://slack.com/api/chat.postMessage") { const m = JSON.parse(init.body); if (m.channel.startsWith("C")) { if (!slack.member) return Response.json({ ok: false, error: "not_in_channel" }); slack.posts.push(m); return Response.json({ ok: true, channel: m.channel, ts: `9.${slack.posts.length}` }); } slack.dms.push(m); return Response.json({ ok: true, channel: "D" + m.channel.slice(1), ts: `1.${slack.dms.length}` }); }
  if (u === "https://slack.com/api/conversations.join") { const m = JSON.parse(init.body); slack.joins.push(m); if (!slack.public) return Response.json({ ok: false, error: "method_not_supported_for_channel_type" }); slack.member = true; return Response.json({ ok: true, channel: { id: m.channel, is_member: true } }); }
  if (u === "https://slack.com/api/chat.update") { slack.updates.push(JSON.parse(init.body)); return Response.json({ ok: true }); }
  return realFetch(url, init);
};

const kv = { get: async () => null, put: async () => {}, delete: async () => {} };
const env = { COMMENTS: kv, STORE_URL: "https://chromewebstore.google.com/detail/commentlayer/x", LAYER_TTL_DAYS: "30" };
const objects = new Map();
env.LAYERS = { idFromName: (n) => n, get: (name) => {
  if (!objects.has(name)) {
    const map = new Map();
    const storage = { get: async (k) => (map.has(k) ? structuredClone(map.get(k)) : undefined), put: async (k, v) => { map.set(k, structuredClone(v)); }, delete: async (k) => map.delete(k), deleteAll: async () => map.clear(), setAlarm: async () => {}, deleteAlarm: async () => {} };
    objects.set(name, new Layer({ storage }, env));
  }
  return { fetch: (req) => objects.get(name).fetch(req) };
} };

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
const body = (req) => new Promise((ok) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => ok(Buffer.concat(c))); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost:8790");
  if (url.pathname === "/__slack") {
    if (req.method === "POST") { const b = JSON.parse((await body(req)).toString() || "{}"); if (b.status) slack.status = b.status; if (b.clear) { slack.sent.length = 0; slack.dms.length = 0; slack.responses.length = 0; slack.posts.length = 0; slack.updates.length = 0; } if ("member" in b) slack.member = !!b.member; if ("feedback" in b) { if (b.feedback) env.FEEDBACK_WEBHOOK = "https://hooks.slack.com/services/T0OPS/B0OPS/feedback"; else delete env.FEEDBACK_WEBHOOK; } if ("public" in b) slack.public = !!b.public; if (b.clear) slack.joins.length = 0; if (b.app === true) Object.assign(env, APP); if (b.app === false) for (const k of Object.keys(APP)) delete env[k]; if (b.team) slack.team = b.team; }
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); res.end(JSON.stringify(slack)); return;
  }
  // Slack's install screen, reduced to what matters: which channel, and Allow or Cancel.
  if (url.pathname === "/__slack/authorize") {
    const q = url.searchParams, back = q.get("redirect_uri"), st = encodeURIComponent(q.get("state"));
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>Fake Slack</title><body style="font:16px system-ui;padding:40px"><h1>CommentLayer is requesting permission to access ${slack.team.name}</h1><p id="scopes">${q.get("scope")}</p><p id="client">${q.get("client_id")}</p><select id="channel"><option>reviews</option><option>design</option></select> <a id="allow" href="#">Allow</a> <a id="cancel" href="${back}?error=access_denied&state=${st}">Cancel</a><script>document.getElementById("allow").onclick=(e)=>{e.preventDefault();location.href=${JSON.stringify(back)}+"?code=good~"+document.getElementById("channel").value+"&state=${st}"}</script>`);
    return;
  }
  const file = path.join(PUB, url.pathname === "/join" ? "join.html" : url.pathname === "/list" ? "list.html" : url.pathname === "/privacy" ? "privacy.html" : url.pathname === "/feedback" ? "feedback.html" : url.pathname);
  if (req.method === "GET" && !url.pathname.startsWith("/api/") && url.pathname !== "/" && url.pathname !== "/install" && file.startsWith(PUB) && fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }); res.end(fs.readFileSync(file)); return;
  }
  const b = ["GET", "HEAD"].includes(req.method) ? undefined : await body(req);
  const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body: b, redirect: "manual" }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(8790, () => console.log("worker on :8790"));

const page = (title, extra = "") => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{font:16px/1.5 system-ui;margin:0;color:#1d1d1f}main{max-width:900px;margin:0 auto;padding:40px 24px}nav a{margin-right:16px}h1{font-size:44px;margin:24px 0 8px}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin:28px 0}.card{border:1px solid #ddd;border-radius:12px;padding:20px;min-height:120px}button{font:inherit;padding:10px 18px;border-radius:8px;border:0;background:#2456d6;color:#fff}footer{margin-top:400px;padding:30px 0;border-top:1px solid #eee}</style>${extra}</head><body><main><nav><a href="/">Home</a><a href="/pricing">Pricing</a><a href="/about">About</a></nav><h1 id="headline">${title}</h1><p id="lede">A sample page to review. Nothing here is real.</p><div class="cards"><div class="card" id="plan-a"><h3>Starter</h3><p>$9 a month</p><button id="buy-a">Choose Starter</button></div><div class="card" id="plan-b"><h3>Team</h3><p>$29 a month</p><button id="buy-b">Choose Team</button></div><div class="card" id="plan-c"><h3>Scale</h3><p>Talk to us</p><button id="buy-c">Contact sales</button></div></div><p id="fine">Prices in US dollars. Cancel any time.</p><footer id="foot">Footer text</footer></main></body></html>`;
http.createServer((req, res) => {
  const p = new URL(req.url, "http://localhost:8791").pathname;
  const embed = p === "/embed" ? `<link rel="stylesheet" href="http://localhost:8790/commentlayer.css"><script src="http://localhost:8790/commentlayer.js" data-api="http://localhost:8790/api/commentlayer" defer></script>` : "";
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(page(p === "/" ? "Home" : p.slice(1).replace(/^\w/, (c) => c.toUpperCase()), embed));
}).listen(8791, () => console.log("site on :8791"));
