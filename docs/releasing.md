# Releasing

## npm

1. Bump `version` in `package.json` and commit (`CommentLayer x.y.z`).
2. Check: `npm run typecheck && npm test && npm run build`.
3. Publish. The account requires two-factor auth on every publish, and access tokens no
   longer bypass it, so run this yourself in an interactive terminal:

   ```sh
   npm publish --access public
   ```

   npm either opens the browser for the 2FA step or asks for a code. If it only prints
   `EOTP`, pass the six digits from the authenticator app registered with npm:

   ```sh
   npm publish --access public --otp=<six digits>
   ```

   The code changes every 30 seconds, so read it and run the command right away.
   `pnpm publish --no-git-checks` does the same with the `publishConfig` entry points
   swapped in, but it cannot hand off to the browser; `npm pack` then
   `npm publish commentlayer-x.y.z.tgz` is the equivalent with plain npm.

4. Confirm: `npm view commentlayer version`.

Never paste a token into chat or a commit. If one leaks, revoke it at npmjs.com → Access
Tokens.

## Chrome Web Store

1. Bump `version` in `extension/src/manifest.json` to match.
2. `npm run package` writes `commentlayer-<version>.zip`.
3. Developer Dashboard → CommentLayer → Package → Upload new package, then Submit for
   review. The listing copy lives in `store/LISTING.md`; the Privacy tab only needs
   changes when permissions or data use change.

Listing: https://chromewebstore.google.com/detail/commentlayer/ialifdemnohhenlecooccbalolabjgpa

## Worker

`cd worker && npx wrangler deploy`. `STORE_URL` in `worker/wrangler.toml` is where
`/install` sends people.

## Slack app

Done once for the hosted service; people connecting a layer only ever press Allow.

1. Create the app at `api.slack.com/apps` from `slack/manifest.json`, in the workspace that will own it.
2. Set its three secrets on the Worker: `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET`
   (`npx wrangler secret put …`, run in a real terminal so it can prompt for the value).
3. Upload the icon under Basic Information (`brand/icon-512.png` or `brand/icon-1024.png`).
4. Turn on distribution: Manage Distribution → Share Your App with Other Workspaces → complete the
   checklist → Activate Public Distribution. Until then the app installs only in the workspace it
   was created in, and anyone else's install fails with `invalid_team_for_non_distributed_app`.
   This is unlisted distribution: no Slack Marketplace listing is needed for it.
   Every URL in the manifest must be HTTPS, which they are.
5. Do not deactivate distribution later: Slack removes the app from every other workspace that
   installed it.

Workspaces can restrict installs to admins, require admin approval, or allow only Marketplace
apps. People there see Slack's own request-approval screen; nothing in CommentLayer changes that.
Slack recommends a Marketplace listing for apps distributed commercially.

### Slack Marketplace listing

Optional; it lists the app in Slack's directory and removes the "App not approved by Slack" notice
on the install screen. The listing is filled in under Submit to Slack Marketplace in the app's
settings:

- **Short description** (10 words or fewer) and **long description**: `display_information` in
  `slack/manifest.json`. Keep the two in step.
- **Images:** `brand/slack/slack-*-1600x1000.png`, rendered from `brand/slack/images.html`.
- **Installation landing page:** `https://commentlayer.summitml.com/slack` (`worker/pages/slack.html`).
  The install starts inside a layer, so the page gives instructions, not an Add to Slack button.
- **Privacy policy:** `https://commentlayer.summitml.com/privacy`. **Support:** the feedback form at
  `https://commentlayer.summitml.com/feedback`, which needs no account.
- Category Developer Tools (plus Design and Productivity), English, free.

## Feedback form

`/feedback` is a short form (message, optional email) that posts to a Slack channel of ours. It is
off until the Worker has `FEEDBACK_WEBHOOK`:

1. In our own Slack workspace, create an incoming webhook for a private channel such as
   `#commentlayer-feedback` (any Slack app with Incoming Webhooks turned on will do; it does not
   have to be the CommentLayer app).
2. `npx wrangler secret put FEEDBACK_WEBHOOK` in a real terminal, and paste the webhook address.

With it set, `/commentlayer help` in Slack ends with a link to the form. Everyone together can send
30 an hour; nothing is stored on the Worker.

## After a release is live

Once the Worker is deployed and the new versions are on npm and the Chrome Web Store, bring
the public descriptions up to date with what shipped:

- **npm:** the page shows `description` from `package.json` and this repo's `README.md` as of
  the published version, so both must be right before `npm publish`.
- **Chrome Web Store:** paste the summary and description from `store/LISTING.md` into the
  Developer Dashboard, and review the Privacy tab against `worker/pages/privacy.html`.
- **Landing page:** the "no invite" view of `worker/pages/join.html`, served at
  `commentlayer.summitml.com`. It ships with the Worker deploy.
- **Marketing site:** the CommentLayer section of
  `apps/web/src/views/products/OpenSource.tsx` in `summit-marketing-site`.

## Marketing-site mirror

`packages/commentlayer` in the monorepo is synced from this repo with a merge commit that
carries `git-subtree-dir` / `git-subtree-mainline` / `git-subtree-split` trailers, so
`scripts/mirror-commentlayer.sh` can reproduce this history. Merge those PRs with a merge
commit or fast-forward, never a squash.
