# Floppy Bot development

This project is a private single-channel Twitch chat and rewards bot with a dedicated Windows/macOS app and an SSH-accessible server dashboard. Keep server operations separate from development. Never launch production, publish code, create actual rewards, or expose ports externally without authorization.

- Node 24.12+ runs erasable TypeScript directly. Use ESM with explicit .ts extensions, descriptive function names and short purpose comments. Keep the runtime dependency-free where practical.
- src/main.ts dispatches CLI actions. runtime.ts manages live reconnects. settings.ts owns preferences, account roles and session maintenance. setup-api.ts handles GUI OAuth and setup requests. The dashboard action stays offline even with linked accounts. auth.ts handles provider grants and rotation. events.ts owns outbound Twitch EventSub WebSockets. chat.ts owns commands and cooldowns. songs.ts owns Spotify requests, recovery and deduplication. history.ts and rewards.ts store redemptions and control manual actions. admin.ts serves web/ and private JSON routes. test/ uses node:test.
- Use npm ci, npm run check, npm test and node --check on both web/app.js and web/settings.js. Validate docker compose config -q with a local .env and docker compose build. See README for dashboard preview, OAuth, deployment verification and rollback. The server runs from source. Check all web/*.js and desktop/*.mjs scripts. Desktop builds use Node 26, esbuild, Node SEA and WebviewJS.
- Use .env.example for ADMIN_PASSWORD, TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, REWARDS_ENABLED, SONG_REWARD_ID, SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, SPOTIFY_DEVICE_NAME and ALLOW_EXPLICIT. IN_CONTAINER is image-internal. Never commit .env, callback URLs containing codes, tokens, or state.
- Store tokens and SQLite files in data/ (Compose volume bot-data). commands.sqlite stores trigger, response and switch. history.sqlite records viewer and redemption details by Twitch ID. requests.sqlite tracks song outcomes by redemption ID. Schemas initialize on first use. Before changing an existing schema, implement a transactional versioned migration, back up the stopped volume and test upgrade and rollback on a copy.
- Preserve the Spotify pre-write journal and manual review for uncertain writes. Keep the dashboard private and host-bound to loopback. Use simulated provider calls in tests. Do not read or log secrets.

- Persist settings.json, provider app files and OAuth grants in the existing private data volume. Twitch broadcaster, separate bot, Spotify, YouTube and Apple Music use twitch.json, twitch-bot.json, spotify.json, youtube.json and apple.json. Avoid concurrent processes rotating tokens on the same volume. Never return credential files via the dashboard. Preserve one-time browser-bound state and fixed provider callback origins.
- Application credential pairs in the environment override GUI app settings. Saved preferences supersede behavioral environment defaults. Keep preview and production credentials separate when testing. Use browser fixtures and mocked providers for OAuth testing.

- web/settings.js builds the grouped settings tabs and compact menu from the panels in web/index.html. Keep each preferences form independent and submit only its own fields. Reuse the channel and service controls during first launch. web/integrations.js manages the separate Webhooks and OBS Studio forms with one mapping per reward. web/help.js renders local guide templates on both the dashboard and server setup screen. Mark only public commands or redirect addresses for copying. Keep the dashboard and desktop asset lists in sync.

## Desktop and integrations

- Preserve the AI-assisted development disclosure in the dashboard and README. Use only the original Twitch `:)` emote in web/twitch-smile.png for branding. Do not add AI-generated media.

- desktop/main.ts hosts the private window. desktop/build.mjs packages only the runtime, desktop entry, allowlisted assets and matching native library. Keep dist/ ignored. Native GitHub Actions jobs build Windows x64 and both Mac targets, then use --smoke-test on a temporary offline profile before archiving. Do not ship a shared developer grant.
- bot.ts starts either mode and reserves 8787 before restoring grants. Desktop data lives under LOCALAPPDATA or Library/Application Support. Server data stays under data/. access.ts guards first-run setup and server Basic authentication. desktop-access.ts exchanges a single launch header for a window session. External sign-in gets a one-time link and OAuth cookie only. Apple sign-in uses a separate temporary origin on port 8788. Preserve loopback-only host bindings.
- Treat admin.json, setup.json, integrations.json and all provider files as secrets. Never save an Apple private key. Optional YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET behave like the other environment pairs. Keep the preview offline and use disposable browser fixtures.
- songs.ts routes one request to a selected provider. youtube.ts and apple.ts add playlist metadata. Amazon Music is manual. Preserve manual review and the existing request journal across all services. integrations.ts and obs.ts handle mapped custom rewards. Record before dispatch. PROCESSING becomes REVIEW after interruption. ACCEPTED retries only Twitch fulfillment. Never replay external actions.
- Use README.md for setup, verification, backup and rollback. Avoid opening an additional live session or touching production data for development.

## Git workflow

- Keep master as the stable baseline. Before editing for a feature request, check Git status and start a dedicated feature/<short-description> branch from the latest master. Use fix/<short-description> for bug fixes. Continue on the same branch for follow-ups to that request.
- When origin is available, fetch it and fast-forward master only when safe. Preserve local changes and any divergent history. Never reset or force-push to synchronize branches.
- Run the project checks on the working branch. Keep changes focused and use a pull request to integrate them into master. Commit, publish and merge only when authorized.

- A package.json version change pushed to the default branch triggers a GitHub Release after all builds pass. Use npm version with --no-git-tag-version on an authorized version bump. The release job owns the v-prefixed tag, generated notes and desktop ZIPs. Keep write access scoped to that job.
