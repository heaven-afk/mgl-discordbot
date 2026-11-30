const { escapeMarkdown, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { componentMessage } = require('../modules/componentMessage');
const notifyService = require('../services/notifyService');
const defaults = require('../config/notify.json');

function describeSource(sourceUrl) {
    const url = new URL(sourceUrl);
    if (url.hostname === 'www.tiktok.com') {
        return `TikTok · <https://www.tiktok.com${url.pathname.replace('/embed', '')}>`;
    }
    if (url.hostname === 'www.youtube.com') {
        return `YouTube · <https://www.youtube.com/channel/${url.searchParams.get('channel_id')}>`;
    }
    if (url.hostname === 'www.instagram.com') return `Instagram · <${url.href}>`;
    return `RSS.app · <${url.href}>`;
}

async function readDestination(interaction, channelId) {
    const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
    const bot = channel?.permissionsFor(interaction.client.user);
    const canPost = channel?.isSendable() && bot?.has([
        PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles
    ]);
    return { canPost, bot };
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('notifystatus')
        .setDescription('Show social accounts, destinations, feed health, and notification roles')
        .setDMPermission(false)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addIntegerOption(option => option.setName('page').setDescription('Page of subscriptions').setMinValue(1)),

    async execute(interaction) {
        if (!interaction.inGuild() || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({ content: 'You need Manage Server to view notification status.', flags: MessageFlags.Ephemeral });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        if (!notifyService.ready) return interaction.editReply('Notification storage is unavailable.');
        const subscriptions = notifyService.list(interaction.guildId);
        const defaultId = interaction.guildId === defaults.guildId ? defaults.defaultChannelId : null;
        const pageSize = 6;
        const totalPages = Math.max(1, Math.ceil(subscriptions.length / pageSize));
        const page = Math.min(interaction.options.getInteger('page') || 1, totalPages);
        const visible = subscriptions.slice((page - 1) * pageSize, page * pageSize);
        const ids = new Set(visible.map(subscription => subscription.channelId));
        if (defaultId) ids.add(defaultId);
        const destinations = new Map(await Promise.all([...ids].map(async id => [id, await readDestination(interaction, id)])));

        const fields = visible.map(subscription => {
            const status = notifyService.health.get(subscription.id);
            const destination = destinations.get(subscription.channelId);
            const health = status?.feedFailed ? 'Feed check failed' : status?.checkedAt
                ? `Feed reachable · ${status.count || 'No'} recent posts` : 'Waiting for its first check';
            const delivery = !destination.canPost ? 'Bot cannot post here' : status?.deliveryFailed
                ? 'Delivery failed · retry pending' : 'Channel ready';
            const role = interaction.guild.roles.cache.get(subscription.roleId);
            const canPing = role && (role.mentionable || destination.bot?.has(PermissionFlagsBits.MentionEveryone));
            const lastCheck = status?.checkedAt ? ` · <t:${Math.floor(status.checkedAt / 1000)}:R>` : '';
            const lastDelivery = status?.deliveredAt ? ` · Last sent <t:${Math.floor(status.deliveredAt / 1000)}:R>` : '';
            return {
                name: `${escapeMarkdown(subscription.title.replace(/\s+/g, ' '))} · \`${subscription.id}\``,
                value: [
                    describeSource(subscription.url),
                    `<#${subscription.channelId}> · ${delivery} · ${subscription.pending.length} queued${lastDelivery}`,
                    `${health}${lastCheck}`,
                    subscription.roleId && `Ping <@&${subscription.roleId}> · ${subscription.roleMode === 'spoiler' ? 'Spoiler' : 'Ghost ping'}${canPing ? '' : ' · Bot cannot ping this role'}`
                ].filter(Boolean).join('\n')
            };
        });
        const description = [
            defaultId && `**Default media channel** <#${defaultId}> · ${destinations.get(defaultId).canPost ? 'Ready' : 'Bot cannot post here'}`,
            defaultId && `**Default ping** <@&${defaults.defaultRoleId}> · Spoiler`,
            subscriptions.length ? `**Watched feeds** ${subscriptions.length}` : 'No social feeds are connected yet.'
        ].filter(Boolean).join('\n');

        await interaction.editReply(componentMessage({
            title: 'Social notification status', description, fields,
            footer: totalPages > 1 ? { text: `Page ${page} of ${totalPages}` } : undefined
        }));
    }
};
