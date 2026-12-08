# Testing the Slack app against real Slack

Status, December 8, 2026: **not done yet.** Everything about Slack has been tested only against
a stand-in written from Slack's documentation (`npm test`, `test/e2e`). That proves our side
behaves; it cannot prove real Slack matches our reading of its docs. This is the plan for the
first real run. Come back to it before v2 goes to the production Worker.

## Setup: a temporary Slack app on a separate test Worker

Production (`commentlayer.summitml.com`) stays untouched until this passes.

1. **A test workspace.** Any Slack workspace you can install apps into. A free one made for
   this is fine. Have a second person, or a second account, in it for the two-person steps.
2. **A test Worker.** Deploy this branch under another name so it gets its own address and its
   own storage:

   ```sh
   cd worker
   npx wrangler deploy --name commentlayer-slack-test --route "" --var STORE_URL:https://example.com
   ```

   Check the flags against `wrangler deploy --help` first; the point is a `workers.dev`
   address with no custom domain. Note the address it prints (`https://commentlayer-slack-test.<account>.workers.dev`).
3. **A temporary Slack app.** At <https://api.slack.com/apps?new_app=1> choose "From a
   manifest", pick the test workspace, and paste `slack/manifest.json` with
   `https://commentlayer.summitml.com` replaced by the test Worker's address in all four URLs.
   Name it "CommentLayer (test)" so it can't be mistaken for the real one.
4. **Secrets.** From the app's Basic Information page, set them on the test Worker. Never
   paste them into chat or a commit.

   ```sh
   npx wrangler secret put SLACK_CLIENT_ID --name commentlayer-slack-test
   npx wrangler secret put SLACK_CLIENT_SECRET --name commentlayer-slack-test
   npx wrangler secret put SLACK_SIGNING_SECRET --name commentlayer-slack-test
   ```

5. **Events URL.** On the app's Event Subscriptions page, press Retry if the request URL shows
   as unverified.
6. **Icon.** Basic Information → Display Information → upload `brand/icon-1024.png`.
7. **An extension build that talks to the test Worker.**
   `COMMENTLAYER_API=https://commentlayer-slack-test.<account>.workers.dev npm run build:extension`,
   then load `extension/dist` unpacked in a separate Chrome profile. Run a plain
   `npm run build:extension` afterwards so `extension/dist` is the production build again.

**Afterwards:** delete the temporary Slack app (Basic Information → Delete App), delete the
test Worker (`npx wrangler delete --name commentlayer-slack-test`), and remove the unpacked
extension.

## The walkthrough

Use a real `https` site for the pages, since links in Slack assume `https`. The mocks page
shows what each step should look like. Tick each line, and note anything that looks or behaves
differently.

### Install
- [ ] Slack accepts the manifest as written
- [ ] "Add to Slack" in the drawer opens Slack's install screen in a new tab, with four permissions and a channel picker
- [ ] Cancel shows "Slack wasn't connected" and changes nothing
- [ ] Allow shows "Slack is connected", and coming back to the page shows the "Slack connected: …" toast without a reload
- [ ] The app's icon shows beside its messages

### Channel
- [ ] The welcome card renders as three parts, with the 📌 and the bot mention as a real mention
- [ ] Reconnecting to the same channel posts one line, not the card
- [ ] An assignment posts once, with "Open the page" and "Mark resolved"
- [ ] The page name in the text and the "Open the page" button both open the invite page with the whole link intact (the link has `&` and `#` in it: this is the most likely thing to break)
- [ ] A new round posts one line
- [ ] "Post summary to Slack" posts, and each "their list" link opens

