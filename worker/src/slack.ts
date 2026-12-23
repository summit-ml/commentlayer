/**
 * The Slack app: everything that is about Slack's formats and nothing about storage.
 *
 * What the docs require, with the page each rule comes from (docs.slack.dev):
 * - Requests from Slack are verified with the signing secret: HMAC-SHA256 over
 *   `v0:<timestamp>:<raw body>`, sent as `X-Slack-Signature: v0=<hex>`, and refused when the
 *   timestamp is more than five minutes off. (authentication/verifying-requests-from-slack)
 * - Install is OAuth v2: slack.com/oauth/v2/authorize, then oauth.v2.access with the code, which
 *   is good for ten minutes. `state` must come back as it was sent. (authentication/installing-with-oauth)
 * - The `incoming-webhook` scope adds a channel picker to the install screen and returns a
 *   webhook URL for that channel. (reference/scopes/incoming-webhook)
 * - A bot with `chat:write` can message a person by passing their user ID as `channel`.
 *   (reference/methods/chat.postMessage)
 * - Slash commands and button presses must be answered within three seconds; the `response_url`
 *   they carry can be used five times in thirty minutes. (interactivity/handling-user-interaction)
 * - `&`, `<` and `>` are control characters in message text. (messaging/formatting-message-text)
 */
import type { Comment } from "../../src/core.ts";

export type SlackEnv = { SLACK_CLIENT_ID?: string; SLACK_CLIENT_SECRET?: string; SLACK_SIGNING_SECRET?: string; SLACK_AUTHORIZE_URL?: string; SLACK_API_URL?: string };

/** The scopes the app asks for. No member list, no message history, no channel list. */
// `channels:join` lets the bot add itself to the public channel picked at install, which is what makes its
// messages there editable later. It is used for that one channel and nothing else.
export const SLACK_SCOPES = ["incoming-webhook", "chat:write", "commands", "channels:join"];
export const slackReady = (env: SlackEnv) => !!(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && env.SLACK_SIGNING_SECRET);
const apiBase = (env: SlackEnv) => (env.SLACK_API_URL || "https://slack.com/api").replace(/\/$/, "");

// ── text ─────────────────────────────────────────────────────────────────────
export const slackText = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const clip = (v: string, max: number) => (v.length > max ? v.slice(0, max - 1).trimEnd() + "…" : v);
// Hosted layers key a page as host + path. An embed's bare path has no host to link to.
// The characters that would end a Slack link early are percent-encoded.
export const pageUrl = (page: string) => (page.startsWith("/") ? "" : `https://${page}`.replace(/[<>|\s]/g, (ch) => encodeURIComponent(ch)));
export const pageLink = (page: string, hash = "") => (pageUrl(page) ? `<${pageUrl(page)}${hash}|${slackText(page)}>` : slackText(page));
const quote = (text: string, max = 400) => `> ${slackText(clip(text, max)).replace(/\n/g, "\n> ")}`;

// ── crypto ───────────────────────────────────────────────────────────────────
const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}
/** Compares in time that depends on the length only, so a wrong signature says nothing about the right one. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when `raw` (the body exactly as it arrived) was signed by Slack within the last five minutes. */
export async function verifySlackRequest(secret: string, headers: Headers, raw: string, now = Date.now()): Promise<boolean> {
  const timestamp = headers.get("x-slack-request-timestamp") || "";
  const signature = headers.get("x-slack-signature") || "";
  if (!secret || !/^\d{1,12}$/.test(timestamp) || !signature) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  return same(signature, `v0=${await hmac(secret, `v0:${timestamp}:${raw}`)}`);
}

// ── install state ────────────────────────────────────────────────────────────
// The state names the layer being connected and is signed, so only a state this Worker made for a
// layer's admin is accepted, and only for ten minutes (as long as Slack's own code lasts). The
// nonce is also set as a cookie on the way out and checked on the way back, so the person who
// finishes the install is the one who started it.
const STATE_TTL = 600_000;
const b64 = (v: string) => btoa(v).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (v: string) => atob(v.replace(/-/g, "+").replace(/_/g, "/"));

