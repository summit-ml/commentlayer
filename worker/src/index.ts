import { createCommentStore, createHandler, normalizeHandle, sha256, type Persistence, type StoreData } from "../../src/core.ts";
import { helpText, feedbackMessage, milestoneMessage, isSlackWebhook, assignedMessage, joinChannel, settledLine, authorizeUrl, clip, directMessage, exchangeCode, layersMessage, linkedText, noteLink, whoMessage, mineMessage, pageUrl, postMessage, postWebhook, readState, respond, resultPage, roundMessage, settledMessage, updateMessage, welcomeMessage, signState, slackReady, slackText, tokenDead, verifySlackRequest, type Install, type Message, type SlackEnv } from "./slack.ts";

/**
 * CommentLayer on Cloudflare Workers.
 *
 * Hosted layers: `POST /api/layers` mints a layer (id, invite key, admin key) and every
 * comment route lives under `/api/l/<id>/…` behind the `X-Layer-Key` header.
 *
 * Each layer is one Durable Object (`Layer`), so every reader and writer of a layer goes
 * through the same instance and sees the same data wherever they are. Workers KV, which held
 * layers before, serves reads from each location's cache for up to a minute; with a whole
 * record written back on every change, a teammate in another region could overwrite a note
 * that had just been posted. A layer disappears LAYER_TTL_DAYS after its last change, by alarm.
 *
 * `/api/commentlayer/*` is the single-tenant backend for people who deploy their own Worker,
 * with the optional ADMIN_TOKEN secret. It lives in one Durable Object of the same class.
 *
 * KV is still bound, read-only in effect: a layer (or the single-tenant data) written by an
 * earlier version is picked up from it the first time it is asked for.
 *
 * Slack: a layer's admin can add the CommentLayer Slack app to a workspace and pick a channel
 * (`/api/l/<id>/slack/start`, then `/slack/install` and `/slack/oauth`), or paste an incoming
 * webhook (`/api/l/<id>/hook`) where no Slack app is configured. New assignments post to the
 * channel; with the app, the person assigned also gets a direct message, messages carry Resolve
 * buttons (`/slack/interact`), and `/commentlayer` lists someone's open notes (`/slack/commands`).
 * A workspace's bot token and its handle-to-person links live in one Durable Object per
 * workspace, named `slack-team:<team id>`; `/slack/events` clears it when the app is removed.
 *
 * The invite page (`/join`), the no-install list (`/list`) and the privacy policy (`/privacy`)
 * are static assets from `worker/pages`; `/install` sends people on to wherever the extension is installed from, and
 * the bare hostname lands on the join page, which introduces CommentLayer when there is no invite.
 */

/** `FEEDBACK_WEBHOOK`: a Slack incoming webhook of whoever runs this server. Set, the form at /feedback posts there; unset, there is no form. */
type Env = { COMMENTS: KVNamespace; LAYERS: DurableObjectNamespace; STORE_URL: string; ADMIN_TOKEN?: string; LAYER_TTL_DAYS?: string; FEEDBACK_WEBHOOK?: string } & SlackEnv;

type LayerRecord = StoreData & { name: string; keyHash: string; adminHash: string; createdAt: string; touchedAt: string };
/** Where a layer posts in Slack when the app is installed. The bot token is not here: it stays with the workspace. */
/** `key` and `origin` are the layer's invite key and this Worker's address, kept so links in Slack messages can open the layer. */
type LayerSlack = { layerId: string; teamId: string; teamName: string; channel: string; channelId: string; webhook: string; key?: string; origin?: string };
/** Where the bot's messages about a note are, so they can be rewritten when the note is resolved or reopened. */
type Refs = Record<string, { channel: string; ts: string }[]>;
/** One Slack workspace: its bot token, the layers connected to it, and which person each handle is. */
type TeamRecord = { teamId: string; teamName: string; token: string; botUserId: string; layers: Record<string, { name: string }>; people: Record<string, string>; asked?: string[]; counted?: boolean };

const DAY = 86_400;
const ID = /^[A-Za-z0-9_-]{6,40}$/;
const SLACK_ID = /^[A-Z0-9]{2,32}$/;
const SINGLE = "single-tenant";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Comment-Token, X-Comment-Admin, X-Layer-Key",
};

const rand = (bytes: number) => {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache", ...CORS } });
const gone = () => json({ error: "That layer doesn't exist or has expired." }, 404);
const ttlSeconds = (env: Env) => DAY * (Number(env.LAYER_TTL_DAYS) || 30);

// Only Slack's own webhook host is accepted, so a layer can never be pointed at an arbitrary address.
const SLACK_HOOK = /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_\/-]{10,200}$/;
const HOOK_LIMIT = 60;
// Feedback from everyone, per hour: enough for a busy day, too few to bury a channel.
const FEEDBACK_LIMIT = 30;
const FEEDBACK = "feedback:all";
const feedbackOn = (env: Env) => isSlackWebhook(env.FEEDBACK_WEBHOOK ?? "");
const HOUR = 3_600_000;
// The list of connected workspace IDs, kept only to count them. The operator is told once, through the feedback
// webhook, when the count reaches TALLY_AT: the number of workspaces Slack asks for before an app can be listed.
const TALLY = "slack-tally:all";
const TALLY_AT = 10;
const teamName = (teamId: string) => `slack-team:${teamId}`;

/**
 * Calls an object with one of the operations only this Worker uses ("team" on a workspace, "slack" on
 * a layer). Requests from outside can never reach these: the routes below choose every operation.
 */