### Who you are
- [ ] `/commentlayer` from someone unlinked shows "Which one is you?", visible only to them
- [ ] The name matching their Slack username is first and highlighted (if not, Slack has stopped sending the username; the buttons still work)
- [ ] Pressing a name replaces the prompt with "You are @name…"
- [ ] `/commentlayer iam name`, `link name @person` (with a real @mention from Slack's picker), `unlink`, `who`
- [ ] A first button press by someone unlinked asks once, and not again

### Direct messages
- [ ] A linked person gets a direct message for a new assignment, and it shows up in the app's Messages tab
- [ ] "Open your whole list in CommentLayer" opens their personal invite

### Commands
- [ ] `/commentlayer` lists open notes with working buttons
- [ ] `/commentlayer layers`
- [ ] `/commentlayer help` renders as written, and the hint while typing the command lists the subcommands

### Resolving
- [ ] "Mark resolved" in Slack resolves the note in CommentLayer and rewrites the message with who did it; "Reopen" undoes it
- [ ] Resolving in the overlay rewrites the direct message and posts nothing new
- [ ] Public channel: after connecting, CommentLayer (test) is a member of the channel without anyone inviting it, and the welcome card says nothing about adding it
- [ ] Public channel: channel messages are posted by the bot and are rewritten in place when the note is resolved or reopened in the overlay
- [ ] Private channel: connecting still works, the welcome card says to `/invite` the app, and channel messages post through the webhook
- [ ] Private channel, before the invite: resolving in the overlay posts one short "Resolved in CommentLayer by …" line in the channel; reopening posts a "Reopened" line
- [ ] Private channel, after `/invite @CommentLayer (test)`: new channel messages are rewritten in place and no extra line is posted
- [ ] Does joining post a "joined the channel" line, and is it acceptable next to the welcome card? (Slack's docs don't say)

### "Open the page" for three people
- [ ] Already on the layer: straight to the pin, no click
- [ ] Has the extension, not on the layer: one Join click, then the pin
- [ ] No extension: install steps and "Reopen this link", and "Read this note in a plain list" opens on that note
- [ ] Store version 0.1.0 of the extension: the Join button the first time on a layer, straight to the pin after that

### Leaving
- [ ] "Change Slack channel" moves the layer and posts the card in the new channel
- [ ] "Disconnect Slack" stops the posts; the app stays installed
- [ ] Removing the app from the workspace disconnects its layers, and `/commentlayer` is gone
- [ ] Installing into a second workspace works once "Activate Public Distribution" is on

## Test later, on next full validation pass

The running list of everything not yet tested for real. Keep it updated as items are done.

**CommentLayer v2 (assignments + Slack)**
- Everything in the walkthrough above
- The Worker deployed on Cloudflare itself, including the install cookie on the real domain
- The overlay refreshing on return from the Slack tab in a non-headless browser
- A pasted webhook (no Slack app) against a real Slack channel
- The three visitor paths for "Open the page" on real `https` pages
- Slack's Free-plan limit on installed apps (not confirmed from Slack's docs)
- Slack's icon size limits (quoted from memory: square PNG or JPG, 512 to 2000 pixels)
- Toolbar icon click path
- CSV opened in Excel and Google Sheets, to see how the leading apostrophe on `@` notes displays
- Google Sheet layers with the new assignees column

Done and off the list: the Worker in Cloudflare's local runtime (`wrangler dev`), the store zip
from `npm run package`, CSV content when a note starts with `@`, the invite page at phone width
(the lower half fades in on scroll; a full-page screenshot catches it before it has).

## First real run, 2026-12-08

Against the test Worker and a throwaway workspace, as a second member who is not the layer's
creator, in Slack on the web. The layer was connected before the bot could join channels, so
everything below is the webhook-only case.

Passed:
- Request signing: every command and button press was accepted
- `/commentlayer help`, and an unknown word, show the help as written
- `/commentlayer iam`, `who`, `unlink`, `layers`, and the list of your open notes
- Welcome card, round summary and assignment messages render as designed, with the app's icon
- A new assignment posts to the channel and sends the linked person a direct message, both within about 2 seconds; `<b>` and `&` in a note show as typed
- "Mark resolved" and "Reopen" on a channel message rewrite it in place, in 2 to 3 seconds, with who did it
- Resolving and reopening from outside Slack rewrites the direct message in place and posts the one-line reply in the channel
- "Mark resolved" in the direct message resolves the note and posts the one-line reply in the channel
- "Open the page" with no extension: invite card, install steps, the lower section on scroll, and the plain list with the note highlighted
- The app's own conversation is read-only

Found and fixed:
- `/commentlayer` offered no name buttons when every note was already resolved; it now offers everyone assigned in the round

Seen, not changed:
- A handle that matches a real Slack member's name (`@jeff_commentlayer`) turns into a Slack mention in a rewritten message
- The round summary is a snapshot and does not update
- `iam` accepts a name no note uses, without comment
- The channel's original message keeps its "Mark resolved" button after a resolve made elsewhere (webhook-only; the one-line reply is what says so)

Still to run: connect again with `channels:join` (bot joins, in-place channel updates, no one-line
reply), a private channel, change channel, disconnect, uninstall, "Which one is you?" buttons,
`link` for someone else, a second layer, a new round, and "Open the page" with the extension.

### Second pass the same day, after reconnecting with `channels:join`

Passed:
- Slack's install screen granted the fourth permission, and the bot joined the public channel by itself (Slack posts its own "CommentLayer (test) joined" line, next to the reconnect line)
- A note assigned after that is posted by the bot, and resolving it from outside Slack rewrites that message in place with a "Reopen" button; nothing extra is posted
- A note that had been posted through the webhook before the join still gets the one-line reply

Changed: the reconnect line said "Nothing else changed", which is not true when the bot has just joined; it now says messages update in place.
- New round: starting Round 2 in the overlay posted "Blog Post edits · Round 2 has started. 1 note is still open from Round 1." in the channel, with the right count

### Feedback form (added 2026-12-08, not yet run against real Slack)

Needs `FEEDBACK_WEBHOOK` on the test Worker (`npx wrangler secret put FEEDBACK_WEBHOOK --config wrangler.slack-test.toml`, in a real terminal).

- [ ] `/feedback` shows the form; without the secret it says the server takes no feedback and links to GitHub
- [x] Sending posts one message to the feedback channel, with the reply address and "From: slack" (2026-12-08, sent to the endpoint directly; the page itself not yet used against real Slack)
- [x] `<!channel>` and `<b>` typed into the form arrive as plain text and ping nobody (2026-12-08)
- [ ] `/commentlayer help` ends with "Something broken, confusing or missing? Tell us." and the link opens the form
