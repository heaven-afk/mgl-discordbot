# Discord Message Bot

A production-ready Discord bot for message management, backup, and sticky notes.

## Features
- **/move**: Transfer messages and forum posts between text channels, threads, and forum channels.
- **/backup**: Export channel history to JSON/HTML.
- **/stickynote**: Manage persistent pinned messages.
- **/notify** sends new social posts to a Discord channel automatically.

## Setup
1.  Clone the repository.
2.  Run `npm install` to install dependencies.
3.  Copy `.env.example` to `.env` and fill in your Discord credentials.
    - `DISCORD_TOKEN`: Your bot's token.
    - `CLIENT_ID`: Your bot's application ID.
    - `GUILD_ID`: The ID of the server where commands will be registered.
4.  Run `npm run deploy` to register slash commands.
5.  Run `npm start` to launch the bot.

## Social notifications

Use `/notify add` with a source and a destination channel. You need **Manage Server**, and the bot needs **View Channel**, **Send Messages**, and **Attach Files** for the card's MGL logo.

| Platform | Source for `/notify add` |
| --- | --- |
| YouTube | A `UC...` channel ID or `https://www.youtube.com/channel/UC...` link. You can find the ID under **Share channel** → **Copy channel ID** on the channel page. |
| TikTok | Paste a public profile URL such as `https://www.tiktok.com/@majorgamingleague`. The bot reads TikTok's public creator embed. An RSS.app XML feed also works. |
| Instagram | Paste a profile URL such as `https://www.instagram.com/majorgaming.ng/`. The bot can read posts and Reels shown in the public profile embed, a connected Meta account's media feed, or an RSS.app XML feed. |
| Facebook | Paste an RSS.app XML feed for a public Facebook Page or group. |
| Other socials | Paste an RSS.app XML feed URL for a public source it supports, such as X or Bluesky. |

The bot polls feeds about every five minutes while running. Adding a source skips posts already in its feed. In the MGL server, leaving the channel blank uses the default media channel configured in `src/config/notify.json`. New subscriptions in that channel default to a spoiler-wrapped Community ping.

The MGL Instagram and TikTok accounts are preconfigured for that channel. On hosts with a temporary filesystem, these defaults are recreated on startup and the bot checks recent cards in the media channel before sending. Keep Read Message History enabled in that channel. Use persistent storage to retain manual subscriptions and opted-out defaults across deploys and restarts.

Use `/notifystatus` to see watched accounts, destination channels, feed health, queued alerts, and role settings. Use `/notify remove` with a subscription ID to stop watching a source.

Use `/notify role id:<subscription-id> role:<role> mode:spoiler` to keep the role mention in `||spoiler tags||`. Choose `mode:ghost` to remove the mention after sending, or leave the role blank to disable the ping. Discord notification settings determine whether members receive a push alert. The bot needs Read Message History to retry cleanup of a ghost ping after a failed edit.

For direct Instagram alerts, set `NOTIFY_INSTAGRAM_ACCOUNT_ID` and `NOTIFY_INSTAGRAM_ACCESS_TOKEN` in the bot host's environment. Use a professional account's ID and Instagram Login access token with `instagram_business_basic`. The bot checks that the token's account matches the profile URL. The connection reads published posts and Reels available from the account's media feed. Stories and Instagram's separate Reposts tab require a source that exposes them.

Subscriptions, queued posts, and delivery history are stored in `src/storage/notifications.json` by default. If your host resets its filesystem on restart or deploy, set `NOTIFY_STORAGE_PATH` to a file on persistent storage and run one bot instance against that file.

## Development
- `npm run dev`: Run with watch mode.