export async function signState(secret: string, layerId: string, nonce: string, now = Date.now()): Promise<string> {
  const payload = b64(JSON.stringify({ l: layerId, n: nonce, e: now + STATE_TTL }));
  return `${payload}.${await hmac(secret, `cl-slack-state:${payload}`)}`;
}
export async function readState(secret: string, state: string, now = Date.now()): Promise<{ layerId: string; nonce: string } | null> {
  const [payload, sig, extra] = state.split(".");
  if (!payload || !sig || extra !== undefined || !same(sig, await hmac(secret, `cl-slack-state:${payload}`))) return null;
  try {
    const v = JSON.parse(unb64(payload)) as { l?: unknown; n?: unknown; e?: unknown };
    if (typeof v.l !== "string" || typeof v.n !== "string" || typeof v.e !== "number" || v.e < now) return null;
    return { layerId: v.l, nonce: v.n };
  } catch {
    return null;
  }
}

export function authorizeUrl(env: SlackEnv, redirectUri: string, state: string): string {
  const url = new URL(env.SLACK_AUTHORIZE_URL || "https://slack.com/oauth/v2/authorize");
  url.searchParams.set("client_id", env.SLACK_CLIENT_ID || "");
  url.searchParams.set("scope", SLACK_SCOPES.join(","));
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  return url.href;
}

export type Install = { teamId: string; teamName: string; token: string; botUserId: string; channel: string; channelId: string; webhook: string };

