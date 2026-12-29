# Audetic Takes

A pocket recorder and release desk for one artist or band. Part of the Audetic suite.

Catch a song idea the moment it arrives: open the app, press the big orange button, and stop when you're done. The take becomes a new song, or the next take of a song you already have. Back home, you shape songs (takes, lyrics with full history, albums) and decide what the public hears:

| Release status              | In your studio | On your public page               |
| --------------------------- | -------------- | --------------------------------- |
| **Private**                 | Everything     | Hidden                            |
| **Teaser** (shadow release) | Everything     | Listed, greyed out, marked _Soon_ |
| **Released**                | Everything     | Playable (the primary take)       |

Your public page is your band's home on the web: your photo, name and tagline, icons linking to your Instagram, Spotify, Bandcamp and the rest, your music, and a short bio. Links you share show your name and photo in messages and social apps.

Fans can sign up from the public page. You see who they are, including their mailing address for swag, under **Setup**, and **↓ CSV** downloads the list for Mailchimp, Buttondown or any mailing tool.

Each deployment belongs to one artist. There are no shared tenants: you deploy your own copy to your own Cloudflare account, and it's yours.

## Deploy your own

You need a GitHub account and a Cloudflare account. Cloudflare's free plan covers small catalogs. There is nothing to install.

It takes about ten minutes, all in the browser:

1. **Fork** this repository on GitHub. In your fork, open the **Actions** tab and click **I understand my workflows, go ahead and enable them**.
2. **Turn on R2**, Cloudflare's file storage, which holds your audio: open [R2 in the Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/r2/overview) and click **Enable**. The free tier is enough, though Cloudflare may ask for a payment method.
3. **Create a Cloudflare API token** with [this link](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22e086da7e2179491d91ee5f35b3ca210a%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22bf7481a1826f439697cb59a20b22293e%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%2209b2857d1c31407795e75e3fed8617a1%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22adc8fa2bc6124928a8b3314dc63a1235%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22c1fde68c7bcc44588cbb6ddbc16d6480%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%2205880cd1bdc24d8bae0be2136972816b%22%2C%22type%22%3A%22edit%22%7D%5D&name=Audetic%20Takes%20deploy). It opens the token form with every permission the deploy needs already filled in. Scroll down, click **Continue to summary**, then **Create token**, and copy the token. Cloudflare shows it only once.
4. **Copy your account ID:** in the Cloudflare dashboard press **Ctrl K** (**⌘ K** on a Mac), type `copy account id` and press Enter.
5. **Add your settings** in your fork under _Settings → Secrets and variables → Actions_. Secrets go on the **Secrets** tab, variables on the **Variables** tab:

   | Kind     | Name                    | Value                               |
   | -------- | ----------------------- | ----------------------------------- |
   | Secret   | `CLOUDFLARE_API_TOKEN`  | the token from step 3               |
   | Secret   | `CLOUDFLARE_ACCOUNT_ID` | the account ID from step 4          |
   | Secret   | `ARTIST_USERNAME`       | the username you'll sign in with    |
   | Secret   | `ARTIST_PASSWORD`       | a long password                     |
   | Variable | `ARTIST_NAME`           | your artist or band name (optional) |
   | Variable | `WORKERS_SUBDOMAIN`     | your `workers.dev` name (optional)  |

6. Under _Settings → Actions → General_, turn on **Allow GitHub Actions to create and approve pull requests**, and save. This lets updates arrive as pull requests.
7. **Deploy:** on the **Actions** tab, open **Deploy** and click **Run workflow**. When it finishes, the run's summary shows your app's address.

If something isn't set up yet, the run stops at **Check configuration** or **Check Cloudflare** and says exactly what to fix, with a link. Fix it and click **Re-run jobs**.

Your app gets an address ending in `.workers.dev`. If your Cloudflare account doesn't have a `workers.dev` name yet, the first deploy creates one from your fork's name, or from `WORKERS_SUBDOMAIN` if you set it.

Open the URL, go to `/signin`, and sign in. Under **Setup → Profile**, set your name and tagline, add a band photo, a short bio and your links. On your phone, add the app to the home screen: it opens straight to the recorder.

### Make it look like you

Colors and fonts live in [`artist/`](artist/README.md). Updates never touch that folder. Commit a change there, and the Deploy workflow ships it.

### Use your own domain

Your app works at its `workers.dev` address from the start. To put it at a domain of your own, such as `yourband.com`:

1. Add the domain to Cloudflare (**Add a domain** in the dashboard; the free plan is fine) if it isn't there yet.
2. Open **Workers & Pages**, pick your app's Worker (its name starts with `audetictakes-takes-production`), go to **Settings → Domains & Routes**, and add two **Custom domains**: `yourband.com` and `www.yourband.com`. Cloudflare sets up DNS and the certificate.
3. In your fork, add the repository variable `SITE_DOMAIN` with the value `yourband.com` (**Settings → Secrets and variables → Actions → Variables**), then run **Deploy** again.

With `SITE_DOMAIN` set, `www.yourband.com` redirects to `yourband.com`, and link previews and shared song links name your domain. Deploys never add or remove custom domains, so the domain stays attached through every update. Without `SITE_DOMAIN`, nothing changes.

### Connect your AI agent

Let an AI agent (Claude, Grok, ChatGPT, Cursor or your own bot) manage your songs for you: find a song and add its lyrics, read lyrics back, add takes, pick the primary take, release songs, organize albums, update your bio, links and photo, and export your fans.

