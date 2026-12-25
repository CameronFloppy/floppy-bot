# Floppy Bot

Floppy Bot manages one Twitch channel, chat commands and Channel Point requests. Run it in a **Windows or macOS window** while you stream, or use **Docker Compose** on an always-on server. Use one live instance per channel to avoid duplicate chat replies, playlist additions and OBS actions.

[Desktop](#desktop-setup) · [Server](#server-setup) · [Twitch](#connect-twitch) · [Rewards](#channel-point-rewards) · [Music](#song-requests) · [Home Assistant](#home-assistant-and-webhooks) · [OBS](#obs-studio) · [Builds](#development-and-github-actions)

**Development disclosure**

Development was AI-assisted. No AI-generated media was used in this version of Floppy Bot. The logo is [Twitch’s original `:)` emote](https://static-cdn.jtvnw.net/emoticons/v2/1/static/dark/3.0), bundled unchanged for offline use.

## Desktop setup

1. Download the ZIP for your computer from [GitHub Releases](https://github.com/CameronFloppy/floppy-bot/releases). For development builds, see [GitHub Actions and local builds](#development-and-github-actions). The packages include Node. You don't need to install Node or Docker to use a ZIP.
2. Extract the entire archive. Use the matching package below.
3. Launch **Floppy Bot** and follow [Connect Twitch](#connect-twitch). The app opens a dedicated window and uses your default browser for provider sign-in. Return to the app when the browser prompts you.
4. Keep the window open while using the bot. Closing the app stops it. Reopen it to resume with your saved accounts. Starting a configured bot can process outstanding song requests immediately.

| Computer | Package | Launch |
| --- | --- | --- |
| Windows x64 | `Floppy-Bot-win32-x64.zip` | Run `Floppy Bot.exe` next to `webview.node`. Install Microsoft's [WebView2 Evergreen Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) if missing. |
| Mac with Apple silicon | `Floppy-Bot-darwin-arm64.zip` | Move `Floppy Bot.app` into Applications and open it. |
| Intel Mac | `Floppy-Bot-darwin-x64.zip` | Move `Floppy Bot.app` into Applications and open it. |

These are private development builds. Windows packages lack a publisher signature. Mac builds use ad-hoc signing and have no Apple notarization. Your OS may block downloaded builds. Only run builds from a trusted source. You can build from reviewed source locally.

The desktop app uses a private session for the window. No admin password or configuration file is needed. Port 8787 must be free on the desktop. Close any SSH tunnel forwarding that port before starting. Apple Music sign-in also needs port 8788.

### Desktop updates

Open **Settings → Updates** in a packaged desktop app. It checks public GitHub Releases at launch and every 24 hours by default. Turn off automatic checks to check manually. **Stable** excludes prereleases. **Beta** includes them. Returning to Stable waits for a newer stable version. Local development builds with the same version number do not count as an upgrade.

1. Review the release notes and choose **Download update**. Floppy Bot checks the ZIP against its embedded public key. An unsigned release requires a manual install.
2. Save edits and finish streaming. Choose **Restart and install** and confirm. Canceling leaves the verified download available until you discard it, change channels or close the app.
3. Floppy Bot replaces the two Windows binaries or the Mac app bundle in place, runs an offline startup check, then reopens your profile. The app folder must be writable. Windows needs the system tar.exe utility. Your data stays in the separate profile folder.

A failed swap or startup check triggers restoration of the previous app. If installation is interrupted and the app does not reopen, stop any remaining Floppy Bot processes. Inspect the adjacent hidden `.floppy-update-*/previous` folder for original files or reinstall the previous trusted package manually. Keep your current profile and redemption history. The startup check cannot detect problems that only occur after connecting to live accounts.

## Server setup

Use a recent Docker Compose v2 or newer with optional env file support. Run commands in the project directory. No `.env` is needed for new installations. The dashboard binds to loopback and is intended for one trusted administrator.

### Preview first

Check that host ports 8787 and 8788 are available. Build the image and open a preview with the persistent `bot-data` volume.

```sh
docker compose config -q
docker compose build
docker compose run --rm --service-ports bot dashboard
```

Preview saves settings and sign-ins, supports read-only discovery and keeps chat, fulfillment, reward creation and automatic actions offline. Leave this terminal open. Skip preview if you are ready to [run live](#run-live).

### Open the dashboard

If the server is remote, run this on your computer and keep the tunnel open. Substitute your SSH login and server name. The second forward is for Apple Music sign-in.

```sh
ssh -N -L 127.0.0.1:8787:127.0.0.1:8787 -L 127.0.0.1:8788:127.0.0.1:8788 user@server
```

1. Open [Floppy Bot](http://localhost:8787/) in your computer's browser. Keep both ports private. HTTP Basic authentication relies on the SSH tunnel for encryption.
2. On a new server, obtain a single-use setup code in a second interactive terminal on the server. **During preview**, run `docker compose run --rm bot setup-code`. **With a live service**, run `docker compose exec bot node src/main.ts setup-code`. A new code replaces the previous one and expires after ten minutes.
3. Enter the code and create a unique password of 16–128 printable ASCII characters without spaces. Save it in your password manager. The server stores a salted password verifier in the volume.
4. When the browser prompts, sign in as **admin** with that password. If `ADMIN_PASSWORD` is already configured in `.env`, use that password instead. Existing installations skip password creation.
5. Follow [Connect Twitch](#connect-twitch). Stop preview with Ctrl+C before starting live mode. Never run preview and live processes on the same data at once.

### Run live

Start only when you are ready for chat replies, automations and processing pending song requests. To start directly without preview, run these commands and then [open the dashboard](#open-the-dashboard).

```sh
docker compose up -d --build
docker compose ps
docker compose logs --tail=50 bot
```

After Twitch connects, look for **Connected**, send `!ping` in chat and expect **Pong!**. The container health check reports recent Twitch EventSub traffic. It can remain unhealthy while waiting for setup or a channel. It does not monitor external apps. Stop the service with `docker compose stop bot`.

## Connect Twitch

1. Register a **confidential** application in the [Twitch developer console](https://dev.twitch.tv/console/apps). Each installation uses its own application. Enter the exact redirect URL shown below.
2. On the welcome screen, enter your client ID and secret and select **Save Twitch app**. The bot keeps them in its private data folder.
3. If your channel supports Channel Points, check **Enable Channel Points and reward actions**. Choose any music services you want or leave them off. Select **Sign in with Twitch** and approve the broadcaster account. Live mode starts after authorization. Check the account shown in **Settings → Twitch channel**. This is the only required connection for chat.
4. Optional separate chat account — switch Twitch accounts in the same browser and select **Settings → Bot account → Connect separate bot**. To return to the broadcaster, clear **Reply as the separate bot** and save. If the selected bot loses authorization, chat pauses.
5. To enable rewards later, open **Settings → Channel Points**, select **Monitor and manage rewards**, save and sign in again under **Twitch channel**. Chat uses `user:read:chat` and `user:write:chat`. Rewards add `channel:manage:redemptions` on the broadcaster.

| Provider | Exact OAuth redirect URL |
| --- | --- |
| Twitch | `http://localhost:8787/auth/twitch/callback` |
| Spotify | `http://127.0.0.1:8787/auth/spotify/callback` |
| Google / YouTube | `http://localhost:8787/auth/youtube/callback` |

For a server, begin authorization on the matching hostname. Spotify uses the numeric loopback address. You may need to sign into the dashboard again. Use the same browser profile from start to finish and finish one sign-in at a time.

### Settings tabs

Select **Setup guide** on the welcome screen or any settings tab for step-by-step instructions. The guide can take you to a missing prerequisite. Use **Copy** for redirect addresses, or **How do I get a code?** on a new server for the setup command. **How it works** explains commands and how to review song requests and other rewards. Close a guide with **Close** or Escape to continue editing.

Use the tabs on the left or the section menu on small screens. Each form saves independently. A dot marks a tab with unsaved preferences. Switching tabs keeps those edits until you reload or leave the page. Save them before starting a browser sign-in.

| Group | What to set up |
| --- | --- |
| Channel | **Twitch channel** connects the broadcaster. **Chat cooldowns**, **Built-in commands** and **Bot account** are optional. |
| Rewards | **Channel Points** enables reward access and reward creation. **Webhooks** and **OBS Studio** work independently. Use either, both or neither. |
| Music | **Song requests** controls the reward, service modes and explicit tracks. Automatic services get their own tabs for sign-in and device or playlist selection. |

**Commands** lets you add, rename, switch off and delete custom replies. Use `{user}` for the viewer's login. Built-ins include `!help`, `!ping`, `!botuptime` and `!sr` when songs are enabled. Default cooldowns are 10 seconds per viewer and 2 seconds across the channel. Set the viewer value to 0 to disable it.

Use the trash can beside a command’s switch and confirm the name to delete it. Deletions persist across restarts. **Settings → Built-in commands → Restore defaults** brings back all deleted built-ins enabled. Existing switches and custom replies stay unchanged. Built-in names remain reserved. Deleting `!sr` only removes the chat reply and leaves song redemptions running. Deleted custom replies cannot be restored this way.

## Channel Point rewards

**Settings → Channel Points → Create a Twitch reward this app can fulfill** is available in live mode after granting reward access. Enter a title and point cost. For a song reward, check **Song request** to require text input and a 60-second cooldown. Confirm the channel and select **Create on Twitch** only when ready. This immediately creates an enabled reward. If the response is uncertain, check Twitch before trying again.

- Assign one action per reward. Use **Find custom rewards** to see the queue behavior, or leave a reward unassigned for manual handling. A selected song reward is reserved for music.
- **Auto-fulfill** means the bot can mark a successful action fulfilled, removing it from the Twitch queue. Only the [Twitch application that created a reward](https://dev.twitch.tv/docs/api/reference/channel-points) can change its redemption status. **Resolve in Twitch** rewards still trigger actions but require manual resolution there. **Skips queue** rewards are already fulfilled by Twitch.
- A successful HTTP response, acknowledged OBS action, Spotify queue write or playlist insertion counts as acceptance. A webhook response cannot verify what a downstream automation did. Uncertain writes, failed integrations and manual requests need review. Check the destination before fulfilling or refunding. Replayed Twitch events never intentionally repeat an external action.
- **Songs** and **Other rewards** show the latest 100 entries, refreshed every 10 seconds. History remains after fulfillment. **Fulfill** and **Refund** are available for eligible pending requests. Automatic Channel Point events appear as fulfilled. Twitch does not replay missed events. Song requests also reconcile on connect and once per minute.

## Song requests

Choose **Off**, **Manual review** or the supported automatic mode for each service under **Settings → Song requests**. Select **Save song requests** to reveal a separate tab for each automatic service. Manual review needs no music account. In **Songs**, inspect the request, open the music service if wanted and select **Fulfill** or **Refund**. Check for a prior write before acting on any **Check queue** entry.

| Service | Manual input | Automatic destination |
| --- | --- | --- |
| Spotify | Track link or Spotify track URI | Active Spotify Premium device queue |
| Apple Music | Song link or album link containing `?i=TRACK_ID` | Editable Apple Music library playlist |
| YouTube Music | Music or standard YouTube watch link, or `youtu.be` link | YouTube playlist through YouTube Data API v3 |
| Amazon Music | Full Amazon Music album or track link | Manual only. [Amazon's developer API](https://developer.amazon.com/docs/music/API_web_overview_v2.html) requires closed-beta approval. |

You can mix modes. A recognized link selects its service. Artist and title text uses **Default for artist and title requests**. One request goes to one service. Automatic searches take the first match. Unsupported links and invalid searches can be refunded. A playlist addition does not start playback. Keep listening private and exclude music from broadcasts and recordings. Review the [Spotify queue policy](https://developer.spotify.com/documentation/web-api/reference/add-to-queue).

**Finish setup after connecting the services below.** Return to **Settings → Song requests** and use **Find eligible rewards** to pick an app-owned text reward with queueing enabled. Select **Save song requests**. This can process pending requests immediately. Clear **Song reward ID** and save to stop song processing. The journal records an attempt before writing to a service. If a song write succeeds but Twitch is unavailable, only the Twitch status update is retried.

### Spotify

1. In the [Spotify developer dashboard](https://developer.spotify.com/dashboard), create a Web API app with the numeric redirect above. Enter the app ID and secret under **Settings → Spotify** and sign in with Spotify.
2. Start playback on the desired device and select **Find devices**. Choose its unique active name and save. Floppy Bot never transfers playback. Unavailable devices and rejected requests can result in refunds.
3. Keep **Allow explicit tracks** off to reject explicit or unrated Spotify results. Renew the connection by the date shown in Settings.

### Apple Music

1. For automatic additions, use an Apple Music subscription and [Apple Developer](https://developer.apple.com/account/) access. Register a Media Services ID, configure a MusicKit key and securely retain the downloaded `.p8` file. See Apple's [developer token guide](https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens).
2. Under **Settings → Apple Music**, enter the Team ID and Key ID, choose the key file and select **Connect Apple Music**. The bot uses the key to sign tokens and does not save the key. On a server, follow the sign-in link. Allow the Apple pop-up and authorize in the browser within ten minutes.
3. Create a playlist in your library, choose **Find Apple Music playlists**, select the editable playlist and save. The bot uses Apple's [playlist API](https://developer.apple.com/documentation/applemusicapi/add-tracks-to-a-library-playlist). Repeat sign-in by the renewal date or if access is revoked.

### YouTube Music

1. In [Google Cloud](https://console.cloud.google.com/apis/credentials), enable YouTube Data API v3, configure the consent screen and add your account as a test user if necessary. Create a **Web application** OAuth client with the Google redirect above.
2. Save its ID and secret under **Settings → YouTube Music**. Sign in with Google and grant playlist access. Create a regular playlist in YouTube, choose **Find YouTube playlists**, select it and save.
3. The [YouTube playlist API](https://developers.google.com/youtube/data/docs/playlistItems/insert) adds public music-category videos. Availability in YouTube Music varies. YouTube has no reliable clean-lyrics flag, so automatic requests stay in review unless **Allow explicit tracks** is enabled. This preference affects all services.

## Home Assistant and webhooks

1. Create an automation in Home Assistant with a [Webhook trigger](https://www.home-assistant.io/triggers/webhook/). Use an unpredictable ID, keep local-only access enabled and allow POST. Choose a safe action such as flashing a light. Avoid actions that affect safety or security.
2. In **Settings → Webhooks**, select **Find custom rewards** and choose a reward. Paste the complete URL, for example `http://homeassistant.local:8123/api/webhook/YOUR_RANDOM_ID`. Use an address reachable from the bot or container. For other services use their JSON webhook URL. Keep the URL secret.
3. Select **Save webhook**. New redemptions send one JSON POST with `redemption_id`, `reward_id`, `title`, `cost` and `redeemed_at`. Use `trigger.json.title` in Home Assistant. No viewer input is sent. Only HTTP 2xx counts as success. The bot rejects redirects and does not retry a timeout.

## OBS Studio

1. In OBS, open **Tools → WebSocket Server Settings**. Enable the server and authentication. Keep it on a trusted private network. See the [OBS WebSocket protocol](https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md).
2. Select **Settings → OBS Studio → Connect OBS Studio**. The default is `ws://127.0.0.1:4455` for a desktop bot on the OBS computer. For Docker or a different computer, use the private address of the OBS machine. Enter the password and select **Test and save OBS connection**.
3. Find a reward, choose an action and **Load from OBS**. Select an existing scene or source. Choose **Save action**. Verify the target in OBS before enabling viewer access.

| Action | Behavior |
| --- | --- |
| Show a source temporarily | Choose a hidden source and a duration of 1–300 seconds. The bot shows it and then hides it. Already visible or overlapping requests need review. If connectivity is lost, check visibility manually. |
| Restart media | Restart an existing media or VLC input. Configure the source to be visible in your scene. |
| Switch program scene | Immediately change the live program scene. It stays selected until another switch. |

## Storage, upgrades and troubleshooting

| Installation | Private data |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Floppy Bot` |
| macOS | `~/Library/Application Support/Floppy Bot` |
| Docker Compose | Named volume `bot-data` at `/app/data` |
| Node server from source | `./data` |

Settings, app credentials, grants, webhook URLs, OBS credentials, commands and redemption history persist locally. Secrets other than the admin password verifier are stored unencrypted. Protect your account, files and backups. Never share tokens, private keys, sign-in links, callback URLs, data directories or `.env`. The bot keeps redemption details and viewer names but no chat transcript.

- Back up the stopped app's data and any `.env` before an upgrade. Replace the desktop package or rebuild the Compose image, keeping the same data. To roll back, stop the app, restore the previous package or source and its matching backup, then restart. Avoid restoring an old journal over newer redemptions. Never use `docker compose down -v` to update.
- If sign-in fails, verify the exact callback, port availability, SSH forwards and browser profile. Refresh expired grants in Settings. Revoke access through the provider. A failed action may already have taken effect. Check the queue, playlist, automation history or OBS scene first.
- Existing `.env` values remain supported. `ADMIN_PASSWORD` overrides the saved verifier. Complete provider client ID and secret pairs override dashboard credentials. Behavioral variables supply defaults until saved in the UI. See `.env.example`. To recover a lost server password, securely set a unique `ADMIN_PASSWORD` of at least 16 characters in `.env` and recreate only the bot container.
- Legacy server commands remain available. Stop other processes using the volume before running `docker compose run --rm bot rewards`, `devices`, `auth-twitch` or `auth-spotify`. CLI authorization uses `http://localhost:17563/callback` for Twitch and `http://127.0.0.1:17563/callback` for Spotify. The CLI actions `create-manual 250 "Stretch break"` and `create-reward 500` create real rewards.

## Development and GitHub Actions

Use Node 24.12+ for the server and Node 26 for desktop builds. The server runs TypeScript directly. Desktop packaging uses esbuild, [Node single executable applications](https://nodejs.org/api/single-executable-applications.html) and [WebviewJS](https://webview.js.org/getting-started/installation/) with the system WebView2 or WebKit engine.

The desktop build uses sharp to size the existing Twitch smile for the Windows executable and macOS app bundle. It uses resedit to embed the Windows icons and app name in the packaged executable. Both tools run only during packaging.

```sh
npm ci
npm run check
npm test
node src/main.ts dashboard
```

For a new local preview, run `node src/main.ts setup-code` in a second terminal in the same directory. The optional `node --env-file=.env src/main.ts dashboard` loads legacy settings. Preview uses separate data from Docker. On Windows or macOS, `npm run desktop` starts the live desktop app. Use `npm run build:desktop` to build for that computer in `dist/`.

The **Check and build** workflow runs on pushes, pull requests and manual dispatch. Linux checks types, browser scripts, tests, Compose configurations and the Docker image build. Native jobs package Windows x64 and both Mac architectures. They launch the bundled app with a disposable offline profile and check that first-run setup renders. Download the matching ZIP from the workflow run's **Artifacts** within 14 days. The workflow does not deploy the server or push container images.

### Sign desktop updates

The desktop build embeds `desktop/update-public.pem`. Configure the matching Ed25519 private key as the GitHub Actions repository secret `UPDATE_SIGNING_KEY` before publishing updates. On the machine holding the key, with GitHub CLI authenticated as a repository administrator, run the following from the project root.

```sh
gh secret set UPDATE_SIGNING_KEY --repo CameronFloppy/floppy-bot < .release-keys/update.pem
```

Back up the private key securely outside the repository. Never include it in commits, ZIPs, Docker builds, or logs. Keep the public key stable across releases. Losing or changing it requires a manual install to establish a new key.

Only the release job signs the tested ZIPs. It publishes one detached `.sig` per package covering the release tag, file name and SHA-256 digest. A mismatched key stops publication. A missing key emits a warning and preserves manual ZIP releases. These signatures are independent of Windows publisher signing and Mac notarization.

### Publish a version

1. Start a feature or fix branch from the latest `master`. When preparing a release, run `npm version patch --no-git-tag-version` or substitute `minor` or `major`. Include both `package.json` and `package-lock.json` in the pull request. Leave tag creation to the workflow.
2. Merge the reviewed change into `master`. On a push to the default branch, Actions compares the package version before and after the entire push. Pull requests, feature branches, manual runs and unchanged versions only run checks and builds.
3. After the Linux checks and all three native builds pass, Actions creates a tag such as `v0.2.0` at the tested commit and publishes a GitHub Release with generated notes and the three ZIPs. A version such as `0.2.0-rc.1` produces a prerelease. Existing tags are left untouched.

If a build fails, fix it and rerun the original workflow when appropriate. If publication stops after creating a tag or draft, inspect the release and its assets before retrying. Review licensing and platform signing requirements before distributing builds outside the project.
