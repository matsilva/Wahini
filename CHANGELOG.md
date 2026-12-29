# Changelog

All notable changes to Audetic Takes are listed here, newest first.

**For artists:** an update brings new features and fixes from Audetic into your copy of the app. Your songs, takes, lyrics and fans stay where they are, and so do your colors and fonts in `artist/`. The version you're running is shown at the bottom of **Setup**.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.1] - 2026-12-29

### Fixed

- Deploys with `SITE_DOMAIN` set no longer fail with "Invalid run_worker_first configuration". If your 0.4.0 deploy failed this way, this update deploys it.

## [0.4.0] - 2026-12-29

### Added

- **Your band page.** Under **Setup → Profile** you can now add:
  - **A band photo.** It shows at the top of your public page, and as the picture when someone shares your page or a song. Pick any photo from your phone or computer: the app shrinks it before uploading.
  - **A short bio**, shown in an **About** panel under your music.
  - **Your links**: Instagram, TikTok, YouTube, Spotify, Apple Music, Bandcamp, SoundCloud, Facebook, a booking email, or any website. Each shows as an icon under your name, picked from the address you paste. Reorder them with **↑**.
    Leave any of these empty and the page looks just as it did.
- **Your home page now shares as you.** Paste your page's address into a message or a post and the preview shows your name, tagline and photo, not "Audetic Takes". Search engines see the same.
- **Download your fans.** **Setup → Fans → ↓ CSV** saves the whole list as a spreadsheet file, ready to import into Mailchimp, Buttondown or any mailing tool.
- **Use your own domain** (optional). Attach it to your app in Cloudflare and set the repository variable `SITE_DOMAIN`. `www` then redirects to your bare domain, and shared links name it. The README's "Use your own domain" section walks through it. If you don't set it, nothing changes.
- AI agents can do all of this too: `update_profile` now covers your bio and links, `set_profile_photo_from_url`, `set_profile_photo_from_base64` and `remove_profile_photo` manage the photo, and `export_fans` returns your fan list as CSV.

### Changed

- This update changes the Deploy workflow (to pass `SITE_DOMAIN`), so on forks without `AUDETIC_SYNC_TOKEN` it arrives as an issue: click **Sync fork → Update branch** on your fork's page to install it.

## [0.3.1] - 2026-12-19

### Fixed

- Takes recorded in Chrome, Edge or Firefox now play smoothly on iPhone, iPad and Mac Safari. Before, they crackled, dropped out, showed a length of 00:00 and jumped ahead on their own. The fix also makes the length show up right away and seeking work in every browser.
- Takes you already recorded are fixed the first time anyone plays them after this update. The app tidies how the audio file is packed but never touches the sound itself, and you don't need to do anything.

## [0.3.0] - 2026-12-19

### Added

- Share a single song. On your public page, every song has a **↗** button next to it, and so does the display on a song's page (**↗ Share**) once the song is a Teaser or Released. On a computer it copies the song's link so you can paste it anywhere. On a phone it opens the share sheet, so you can send it in a message or post it to an app.
- A song's link opens your public page on that song: it is highlighted, and **▶ Play** at the bottom plays it straight away. A Teaser's link says it's coming soon. A private song's link shows nothing about it.
- Song links show a preview with the song title and your name when you paste them into messages and social apps.
- AI agents can get a song's link to share, with the new `get_song_link` tool.

## [0.2.0] - 2026-12-19

### Added

