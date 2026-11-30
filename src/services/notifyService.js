const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, ContainerBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
    MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes, SectionBuilder, SeparatorBuilder, SeparatorSpacingSize, ThumbnailBuilder, escapeMarkdown
} = require('discord.js');
const { textDisplay } = require('../modules/componentMessage');
const { getFeedUrl, fetchFeed } = require('./notifyFeeds');
const defaults = require('../config/notify.json');

const POLL_INTERVAL = 5 * 60 * 1000;
const HISTORY_SIZE = 500;
const defaultPath = path.join(__dirname, '../storage/notifications.json');
const logoName = 'mgl-notify-logo.png';
const logoPath = path.join(__dirname, '../assets', logoName);

function withRoleMention(payload, roleId, mode = 'ghost') {
    const mention = `<@&${roleId}>`;
    return {
        ...payload,
        components: [textDisplay(mode === 'spoiler' ? `||${mention}||` : mention), ...payload.components],
        allowedMentions: { parse: [], roles: [roleId] }
    };
}

function notificationMessage(feedTitle, post, { test = false, sourceUrl } = {}) {
    const url = new URL(post.url);
    const host = url.hostname.replace(/^www\./, '');
    const tiktokHandle = host === 'tiktok.com' && /^\/@([\w.]+)\/(?:video|photo)\//.exec(url.pathname)?.[1];
    const isYoutube = ['youtube.com', 'youtu.be', 'm.youtube.com'].includes(host);
    const isInstagram = host === 'instagram.com';
    const platform = tiktokHandle ? 'TikTok' : isYoutube ? 'YouTube' : isInstagram ? 'Instagram' : 'Social update';
    const caption = post.title?.replace(/\s+/g, ' ').trim();
    const title = post.creator || feedTitle.replace(/^TikTok · /, '');
    const action = tiktokHandle ? 'Watch on TikTok' : isYoutube ? 'Watch on YouTube' : isInstagram ? 'Open on Instagram' : 'Open post';
    const row = new ActionRowBuilder();

    // Discord link buttons accept URLs up to 512 characters.
    if (url.href.length <= 512) {
        row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(action).setURL(url.href));
    }
    if (tiktokHandle) {
        row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('View profile')
            .setURL(`https://www.tiktok.com/@${tiktokHandle}`));
    } else if (isInstagram && /^https:\/\/www\.instagram\.com\/[\w.]+\/$/.test(sourceUrl || '')) {
        row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('View profile').setURL(sourceUrl));
    } else if (isYoutube && sourceUrl?.startsWith('https://www.youtube.com/feeds/videos.xml?')) {
        const channelId = new URL(sourceUrl).searchParams.get('channel_id');
        if (/^UC[\w-]{22}$/.test(channelId)) {
            row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('View channel')
                .setURL(`https://www.youtube.com/channel/${channelId}`));
        }
    }

    const card = new ContainerBuilder();
    if (post.image) {
        card.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
            new MediaGalleryItemBuilder().setURL(post.image).setDescription(`Cover for ${title}'s ${platform} post`)
        ));
        card.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Large));
    }

    const metadata = [platform, test && 'Test notification', post.published > 0 && `<t:${Math.floor(post.published / 1000)}:R>`]
        .filter(Boolean).join(' · ');
    const header = textDisplay(`**${escapeMarkdown(title.replace(/\s+/g, ' '))}**\n-# ${metadata}`);
    card.addSectionComponents(new SectionBuilder().addTextDisplayComponents(header)
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(`attachment://${logoName}`).setDescription('Major Gaming League logo')));

    const description = [caption && escapeMarkdown(caption), url.href.length > 512 && `<${url.href}>`].filter(Boolean).join('\n\n');
    if (description) card.addTextDisplayComponents(textDisplay(description));
    if (row.components.length) card.addActionRowComponents(row);
    return {
        flags: MessageFlags.IsComponentsV2,
        components: [card],
        files: [{ attachment: logoPath, name: logoName }],
        allowedMentions: { parse: [] }
    };
}

