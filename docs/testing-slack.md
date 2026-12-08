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
- [ ] "Add to Slack" in the drawer opens Slack's install screen in a new tab, with three permissions and a channel picker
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
- [ ] After `/invite @CommentLayer (test)` in the channel, new channel messages are posted by the bot and are also rewritten when resolved in the overlay
- [ ] Without the invite, channel messages still post (through the webhook)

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
