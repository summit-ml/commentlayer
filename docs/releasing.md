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
