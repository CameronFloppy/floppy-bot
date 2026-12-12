# Floppy Bot

A single-channel Twitch bot and private dashboard for a home server. Node.js runs the TypeScript directly and uses built-in WebSocket, fetch, HTTP and SQLite support. The browser UI uses plain JavaScript. No runtime npm dependencies, public callback, streaming PC agent or additional database service are required.

The bot uses the broadcaster's Twitch identity for reading and replying. It does not store a chat transcript.

## Try the dashboard without Twitch

From the project directory on camserver, copy the template **only if .env is missing**. Set ADMIN_PASSWORD to a unique, password-manager-generated password of 16 or more ASCII characters. Single-quote the value in .env if it contains special characters.

```sh
test -f .env || (umask 077 && cp .env.example .env)
docker compose config -q
docker compose build
docker compose run --rm --service-ports bot dashboard
```

On your streaming PC, keep this SSH tunnel open while using the dashboard.

```sh
ssh -N -L 127.0.0.1:8787:127.0.0.1:8787 cam@camserver
```

Open [the dashboard](http://127.0.0.1:8787) and sign in as **admin** with ADMIN_PASSWORD. Use the Tailscale hostname or IP if camserver doesn't resolve. Basic authentication relies on the SSH tunnel for encryption. Keep the port on loopback. Stop preview with Ctrl+C before starting the full bot. Preview shares the same command data as the bot. Only the full bot maintains the Twitch health check.

- **Commands** supports creating, editing, renaming, disabling and deleting custom replies. Use `{user}` for the viewer's login. Built-ins can be disabled. Try `!help`, `!ping`, `!botuptime` or `!sr` when songs are configured. Cooldowns are 10 seconds per viewer and 2 seconds channel-wide.
- **Songs** shows each query, matched track when available, viewer, cost, time and status. Fulfilled means accepted into the queue. Playback is not verified.
- **Other rewards** shows custom and automatic Channel Points redemptions. Fulfill or refund pending rewards created by this Twitch application. Manage externally created rewards through Twitch. Built-in Channel Points events are shown as fulfilled. Bits Power-ups aren't tracked.

Each history tab displays the latest 100 observed entries and refreshes every 10 seconds. The database keeps older rows until manually archived. The bot retains viewer names, song inputs and matches, and reward details. Other reward text inputs are discarded. History starts when monitoring begins. Twitch does not replay missed events. The bot also queries outstanding requests for its configured song reward every minute and on fresh connections.

## Connect Twitch

1. Register a confidential app in the [Twitch developer console](https://dev.twitch.tv/console/apps) with redirect URI `http://localhost:17563/callback`. Set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in .env.
2. If your channel has Channel Points, set REWARDS_ENABLED=true before authorization. Leave it false for chat only. Changing this setting requires reauthorization.
3. Run the command below. Open the printed link on your desktop as the broadcaster. After approval, the browser redirects to an unused local port. The connection error is expected. Copy the **entire** address from the address bar into the waiting terminal. Keep the URL private. No callback listener is required.

```sh
docker compose run --rm bot auth-twitch
```

The requested scopes are user:read:chat and user:write:chat, plus channel:manage:redemptions when enabled. Token validation runs on startup and every 55 minutes. Tokens refresh automatically. If authorization is revoked or a refresh token expires, stop the bot and authorize again.

### Optional manual rewards

[Twitch allows only the creating app to update a redemption](https://dev.twitch.tv/docs/api/reference/channel-points). The first command lists your channel's custom rewards. The second creates a real, enabled 250-point reward. Run it only if wanted. Restart the bot after creating rewards to refresh the manageable list.

```sh
docker compose run --rm bot rewards
docker compose run --rm bot create-manual 250 "Stretch break"
```

## Optional Spotify requests

Spotify Premium is required. [Spotify's queue API policy](https://developer.spotify.com/documentation/web-api/reference/add-to-queue) prohibits broadcasting Spotify content and synchronizing it with video. Use this for private listening only. Exclude Spotify audio from stream and recording outputs. For on-stream music use a source and license that permit broadcasting.

1. Create a Spotify Web API app in the [Spotify developer dashboard](https://developer.spotify.com/dashboard). Register `http://127.0.0.1:17563/callback` exactly. Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET.
2. Run the following commands. Use the same browser and redirect-copy process as Twitch. Spotify grants user-read-playback-state and user-modify-playback-state. Start playback on the streaming PC before listing devices.

```sh
docker compose run --rm bot auth-spotify
docker compose run --rm bot devices
```

3. Set SPOTIFY_DEVICE_NAME to the exact active device name. Only one device should have that name. The bot never transfers playback. Leave ALLOW_EXPLICIT=false to reject explicit or unrated tracks.
4. With Twitch rewards enabled, run the next command **once** to create a live 500-point Song Request reward with a 60-second global cooldown. Change the price as desired. Set SONG_REWARD_ID to the printed ID. Keep manual fulfillment and required user input enabled.

```sh
docker compose run --rm bot create-reward 500
```

Viewers can paste an open.spotify.com track link, Spotify track URI, or artist and title. Text searches take the first match. Invalid requests, missing devices, unavailable tracks and rejected writes trigger a refund. If the write may have succeeded, **Check queue** means inspect Spotify before fulfilling or refunding manually. A durable journal prevents repeat queue attempts for the same redemption. Successful Spotify writes with failed Twitch updates retry only the Twitch action.

## Start, verify and roll back

After configuring the accounts and approving deployment, run these on the server. Keep one instance running per channel. Startup can immediately process existing pending song requests.

```sh
docker compose config -q
docker compose up -d --build
docker compose ps
docker compose logs --tail=50 bot
```

Verify EventSub connected, test !ping in chat and check the dashboard. Try one low-cost reward and verify both the queue and Twitch status. Health reflects recent EventSub traffic, including keepalives. Watch for Spotify errors independently. Recreate the container after .env changes. Reauthorizing while running can race token rotation.

For rollback, stop the bot with `docker compose stop bot`, restore the previous code and .env, rebuild and start. Preserve the named bot-data volume. Before upgrades back up the stopped volume and .env securely. They contain OAuth tokens and private data. Never use `docker compose down -v` to update. Disable live rewards in Twitch if leaving the bot offline.

## Development

Use Node 24.12+ with native TypeScript support. Run `npm ci`, `npm run check` and `npm test`. For a local preview run `node --env-file=.env src/main.ts dashboard`. Local runs store data in ./data independently of Docker. GitHub Actions checks types, runs tests and builds the image. To publish from a machine with authenticated GitHub CLI and no existing remote, use `gh repo create floppy-bot --private --source=. --remote=origin --push`.
