# Floppy Bot

A single-channel Twitch bot and private dashboard for a home server. Node.js runs the TypeScript directly and uses built-in WebSocket, fetch, HTTP and SQLite support. The browser UI uses plain JavaScript. No runtime npm dependencies, public callback, streaming PC agent or additional database service are required.

The broadcaster chooses the channel and grants reward permissions. Reply as the broadcaster or connect a second Twitch account for chat. Floppy Bot does not store a chat transcript.

Each installation needs its own Twitch application and, optionally, a Spotify application. Only the initial administrator password needs to be set in .env. Use **Settings** for provider credentials, browser sign-in, account selection, cooldowns, reward access, the song reward, playback device and explicit-track filter.

## Try the dashboard without Twitch

Install Docker with the Compose plugin. From the project directory on the host, copy the template **only if .env is missing**. Set ADMIN_PASSWORD to a unique, password-manager-generated password of 16 or more ASCII characters. Single-quote the value in .env if it contains special characters.

```sh
test -f .env || (umask 077 && cp .env.example .env)
docker compose config -q
docker compose build
docker compose run --rm --service-ports bot dashboard
```

If Docker runs on another computer, open an SSH tunnel from your desktop. Substitute your SSH username and host. Leave the tunnel open while using the dashboard. Skip this step when running Docker locally.

```sh
ssh -N -L 127.0.0.1:8787:127.0.0.1:8787 user@server
```

