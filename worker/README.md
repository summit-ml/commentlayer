# CommentLayer on Cloudflare Workers

The backend as a Worker. Each layer is one Durable Object, so everyone on a layer reads and
writes the same copy wherever they are. Summit ML runs one for the browser extension's hosted
layers; anyone can deploy their own, and it runs on the free tier.

```sh
cd worker
npx wrangler kv namespace create COMMENTS      # copy the id into wrangler.toml (see "Storage")
npx wrangler secret put ADMIN_TOKEN            # optional: single-tenant admin for the embed
npx wrangler deploy
```

## Hosted layers

| Route | What |
| --- | --- |
| `POST /api/layers` `{ name }` | Mints a layer: `{ id, name, key, adminKey, expiresAt, ttlDays }`. The key goes in the invite link; the admin key stays with the creator. |
| `GET /api/layers/:id` | Checks an invite (`X-Layer-Key`) and returns the layer's name and expiry. |
| `DELETE /api/layers/:id` | Deletes the layer. Needs `X-Comment-Admin: <adminKey>`. |
| `/api/l/:id/comments…`, `/api/l/:id/versions…` | The normal CommentLayer API, scoped to one layer, behind `X-Layer-Key`. `X-Comment-Admin: <adminKey>` unlocks rounds and moderation. |
| `GET /api/l/:id/hook` | `{ configured, kind, app, channel, team }`: whether the layer posts to Slack, how (`"app"` or `"webhook"`), whether this Worker has a Slack app to install, and the channel and workspace names. No webhook address or token is ever returned. |
| `POST /api/l/:id/hook` `{ url }` | Connects a Slack incoming webhook, or disconnects Slack (app or webhook) with an empty `url`. Needs the admin key. A test message is posted first, and the address is kept only if Slack accepts it. |
| `POST /api/l/:id/slack/start` | `{ url }`: a link, good for ten minutes, that starts the Slack app's install for this layer. Needs the admin key. |
| `POST /api/l/:id/hook/summary` `{ version? }` | Posts who has what open in a round to the layer's Slack channel, with a personal link each. |

A layer is deleted `LAYER_TTL_DAYS` (default 30) after its last change: a note, an edit, a vote,
a resolve, or a round. Reading a layer does not count. Reviewers export CSV or JSON from the
overlay any time. Keys are stored hashed, with one exception: a layer connected to the Slack
app keeps its invite key readable, from the moment its creator starts the install until Slack
is disconnected, so that links in its Slack messages can open the layer (see Slack below). The
admin key is always hashed.

## Slack

A layer posts to Slack in one of two ways. Both send the same channel message when a note gains
an assignee: who assigned whom, a link to the page and pin, and the note's text. A new round
posts one line. Resolves, votes, edits that assign nobody new, and unassigning post nothing. The note is saved first, so
Slack being slow or down never fails or delays a comment. A layer sends the channel at most 60
messages an hour; past that, assignments still save and the summary route answers 429. Page
links assume `https`, since a layer only knows a page's host and path. Messages are sent with
link previews off, so Slack does not fetch the pages or invite links in them.

**A pasted webhook** (`POST hook`) needs nothing set up on the Worker. The address must match
`https://hooks.slack.com/services/…`, so a layer cannot be pointed at any other host. It is
stored beside the layer, not in its record, and is deleted with it.

**The Slack app** adds buttons, direct messages and a command. It needs a Slack app of your own
and three secrets on the Worker:

1. At <https://api.slack.com/apps?new_app=1> choose "From a manifest" and paste
   [`slack/manifest.json`](../slack/manifest.json), with `commentlayer.summitml.com` changed to
   your Worker's hostname in the four URLs.
2. From the app's Basic Information page, set the secrets (never commit them):
   `npx wrangler secret put SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` and `SLACK_SIGNING_SECRET`.
3. Deploy. Slack checks the Events request URL when the manifest is saved, so if it shows as
   unverified, press Retry on the Event Subscriptions page after the deploy.
4. To let workspaces other than your own install it, turn on "Activate Public Distribution"
   under Manage Distribution. Listing in the Slack Marketplace is separate and not needed.

Without all three secrets the `/slack/*` routes answer 404 and the overlay offers the webhook.

| Route | What it does |
| --- | --- |
| `GET /slack/install?state=…` | Where `slack/start`'s link points. Checks the signed state, sets a ten-minute cookie holding its nonce, and redirects to Slack's install screen asking for `incoming-webhook`, `chat:write`, `commands` and `channels:join`. |
| `GET /slack/oauth` | Slack's redirect back. Needs the state and the matching cookie, so only the browser that started an install can finish it. Trades the code for the bot token and the channel's webhook, posts a welcome message to the channel, and connects the layer only if Slack accepts it. |
| `POST /slack/commands` | `/commentlayer` (your open notes in the current round of each connected layer, up to 20), `layers` (the connected layers, their channels and open counts), `iam <handle>`, `link <handle> @person`, `unlink <handle>`, `who`, `help`. Answers are visible only to the person who typed the command. |
| `POST /slack/interact` | The "Mark resolved" and "Reopen" buttons: changes the note and rewrites the message to say who did it. Also the "Which one is you?" buttons, which link a handle to whoever pressed one. |
| `POST /slack/events` | `app_uninstalled` and `tokens_revoked`: deletes the workspace's token and handle links and disconnects its layers. |

The three `POST` routes accept a request only with Slack's signature over the exact body
(`X-Slack-Signature`, HMAC-SHA256 with the signing secret) and a timestamp less than five
minutes old. A button or command can only read or change a layer that is connected to the
workspace the signed request came from.

