#!/usr/bin/env node
'use strict';

// MCP stdio server for KYK.it: short links, click analytics and dynamic QR codes.
// Dependency-free: raw JSON-RPC 2.0 over stdin/stdout, no SDK required.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { KykClient, KykError, DEFAULT_BASE_URL } = require('./kyk.js');
const qr = require('./qr.js');

const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'kyk-links', version: '1.0.0' };

// Values come from the plugin's userConfig options, handed over by Claude Code as
// CLAUDE_PLUGIN_OPTION_<KEY>. Nothing is read from the user's own environment.
const client = new KykClient({
    token: process.env.CLAUDE_PLUGIN_OPTION_API_TOKEN || '',
    baseUrl: process.env.CLAUDE_PLUGIN_OPTION_API_BASE_URL || DEFAULT_BASE_URL,
});

const NO_TOKEN_HINT =
    'No KYK.it API token configured. Create a free account at https://kyk.it/dashboard/register.html, ' +
    'open Dashboard → Settings → API token, then set it in the plugin configuration ' +
    'in Claude Code: /plugin configure kyk-links@kyk.';

// ------------------------------------------------------------------- tools ----

const TOOLS = [
    {
        name: 'kyk_shorten',
        title: 'Shorten a URL',
        description:
            'Create a short link on KYK.it. Optionally set a custom code (vanity slug) and a title. ' +
            'Returns the short URL, its code and its numeric id. The destination of the resulting link ' +
            'can be changed later with kyk_update_link, which is what makes a QR built on it "dynamic".',
        inputSchema: {
            type: 'object',
            properties: {
                url: { type: 'string', description: 'Destination URL to shorten (http/https).' },
                custom_code: {
                    type: 'string',
                    description: 'Optional vanity code, e.g. "promo2026". Must be unique.',
                },
                title: { type: 'string', description: 'Optional title, max 255 characters.' },
                with_qr: {
                    type: 'boolean',
                    description: 'Also generate a QR code for the new short link. Default false.',
                },
                qr_output_path: {
                    type: 'string',
                    description: 'Where to write the QR when with_qr is true. Default: a PNG in the temp directory.',
                },
            },
            required: ['url'],
        },
    },
    {
        name: 'kyk_list_links',
        title: 'List short links',
        description: 'List the account\'s short links, newest first, with click counts. Supports search and paging.',
        inputSchema: {
            type: 'object',
            properties: {
                search: { type: 'string', description: 'Filter by title, destination URL or short code.' },
                page: { type: 'integer', description: 'Page number, starts at 1.' },
                limit: { type: 'integer', description: 'Links per page, max 100. Default 20.' },
            },
        },
    },
    {
        name: 'kyk_link_details',
        title: 'Get link details',
        description: 'Full details of one short link: destination, title, clicks, creation date, status.',
        inputSchema: {
            type: 'object',
            properties: { id: { type: 'integer', description: 'Numeric link id.' } },
            required: ['id'],
        },
    },
    {
        name: 'kyk_update_link',
        title: 'Retarget or rename a link',
        description:
            'Change a short link\'s destination URL, title or description. The short code and any printed ' +
            'QR code stay valid, so this is how you retarget a dynamic QR campaign without reprinting.',
        inputSchema: {
            type: 'object',
            properties: {
                id: { type: 'integer', description: 'Numeric link id.' },
                original_url: { type: 'string', description: 'New destination URL.' },
                title: { type: 'string', description: 'New title, max 255 characters.' },
                description: { type: 'string', description: 'New description, max 500 characters.' },
            },
            required: ['id'],
        },
    },
    {
        name: 'kyk_delete_link',
        title: 'Delete a link',
        description:
            'Deactivate a short link: it disappears from the account\'s list and its code stops ' +
            'resolving (visitors land on the 404 page). The record and its click history stay on the ' +
            'server, so this is not an erasure. Ask the user to confirm before calling this.',
        inputSchema: {
            type: 'object',
            properties: { id: { type: 'integer', description: 'Numeric link id.' } },
            required: ['id'],
        },
    },
    {
        name: 'kyk_link_analytics',
        title: 'Link click analytics',
        description:
            'Click statistics for one link over a time window: total and unique clicks, countries, devices, referrers.',
        inputSchema: {
            type: 'object',
            properties: {
                id: { type: 'integer', description: 'Numeric link id.' },
                days: { type: 'integer', description: 'Window in days, max 365. Default 30.' },
            },
            required: ['id'],
        },
    },
    {
        name: 'kyk_qr_code',
        title: 'Generate a QR code',
        description:
            'Generate a QR code as PNG, SVG or terminal ASCII. Give either a link_id (an existing KYK.it ' +
            'short link, recommended: its destination stays editable) or any url/text. Files are written to disk ' +
            'and the path is returned.',
        inputSchema: {
            type: 'object',
            properties: {
                link_id: {
                    type: 'integer',
                    description: 'Numeric id of a KYK.it short link to encode. Preferred over url.',
                },
                url: { type: 'string', description: 'URL or text to encode, when no link_id is given.' },
                format: {
                    type: 'string',
                    enum: ['png', 'svg', 'ascii'],
                    description: 'Output format. Default png.',
                },
                output_path: {
                    type: 'string',
                    description: 'File path for png/svg output. Default: temp directory.',
                },
                scale: { type: 'integer', description: 'Pixels (png) or units (svg) per module. Default 8.' },
                ecc: {
                    type: 'string',
                    enum: ['L', 'M', 'Q', 'H'],
                    description: 'Error-correction level. Default Q, which survives a logo or print wear.',
                },
                dark: { type: 'string', description: 'Hex colour of the dark modules. Default #000000.' },
                light: {
                    type: 'string',
                    description: 'Hex colour of the background, or "transparent". Default #ffffff.',
                },
                quiet_zone: { type: 'integer', description: 'Quiet-zone width in modules. Default 4; do not go below 4 for print.' },
            },
        },
    },
    {
        name: 'kyk_account',
        title: 'Account and plan',
        description:
            'Check which KYK.it account the token belongs to and read its business profile, if any. ' +
            'Useful to confirm the plugin is configured correctly.',
        inputSchema: { type: 'object', properties: {} },
    },
];