async function inner<T = Record<string, any>>(env: Env, name: string, op: "team" | "slack" | "feedback" | "tally", body: Record<string, unknown>): Promise<T> {
  const res = await env.LAYERS.get(env.LAYERS.idFromName(name)).fetch(new Request(`https://layer/${op}/${name}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  return (await res.json()) as T;
}
/** The form at /feedback: one message, an optional reply address, straight to the operator's Slack. Nothing is kept here. */
async function feedback(req: Request, env: Env): Promise<Response> {
  if (req.method === "GET") return json({ available: feedbackOn(env) });
  if (req.method !== "POST") return json({ error: "Not found." }, 404);
  if (!feedbackOn(env)) return json({ error: "This server doesn't take feedback. Open an issue on GitHub instead." }, 404);
  const raw = await req.text().catch(() => "");
  let body: Record<string, unknown> = {};
  try { body = raw.length <= 8000 ? ((JSON.parse(raw) ?? {}) as Record<string, unknown>) : {}; } catch {}
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const message = text(body.message);
  const email = text(body.email);
  const from = text(body.from).replace(/[^a-z0-9-]/gi, "").slice(0, 24);
  if (!message) return json({ error: "Write a few words first." }, 400);
  if (message.length > 2000) return json({ error: "That's over 2,000 characters. Shorten it, or send it in two parts." }, 400);
  if (email && !/^[^\s@<>]{1,64}@[^\s@<>]{1,180}\.[^\s@<>]{2,}$/.test(email)) return json({ error: "That email address doesn't look right. Fix it, or leave it empty." }, 400);
  // A field people never see. Something that fills it in is told all went well.
  if (text(body.website)) return json({ ok: true });
  const { ok } = await inner<{ ok?: boolean }>(env, FEEDBACK, "feedback", {});
  if (!ok) return json({ error: "A lot of feedback has come in this hour. Try again later." }, 429);
  const failed = await postWebhook(env.FEEDBACK_WEBHOOK!, feedbackMessage({ message, email, from }));
  return failed ? json({ error: "That didn't go through. Try again in a moment." }, 502) : json({ ok: true });
}
const ephemeral = (message: Message | string) => new Response(JSON.stringify({ response_type: "ephemeral", ...(typeof message === "string" ? { text: message } : message) }), { headers: { "Content-Type": "application/json; charset=utf-8" } });

export default {
  async fetch(req: Request, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS" && url.pathname.startsWith("/api/")) return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === "/install") return Response.redirect(env.STORE_URL, 302);
    if (url.pathname === "/") return Response.redirect(new URL("/join?from=site", url).href, 302);
    if (url.pathname.startsWith("/slack/")) return slackRoutes(req, env, url, ctx);

    // The Worker picks the operation and the object; nothing in the request can choose either.
    // The object is told where it is being served from, for the links it writes; a caller's own copy of the header is replaced.
    const send = (name: string, op: string, rest = "") => {
      const inner = new Request(`https://layer/${op}/${name}${rest}${url.search}`, req);
      inner.headers.set("X-Layer-Origin", url.origin);
      return env.LAYERS.get(env.LAYERS.idFromName(name)).fetch(inner);
    };

    if (url.pathname === "/api/feedback") return feedback(req, env);

    if (url.pathname === "/api/layers" && req.method === "POST") return send(rand(9), "mint");

    const one = url.pathname.match(/^\/api\/layers\/([^/]+)$/);
    if (one) return ID.test(one[1]) ? send(one[1], "info") : gone();

    const scoped = url.pathname.match(/^\/api\/l\/([^/]+)(\/.*)?$/);
    if (scoped) return ID.test(scoped[1]) ? send(scoped[1], "notes", scoped[2] ?? "") : gone();

    if (url.pathname.startsWith("/api/commentlayer")) return send(SINGLE, "single", url.pathname.slice("/api/commentlayer".length));

    return json({ error: "Not found." }, 404);
  },
};

