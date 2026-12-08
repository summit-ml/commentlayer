// A stand-in for Slack's API and webhooks, for running the real Worker runtime against.
import http from "node:http";
const log = [];
http.createServer((req, res) => {
  const chunks = []; req.on("data", (d) => chunks.push(d)); req.on("end", () => {
    const raw = Buffer.concat(chunks).toString();
    const send = (o) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/log") return send(log);
    const body = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    log.push({ url: req.url, auth: req.headers.authorization || "", body });
    if (req.url === "/api/oauth.v2.access") return send({ ok: true, access_token: "xoxb-wr-token", bot_user_id: "U0BOT", team: { id: "T0ACME", name: "Acme" }, is_enterprise_install: false, incoming_webhook: { channel: "#reviews", channel_id: "C0REV", url: "http://localhost:8792/hook/secret" } });
    if (req.url === "/api/chat.postMessage") return send(body.channel.startsWith("C") ? { ok: false, error: "not_in_channel" } : { ok: true, channel: "D0JAKE", ts: "1.1" });
    if (req.url === "/api/conversations.join") return send({ ok: false, error: "method_not_supported_for_channel_type" });
    if (req.url === "/api/chat.update") return send({ ok: true });
    res.writeHead(200); res.end("ok");
  });
}).listen(8792);