// ------------------------------------------------------------------ helpers ----

function textResult(text, structured) {
    const result = { content: [{ type: 'text', text }] };
    if (structured !== undefined) result.structuredContent = structured;
    return result;
}

function errorResult(text) {
    return { content: [{ type: 'text', text }], isError: true };
}

function requireToken() {
    if (!client.hasToken) throw new KykError(NO_TOKEN_HINT, 401, null);
}

function pickLink(payload) {
    const data = (payload && payload.data) || {};
    return data.link || data;
}

function shortUrlOf(link) {
    if (!link) return null;
    // The API returns short_url absolute on create but relative ("/abc123") when listing.
    const absolute = (value) =>
        /^https?:\/\//i.test(value) ? value : `${client.siteOrigin}/${String(value).replace(/^\/+/, '')}`;
    if (link.short_url) return absolute(link.short_url);
    if (link.full_url) return absolute(link.full_url);
    if (link.short_code) return absolute(link.short_code);
    return null;
}

function safeOutputPath(given, extension) {
    if (given) {
        const resolved = path.resolve(given);
        const dir = path.dirname(resolved);
        if (!fs.existsSync(dir)) throw new Error(`Directory does not exist: ${dir}`);
        return resolved;
    }
    const name = `kyk-qr-${Date.now()}.${extension}`;
    return path.join(os.tmpdir(), name);
}

function formatLinkLine(link) {
    const clicks = link.click_count ?? link.clicks ?? link.total_clicks ?? 0;
    const title = link.title ? ` — ${link.title}` : '';
    return `#${link.id}  ${shortUrlOf(link)}  ${clicks} clicks${title}\n      → ${link.original_url || link.url || ''}`;
}

// -------------------------------------------------------------- tool calls ----