- An `artist/` folder for your own colors and fonts. Updates from Audetic never touch it.
- The app version is shown at the bottom of Setup, with a link to this changelog.
- Automatic deploys, and a weekly pull request that brings Audetic updates into your copy.
- Every Audetic update now gets its own version number, and the version at the bottom of **Setup** follows it.
- Automatic updates, if you want them: add the repository variable `AUDETIC_AUTO_UPDATE` set to `true` and enable **Sync upstream** on the Actions tab. Each update is then installed and deployed on its own, without a pull request to merge.
- A check that database migrations are only ever added, never edited, so updates can't break your data.
- Before deploying, a Cloudflare check lists in plain words anything your account or token is missing, and gives a new account its `workers.dev` address.
- Simpler setup: one link creates a Cloudflare token with every permission filled in, and a finished deploy shows your app's address in the run summary.
- Agent access: create a key under Setup → Agents and let an AI agent (Claude, Grok, ChatGPT, Cursor or your own bot) manage your songs, lyrics, takes, albums and releases. Ready-to-paste setup for each agent.
- Your app now serves an MCP server at `/mcp`, its API description at `/api/openapi.json`, and a guide for AI models at `/llms.txt`.
- Capture: throw away a take you don't want. After you stop recording, **✕ Discard** sits in the corner of the display whichever save step you're on, including when you record another take of a song. Unsaved takes in the list under the recorder each get a **✕** button too. Either way, you confirm before anything is deleted.
- Record while you read your lyrics. On a song's **Lyrics** tab, **● Rec** sits next to **Edit**. While you record, the bottom bar shows the time with **Pause** and **■ Stop**, and the lyrics keep scrolling. After you stop, **Save take** adds the take to that song and **✕** discards it. Either way you stay on the lyrics.
- Download a take to use on Instagram, TikTok or anywhere else. On a song's **Takes** tab, tap **↓** next to a take, then **↓ Save file**. On a phone you can tap **Share…** instead to send it straight to an editing app, AirDrop or Files. Files are named like `Night Drive - TK 03 (slow).wav`. Takes recorded on iPhone or Mac Safari come out as `.m4a`. Takes recorded in Chrome or Firefox are converted to `.wav` so they open in phone and video apps. Uploaded MP3, M4A and WAV files come out as they went in. Playback and storage don't change.
- A count-in before recording. After you tap record, the display counts down silently (3, 2, 1) so you can get your hands on your instrument, and the take starts at zero. The level meter is already live, so you can check the mic. Tap **✕** to cancel. It works on the recorder and on a song's **Lyrics** tab. Change the length or turn it off under **Setup → Capture** (0 to 10 seconds, 3 by default). AI agents can change it too.

### Fixed

- The player now shows the full length of recorded takes, which used to read 00:00. The seek bar works on phones and computers: the thumb follows your finger, and the take jumps there when you let go.
- Audio now reaches the browser with its file size, so skipping around in a take works in Safari and on iPhone.

### Changed

- The darker accent color and the record and accent button shading now follow the accent color, so changing one color recolors them all.
- **Share your public page** (under **Setup → Fans**) now hands out your link instead of opening the page. On a computer it copies the link so you can paste it anywhere. On a phone it opens the share sheet, so you can send it in a message or post it to an app.

## [0.1.0] - 2026-12-11

### Added

- Capture: one big button records a take, which becomes a new song or the next take of an existing one. Every take is saved on the device the moment you stop, and a take that fails to upload stays there until you retry.
- Song page: all of a song's takes, with a primary take that represents it; lyrics with a full version history; albums; and uploads of existing audio files.
- Library with listening modes for playing through your songs.
- Public page with released songs to play and teaser songs listed but greyed out.
- Fan signup from the public page, with the fan list (including mailing address) under Setup.
- A seek bar sized for thumbs on a phone.

[Unreleased]: https://github.com/silvabyte/AudeticTakes/compare/v0.4.1...HEAD
[0.4.1]: https://github.com/silvabyte/AudeticTakes/releases/tag/v0.4.1
[0.4.0]: https://github.com/silvabyte/AudeticTakes/releases/tag/v0.4.0
[0.3.1]: https://github.com/silvabyte/AudeticTakes/releases/tag/v0.3.1
[0.3.0]: https://github.com/silvabyte/AudeticTakes/releases/tag/v0.3.0
[0.2.0]: https://github.com/silvabyte/AudeticTakes/releases/tag/v0.2.0
[0.1.0]: https://github.com/silvabyte/AudeticTakes/releases/tag/v0.1.0