1. Sign in and open **Setup → Agents**.
2. Name a key after the agent (say "Grok") and click **Create**. Copy the key: it's shown only once.
3. Pick your agent's tab and paste the ready-made setup. The key is already filled in.

Under the hood your app serves an [MCP](https://modelcontextprotocol.io) server at `/mcp`, the JSON API described at `/api/openapi.json`, and a short guide for models at `/llms.txt`. Agents send the key as `Authorization: Bearer <key>`. A key can do everything you can except manage keys, and revoking it cuts the agent off at once.

Chat apps whose connectors only take a URL and then ask you to sign in (OAuth) aren't supported yet. That's on the roadmap.

### Getting updates

Every Monday your fork checks for a new Audetic Takes release. When there is one, it opens a pull request named **Update Audetic Takes to vX.Y.Z**. The pull request lists what changed and keeps your `artist/` files as they are. **Merge it, and the Deploy workflow ships the update.** Your songs, takes and fans carry over: database changes apply themselves during the deploy. You can also check for a release right away from **Sync upstream** on the Actions tab.

**Automatic updates.** To skip the pull requests and get every update as soon as it's out, add the repository variable `AUDETIC_AUTO_UPDATE` with the value `true` (**Settings → Secrets and variables → Actions → Variables**) and enable **Sync upstream** on the Actions tab. Each new release is then applied to `main` and deployed on its own: within a few minutes when you **Sync fork**, and daily otherwise. Your `artist/` files are still kept.

Sometimes the update arrives as an issue instead of a pull request:

- **The update changes the GitHub workflows themselves.** GitHub doesn't let the automatic updater push those changes. Click **Sync fork → Update branch** on your fork's page instead. To get these updates as pull requests in future, add a fine-grained personal access token as the secret `AUDETIC_SYNC_TOKEN`, with **Contents**, **Pull requests** and **Workflows** set to read and write.
- **You changed a file outside `artist/` that the update also changed.** The issue names the files. Resolve the conflict with **Sync fork**, or ask for help.

Your running version, with a link to what's new, is at the bottom of **Setup**.

### From your computer instead

Deploying from a computer works too, and updates the same app the workflow deploys:

```sh
bun install
cp .env.example .env      # artist username, password and name
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... bun run deploy
```

`bun run destroy` removes the app and **everything in it**, including every recording.

## What it runs on

The stack is CAFE: **C**loudflare, **A**lchemy, **F**oldkit, **E**ffect.

- **Foldkit** (Elm architecture on Effect) for the installable app. Everything is in `src/`.
- **Effect HttpApi** on a Cloudflare **Worker** for the API, typed end to end. The schema in `src/shared/api.ts` is shared by the client and the Worker.
- **D1** (SQLite) holds songs, takes, lyric versions, albums, fans and sessions. The schema is in `migrations/`.
- **R2** holds the audio. Takes stream with HTTP range requests, so seeking works.
- **Alchemy** declares all of it in `alchemy.run.ts` and deploys it with one command.

### Built for the field

- The recorder captures raw audio, with echo cancellation, noise suppression and auto-gain off. It uses Opus at 160 kbps where the browser supports it.
- Every take is written to the device (IndexedDB) the moment you stop. If the upload fails (no signal at a trailhead), the take stays on the phone and the recorder offers to retry. A take is removed from the device only after the server confirms it.
- Recording keeps running while you browse your songs. A red counter in the header takes you back.

### Security

- The artist account lives in deploy secrets, not the database. Fan passwords are hashed with PBKDF2-SHA256.
- Sessions are random tokens. Only their SHA-256 is stored. The cookie is HttpOnly, Secure and SameSite=Lax.
- Cross-site writes are refused.
- Public audio requests are served only for the primary take of a released song.

## Develop

```sh
cp .env.example .env
bun run dev          # the whole stack locally (Worker, D1, R2, app) at http://localhost:1337
bun run seed         # fill the local app with 3 sample albums and 38 songs
bun run test
bun run typecheck
bun run lint
bun run check:migrations   # migrations must be append-only
bun run test:sync          # the fork updater, against simulated repositories
bun run test:release       # the release cutter, against simulated repositories
```

Releasing is automatic. Every push to `main` that passes CI gets its own release: the **Release** workflow (`scripts/release.ts`) moves the `## [Unreleased]` notes in `CHANGELOG.md` under a new version, sets `package.json` (the version shown in **Setup**), commits `Release vX.Y.Z`, tags it and publishes the GitHub Release. Notes under `### Added`, `### Changed`, `### Deprecated` or `### Removed` make it a minor release, anything else a patch. For a different version (say 1.0.0), set it in `package.json` in your change. Preview the next release with `DRY_RUN=1 bun run release`.

`bun run dev` keeps its state on disk and needs no Cloudflare account.

## Roadmap

- Hosted setup: Audetic deploys and updates your copy for you
- Custom domains: set one `CUSTOM_DOMAIN` variable and the deploy connects your own domain (like `wahini.com`)
- Sign-in (OAuth) for agent connectors in chat apps that only take a URL
- Fan-gated listening (sign up to hear)
- Support: Stripe tips and memberships (one-time, monthly, annual)
- Waveforms, trimming and take comparison
- Background sync of stashed takes

## License

[MIT](LICENSE). Fork it, deploy it, make it yours.