async function callTool(name, args = {}) {
    switch (name) {
        case 'kyk_shorten': {
            if (!args.url) return errorResult('Missing required argument "url".');
            requireToken();
            const payload = await client.createLink({
                url: args.url,
                customCode: args.custom_code,
                title: args.title,
            });
            const link = pickLink(payload);
            // POST /links returns the code but no numeric id; look it up so the
            // caller can retarget the link later.
            if (link && !link.id && link.short_code) {
                try {
                    const listed = await client.listLinks({ search: link.short_code, limit: 5 });
                    const rows = (listed && listed.data && listed.data.links) || [];
                    const match = rows.find((row) => row.short_code === link.short_code);
                    if (match && match.id) link.id = match.id;
                } catch {
                    // Keep the created link even if the lookup fails.
                }
            }
            const shortUrl = shortUrlOf(link);
            let text =
                `Short link created: ${shortUrl}\n` +
                `  destination: ${link.original_url || args.url}\n` +
                (link.id ? `  link id: ${link.id} (use it with kyk_update_link / kyk_link_analytics)\n` : '');

            const structured = { short_url: shortUrl, link };
            if (args.with_qr && shortUrl) {
                const encoded = qr.encode(shortUrl, { ecLevel: 'Q' });
                const file = safeOutputPath(args.qr_output_path, 'png');
                fs.writeFileSync(file, qr.toPng(encoded, { scale: 8 }));
                structured.qr_path = file;
                text += `  QR code: ${file} (${encoded.size}x${encoded.size} modules, ECC Q)\n`;
            }
            return textResult(text.trimEnd(), structured);
        }

        case 'kyk_list_links': {
            requireToken();
            const payload = await client.listLinks({
                page: args.page,
                limit: args.limit,
                search: args.search,
            });
            const data = (payload && payload.data) || {};
            const links = data.links || data || [];
            if (!Array.isArray(links) || links.length === 0) {
                return textResult('No links found.', { links: [] });
            }
            const header = data.pagination
                ? `${links.length} of ${data.pagination.total ?? links.length} links` +
                  ` (page ${data.pagination.page ?? 1}/${data.pagination.pages ?? 1})`
                : `${links.length} links`;
            return textResult(
                [header, '', ...links.map(formatLinkLine)].join('\n'),
                { links, pagination: data.pagination }
            );
        }

        case 'kyk_link_details': {
            if (args.id === undefined) return errorResult('Missing required argument "id".');
            requireToken();
            const payload = await client.getLink(args.id);
            const link = pickLink(payload);
            return textResult(formatLinkLine(link), { link });
        }

        case 'kyk_update_link': {
            if (args.id === undefined) return errorResult('Missing required argument "id".');
            if (!args.original_url && args.title === undefined && args.description === undefined) {
                return errorResult('Nothing to update: pass original_url, title or description.');
            }
            requireToken();
            await client.updateLink(args.id, {
                originalUrl: args.original_url,
                title: args.title,
                description: args.description,
            });
            const payload = await client.getLink(args.id).catch(() => null);
            const link = payload ? pickLink(payload) : null;
            const lines = [`Link #${args.id} updated.`];
            if (args.original_url) {
                lines.push(
                    `  new destination: ${args.original_url}`,
                    '  Printed QR codes and the short URL keep working — they point at the short link, not the destination.'
                );
            }
            if (link) lines.push('', formatLinkLine(link));
            return textResult(lines.join('\n'), { link });
        }

        case 'kyk_delete_link': {
            if (args.id === undefined) return errorResult('Missing required argument "id".');
            requireToken();
            await client.deleteLink(args.id);
            return textResult(
                `Link #${args.id} deleted: it no longer appears in the account's list and its short code ` +
                    'now leads to the 404 page. The record and its click history are kept server-side, ' +
                    'so this does not erase the data.',
                { deleted_id: args.id }
            );
        }

        case 'kyk_link_analytics': {
            if (args.id === undefined) return errorResult('Missing required argument "id".');
            requireToken();
            const payload = await client.getAnalytics(args.id, args.days);
            const data = (payload && payload.data) || {};
            return textResult(
                `Analytics for link #${args.id}` +
                    (args.days ? ` over ${args.days} days` : '') +
                    `:\n${JSON.stringify(data, null, 2)}`,
                data
            );
        }

        case 'kyk_qr_code': {
            let value = args.url;
            let link = null;
            if (args.link_id !== undefined) {
                requireToken();
                const payload = await client.getLink(args.link_id);
                link = pickLink(payload);
                value = shortUrlOf(link);
                if (!value) return errorResult(`Could not resolve a short URL for link #${args.link_id}.`);
            }
            if (!value) return errorResult('Pass either link_id or url.');

            const format = (args.format || 'png').toLowerCase();
            const encoded = qr.encode(value, { ecLevel: args.ecc || 'Q' });
            const options = {
                scale: args.scale || 8,
                quiet: args.quiet_zone === undefined ? 4 : args.quiet_zone,
                dark: args.dark || '#000000',
                light: args.light || '#ffffff',
            };

            if (format === 'ascii') {
                return textResult(
                    `QR for ${value}\n(version ${encoded.version}, ECC ${encoded.ecLevel})\n\n` +
                        qr.toAscii(encoded),
                    { value, version: encoded.version, ec_level: encoded.ecLevel }
                );
            }

            const file = safeOutputPath(args.output_path, format === 'svg' ? 'svg' : 'png');
            if (format === 'svg') {
                fs.writeFileSync(file, qr.toSvg(encoded, options), 'utf8');
            } else {
                fs.writeFileSync(file, qr.toPng(encoded, options));
            }
            const dynamicNote = link
                ? '\nThis QR encodes a KYK.it short link, so its destination can be changed later ' +
                  `with kyk_update_link (id ${link.id}) without reprinting the code.`
                : '\nTip: encode a KYK.it short link instead of a raw URL to keep the destination editable ' +
                  'after the code is printed.';
            return textResult(
                `QR code written to ${file}\n` +
                    `  encodes: ${value}\n` +
                    `  version ${encoded.version} (${encoded.size}x${encoded.size} modules), ECC ${encoded.ecLevel}` +
                    dynamicNote,
                { path: file, value, version: encoded.version, ec_level: encoded.ecLevel }
            );
        }

        case 'kyk_account': {
            requireToken();
            let profile = null;
            try {
                const payload = await client.getProfile();
                profile = (payload && payload.data) || null;
            } catch (err) {
                if (!(err instanceof KykError) || (err.status !== 404 && err.status !== 401)) throw err;
            }
            const probe = await client.listLinks({ limit: 1 });
            const pagination = (probe && probe.data && probe.data.pagination) || {};
            return textResult(
                `Token works against ${client.baseUrl}.\n` +
                    `  links in account: ${pagination.total ?? 'unknown'}\n` +
                    `  business profile: ${profile ? 'configured' : 'none'}`,
                { base_url: client.baseUrl, pagination, profile }
            );
        }

        default:
            return errorResult(`Unknown tool: ${name}`);
    }
}

