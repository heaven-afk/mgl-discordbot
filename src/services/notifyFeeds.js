const axios = require('axios');
const { SaxesParser } = require('saxes');
const { createHash } = require('node:crypto');

const TIKTOK_EMBED = 'https://www.tiktok.com/embed/@';
const INSTAGRAM_PROFILE = 'https://www.instagram.com/';
const INSTAGRAM_API = 'https://graph.instagram.com/v27.0';
const entryId = value => createHash('sha256').update(value).digest('hex');

function imageUrl(value) {
    const url = URL.canParse(value) ? new URL(value) : null;
    if (url?.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048) return url.href;
}

function getFeedUrl(source) {
    const channelId = /^UC[\w-]{22}$/.test(source) ? source :
        /^https:\/\/(?:www\.)?youtube\.com\/channel\/(UC[\w-]{22})\/?(?:[?#].*)?$/i.exec(source)?.[1];
    if (channelId) return `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;

    const tiktok = /^https:\/\/(?:www\.)?tiktok\.com\/@([a-z0-9_.]{1,24})\/?(?:[?#].*)?$/i.exec(source)?.[1];
    if (tiktok) return `${TIKTOK_EMBED}${tiktok.toLowerCase()}`;

    const instagram = /^https:\/\/(?:www\.)?instagram\.com\/([a-z0-9_.]{1,30})\/?(?:[?#].*)?$/i.exec(source)?.[1];
    if (instagram) return `${INSTAGRAM_PROFILE}${instagram.toLowerCase()}/`;

    const rssId = /^https:\/\/rss\.app\/feeds\/([\w-]+)\.xml$/i.exec(source)?.[1];
    if (rssId) return `https://rss.app/feeds/${rssId}.xml`;

    throw new Error('Enter a YouTube channel ID or /channel/ URL, a TikTok or Instagram profile URL, or an RSS.app XML feed URL.');
}

function parseFeed(xml) {
    const parser = new SaxesParser();
    const stack = [];
    const posts = new Map();
    let title = '';
    let entry;
    let entryDepth;
    let validFeed = false;

    parser.on('doctype', () => { throw new Error('Feed document types are unsupported.'); });
    parser.on('opentag', ({ name, attributes }) => {
        stack.push({ name, text: '' });
        if (entry && !entry.image) {
            if (name === 'media:thumbnail' || ['media:content', 'enclosure'].includes(name) &&
                (attributes.medium === 'image' || attributes.type?.startsWith('image/'))) {
                entry.image = imageUrl(attributes.url);
            }
        }
        if (stack.length > 3) return;
        const path = stack.map(tag => tag.name).join('/');
        if (path === 'feed' || path === 'rss/channel') validFeed = true;
        if (path === 'feed/entry' || path === 'rss/channel/item') {
            entry = {};
            entryDepth = stack.length;
        }
        if (path === 'feed/entry/link' && (!attributes.rel || attributes.rel === 'alternate')) {
            entry.link = attributes.href;
        }
    });
    const appendText = value => {
        if (stack.length) stack.at(-1).text += value;
    };
    parser.on('text', appendText);
    parser.on('cdata', appendText);
    parser.on('closetag', () => {
        const { name, text } = stack.pop();
        const value = text.trim();
        if (entry && stack.length === entryDepth) {
            if (['id', 'guid', 'link', 'title', 'published', 'pubDate'].includes(name) && value) {
                entry[name] = value;
            }
        } else if (entry && stack.length === entryDepth - 1) {
            const url = URL.canParse(entry.link) ? new URL(entry.link) : null;
            if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 2000) {
                const id = entryId(entry.id || entry.guid || url.href);
                posts.set(id, {
                    id,
                    url: url.href,
                    title: (entry.title || 'View post').slice(0, 600),
                    image: entry.image,
                    published: Date.parse(entry.published || entry.pubDate) || 0
                });
            }
            entry = undefined;
        } else if (name === 'title' && stack.length <= 2 && ['feed', 'rss/channel'].includes(stack.map(tag => tag.name).join('/'))) {
            title = value;
        }
    });
    parser.write(xml).close();
    if (!validFeed) throw new Error('The source did not return an RSS or Atom feed.');
    return { title: title.slice(0, 100) || 'Social feed', posts: [...posts.values()] };
}

function parseTikTokProfile(html, url) {
    const match = /<script\b[^>]*\bid=["']__FRONTITY_CONNECT_STATE__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
    const profile = match && JSON.parse(match[1]).source?.data?.[new URL(url).pathname];
    const handle = url.slice(TIKTOK_EMBED.length);
    if (!Array.isArray(profile?.videoList)) {
        throw new Error('TikTok did not expose public videos for that profile. Check the handle or use an RSS.app feed.');
    }

    const posts = new Map();
    const creator = profile.userInfo;
    for (const video of profile.videoList) {
        if (!/^\d{18,20}$/.test(video.id) || video.privateItem || video.authorUniqueId?.toLowerCase() !== handle) continue;
        const id = entryId(video.id);
        // TikTok IDs place the Unix creation timestamp in the high 32 bits.
        const published = Number(BigInt(video.id) >> 32n) * 1000;
        posts.set(id, {
            id,
            title: (video.desc?.replace(/\s+/g, ' ').trim() || '').slice(0, 600),
            creator: creator?.nickname?.trim().slice(0, 100) || `@${handle}`,
            image: imageUrl(video.coverUrl) || imageUrl(video.originCoverUrl),
            url: `https://www.tiktok.com/@${handle}/video/${video.id}`,
            published
        });
    }

    return { title: `TikTok · @${handle}`, posts: [...posts.values()] };
}

async function fetchFeed(url) {
    if (url.startsWith(INSTAGRAM_PROFILE)) return fetchInstagram(url);
    const { data } = await axios.get(url, {
        responseType: 'text',
        maxRedirects: 0,
        maxContentLength: 2 * 1024 * 1024,
        signal: AbortSignal.timeout(10_000),
        timeout: 10_000
    });
    return url.startsWith(TIKTOK_EMBED) ? parseTikTokProfile(data, url) : parseFeed(data);
}

async function fetchPublicInstagram(profileUrl, handle) {
    const { data: html } = await axios.get(`${profileUrl}embed/`, {
        responseType: 'text', maxRedirects: 0, maxContentLength: 2 * 1024 * 1024,
        signal: AbortSignal.timeout(10_000), timeout: 10_000
    });

    for (const [, value] of html.matchAll(/"contextJSON"\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
        const profile = JSON.parse(JSON.parse(value)).context;
        if (profile?.username?.toLowerCase() !== handle) continue;
        if (!Array.isArray(profile.graphql_media)) throw new Error('The public Instagram embed did not return posts.');

        const posts = new Map();
        for (const { shortcode_media: media } of profile.graphql_media) {
            if (!media?.id || !/^[\w-]+$/.test(media.shortcode || '') || media.owner?.username?.toLowerCase() !== handle) continue;
            const id = entryId(String(media.id));
            posts.set(id, {
                id,
                url: `${INSTAGRAM_PROFILE}${media.is_video ? 'reel' : 'p'}/${media.shortcode}/`,
                title: media.edge_media_to_caption?.edges?.[0]?.node?.text?.slice(0, 600) || '',
                image: imageUrl(media.display_url),
                published: Number(media.taken_at_timestamp) * 1000 || 0
            });
        }
        return { title: profile.full_name?.trim().slice(0, 100) || `@${handle}`, posts: [...posts.values()] };
    }
    throw new Error('Instagram did not expose a public profile feed. Use a connected Meta account or RSS.app feed.');
}

async function fetchInstagram(profileUrl) {
    const handle = new URL(profileUrl).pathname.split('/')[1];
    const token = process.env.NOTIFY_INSTAGRAM_ACCESS_TOKEN?.trim();
    const accountId = process.env.NOTIFY_INSTAGRAM_ACCOUNT_ID?.trim();
    if (!token && !accountId) return fetchPublicInstagram(profileUrl, handle);
    if (!token || !/^\d+$/.test(accountId || '')) throw new Error('Instagram requires both a valid Meta account ID and access token.');

    const options = {
        headers: { Authorization: `Bearer ${token}` },
        maxRedirects: 0,
        maxContentLength: 2 * 1024 * 1024,
        timeout: 10_000
    };
    const accountUrl = `${INSTAGRAM_API}/${accountId}`;
    const { data: account } = await axios.get(accountUrl, { ...options, params: { fields: 'username' } });
    if (account.username?.toLowerCase() !== handle) throw new Error('The configured Meta account does not match this Instagram profile.');

    const { data: feed } = await axios.get(`${accountUrl}/media`, {
        ...options,
        params: { fields: 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp', limit: 25 }
    });
    if (!Array.isArray(feed.data)) throw new Error('Instagram did not return a list of posts.');

    const posts = new Map();
    for (const media of feed.data) {
        if (!media.id || !/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\/[\w-]+\/?$/.test(media.permalink)) continue;
        const id = entryId(String(media.id));
        posts.set(id, {
            id,
            url: media.permalink,
            title: media.caption?.slice(0, 600) || '',
            image: imageUrl(media.media_type === 'VIDEO' ? media.thumbnail_url : media.media_url),
            published: Date.parse(media.timestamp) || 0
        });
    }
    return { title: `@${handle}`, posts: [...posts.values()] };
}

module.exports = { getFeedUrl, fetchFeed };
