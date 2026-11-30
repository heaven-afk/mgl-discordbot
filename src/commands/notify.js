const { ChannelType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const notifyService = require('../services/notifyService');
const defaults = require('../config/notify.json');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('notify')
        .setDescription('Send new social posts to a Discord channel')
        .setDMPermission(false)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand(sub => sub.setName('add')
            .setDescription('Watch a YouTube, TikTok, Instagram, or RSS.app source')
            .addStringOption(option => option.setName('source')
                .setDescription('YouTube channel ID or link, TikTok or Instagram profile URL, or RSS.app XML URL')
                .setMaxLength(300).setRequired(true))
            .addChannelOption(option => option.setName('channel')
                .setDescription('Discord channel for the notifications')
                .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .addSubcommand(sub => sub.setName('list')
            .setDescription('List social feeds watched in this server')
            .addIntegerOption(option => option.setName('page')
                .setDescription('Page of subscriptions').setMinValue(1)))
        .addSubcommand(sub => sub.setName('remove')
            .setDescription('Stop watching a social feed')
            .addStringOption(option => option.setName('id')
                .setDescription('Subscription ID from /notify list').setRequired(true)))
        .addSubcommand(sub => sub.setName('role')
            .setDescription('Set or clear a role ping for a subscription')
            .addStringOption(option => option.setName('id')
                .setDescription('Subscription ID from /notify list').setRequired(true))
            .addRoleOption(option => option.setName('role')
                .setDescription('Role to ping. Leave blank to disable the ping.'))
            .addStringOption(option => option.setName('mode')
                .setDescription('Keep the mention in a spoiler or remove it after sending')
                .addChoices({ name: 'Spoiler (default)', value: 'spoiler' }, { name: 'Ghost ping', value: 'ghost' }))),

    async execute(interaction) {
        const flags = MessageFlags.Ephemeral;
        if (!interaction.inGuild() || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({ content: 'You need Manage Server to configure social notifications.', flags });
        }

        const sub = interaction.options.getSubcommand();
        const guildId = interaction.guildId;
        if (sub === 'add') {
            await interaction.deferReply({ flags });
            try {
                const channelId = interaction.options.getChannel('channel')?.id ||
                    (guildId === defaults.guildId ? defaults.defaultChannelId : null);
                if (!channelId) return interaction.editReply('Choose a destination channel.');
                const channel = await interaction.guild.channels.fetch(channelId);
                if (!channel?.permissionsFor(interaction.user)?.has(PermissionFlagsBits.ViewChannel)) {
                    return interaction.editReply('Choose a channel you can view.');
                }
                const botPermissions = channel.permissionsFor(interaction.client.user);
                if (!botPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles])) {
                    return interaction.editReply('The bot needs View Channel, Send Messages, and Attach Files in that channel.');
                }
                const source = interaction.options.getString('source', true);
                const subscription = await notifyService.add(guildId, channel.id, source);
                return interaction.editReply(`Watching for new posts in <#${channel.id}>. Subscription ID \`${subscription.id}\`.`);
            } catch (error) {
                return interaction.editReply({ content: error.message.slice(0, 1800), allowedMentions: { parse: [] } });
            }
        }

        if (sub === 'remove') {
            const id = interaction.options.getString('id', true).trim().toLowerCase();
            const removed = notifyService.remove(guildId, id);
            return interaction.reply({ content: removed ? 'Subscription removed.' : 'No subscription matches that ID.', flags });
        }

        const subscriptions = notifyService.list(guildId);
        if (sub === 'role') {
            const id = interaction.options.getString('id', true).trim().toLowerCase();
            const subscription = subscriptions.find(item => item.id === id);
            if (!subscription) return interaction.reply({ content: 'No subscription matches that ID.', flags });
            const role = interaction.options.getRole('role');
            const mode = interaction.options.getString('mode') || 'spoiler';
            await interaction.deferReply({ flags });
            if (role) {
                if (role.id === guildId) return interaction.editReply('Choose a specific role.');
                const channel = await interaction.guild.channels.fetch(subscription.channelId);
                const botPermissions = channel?.permissionsFor(interaction.client.user);
                const memberPermissions = channel?.permissionsFor(interaction.user);
                if (!memberPermissions?.has(PermissionFlagsBits.ViewChannel)) {
                    return interaction.editReply('You need access to the subscription channel.');
                }
                if (mode === 'ghost' && !botPermissions?.has(PermissionFlagsBits.ReadMessageHistory)) {
                    return interaction.editReply('The bot needs Read Message History in the channel to retry removing the mention.');
                }
                if (!role.mentionable && (!botPermissions?.has(PermissionFlagsBits.MentionEveryone) ||
                    !memberPermissions.has(PermissionFlagsBits.MentionEveryone))) {
                    return interaction.editReply('Choose a mentionable role, or allow both you and the bot to mention all roles in that channel.');
                }
            }
            if (!notifyService.setRole(guildId, id, role?.id ?? null, mode)) {
                return interaction.editReply('No subscription matches that ID.');
            }
            return interaction.editReply({
                content: role
                    ? `Role set to <@&${role.id}>. ${mode === 'spoiler' ? 'The mention will stay under a spoiler.' : 'The mention will be removed after sending.'}`
                    : 'Role ping disabled.',
                allowedMentions: { parse: [] }
            });
        }
        if (!subscriptions.length) return interaction.reply({ content: 'This server has no social notifications yet.', flags });

        const pageSize = 8;
        const totalPages = Math.ceil(subscriptions.length / pageSize);
        const page = Math.min(interaction.options.getInteger('page') || 1, totalPages);
        const lines = subscriptions.slice((page - 1) * pageSize, page * pageSize).map(subscription => {
            const title = subscription.title.replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim() || 'Social feed';
            const queued = subscription.pending.length ? ` (${subscription.pending.length} queued)` : '';
            const role = subscription.roleId ? ` · <@&${subscription.roleId}>` : '';
            return `\`${subscription.id}\` ${title} → <#${subscription.channelId}>${role}${queued}`;
        });
        return interaction.reply({ content: [...lines, `Page ${page} of ${totalPages}`].join('\n'), flags, allowedMentions: { parse: [] } });
    }
};
