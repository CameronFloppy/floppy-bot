# Floppy Bot development

This project is a private single-channel Twitch chat and rewards bot with an SSH-accessible command manager. Keep server operations separate from development. Never launch production, publish code, create actual rewards, or expose ports externally without authorization.

- Node 24.12+ runs erasable TypeScript directly. Use ESM with explicit .ts extensions, descriptive function names and short purpose comments. Keep the runtime dependency-free where practical.
- src/main.ts dispatches CLI actions. runtime.ts manages live reconnects. settings.ts owns preferences, account roles and session maintenance. setup-api.ts handles GUI OAuth and setup requests. The dashboard action stays offline even with linked accounts. auth.ts handles provider grants and rotation. events.ts owns outbound Twitch EventSub WebSockets. chat.ts owns commands and cooldowns. songs.ts owns Spotify requests, recovery and deduplication. history.ts and rewards.ts store redemptions and control manual actions. admin.ts serves web/ and private JSON routes. test/ uses node:test.
- Use npm ci, npm run check, npm test and node --check on both web/app.js and web/settings.js. Validate docker compose config -q with a local .env and docker compose build. See README for dashboard preview, OAuth, deployment verification and rollback. No separate JS bundle or transpilation step.
- Use .env.example for ADMIN_PASSWORD, TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, REWARDS_ENABLED, SONG_REWARD_ID, SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, SPOTIFY_DEVICE_NAME and ALLOW_EXPLICIT. IN_CONTAINER is image-internal. Never commit .env, callback URLs containing codes, tokens, or state.
- Store tokens and SQLite files in data/ (Compose volume bot-data). commands.sqlite stores trigger, response and switch. history.sqlite records viewer and redemption details by Twitch ID. requests.sqlite tracks song outcomes by redemption ID. Schemas initialize on first use. Before changing an existing schema, implement a transactional versioned migration, back up the stopped volume and test upgrade and rollback on a copy.
- Preserve the Spotify pre-write journal and manual review for uncertain writes. Keep the dashboard private and host-bound to loopback. Use simulated provider calls in tests. Do not read or log secrets.

- Persist settings.json, provider app files and OAuth grants in the existing private data volume. Twitch broadcaster, separate bot and Spotify use twitch.json, twitch-bot.json and spotify.json. Avoid concurrent processes rotating tokens on the same volume. Never return credential files via the dashboard. Preserve one-time browser-bound state and fixed provider callback origins.
- Application credential pairs in the environment override GUI app settings. Saved preferences supersede behavioral environment defaults. Keep preview and production credentials separate when testing. Use browser fixtures and mocked providers for OAuth testing.

## Git workflow

- Keep main as the stable baseline. Before editing for a feature request, check Git status and start a dedicated feature/<short-description> branch from the latest main. Use fix/<short-description> for bug fixes. Continue on the same branch for follow-ups to that request.
- When origin is available, fetch it and fast-forward main only when safe. Preserve local changes and any divergent history. Never reset or force-push to synchronize branches.
- Run the project checks on the working branch. Keep changes focused and use a pull request to integrate them into main. Commit, publish and merge only when authorized.