class NotifyService {
    constructor(storagePath, readFeed = fetchFeed) {
        this.storagePath = storagePath;
        this.readFeed = readFeed;
        this.subscriptions = [];
        this.health = new Map();
        this.ready = false;
    }

    init(client) {
        this.client = client;
        try {
            this.subscriptions = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
            if (!Array.isArray(this.subscriptions)) throw new Error('Expected an array of subscriptions.');
        } catch (error) {
            if (error.code !== 'ENOENT') {
                console.error('[Notify] Could not load subscriptions:', error.message);
                return;
            }
        }

        this.ready = true;
        const run = async () => {
            try {
                await this.poll();
            } catch (error) {
                console.error('[Notify] Poll failed:', error.message);
            } finally {
                setTimeout(run, POLL_INTERVAL).unref();
            }
        };
        void run();
    }

    save(subscriptions) {
        fs.mkdirSync(path.dirname(this.storagePath), { recursive: true });
        const tempPath = `${this.storagePath}.tmp`;
        fs.writeFileSync(tempPath, JSON.stringify(subscriptions, null, 2), 'utf8');
        fs.renameSync(tempPath, this.storagePath);
        this.subscriptions = subscriptions;
    }

    list(guildId) {
        if (!this.ready) throw new Error('Subscription storage is unavailable.');
        return this.subscriptions.filter(subscription => subscription.guildId === guildId);
    }

    recordHealth(id, changes) {
        this.health.set(id, { ...this.health.get(id), ...changes });
    }

    async add(guildId, channelId, source) {
        const url = getFeedUrl(source.trim());
        const checkDuplicate = () => {
            if (this.list(guildId).some(subscription => subscription.channelId === channelId && subscription.url === url)) {
                throw new Error('This feed is already watched in that channel.');
            }
        };
        checkDuplicate();

        const createdAt = Math.floor(Date.now() / 1000) * 1000;
        let feed;
        try {
            feed = await this.readFeed(url);
        } catch (error) {
            const problem = error.response?.status ? `HTTP ${error.response.status}` : error.code || error.message;
            throw new Error(`Could not read the feed (${problem}). Check that the source is reachable and public.`);
        }
        checkDuplicate();

        const subscription = {
            id: randomBytes(6).toString('hex'),
            guildId,
            channelId,
            url,
            title: feed.title,
            createdAt,
            seen: feed.posts.map(post => post.id),
            pending: []
        };
        if (guildId === defaults.guildId && channelId === defaults.defaultChannelId) {
            subscription.roleId = defaults.defaultRoleId;
            subscription.roleMode = 'spoiler';
        }
        this.save([...this.subscriptions, subscription]);
        this.recordHealth(subscription.id, { checkedAt: Date.now(), feedFailed: false, count: feed.posts.length });
        return subscription;
    }

    remove(guildId, id) {
        const subscription = this.list(guildId).find(item => item.id === id);
        if (!subscription) return false;
        this.save(this.subscriptions.filter(item => item !== subscription));
        this.health.delete(id);
        return true;
    }

    setRole(guildId, id, roleId, roleMode) {
        const subscription = this.list(guildId).find(item => item.id === id);
        if (!subscription) return false;
        this.update(subscription, { roleId, roleMode });
        return true;
    }

    update(subscription, changes) {
        const updated = { ...subscription, ...changes };
        this.save(this.subscriptions.map(item => item === subscription ? updated : item));
        return updated;
    }