/** Trades the code from the install redirect for the workspace's bot token and the channel's webhook. */
export async function exchangeCode(env: SlackEnv, code: string, redirectUri: string): Promise<Install | { error: string }> {
  let data: Record<string, any>;
  try {
    const res = await fetch(`${apiBase(env)}/oauth.v2.access`, {
      method: "POST",
      // The docs recommend sending the client's credentials as HTTP Basic rather than in the body.
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${btoa(`${env.SLACK_CLIENT_ID}:${env.SLACK_CLIENT_SECRET}`)}` },
      body: new URLSearchParams({ code, redirect_uri: redirectUri }),
      signal: AbortSignal.timeout(8000),
    });
    data = (await res.json()) as Record<string, any>;
  } catch {
    return { error: "Slack couldn't be reached. Try again in a moment." };
  }
  if (!data.ok) return { error: data.error === "invalid_code" ? "That install link expired. Start again from CommentLayer." : `Slack refused the install (${String(data.error || "unknown")}).` };
  // An org-wide install has no single workspace to post to; the app does not opt in to those.
  if (data.is_enterprise_install || !data.team?.id) return { error: "CommentLayer installs into one workspace at a time, not a whole Enterprise org. Install it from inside the workspace you want." };
  if (!data.access_token || !data.incoming_webhook?.url || !data.incoming_webhook?.channel_id) return { error: "Slack didn't return a channel to post to. Install again and pick a channel." };
  return { teamId: String(data.team.id), teamName: String(data.team.name || "Slack"), token: String(data.access_token), botUserId: String(data.bot_user_id || ""), channel: String(data.incoming_webhook.channel || ""), channelId: String(data.incoming_webhook.channel_id), webhook: String(data.incoming_webhook.url) };
}

// ── sending ──────────────────────────────────────────────────────────────────
export type Message = { text: string; blocks?: unknown[] };
// Slack fetches every link in a message to preview it. These links are private pages and invite links, so it is told not to.
const quiet = { unfurl_links: false, unfurl_media: false };

/** Posts to an incoming webhook. Returns "" when Slack took it, otherwise what to tell the person. */
export async function postWebhook(url: string, message: Message): Promise<string> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...message, ...quiet }), signal: AbortSignal.timeout(5000) });
    if (res.ok) return "";
    return res.status === 404 || res.status === 410 || res.status === 403 ? "Slack says that channel connection no longer exists. Connect Slack again." : `Slack didn't accept the message (${res.status}).`;
  } catch {
    return "Slack couldn't be reached. Try again in a moment.";
  }
}

export type Sent = { error: string; channel: string; ts: string };
async function callSlack(env: SlackEnv, token: string, method: string, body: Record<string, unknown>): Promise<Sent> {
  try {
    const res = await fetch(`${apiBase(env)}/${method}`, { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    if (res.status === 429) return { error: "ratelimited", channel: "", ts: "" };
    const data = (await res.json()) as { ok?: boolean; error?: string; channel?: string; ts?: string };
    return { error: data.ok ? "" : String(data.error || "unknown"), channel: String(data.channel || ""), ts: String(data.ts || "") };
  } catch {
    return { error: "unreachable", channel: "", ts: "" };
  }
}
/**
 * Sends a message as the bot: to a person (their user ID opens the direct message) or to a channel the
 * bot is a member of. What comes back says where it landed, which is what a later update needs.
 */
export const postMessage = (env: SlackEnv, token: string, to: string, message: Message) => callSlack(env, token, "chat.postMessage", { channel: to, ...message, ...quiet });
/** Rewrites a message the bot sent earlier. */
/**
 * Adds the bot to a public channel. Returns "" when it is in (Slack answers ok, with a warning, when it
 * already was). A private channel can't be joined this way: someone in it has to add the app.
 */
export const joinChannel = async (env: SlackEnv, token: string, channel: string) => (/^C[A-Z0-9]{2,31}$/.test(channel) ? (await callSlack(env, token, "conversations.join", { channel })).error : "not_a_public_channel");
export const updateMessage = (env: SlackEnv, token: string, channel: string, ts: string, message: Message) => callSlack(env, token, "chat.update", { channel, ts, ...message });
/** Slack's way of saying the workspace no longer has the app. */
export const tokenDead = (error: string) => ["token_revoked", "invalid_auth", "account_inactive", "token_expired", "not_authed"].includes(error);

/** Answers through the `response_url` of a command or a button press. */
export async function respond(responseUrl: string, body: Record<string, unknown>): Promise<void> {
  // Only Slack's own host is ever posted to, whatever the payload says.
  if (!/^https:\/\/hooks\.slack(-gov)?\.com\//.test(responseUrl)) return;
  await fetch(responseUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) }).catch(() => {});
}

// ── messages ─────────────────────────────────────────────────────────────────
/** `open` is where "Open the page" goes: normally the invite page, which checks for the extension and then forwards to the pin. */
type Note = Pick<Comment, "id" | "page" | "text" | "author" | "resolved"> & { assignees?: string[]; open?: string };
const openUrl = (c: Note) => c.open || (pageUrl(c.page) ? `${pageUrl(c.page)}#cl-${c.id}` : "");
/**
 * A link to one note that works for anyone it reaches: the layer's invite, the page and pin to open, and the
 * note's id. The invite page forwards people already on the layer, lets the rest join in one click, and
 * tells people without the extension how to get it or read the note as a plain list.
 */
export function noteLink(origin: string, key: string, layerId: string, layerName: string, c: Pick<Comment, "id" | "page">, handle = ""): string {
  if (!origin || !key || !pageUrl(c.page)) return "";
  return `${origin}/join#layer=${encodeURIComponent(layerId)}&key=${encodeURIComponent(key)}&name=${encodeURIComponent(layerName)}${handle ? `&as=${handle}` : ""}&to=${encodeURIComponent(`${pageUrl(c.page)}#cl-${c.id}`)}&note=${encodeURIComponent(c.id)}`;
}
// Slack refuses an update whose text is over 4,000 characters, and recommends the same for a new message.
const TEXT_MAX = 3900;
const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text: clip(text, 2900) } });
const context = (text: string) => ({ type: "context", elements: [{ type: "mrkdwn", text: clip(text, 2900) }] });
/** Open goes to the pin on the page; Resolve and Reopen come back to this Worker. A button's value is how it finds its note. */
function noteActions(layerId: string, c: Note) {
  const value = `${layerId}:${c.id}`;
  const elements: unknown[] = [];
  if (openUrl(c)) elements.push({ type: "button", action_id: "cl_open", text: { type: "plain_text", text: "Open the page" }, url: openUrl(c) });
  elements.push(c.resolved ? { type: "button", action_id: "cl_reopen", text: { type: "plain_text", text: "Reopen" }, value } : { type: "button", action_id: "cl_resolve", style: "primary", text: { type: "plain_text", text: "Mark resolved" }, value });
  return { type: "actions", block_id: `cl:${c.id}`, elements };
}
const noteBody = (c: Note) => `${openUrl(c) ? `<${openUrl(c)}|${slackText(c.page)}>` : slackText(c.page)}\n${quote(c.text)}`;

