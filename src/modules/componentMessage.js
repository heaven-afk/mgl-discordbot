const {
    ComponentType, ContainerBuilder, FileBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags,
    SectionBuilder, TextDisplayBuilder, ThumbnailBuilder, escapeMarkdown
} = require('discord.js');

function textDisplay(content) {
    return new TextDisplayBuilder().setContent(content);
}

function componentMessage(embed, { content, rows = [], ephemeral = false, roles = [] } = {}) {
    const components = [];
    if (content) components.push(textDisplay(content));

    const card = new ContainerBuilder();
    if (embed.color != null) card.setAccentColor(embed.color);

    const heading = embed.title && (embed.url
        ? `## [${escapeMarkdown(embed.title.replace(/\s+/g, ' '))}](<${embed.url}>)`
        : `## ${embed.title}`);
    let intro = [embed.author?.name && `-# ${embed.author.name.replace(/\s+/g, ' ')}`, heading, embed.description]
        .filter(Boolean);
    let fields = (embed.fields || []).map(field => `**${field.name}**\n${field.value}`);
    if (fields.length > 24) fields = [...fields.slice(0, 24), fields.slice(24).join('\n\n')];
    const timestamp = Date.parse(embed.timestamp);
    const footer = [embed.footer?.text, Number.isFinite(timestamp) && `<t:${Math.floor(timestamp / 1000)}:f>`]
        .filter(Boolean).join(' · ').replace(/^(.+)$/gm, '-# $1');
    const text = [...intro, ...fields, footer].filter(Boolean);
    const overflow = (content?.length || 0) + text.reduce((total, block) => total + block.length, 0) > 4000;
    const filename = 'message.md';
    if (overflow) {
        const preview = text.join('\n\n').slice(0, 3700 - (content?.length || 0)).trimEnd();
        intro = [`${preview}…\n\n-# Full text attached`];
        fields = [];
    }
    const thumbnail = embed.thumbnail?.url || embed.author?.icon_url || embed.footer?.icon_url;
    if (thumbnail && intro.length) {
        card.addSectionComponents(new SectionBuilder()
            .addTextDisplayComponents(intro.map(textDisplay))
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbnail)));
    } else {
        card.addTextDisplayComponents(intro.map(textDisplay));
    }

    card.addTextDisplayComponents(fields.map(textDisplay));

    if (embed.image?.url) {
        card.addMediaGalleryComponents(new MediaGalleryBuilder()
            .addItems(new MediaGalleryItemBuilder().setURL(embed.image.url)));
    }

    if (overflow) card.addFileComponents(new FileBuilder().setURL(`attachment://${filename}`));
    if (footer && !overflow) card.addTextDisplayComponents(textDisplay(footer));
    if (rows.length) card.addActionRowComponents(rows);
    if (card.components.length) components.push(card);

    const flags = ephemeral ? MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral : MessageFlags.IsComponentsV2;
    const payload = { components, flags, allowedMentions: { parse: [], roles } };
    if (overflow) payload.files = [{ attachment: Buffer.from(text.join('\n\n')), name: filename }];
    return payload;
}

function copyComponentMessage(message, authorContext, files) {
    let count = 0;
    let textLength = 0;
    const reuploads = [];
    const copy = component => {
        const { id, ...data } = component;
        count++;
        if (data.components) data.components = data.components.map(copy);
        if (data.accessory) data.accessory = copy(data.accessory);
        if (data.custom_id) data.disabled = true;
        if (data.type === ComponentType.TextDisplay) textLength += data.content.length;
        if (data.type === ComponentType.File && /^https?:\/\//i.test(data.file.url)) {
            const filename = `component-${reuploads.length + 1}-${data.name || 'attachment'}`;
            reuploads.push({ attachment: data.file.url, name: filename });
            data.file = { url: `attachment://${filename}` };
        }
        return data;
    };
    const components = message.components.map(component => copy(component.toJSON()));
    if (authorContext && count < 40 && textLength + authorContext.length <= 4000) {
        components.unshift(textDisplay(authorContext.trimEnd()));
    }
    return { components, files: [...files, ...reuploads], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

module.exports = { componentMessage, textDisplay, copyComponentMessage };