// ── the Slack app's own routes ───────────────────────────────────────────────
async function slackRoutes(req: Request, env: Env, url: URL, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
  if (!slackReady(env)) return json({ error: "This CommentLayer has no Slack app configured." }, 404);
  const redirectUri = `${url.origin}/slack/oauth`;
  const later = async (p: Promise<unknown>) => (ctx ? ctx.waitUntil(p) : await p);

  // Step 1 of an install. The state was made for a layer's admin a moment ago; its nonce goes into a
  // cookie so that whoever comes back from Slack is the same browser that left.
  if (url.pathname === "/slack/install" && req.method === "GET") {
    const state = url.searchParams.get("state") || "";
    const ok = await readState(env.SLACK_CLIENT_SECRET!, state);
    if (!ok) return resultPage("That link has expired", "Start again from CommentLayer: open All comments, then Send review, then Add to Slack.", false);
    return new Response(null, { status: 302, headers: { Location: authorizeUrl(env, redirectUri, state), "Set-Cookie": `cl_slack=${ok.nonce}; Path=/slack; Max-Age=600; HttpOnly; Secure; SameSite=Lax`, "Cache-Control": "no-store" } });
  }

  // Step 2: Slack sends the browser back with a code, or with an error if the person said no.
  if (url.pathname === "/slack/oauth" && req.method === "GET") {
    if (url.searchParams.get("error")) return resultPage("Slack wasn't connected", "The install was cancelled in Slack. Nothing changed. You can close this tab.", false);
    const ok = await readState(env.SLACK_CLIENT_SECRET!, url.searchParams.get("state") || "");
    const cookie = (req.headers.get("cookie") || "").match(/(?:^|;\s*)cl_slack=([A-Za-z0-9_-]+)/)?.[1] || "";
    const code = url.searchParams.get("code") || "";
    if (!ok || !code || cookie !== ok.nonce) return resultPage("That link has expired", "Start again from CommentLayer, in the same browser: open All comments, then Send review, then Add to Slack.", false);
    const install = await exchangeCode(env, code, redirectUri);
    if ("error" in install) return resultPage("Slack wasn't connected", install.error, false);
    // The bot adds itself to the channel that was picked, so nobody has to invite it. A private channel refuses; the welcome says what to do then.
    const joined = !(await joinChannel(env, install.token, install.channelId));
    const attached = await inner(env, ok.layerId, "slack", { do: "attach", install, joined });
    if (attached.error) return resultPage("Slack wasn't connected", attached.error, false);
    await inner(env, teamName(install.teamId), "team", { do: "install", install, layerId: ok.layerId, layerName: attached.name });
    // A layer that was on another workspace leaves that workspace's list.
    if (attached.previous && attached.previous !== install.teamId) await inner(env, teamName(attached.previous), "team", { do: "detach", layerId: ok.layerId });
    const done = resultPage("Slack is connected", `${attached.name} now posts new assignments to ${install.channel || "your channel"} in ${install.teamName}. In Slack, type /commentlayer and pick your name so the bot can message you about your own notes. You can close this tab.`, true);
    done.headers.append("Set-Cookie", "cl_slack=; Path=/slack; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
    return done;
  }

  // Everything else comes from Slack itself and must carry Slack's signature over the exact bytes sent.
  if (req.method !== "POST") return json({ error: "Not found." }, 404);
  const raw = await req.text();
  if (!(await verifySlackRequest(env.SLACK_SIGNING_SECRET!, req.headers, raw))) return json({ error: "Bad signature." }, 401);

  if (url.pathname === "/slack/events") {
    const body = JSON.parse(raw || "{}") as { type?: string; challenge?: string; team_id?: string; event?: { type?: string; tokens?: { bot?: string[] } } };
    if (body.type === "url_verification") return new Response(String(body.challenge || ""), { headers: { "Content-Type": "text/plain" } });
    const type = body.event?.type;
    // The app was removed, or its bot token was revoked: forget the token and stop every layer posting there.
    if (body.type === "event_callback" && SLACK_ID.test(body.team_id || "") && (type === "app_uninstalled" || (type === "tokens_revoked" && (body.event?.tokens?.bot ?? []).length))) {
      await later(forgetTeam(env, body.team_id!));
    }
    return new Response(null, { status: 200 });
  }

  const form = new URLSearchParams(raw);

  if (url.pathname === "/slack/commands") {
    if (form.get("ssl_check")) return new Response(null, { status: 200 });
    const teamId = form.get("team_id") || "";
    const userId = form.get("user_id") || "";
    if (!SLACK_ID.test(teamId) || !SLACK_ID.test(userId)) return ephemeral("That didn't come through properly. Try again.");
    const team = await inner<{ exists: boolean; layers: Record<string, { name: string }>; people: Record<string, string> }>(env, teamName(teamId), "team", { do: "get" });
    const notConnected = "No layer is connected to this workspace yet. In CommentLayer, open *All comments*, then *Send review*, then *Add to Slack*.";
    const words = (form.get("text") || "").trim().split(/\s+/).filter(Boolean);
    const cmd = (words[0] || "mine").toLowerCase();
    const help = helpText(feedbackOn(env) ? `${url.origin}/feedback?from=slack` : "");
    if (cmd === "help") return ephemeral(help);
    if (!team.exists) return ephemeral(notConnected);

    if (cmd === "iam" || cmd === "link") {
      const handle = normalizeHandle(words[1]);
      // With "Escape channels, users, and links" on, a mention arrives as <@U123|name>.
      const target = cmd === "iam" ? userId : (words.slice(2).join(" ").match(/<@([UW][A-Z0-9]{2,31})(?:\|[^>]*)?>/)?.[1] ?? "");
      if (!handle) return ephemeral("A handle is letters, numbers, dashes or underscores, like `jake` or `design`. Try `/commentlayer iam jake`.");
      if (!target) return ephemeral("Mention the person to link, like `/commentlayer link jake @Jake`.");
      const r = await inner(env, teamName(teamId), "team", { do: "link", handle, userId: target });
      if (r.error) return ephemeral(r.error);
      return ephemeral(target === userId ? linkedText(handle) : `*@${handle}* is now <@${target}>. I'll message them when a note is assigned to @${handle}.`);
    }
    if (cmd === "unlink") {
      const handle = normalizeHandle(words[1]);
      if (!handle || !team.people[handle]) return ephemeral("That handle isn't linked to anyone here. `/commentlayer who` lists the ones that are.");
      await inner(env, teamName(teamId), "team", { do: "unlink", handle });
      return ephemeral(`*@${handle}* is no longer linked to anyone.`);
    }
    if (cmd === "who") {
      const lines = Object.entries(team.people).sort(([a], [b]) => a.localeCompare(b)).map(([h, u]) => `*@${h}* is <@${u}>`);
      return ephemeral(lines.length ? lines.join("\n") : "No handles are linked yet. Start with `/commentlayer iam yourname`.");
    }
    if (cmd === "layers") {
      const all = await Promise.all(Object.keys(team.layers).slice(0, 20).map((layerId) => inner<{ name?: string; channel?: string; round?: string; open?: number; unassigned?: number }>(env, layerId, "slack", { do: "summary", teamId })));
      return ephemeral(layersMessage(all.filter((l) => l.name).map((l) => ({ name: l.name!, channel: l.channel || "", round: l.round || "Round 1", open: l.open || 0, unassigned: l.unassigned || 0 })).sort((a, b) => a.name.localeCompare(b.name))));
    }
    if (cmd !== "mine") return ephemeral(help);

    const handles = Object.keys(team.people).filter((h) => team.people[h] === userId).sort();
    if (!handles.length) {
      const { candidates, likely } = await whoCouldBe(env, teamId, team, form.get("user_name") || "");
      return ephemeral(candidates.length ? whoMessage(candidates, likely) : "I don't know which handle is yours yet. Tell me with `/commentlayer iam yourname`, using the name people @ you with in CommentLayer.");
    }
    const ids = Object.keys(team.layers).slice(0, 10);
    if (!ids.length) return ephemeral(notConnected);
    const groups = (await Promise.all(ids.map((layerId) => inner<{ name?: string; notes?: any[] }>(env, layerId, "slack", { do: "list", handles, teamId }).then((r) => ({ layerId, layerName: r.name || "", notes: r.notes || [] })))));
    return ephemeral(mineMessage(handles, groups.filter((g) => g.notes.length)));
  }

  if (url.pathname === "/slack/interact") {
    let payload: Record<string, any> = {};
    try { payload = JSON.parse(form.get("payload") || "{}"); } catch {}
    const action = payload.type === "block_actions" ? payload.actions?.[0] : null;
    // "Which one is you?": link the handle to whoever pressed it, unless someone got there first.
    if (action && String(action.action_id || "").startsWith("cl_iam:")) {
      const handle = normalizeHandle(action.value);
      const teamId = String(payload.team?.id || payload.user?.team_id || "");
      const userId = String(payload.user?.id || "");
      const responseUrl = String(payload.response_url || "");
      if (handle && SLACK_ID.test(teamId) && SLACK_ID.test(userId)) {
        await later((async () => {
          const r = await inner(env, teamName(teamId), "team", { do: "link", handle, userId, ifFree: true });
          await respond(responseUrl, { response_type: "ephemeral", replace_original: true, text: r.error || linkedText(handle) });
        })());
      }
      return new Response(null, { status: 200 });
    }
    // A link button still sends a press that has to be acknowledged; there is nothing else to do for it.
    if (action && (action.action_id === "cl_resolve" || action.action_id === "cl_reopen")) {
      const [layerId, commentId] = String(action.value || "").split(":");
      const teamId = String(payload.team?.id || payload.user?.team_id || "");
      const userId = String(payload.user?.id || "");
      const responseUrl = String(payload.response_url || "");
      if (ID.test(layerId) && commentId && SLACK_ID.test(teamId) && SLACK_ID.test(userId)) {
        await later((async () => {
          const resolved = action.action_id === "cl_resolve";
          const status = `${resolved ? "Resolved" : "Reopened"} by <@${userId}>`;
          const r = await inner(env, layerId, "slack", { do: "resolve", commentId, resolved, teamId, status });
          if (r.error) await respond(responseUrl, { response_type: "ephemeral", replace_original: false, text: r.error });
          else {
            await respond(responseUrl, { replace_original: true, ...settledMessage(layerId, r.name, r.note, status) });
            // Someone using the buttons without a handle is asked who they are, once.
            const seen = await inner<{ ask?: boolean; layers?: Record<string, unknown>; people?: Record<string, string> }>(env, teamName(teamId), "team", { do: "seen", userId });
            if (seen.ask) {
              const { candidates, likely } = await whoCouldBe(env, teamId, { layers: seen.layers ?? {}, people: seen.people ?? {} }, String(payload.user?.username || payload.user?.name || ""));
              if (candidates.length) await respond(responseUrl, { response_type: "ephemeral", replace_original: false, ...whoMessage(candidates, likely) });
            }
          }
        })());
      }
    }
    return new Response(null, { status: 200 });
  }

  return json({ error: "Not found." }, 404);
}

/**
 * The handles a person might be: ones with open notes on the workspace's layers that nobody is linked to
 * yet. The one that matches their Slack username, if any, comes first.
 */
async function whoCouldBe(env: Env, teamId: string, team: { layers: Record<string, unknown>; people: Record<string, string> }, username: string) {
  const counts = new Map<string, number>();
  const all = await Promise.all(Object.keys(team.layers).slice(0, 10).map((layerId) => inner<{ handles?: Record<string, number> }>(env, layerId, "slack", { do: "handles", teamId })));
  for (const l of all) for (const [h, n] of Object.entries(l.handles ?? {})) if (!team.people[h]) counts.set(h, (counts.get(h) ?? 0) + n);
  // "jake.smith" can be @jake.smith's whole name or start with the handle people use.
  const names = [normalizeHandle(username), normalizeHandle(username.split(/[._-]/)[0])].filter(Boolean);
  const likely = names.find((n) => counts.has(n)) ?? "";
  const candidates = [...counts].map(([handle, open]) => ({ handle, open })).sort((a, b) => Number(b.handle === likely) - Number(a.handle === likely) || b.open - a.open || a.handle.localeCompare(b.handle)).slice(0, 8);
  return { candidates, likely };
}

/** Drops a workspace: its token and links go, and each of its layers stops posting there. */
async function forgetTeam(env: Env, teamId: string) {
  const gone = await inner<{ layers?: string[] }>(env, teamName(teamId), "team", { do: "uninstall" });
  await Promise.all((gone.layers ?? []).map((layerId) => inner(env, layerId, "slack", { do: "detach", teamId })));
}

/** One layer's notes and rounds; under the name SINGLE, the single-tenant backend's; under `slack-team:<id>`, one Slack workspace. */
export class Layer {
  state: DurableObjectState;
  env: Env;
  queue: Promise<unknown> = Promise.resolve();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  // One request at a time: each reads the record, changes it and writes it back, so two that overlapped would lose a change.
  fetch(req: Request): Promise<Response> {
    const run = this.queue.then(() => this.handle(req));
    this.queue = run.catch(() => {});
    return run;
  }

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const [, op, id] = url.pathname.split("/");
    const { storage } = this.state;
    const ttl = ttlSeconds(this.env);

    if (op === "single") {
      const persistence: Persistence = {
        load: async () => (await storage.get<StoreData>("data")) ?? (await this.env.COMMENTS.get<StoreData>("data", "json")),
        save: (data) => storage.put("data", data),
      };
      return createHandler(() => createCommentStore({ persistence, adminToken: this.env.ADMIN_TOKEN }), { base: `/single/${id}`, cors: true })(req);
    }
    if (op === "feedback") return json({ ok: await this.allow(FEEDBACK_LIMIT) });
    if (op === "tally") return this.tally(((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
    if (op === "team") return this.team(((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);

    const save = async (rec: LayerRecord) => {
      rec.touchedAt = new Date().toISOString();
      await storage.put("rec", rec);
      await storage.setAlarm(Date.now() + ttl * 1000);
    };
    const pub = (rec: LayerRecord) => ({ id, name: rec.name, createdAt: rec.createdAt, expiresAt: new Date(Date.parse(rec.touchedAt) + ttl * 1000).toISOString(), ttlDays: ttl / DAY });

    let rec = await storage.get<LayerRecord>("rec");

    if (op === "mint") {
      if (rec) return json({ error: "That layer already exists." }, 409);
      const body = ((await req.json().catch(() => ({}))) ?? {}) as { name?: unknown };
      const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 80) : "Shared layer";
      const key = rand(18);
      const adminKey = rand(18);
      const now = new Date().toISOString();
      // The first round is made here so that reading a new layer never has to write to it.
      rec = { name, keyHash: await sha256(key), adminHash: await sha256(adminKey), createdAt: now, touchedAt: now, comments: [], versions: [{ id: "r1", label: "Round 1", createdAt: now }] };
      await save(rec);
      return json({ ...pub(rec), key, adminKey }, 201);
    }

    if (!rec) {
      const earlier = op === "slack" ? null : await this.env.COMMENTS.get<LayerRecord>(`layer:${id}`, "json");
      if (!earlier) return gone();
      rec = earlier;
      await save(rec);
    }
    const layer = rec;
    const slack = (await storage.get<LayerSlack>("slack")) ?? null;

    // ── asked by this Worker on Slack's behalf, after it checked Slack's signature or finished an install ──
    if (op === "slack") {
      const body = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
      if (body.do === "attach") {
        const install = body.install as Install;
        // Kept from when the layer's creator started the install, with their invite key in hand.
        const started = (await storage.get<{ key: string; origin: string }>("slackStart")) ?? { key: slack?.key ?? "", origin: slack?.origin ?? "" };
        const next: LayerSlack = { ...started, layerId: id, teamId: install.teamId, teamName: install.teamName, channel: install.channel, channelId: install.channelId, webhook: install.webhook };
        const failed = await postWebhook(next.webhook, welcomeMessage(layer.name, install.botUserId, !!slack && slack.teamId === next.teamId && slack.channelId === next.channelId, !!body.joined));
        if (failed) return json({ error: failed });
        await storage.put("slack", next);
        await storage.delete("slackStart");
        // The app replaces a pasted webhook: one layer, one channel.
        await storage.delete("hook");
        return json({ name: layer.name, previous: slack?.teamId ?? null });
      }
      if (body.do === "detach") {
        if (slack && (!body.teamId || slack.teamId === body.teamId)) {
          await storage.delete("slack");
          await storage.delete("refs");
        }
        return json({ ok: true });
      }
      // Slack can only read or change a layer that is connected to the workspace the request came from.
      if (!slack || slack.teamId !== body.teamId) return json({ error: "That note's layer is no longer connected to this Slack workspace." });
      if (body.do === "list") {
        const handles = (Array.isArray(body.handles) ? body.handles : []).map(normalizeHandle).filter(Boolean);
        const round = layer.versions[layer.versions.length - 1]?.id;
        const notes = layer.comments.filter((c) => c.version === round && !c.resolved && (c.assignees ?? []).some((h) => handles.includes(h))).map((c) => ({ id: c.id, page: c.page, text: c.text, author: c.author, resolved: c.resolved, assignees: c.assignees ?? [], open: noteLink(slack.origin ?? "", slack.key ?? "", id, layer.name, c, (c.assignees ?? []).find((h) => handles.includes(h))) }));
        return json({ name: layer.name, notes });
      }
      if (body.do === "handles") {
        const round = layer.versions[layer.versions.length - 1]?.id;
        const handles: Record<string, number> = {};
        // Everyone assigned anything in this round, with how much of it is still open: someone whose notes are all resolved is still someone.
        for (const c of layer.comments) if (c.version === round) for (const h of c.assignees ?? []) handles[h] = (handles[h] ?? 0) + (c.resolved ? 0 : 1);
        return json({ handles });
      }
      if (body.do === "summary") {
        const round = layer.versions[layer.versions.length - 1];
        const open = layer.comments.filter((c) => c.version === round?.id && !c.resolved);
        return json({ name: layer.name, channel: slack.channel, round: round?.label ?? "Round 1", open: open.length, unassigned: open.filter((c) => !(c.assignees ?? []).length).length });
      }
      if (body.do === "resolve") {
        const c = layer.comments.find((item) => item.id === body.commentId);
        if (!c) return json({ error: "That note was deleted in CommentLayer." });
        if (c.resolved !== !!body.resolved) {
          c.resolved = !!body.resolved;
          await save(layer);
        }
        // The message that was pressed is rewritten by the caller; this brings the note's other messages into line.
        await this.settle(slack, id, layer.name, c, clip(String(body.status || ""), 200));
        return json({ name: layer.name, note: { id: c.id, page: c.page, text: c.text, author: c.author, resolved: c.resolved, assignees: c.assignees ?? [], open: noteLink(slack.origin ?? "", slack.key ?? "", id, layer.name, c) } });
      }
      return json({ error: "Not found." }, 404);
    }

    const admin = req.headers.get("x-comment-admin") || "";
    const isAdmin = (await sha256(admin)) === layer.adminHash;
    const keyOk = (await sha256(req.headers.get("x-layer-key") || "")) === layer.keyHash;

    if (op === "info") {
      if (req.method === "GET") return keyOk ? json(pub(layer)) : json({ error: "That invite link isn't valid for this layer." }, 403);
      if (req.method === "DELETE") {
        if (!isAdmin) return json({ error: "Only the person who created the layer can delete it." }, 403);
        if (slack) await inner(this.env, teamName(slack.teamId), "team", { do: "detach", layerId: id }).catch(() => {});
        await this.remove(id);
        return new Response(null, { status: 204, headers: CORS });
      }
      return json({ error: "Not found." }, 404);
    }

    if (!keyOk) return json({ error: "That invite link isn't valid for this layer." }, 403);

    const rest = url.pathname.slice(`/notes/${id}`.length);
    const hook = (await storage.get<string>("hook")) || "";
    const origin = req.headers.get("x-layer-origin") || "";
    const key = req.headers.get("x-layer-key") || "";
    // Where the channel's messages go: the app's channel when it is installed, else a pasted webhook.
    const channelHook = slack?.webhook || hook;
    const personalLink = (h: string, page: string) => (origin ? `${origin}/join#layer=${encodeURIComponent(id)}&key=${encodeURIComponent(key)}&name=${encodeURIComponent(layer.name)}&as=${h}${pageUrl(page) ? `&to=${encodeURIComponent(`${pageUrl(page)}#cl-as=${h}`)}` : ""}` : "");
    // `app` says whether this Worker has a Slack app to install; `kind` says how this layer is connected, if it is.
    const status = (s: LayerSlack | null, h: string) => ({ configured: !!(s || h), kind: s ? "app" : h ? "webhook" : null, app: slackReady(this.env), channel: s?.channel ?? null, team: s?.teamName ?? null });

    if (rest === "/hook") {
      if (req.method === "GET") return json(status(slack, hook));
      if (req.method === "POST") {
        if (!isAdmin) return json({ error: "Only the person who created the layer can connect Slack." }, 403);
        const body = ((await req.json().catch(() => ({}))) ?? {}) as { url?: unknown };
        const next = typeof body.url === "string" ? body.url.trim() : "";
        if (!next) {
          // Disconnecting covers both ways of being connected. The app stays in the workspace for its other layers.
          await storage.delete("hook");
          await storage.delete("slackStart");
          if (slack) {
            await storage.delete("slack");
            await storage.delete("refs");
            await inner(this.env, teamName(slack.teamId), "team", { do: "detach", layerId: id }).catch(() => {});
          }
          return json(status(null, ""));
        }
        if (slack) return json({ error: "This layer is connected through the Slack app. Disconnect it first to use a webhook instead." }, 409);
        if (!SLACK_HOOK.test(next)) return json({ error: "That doesn't look like a Slack incoming webhook. It should start with https://hooks.slack.com/services/." }, 400);
        const failed = await postWebhook(next, { text: `CommentLayer is connected to *${slackText(layer.name)}*. New assignments on this layer will post here.` });
        if (failed) return json({ error: failed }, 502);
        await storage.put("hook", next);
        return json(status(null, next));
      }
      return json({ error: "Not found." }, 404);
    }

    // The first step of adding the Slack app: a short-lived signed link, made only for the layer's admin.
    if (rest === "/slack/start" && req.method === "POST") {
      if (!isAdmin) return json({ error: "Only the person who created the layer can connect Slack." }, 403);
      if (!slackReady(this.env) || !origin) return json({ error: "This CommentLayer has no Slack app configured. Paste an incoming webhook instead." }, 409);
      // The invite key is kept from here on, so that links in the layer's Slack messages can open it.
      await storage.put("slackStart", { key, origin });
      return json({ url: `${origin}/slack/install?state=${encodeURIComponent(await signState(this.env.SLACK_CLIENT_SECRET!, id, rand(12)))}` });
    }

    if (rest === "/hook/summary" && req.method === "POST") {
      if (!channelHook) return json({ error: "Slack isn't connected to this layer." }, 409);
      const body = ((await req.json().catch(() => ({}))) ?? {}) as { version?: unknown };
      const round = layer.versions.find((v) => v.id === body.version) ?? layer.versions[layer.versions.length - 1];
      const open = layer.comments.filter((c) => c.version === round?.id && !c.resolved);
      const people = [...new Set(open.flatMap((c) => c.assignees ?? []))].map((h) => ({ h, mine: open.filter((c) => (c.assignees ?? []).includes(h)) })).sort((a, b) => b.mine.length - a.mine.length || a.h.localeCompare(b.h));
      const lines = [`*${slackText(layer.name)}* · ${slackText(round?.label ?? "Review")}: ${open.length} open ${open.length === 1 ? "note" : "notes"}`];
      for (const p of people) lines.push(`• *@${p.h}*: ${p.mine.length} open${origin ? ` · <${personalLink(p.h, p.mine[0].page)}|their list>` : ""}`);
      const unassigned = open.filter((c) => !(c.assignees ?? []).length).length;
      if (unassigned) lines.push(`• Unassigned: ${unassigned} open`);
      if (!(await this.allow())) return json({ error: "Too many Slack messages from this layer in the last hour. Try again later." }, 429);
      const failed = await postWebhook(channelHook, { text: lines.join("\n") });
      return failed ? json({ error: failed }, 502) : json({ ok: true, people: people.length, open: open.length });
    }

    const persistence: Persistence = {
      load: async () => layer,
      save: (data) => save(Object.assign(layer, data)),
    };
    const writes = !!channelHook && (req.method === "POST" || req.method === "PATCH") && (rest.startsWith("/comments") || rest === "/versions");
    const before = new Map(writes ? layer.comments.map((c) => [c.id, { assignees: c.assignees ?? [], resolved: c.resolved }]) : []);
    const rounds = layer.versions.length;
    const copy = writes ? req.clone() : null;
    const res = await createHandler(() => createCommentStore({ persistence, adminToken: isAdmin ? admin : undefined }), { base: `/notes/${id}`, cors: true })(req);

    if (copy && res.ok) {
      const body = ((await copy.json().catch(() => ({}))) ?? {}) as { by?: unknown; author?: unknown };
      const by = clip(typeof body.by === "string" ? body.by.trim() : typeof body.author === "string" ? body.author.trim() : "", 80);
      const fresh = layer.comments.flatMap((c) => {
        const had = before.get(c.id)?.assignees ?? [];
        const added = (c.assignees ?? []).filter((h) => !had.includes(h));
        return added.length ? [{ c, added }] : [];
      });
      const settled = slack ? layer.comments.filter((c) => before.has(c.id) && before.get(c.id)!.resolved !== c.resolved) : [];
      const round = layer.versions.length > rounds ? layer.versions[layer.versions.length - 1] : null;
      // The note is saved either way; Slack being slow or down must not hold up or fail the comment.
      const sent = (async () => {
        if ((fresh.length || round) && (await this.allow())) {
          if (round) {
            const earlier = layer.versions[layer.versions.length - 2];
            await postWebhook(channelHook, roundMessage(layer.name, round.label, earlier?.label ?? "the last round", layer.comments.filter((c) => c.version === earlier?.id && !c.resolved).length));
          }
          // Every link to a note goes by way of the invite page, so it works for someone without the extension too.
          const linked = (c: (typeof layer.comments)[number], handle = "") => ({ ...c, open: noteLink(origin, key, id, layer.name, c, handle) });
          if (fresh.length && !slack) for (const { c, added } of fresh) await postWebhook(channelHook, { text: assignedMessage(id, layer.name, linked(c), added, by).text }); // nowhere for a button press to go without the app
          if (fresh.length && slack) await this.announce(slack, fresh.flatMap(({ c, added }) => [{ note: c.id, channel: slack.channelId, message: assignedMessage(id, layer.name, linked(c), added, by) }, ...added.map((handle) => ({ note: c.id, handle, message: directMessage(id, layer.name, linked(c, handle), handle, by, personalLink(handle, c.page)) }))]));
        }
        // A note resolved or reopened in CommentLayer: its Slack messages say so. Nothing new is posted.
        for (const c of settled) await this.settle(slack!, id, layer.name, c, `${c.resolved ? "Resolved" : "Reopened"} in CommentLayer${by ? ` by ${slackText(by)}` : ""}`);
      })();
      if (typeof this.state.waitUntil === "function") this.state.waitUntil(sent);
      else await sent;
    }
    return res;
  }

  /**
   * Sends a layer's messages as the bot and remembers where each landed. A channel the bot has not been
   * added to cannot be posted to that way, so those fall back to the channel's webhook, which always works
   * but leaves a message that can't be rewritten later.
   */
  async announce(slack: LayerSlack, items: { note: string; channel?: string; handle?: string; message: Message }[]) {
    const r = await inner<{ results?: { ok: boolean; channel: string; ts: string }[] }>(this.env, teamName(slack.teamId), "team", { do: "send", items }).catch(() => ({ results: [] as { ok: boolean; channel: string; ts: string }[] }));
    const results = r.results ?? [];
    const refs = (await this.state.storage.get<Refs>("refs")) ?? {};
    let changed = false;
    for (const [i, item] of items.entries()) {
      const got = results[i];
      if (got?.ok && got.ts) {
        refs[item.note] = [...(refs[item.note] ?? []), { channel: got.channel, ts: got.ts }].slice(-8);
        changed = true;
      } else if (item.channel && !(await postWebhook(slack.webhook, item.message))) {
        // No timestamp: it went through the webhook, so it can't be rewritten later, only followed up.
        refs[item.note] = [...(refs[item.note] ?? []).filter((r) => r.ts), { channel: slack.channelId, ts: "" }].slice(-8);
        changed = true;
      }
    }
    if (changed) {
      // Notes that no longer exist take their message locations with them.
      const live = new Set(((await this.state.storage.get<LayerRecord>("rec"))?.comments ?? []).map((c) => c.id));
      for (const note of Object.keys(refs)) if (!live.has(note)) delete refs[note];
      await this.state.storage.put("refs", refs);
    }
  }

  /** Rewrites every message the bot sent about a note to show how it stands now. */
  async settle(slack: LayerSlack, id: string, layerName: string, c: { id: string; page: string; text: string; author: string; resolved: boolean; assignees?: string[] }, status: string) {
    let at = ((await this.state.storage.get<Refs>("refs")) ?? {})[c.id] ?? [];
    if (!at.length) return;
    const linked = { ...c, open: noteLink(slack.origin ?? "", slack.key ?? "", id, layerName, c) };
    // The channel was told through the webhook and has nothing of the bot's to rewrite: say so in one line.
    if (at.some((r) => !r.ts) && !at.some((r) => r.ts && r.channel === slack.channelId) && (await this.allow())) await postWebhook(slack.webhook, settledLine(layerName, linked, status));
    at = at.filter((r) => r.ts);
    if (!at.length) return;
    const message = settledMessage(id, layerName, { ...c, open: noteLink(slack.origin ?? "", slack.key ?? "", id, layerName, c) }, status);
    await inner(this.env, teamName(slack.teamId), "team", { do: "update", items: at.map((ref) => ({ ...ref, message })) }).catch(() => {});
  }

  /** A Slack workspace's record. Reached only through `inner`, never from a request's own path. */
  async team(body: Record<string, any>): Promise<Response> {
    const { storage } = this.state;
    let team = (await storage.get<TeamRecord>("team")) ?? null;
    if (body.do === "install") {
      const install = body.install as Install;
      team = { teamId: install.teamId, teamName: install.teamName, token: install.token, botUserId: install.botUserId, layers: { ...(team?.layers ?? {}), [String(body.layerId)]: { name: String(body.layerName || "") } }, people: team?.people ?? {}, asked: team?.asked ?? [], counted: true };
      await storage.put("team", team);
      await this.count("add", team.teamId);
      return json({ ok: true });
    }
    // A workspace connected before the count existed joins it the first time someone there uses a command.
    if (team && !team.counted) {
      team.counted = true;
      await storage.put("team", team);
      await this.count("add", team.teamId);
    }
    if (body.do === "get") return json({ exists: !!team, teamName: team?.teamName ?? "", layers: team?.layers ?? {}, people: team?.people ?? {} });
    if (!team) return json({ error: "This workspace isn't connected to CommentLayer.", layers: [] });
    if (body.do === "uninstall") {
      await storage.deleteAll();
      await this.count("remove", team.teamId);
      return json({ layers: Object.keys(team.layers) });
    }
    if (body.do === "detach") {
      delete team.layers[String(body.layerId)];
      await storage.put("team", team);
      return json({ ok: true });
    }
    if (body.do === "link") {
      const handle = normalizeHandle(body.handle);
      if (!handle || !SLACK_ID.test(String(body.userId || ""))) return json({ error: "That handle or person didn't come through properly." });
      if (body.ifFree && team.people[handle] && team.people[handle] !== body.userId) return json({ error: `*@${handle}* is already <@${team.people[handle]}>. If that's wrong, type \`/commentlayer iam ${handle}\` to take it.` });
      if (!team.people[handle] && Object.keys(team.people).length >= 500) return json({ error: "This workspace has linked as many handles as it can. Unlink one first." });
      team.people[handle] = String(body.userId);
      await storage.put("team", team);
      return json({ ok: true });
    }
    // Whether to ask this person who they are: only if they have no handle and have not been asked before.
    if (body.do === "seen") {
      const userId = String(body.userId || "");
      const known = Object.values(team.people).includes(userId) || (team.asked ?? []).includes(userId);
      if (!known && SLACK_ID.test(userId)) {
        team.asked = [...(team.asked ?? []), userId].slice(-1000);
        await storage.put("team", team);
      }
      return json({ ask: !known, layers: team.layers, people: team.people });
    }
    if (body.do === "unlink") {
      delete team.people[normalizeHandle(body.handle)];
      await storage.put("team", team);
      return json({ ok: true });
    }
    if (body.do === "send") {
      const results: { ok: boolean; channel: string; ts: string }[] = [];
      let dead = false;
      for (const item of (Array.isArray(body.items) ? body.items : []).slice(0, 40)) {
        const to = item.channel ? String(item.channel) : team.people[normalizeHandle(item.handle)];
        // Nobody linked to that handle, or Slack already said the app is gone from the workspace.
        if (!to || dead) { results.push({ ok: false, channel: "", ts: "" }); continue; }
        const r = await postMessage(this.env, team.token, to, item.message as Message);
        if (tokenDead(r.error)) dead = true;
        results.push({ ok: !r.error, channel: r.channel, ts: r.ts });
      }
      return json({ results });
    }
    if (body.do === "update") {
      for (const item of (Array.isArray(body.items) ? body.items : []).slice(0, 20)) {
        const r = await updateMessage(this.env, team.token, String(item.channel), String(item.ts), item.message as Message);
        if (tokenDead(r.error)) break;
      }
      return json({ ok: true });
    }
    return json({ error: "Not found." }, 404);
  }

  /** Adds this workspace to the count of connected ones, or takes it out. The count is never worth failing an install over. */
  async count(what: "add" | "remove", teamId: string) {
    await inner(this.env, TALLY, "tally", { do: what, teamId }).catch(() => {});
  }

  /** The count of connected workspaces. Reached only through `inner`. Tells the operator once when it reaches TALLY_AT. */
  async tally(body: Record<string, any>): Promise<Response> {
    const { storage } = this.state;
    const teamId = String(body.teamId || "");
    let teams = (await storage.get<string[]>("teams")) ?? [];
    if (SLACK_ID.test(teamId)) {
      teams = teams.filter((t) => t !== teamId);
      if (body.do === "add") teams.push(teamId);
      await storage.put("teams", teams);
    }
    if (teams.length >= TALLY_AT && feedbackOn(this.env) && !(await storage.get<boolean>("told"))) {
      const failed = await postWebhook(this.env.FEEDBACK_WEBHOOK!, milestoneMessage(teams.length));
      if (!failed) await storage.put("told", true);
    }
    return json({ count: teams.length });
  }

  /** Counts a Slack message against the layer's hourly allowance; false when it is used up. */
  async allow(limit = HOOK_LIMIT): Promise<boolean> {
    const now = Date.now();
    const recent = ((await this.state.storage.get<number[]>("hooklog")) ?? []).filter((t) => now - t < HOUR);
    if (recent.length >= limit) return false;
    await this.state.storage.put("hooklog", [...recent, now]);
    return true;
  }

  async remove(id: string) {
    await this.state.storage.deleteAlarm();
    await this.state.storage.deleteAll();
    await this.env.COMMENTS.delete(`layer:${id}`);
  }

  // Set to LAYER_TTL_DAYS after each change. A change moves it, so when it fires the layer has been quiet that long.
  async alarm() {
    const rec = await this.state.storage.get<LayerRecord>("rec");
    if (!rec) return;
    const due = Date.parse(rec.touchedAt) + ttlSeconds(this.env) * 1000;
    if (Date.now() < due) {
      await this.state.storage.setAlarm(due);
      return;
    }
    // An expiring layer also leaves its Slack workspace's list.
    const slack = await this.state.storage.get<LayerSlack>("slack");
    if (slack) await inner(this.env, teamName(slack.teamId), "team", { do: "detach", layerId: slack.layerId }).catch(() => {});
    await this.state.storage.deleteAll();
  }
}