/** The channel's record of an assignment. Handles are shown as text: the ping is the direct message. */
export function assignedMessage(layerId: string, layerName: string, c: Note, added: string[], by: string): Message {
  const head = `*${slackText(layerName)}* · ${by ? slackText(by) + " assigned " : "Assigned to "}${added.map((h) => `*@${h}*`).join(", ")}`;
  return { text: clip(`${head}\n${noteBody(c)}`, TEXT_MAX), blocks: [section(`${head}\n${noteBody(c)}`), noteActions(layerId, c)] };
}
/** What the person assigned gets from the bot. `listUrl` is their personal invite, when the request that assigned them carried the layer's key. */
export function directMessage(layerId: string, layerName: string, c: Note, handle: string, by: string, listUrl: string): Message {
  const head = `${by ? `*${slackText(by)}*` : "Someone"} assigned you (*@${handle}*) a note on *${slackText(layerName)}*`;
  const blocks: unknown[] = [section(`${head}\n${noteBody(c)}`), noteActions(layerId, c)];
  if (listUrl) blocks.push(context(`<${listUrl}|Open your whole list in CommentLayer>`));
  return { text: clip(`${head}\n${noteBody(c)}`, TEXT_MAX), blocks };
}
/** The same note after it was resolved or reopened, with a line saying where and by whom. */
export function settledMessage(layerId: string, layerName: string, c: Note, status: string): Message {
  const who = (c.assignees ?? []).length ? ` · for ${(c.assignees ?? []).map((h) => `*@${h}*`).join(", ")}` : "";
  const head = `*${slackText(layerName)}*${who}`;
  return { text: clip(`${head}\n${noteBody(c)}\n${status}`, TEXT_MAX), blocks: [section(`${head}\n${noteBody(c)}`), context(status), noteActions(layerId, c)] };
}
/**
 * What a channel sees when a layer is connected to it: once, short, and enough to use it without
 * reading anything else. Connecting again to the same channel gets one line instead.
 */