    async poll() {
        const feeds = new Map();
        for (const original of this.subscriptions) {
            let subscription = original;
            try {
                if (!this.subscriptions.includes(subscription)) continue;
                if (!feeds.has(subscription.url)) feeds.set(subscription.url, this.readFeed(subscription.url));
                const feed = await feeds.get(subscription.url);
                if (!this.subscriptions.includes(subscription)) continue;
                this.recordHealth(subscription.id, { checkedAt: Date.now(), feedFailed: false, count: feed.posts.length });

                const known = new Set([...subscription.seen, ...subscription.pending.map(post => post.id)]);
                const newPosts = feed.posts
                    .filter(post => !known.has(post.id) && (!post.published || post.published >= subscription.createdAt))
                    .reverse()
                    .sort((a, b) => a.published - b.published);
                if (newPosts.length) {
                    subscription = this.update(subscription, { pending: [...subscription.pending, ...newPosts] });
                }
            } catch (error) {
                if (this.subscriptions.some(item => item.id === subscription.id)) {
                    this.recordHealth(subscription.id, { checkedAt: Date.now(), feedFailed: true });
                }
                console.warn(`[Notify] Feed check failed for ${subscription.id}:`, error.message);
            }

            if ((!subscription.pending.length && !subscription.mentionCleanup?.length) || !this.subscriptions.includes(subscription)) continue;
            try {
                await this.deliver(subscription);
            } catch (error) {
                if (this.subscriptions.some(item => item.id === subscription.id)) {
                    this.recordHealth(subscription.id, { deliveryFailed: true });
                }
                console.warn(`[Notify] Delivery failed for ${subscription.id}:`, error.message);
            }
        }
    }

    async deliver(subscription) {
        const channel = await this.client.channels.fetch(subscription.channelId);
        if (!channel?.isSendable() || channel.guildId !== subscription.guildId) {
            throw new Error('The destination channel is unavailable.');
        }

        for (const messageId of subscription.mentionCleanup || []) {
            await this.clearMention(channel, subscription, messageId);
        }
        subscription = this.subscriptions.find(item => item.id === subscription.id);

        while (subscription?.pending.length && this.subscriptions.includes(subscription)) {
            const [post, ...pending] = subscription.pending;
            const nonce = createHash('sha256').update(`${subscription.id}:${post.id}`).digest('hex').slice(0, 24);
            let payload = notificationMessage(subscription.title, post, { sourceUrl: subscription.url });
            const role = channel.guild?.roles.cache.get(subscription.roleId);
            if (role && role.id !== subscription.guildId &&
                (role.mentionable || channel.permissionsFor(this.client.user)?.has(PermissionFlagsBits.MentionEveryone))) {
                payload = withRoleMention(payload, role.id, subscription.roleMode);
            }
            const message = await channel.send({ ...payload, nonce, enforceNonce: true });
            const hasMention = this.hasTemporaryMention(message);
            const current = this.subscriptions.find(item => item.id === subscription.id);
            if (!current) {
                if (hasMention) await this.clearMention(channel, subscription, message.id, message);
                return;
            }
            subscription = current;
            this.recordHealth(subscription.id, { deliveredAt: Date.now(), deliveryFailed: false });
            subscription = this.update(subscription, {
                pending,
                seen: [...subscription.seen, post.id].slice(-HISTORY_SIZE),
                mentionCleanup: hasMention ? [...(subscription.mentionCleanup || []), message.id] : subscription.mentionCleanup
            });
            if (hasMention) {
                await this.clearMention(channel, subscription, message.id, message);
                subscription = this.subscriptions.find(item => item.id === subscription.id);
            }
        }
    }

    hasTemporaryMention(message) {
        const first = message.components?.[0];
        return first?.type === ComponentType.TextDisplay && /^<@&\d+>$/.test(first.content);
    }

    async clearMention(channel, subscription, messageId, delivered) {
        try {
            const message = delivered || await channel.messages.fetch({ message: messageId, force: true });
            if (this.hasTemporaryMention(message)) {
                await message.edit({ components: message.components.slice(1), allowedMentions: { parse: [] } });
            }
        } catch (error) {
            if (error.code !== RESTJSONErrorCodes.UnknownMessage) {
                console.warn(`[Notify] Could not clear the temporary mention for ${messageId}:`, error.message);
                return;
            }
        }

        const current = this.subscriptions.find(item => item.id === subscription.id);
        if (current?.mentionCleanup?.includes(messageId)) {
            this.update(current, { mentionCleanup: current.mentionCleanup.filter(id => id !== messageId) });
        }
    }
}

module.exports = new NotifyService(process.env.NOTIFY_STORAGE_PATH || defaultPath);
module.exports.NotifyService = NotifyService;
module.exports.notificationMessage = notificationMessage;
module.exports.withRoleMention = withRoleMention;