Open [Settings](http://localhost:8787/#settings) and sign in as **admin** with ADMIN_PASSWORD. Basic authentication relies on the SSH tunnel for encryption. Keep the port on loopback. Stop preview with Ctrl+C before starting the full bot. The Compose preview and live service use the same named volume. Other Docker projects and standalone test containers with their own volumes retain independent settings. Preview supports real account authorization and read-only device and reward discovery. It never connects to chat, queues tracks or fulfills rewards. Only the full bot maintains the Twitch health check.

- **Commands** supports creating, editing, renaming, disabling and deleting custom replies. Use `{user}` for the viewer's login. Built-ins can be disabled. Try `!help`, `!ping`, `!botuptime` or `!sr` when songs are configured. Default cooldowns are 10 seconds per viewer and 2 seconds channel-wide. Set the viewer cooldown to zero to disable it. The channel minimum is two seconds.
- **Songs** shows each query, matched track when available, viewer, cost, time and status. Fulfilled means accepted into the queue. Playback is not verified.
- **Other rewards** shows custom and automatic Channel Points redemptions. Fulfill or refund pending rewards created by this Twitch application. Manage externally created rewards through Twitch. Built-in Channel Points events are shown as fulfilled. Bits Power-ups aren't tracked.

Each history tab displays the latest 100 observed entries and refreshes every 10 seconds. The database keeps older rows until manually archived. The bot retains viewer names, song inputs and matches, and reward details. Other reward text inputs are discarded. History starts when monitoring begins. Twitch does not replay missed events. The bot also queries outstanding requests for its configured song reward every minute and on fresh connections.

## Connect Twitch

1. Open [Settings](http://localhost:8787/#settings). If your channel supports Channel Points, select **Monitor and manage rewards** and **Save preferences** before authorization.
2. In the [Twitch developer console](https://dev.twitch.tv/console/apps), register a confidential application. Use the exact redirect URL `http://localhost:8787/auth/twitch/callback`.
3. Under **Twitch → Register your app**, enter the client ID and secret, then select **Save Twitch app**. Always use your own application. Never paste credentials, codes or callback links into chat or issues.
4. Select **Sign in with Twitch** and authorize your broadcaster account on Twitch. Check the channel and reply identity after you return to Settings.
5. Optionally, switch accounts on twitch.tv in the same browser before selecting **Connect separate bot**. Choose a different account. The bot login only requests chat access. Clear **Reply as the separate bot** and save to use the broadcaster again. When a selected bot account needs authorization, replies pause instead of silently switching senders.

Twitch grants user:read:chat and user:write:chat. Enabling rewards also requires channel:manage:redemptions on the broadcaster. If you enable that later, sign in as the broadcaster again. Live mode applies changes automatically. Commands and redemption history belong to this installation. Use a separate project and volume for an unrelated channel.

### Optional manual rewards

[Twitch allows only the creating app to update a redemption](https://dev.twitch.tv/docs/api/reference/channel-points). The first command lists your channel's custom rewards. The second creates a real, enabled 250-point reward. Run it only if wanted. Restart the bot after creating rewards to refresh the manageable list.

```sh
docker compose run --rm bot rewards
docker compose run --rm bot create-manual 250 "Stretch break"
```

## Optional Spotify requests

Spotify Premium is required. [Spotify's queue API policy](https://developer.spotify.com/documentation/web-api/reference/add-to-queue) prohibits broadcasting Spotify content and synchronizing it with video. Use this for private listening only. Exclude Spotify audio from stream and recording outputs. For on-stream music use a source and license that permit broadcasting.

1. Open [Settings using the loopback IP](http://127.0.0.1:8787/#settings). The browser may prompt for the dashboard password again. Spotify requires the numeric address for HTTP loopback redirects.
2. Register a Web API app in the [Spotify developer dashboard](https://developer.spotify.com/dashboard). Use `http://127.0.0.1:8787/auth/spotify/callback` exactly. Enter your client ID and secret under **Spotify → Register your app**, save, then select **Sign in with Spotify**. The app requests user-read-playback-state and user-modify-playback-state.
3. Play something on the desired device. Select **Find devices**, choose its unique active name and save. The bot never transfers playback. Leave **Allow explicit tracks** off to reject explicit or unrated tracks.
4. Select **Find eligible rewards** to choose an app-owned reward requiring text input and manual fulfillment. If none exists, stop the Compose bot or preview before running the following command against the same volume. It creates a real 500-point Song Request reward with a 60-second cooldown. Run it once only when ready.

```sh
docker compose run --rm bot create-reward 500
```

5. Return to Settings, pick the new reward or paste the printed ID, then select **Save preferences**. In live mode this may start processing pending requests immediately. Clear the ID and save to disable automation.

Viewers can paste an open.spotify.com track link, Spotify track URI, or artist and title. Text searches take the first match. Invalid requests, missing devices, unavailable tracks and rejected writes trigger a refund. If the write may have succeeded, **Check queue** means inspect Spotify before fulfilling or refunding manually. A durable journal prevents repeat queue attempts for the same redemption. Successful Spotify writes with failed Twitch updates retry only the Twitch action.

## Saved sessions and self-hosting

The named volume stores settings, application credentials, OAuth grants and SQLite files. Reusing that volume keeps accounts connected across container replacement and restarts. Tokens are stored as private files on the host volume, unencrypted at rest. Protect the host, volume and backups. Do not share .env, data, volumes or application credentials.

- [Twitch confidential app renewals](https://dev.twitch.tv/docs/authentication/refresh-tokens/) normally keep working until access is revoked or invalidated. The bot validates at startup and every 55 minutes.
- [Spotify refresh tokens](https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens) have a 180-day lifetime from authorization. Settings shows a renewal date for new sign-ins. Sign in again before that date. Refreshing access tokens never extends the original grant.
- Temporary provider errors during session checks retry automatically. Reopen Settings for current account status. Reauthorize if a provider rejects the grant. To revoke access use the provider's connected apps page.
- Optional TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET or SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in .env override app credentials for the corresponding service. Other .env settings provide initial defaults until preferences are saved in the GUI. The administrator password and network binding remain server-managed.
- The legacy CLI still supports auth-twitch and auth-spotify with redirects `http://localhost:17563/callback` and `http://127.0.0.1:17563/callback`. Only register these extra redirects if using the CLI. Stop other processes using the same volume before running CLI authorization or reward commands.

## Start, verify and roll back

After configuring the accounts and approving deployment, run these on the server. Keep one instance running per channel. Startup can immediately process existing pending song requests.

```sh
docker compose config -q
docker compose up -d --build
docker compose ps
docker compose logs --tail=50 bot
```

Verify EventSub connected, test !ping in chat and check the dashboard. Try one low-cost reward and verify both the queue and Twitch status. Health reflects recent EventSub traffic, including keepalives. Watch for Spotify errors independently. Recreate the container after .env changes. Use the dashboard for account switches while running.

For rollback, stop the bot with `docker compose stop bot`, restore the previous code and .env, rebuild and start. Preserve the named bot-data volume. Before upgrades back up the stopped volume and .env securely. They contain OAuth tokens and private data. Never use `docker compose down -v` to update. Disable live rewards in Twitch if leaving the bot offline.

## Development

Use Node 24.12+ with native TypeScript support. Run `npm ci`, `npm run check` and `npm test`. For a local preview run `node --env-file=.env src/main.ts dashboard`. Local runs store data in ./data independently of Docker. GitHub Actions checks types, runs tests and builds the image.

## Sharing the project

Share only reviewed source files. Each user should create their own private .env from .env.example and register their own apps. The dashboard is intended for one trusted administrator on localhost or an SSH tunnel. Keep it off the public internet. Choose a license and include it in the repository before distributing this project as open source.

## Contributing

Start each feature on its own branch from an up-to-date main. For example, use `git switch -c feature/chat-aliases` for a new feature or `git switch -c fix/device-selection` for a bug fix. Run the development checks and open a pull request into main. Include what changed, how you tested it and any setup changes. Keep credentials and local data out of commits.