export function welcomeMessage(layerName: string, botUserId: string, again: boolean, joined = false): Message {
  const name = `*${slackText(layerName)}*`;
  if (again) return { text: `CommentLayer is connected to ${name} again.${joined ? " Messages here update in place when a note is resolved." : ""}` };
  const bot = /^[UW][A-Z0-9]{2,31}$/.test(botUserId) ? `<@${botUserId}>` : "the CommentLayer app";
  const head = `:pushpin: *CommentLayer is connected to ${slackText(layerName)}*\nWhen someone assigns a review note with @name, it shows up here.`;
  const how = [
    "• *Open the page* takes you to the note, pinned where it was left. *Mark resolved* closes it from here.",
    "• `/commentlayer` shows the notes that are open for you. `/commentlayer layers` shows what's connected.",
    "• The first time, `/commentlayer` asks which name is yours. After that I'll message you directly when a note is assigned to you.",
  ].join("\n");
  const fine = joined
    ? `That's all that posts here: assignments, new rounds, and a summary when someone sends one. A message updates in place when its note is resolved. \`/commentlayer help\` shows this again.`
    : `That's all that posts here: assignments, new rounds, and a summary when someone sends one. Add ${bot} to this channel (\`/invite\`) and a message updates in place when its note is resolved; until then a resolved note gets a one-line reply here. \`/commentlayer help\` shows this again.`;
  return { text: `CommentLayer is connected to ${name}. Assignments post here. Type /commentlayer to pick your name and get your own notes as direct messages.`, blocks: [section(head), section(how), context(fine)] };
}
/** One line for a channel whose earlier message about a note can't be rewritten (it went through the webhook). */
export function settledLine(layerName: string, c: Note, status: string): Message {
  const where = openUrl(c) ? `<${openUrl(c)}|${slackText(c.page)}>` : slackText(c.page);
  const line = `${c.resolved ? ":white_check_mark:" : ":leftwards_arrow_with_hook:"} ${status} · *${slackText(layerName)}* · ${where}: “${slackText(clip(c.text.replace(/\s+/g, " "), 140))}”`;
  return { text: clip(line, TEXT_MAX), blocks: [context(line)] };
}
/** One line when a new round starts. */
export function roundMessage(layerName: string, label: string, earlier: string, stillOpen: number): Message {
  const left = stillOpen ? ` ${stillOpen} ${stillOpen === 1 ? "note is" : "notes are"} still open from ${slackText(earlier)}.` : "";
  return { text: clip(`*${slackText(layerName)}* · *${slackText(label)}* has started.${left}`, TEXT_MAX) };
}
/** The layers a workspace has connected, for `/commentlayer layers`. */
export function layersMessage(layers: { name: string; channel: string; round: string; open: number; unassigned: number }[]): Message {
  if (!layers.length) return { text: "No layer is connected to this workspace right now." };
  const lines = layers.map((l) => `• *${slackText(l.name)}* posts to ${slackText(l.channel || "a channel")} · ${slackText(l.round)}: ${l.open} open${l.unassigned ? `, ${l.unassigned} of them unassigned` : ""}`);
  return { text: clip(`${layers.length === 1 ? "1 layer is" : `${layers.length} layers are`} connected to this workspace:\n${lines.join("\n")}`, 3800) };
}
/** A person's open notes, for `/commentlayer`. Slack allows 50 blocks in a message; each note takes two. */
export function mineMessage(handles: string[], groups: { layerId: string; layerName: string; notes: Note[] }[]): Message {
  const total = groups.reduce((n, g) => n + g.notes.length, 0);
  const names = handles.map((h) => `*@${h}*`).join(", ");
  if (!total) return { text: `Nothing open is assigned to ${names}. Nice.` };
  const blocks: unknown[] = [section(`${total} open ${total === 1 ? "note" : "notes"} for ${names}`)];
  let shown = 0;
  for (const g of groups) {
    for (const c of g.notes) {
      if (shown === 20) break;
      blocks.push(section(`*${slackText(g.layerName)}* · ${slackText(c.author)}\n${noteBody(c)}`), noteActions(g.layerId, c));
      shown++;
    }
  }
  if (total > shown) blocks.push(context(`…and ${total - shown} more. Resolve a few and ask again.`));
  return { text: `${total} open ${total === 1 ? "note" : "notes"} for ${handles.map((h) => "@" + h).join(", ")}`, blocks };
}

/**
 * "Which one is you?": the handles assigned in the current round that nobody is linked to, one button each.
 * A press links the handle to whoever pressed it. `likely` is the one that matches their Slack username.
 */