// ------------------------------------------------------------------- JSON-RPC ----

function respond(id, result) {
    write({ jsonrpc: '2.0', id, result });
}

function respondError(id, code, message) {
    write({ jsonrpc: '2.0', id, error: { code, message } });
}

function write(message) {
    process.stdout.write(JSON.stringify(message) + '\n');
}

async function handle(message) {
    const { id, method, params } = message;
    const isRequest = id !== undefined && id !== null;

    try {
        switch (method) {
            case 'initialize':
                respond(id, {
                    protocolVersion: PROTOCOL_VERSION,
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: SERVER_INFO,
                    instructions:
                        'KYK.it short links, click analytics and QR codes. Build QR codes on top of a KYK.it ' +
                        'short link so the destination stays editable after printing.',
                });
                return;
            case 'notifications/initialized':
            case 'notifications/cancelled':
                return;
            case 'ping':
                respond(id, {});
                return;
            case 'tools/list':
                respond(id, { tools: TOOLS });
                return;
            case 'tools/call': {
                const name = params && params.name;
                const args = (params && params.arguments) || {};
                let result;
                try {
                    result = await callTool(name, args);
                } catch (err) {
                    const detail = err instanceof KykError && err.status
                        ? `${err.message} (HTTP ${err.status})`
                        : err.message;
                    result = errorResult(`KYK.it request failed: ${detail}`);
                }
                respond(id, result);
                return;
            }
            default:
                if (isRequest) respondError(id, -32601, `Method not found: ${method}`);
                return;
        }
    } catch (err) {
        if (isRequest) respondError(id, -32603, err.message);
    }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try {
            message = JSON.parse(line);
        } catch {
            continue;
        }
        handle(message);
    }
});
process.stdin.on('end', () => process.exit(0));