Every link to a note in a Slack message ("Open the page", and the page name in the text) goes
to `/join` with the layer's invite, the page and pin to open, and the note's id
(`#layer=…&key=…&to=<page>#cl-<id>&note=<id>`). The invite page then does the right thing for
whoever followed it: someone already on the layer is forwarded to the pin with no click;
someone with the extension but not the layer gets one "Join" click and then the pin; someone
without the extension is told to install it and reopen the link, with a link to read that note
on the plain list instead. Nobody is dropped on the bare site with no pin and no explanation.
The extension answers the page's `hello` with whether this browser is already on the layer.
Version 0.1.0 of the extension can't say, so for it the page goes by its own memory (browser
storage, layer ids only) of layers joined from it: the Join button the first time on a layer,
straight to the pin after that.

When a layer is connected, its channel gets one short card: what will post there, what the
buttons do, and the `iam` step. Connecting again to the same channel gets one line instead.

A note resolved or reopened anywhere (a Slack button, the overlay, the list page) rewrites the
messages the bot sent about it, and posts nothing new. That always covers direct messages. It
covers the channel message when the bot is a member of the channel: it then posts there itself
with `chat.postMessage` and can update what it posted. At install the bot adds itself to the
channel that was picked (`conversations.join`, the one use of `channels:join`), so for a public
channel nobody has to do anything. A private channel can't be joined that way; someone in it
adds the app with `/invite @CommentLayer`. Until then the channel message goes through the
webhook, which Slack gives no way to edit, so a resolve or reopen made outside Slack posts one
short line there instead. The Worker tries the bot first and falls back to the webhook, so no
setting is needed.

What is stored: per layer, the workspace and channel names, the channel's webhook, the
layer's invite key (for the links above), and where
the bot's messages about each note are (a Slack channel id and timestamp, up to eight a note); per
workspace (a Durable Object named `slack-team:<team id>`), the bot token, the ids of its
connected layers, and which Slack member each handle is. The app never calls `users.list` or
reads messages: a handle is linked to a person only when someone types `iam` or `link`, or
picks their name from "Which one is you?". That prompt appears when someone with no handle
types `/commentlayer`, and once after their first button press; it offers the handles that have
open notes and nobody linked, with the one matching their Slack username first. The workspace
record also keeps the member ids of people already asked, so nobody is asked twice. The
workspace record is deleted when the app is removed from Slack. A direct message goes only to
handles that have been linked, and carries the person's own invite link to the layer.

## Storage

Each layer is a Durable Object of the `Layer` class (bound as `LAYERS`, with the migration in
`wrangler.toml`), holding the layer's notes and rounds as one record. All requests for a layer
go through that one object, one at a time, so two people writing at the same moment both keep
their change, and a note is visible to a teammate in another region as soon as it is posted.
An alarm on the object deletes it when the layer has been quiet for `LAYER_TTL_DAYS`.

Layers were kept in Workers KV before. KV serves reads from each location's cache for up to a
minute, and a whole record was written back on every change, so a teammate in another region
could overwrite a note that had just been posted. The KV namespace is still bound: a layer
written by an earlier version is copied into its Durable Object the first time it is asked for.

A layer's record has to fit in one Durable Object value, about 2 MB, which is several thousand
notes.

## Pages

`worker/pages` holds the static pages the extension links to, copied into `public/` by
`npm run build:extension` along with the overlay:

- `/join`: the invite page. An invite link is `/join#layer=<id>&key=<key>&name=<name>`; the
  fragment never reaches the server. With the extension installed the page shows a Join
  button, and its content script (`extension/src/join.js`) adds the layer when it is clicked;
  without it the page points at `/install` and picks up when the visitor comes back. A
  personal link adds `&as=<handle>&to=<page URL>`: the page names the handle and the site
  before the click, and afterwards links to `to`. Anything that isn't a handle or an
  `http(s)` address is ignored.
- `/list`: the notes on a layer as a plain page, for people who can't install the extension.
  It takes the same fragment as `/join`, reads the layer with the invite key, lists notes by
  page with the ones for `as` first, and can mark a note resolved.
- `/install`: redirects to `STORE_URL` in `wrangler.toml`.
- `/`: redirects to `/join?from=site`, which shows the introduction instead of an invite.
- `/privacy`: the privacy policy for the extension and hosted layers.
- `/feedback`: a short form (a message and an optional reply address) for whoever runs the
  server. It posts to the Slack incoming webhook in the `FEEDBACK_WEBHOOK` secret
  (`POST /api/feedback`), keeps nothing, and takes 30 an hour from everyone together. Without
  the secret the page says there is no form and points at GitHub issues, and `/commentlayer help`
  in Slack leaves out its link to it.

## Single-tenant backend (for the embed)

`/api/commentlayer/*` is the same API without layers, kept in one Durable Object, with
`ADMIN_TOKEN` as the admin secret. The Worker also serves the overlay files at
`/commentlayer.js` and `/commentlayer.css` (copied in by `npm run build:extension` at the package root):

```html
<link rel="stylesheet" href="https://commentlayer.<you>.workers.dev/commentlayer.css">
<script src="https://commentlayer.<you>.workers.dev/commentlayer.js" data-api="https://commentlayer.<you>.workers.dev/api/commentlayer" defer></script>
```

Or paste `https://commentlayer.<you>.workers.dev/api/commentlayer` into the extension under
"Advanced".

Every change rewrites the layer's whole record, which is fine for a review team and wrong for
thousands of concurrent users; D1 is the upgrade path.