export function whoMessage(candidates: { handle: string; open: number }[], likely: string): Message {
  const elements = candidates.map((c) => ({ type: "button", action_id: `cl_iam:${c.handle}`, value: c.handle, text: { type: "plain_text", text: `@${c.handle}` }, ...(c.handle === likely ? { style: "primary" } : {}) }));
  const text = "Which one is you? Pick the name people @ you by in CommentLayer, and I'll message you when a note is yours.";
  return { text, blocks: [section(`*Which one is you?*\nPick the name people @ you by in CommentLayer, and I'll message you when a note is yours.`), { type: "actions", block_id: "cl:iam", elements }, context("Not listed? Type `/commentlayer iam yourname`.")] };
}
export const linkedText = (handle: string) => `You are *@${handle}*. When a note is assigned to @${handle}, I'll message you. Type \`/commentlayer\` to see your open notes.`;

export const HELP = [
  "*CommentLayer in Slack*",
  "Review notes that are assigned to someone with @name post to the channel their layer is connected to.",
  "",
  "*Commands*",
  "• `/commentlayer` shows your open notes in the current round, across the layers this workspace has connected. The first time, it asks which name is yours.",
  "• `/commentlayer iam jake` says you are @jake by typing instead. I then message you whenever a note is assigned to @jake.",
  "• `/commentlayer link jake @Jake` does the same for someone else.",
  "• `/commentlayer unlink jake` forgets who @jake is.",
  "• `/commentlayer who` lists which names are linked to whom here.",
  "• `/commentlayer layers` lists the connected layers, the channel each posts to, and how many notes are open.",
  "",
  "*On a note's message*",
  "• *Open the page* takes you to the note, pinned in place. Seeing the pin needs the CommentLayer browser extension; without it, the link shows how to get it, or lets you read the note in a plain list.",
  "• *Mark resolved* closes the note for everyone. *Reopen* undoes it.",
  "",
  "Replies to these commands are visible only to you.",
].join("\n");

/** The help, with where to send feedback when this server takes it. */
export const helpText = (feedbackUrl = "") => (feedbackUrl ? `${HELP}\nSomething broken, confusing or missing? <${feedbackUrl}|Tell us>.` : HELP);

/** Feedback from the form at /feedback, as it lands in the channel of whoever runs this server. Everything typed goes in as text. */
export function feedbackMessage(f: { message: string; email: string; from: string }): Message {
  const tail = [f.email ? `Reply to: ${slackText(f.email)}` : "No reply address", f.from ? `From: ${slackText(f.from)}` : ""].filter(Boolean).join(" · ");
  const body = `> ${slackText(f.message).replace(/\n/g, "\n> ")}`;
  return { text: clip(`CommentLayer feedback\n${body}\n${tail}`, TEXT_MAX), blocks: [section(`:speech_balloon: *CommentLayer feedback*\n${body}`), context(tail)] };
}
/** Sent once to whoever runs this server, when enough workspaces are connected to ask Slack for a Marketplace listing. */
export function milestoneMessage(count: number): Message {
  const body = `CommentLayer is now connected to ${count} Slack workspaces. Slack lists an app once it has 10 active workspaces and 20 monthly active users, and its own counts can lag by a few days.`;
  const next = "Next: open the app's settings at api.slack.com/apps, go to Submit to Slack Marketplace, and run the automated checks again.";
  return { text: clip(`${body}
${next}`, TEXT_MAX), blocks: [section(`:tada: *${body}*`), context(next)] };
}
/** Only Slack's own webhook addresses are ever posted to. */
export const isSlackWebhook = (url: string) => /^https:\/\/hooks\.slack(-gov)?\.com\/services\/[A-Za-z0-9/_-]+$/.test(url);

/** The page shown in the browser at the end of an install. Text only ever goes in as text. */
export function resultPage(title: string, detail: string, ok: boolean): Response {
  const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · CommentLayer</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/site.css"></head><body><main class="doc"><p class="doc-kicker">${ok ? "Slack" : "Slack · not connected"}</p><h1>${esc(title)}</h1><div class="doc-card"><p>${esc(detail)}</p></div></main></body></html>`;
  return new Response(html, { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
