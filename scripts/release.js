#!/usr/bin/env node
'use strict';

// Builds the distributable archive and the URL-catalog marketplace manifest,
// both written into the plugin folder itself so an FTP sync publishes them:
//
//   plugin/kyk-links-<version>.zip   the installable archive
//   plugin/marketplace.json          catalog pointing at that archive + sha256
//
// Run: node scripts/release.js   (from the plugin folder, or anywhere)
//
// The archive excludes the two generated files, so the build is deterministic:
// the same sources always produce the same zip and the same sha256.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
const VERSION = manifest.version;
const ZIP_NAME = `kyk-links-${VERSION}.zip`;

// Where the archive will be reachable once the folder is uploaded.
const PUBLIC_BASE = process.env.KYK_PLUGIN_PUBLIC_BASE || 'https://www.kyk.it/plugin';

const EXCLUDED_FILES = new Set(['.gitignore', 'marketplace.json', ZIP_NAME]);
const EXCLUDED_DIRS = new Set(['node_modules', '.git']);

function collect(dir, prefix = '') {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            if (EXCLUDED_DIRS.has(entry.name)) continue;
            out.push(...collect(path.join(dir, entry.name), rel));
        } else if (entry.isFile()) {
            // Generated files are excluded only at the top level.
            if (!prefix && EXCLUDED_FILES.has(entry.name)) continue;
            if (/^kyk-links-.*\.zip$/.test(entry.name) && !prefix) continue;
            out.push(rel);
        }
    }
    return out;
}

// ------------------------------------------------------------- zip writer ----

const CRC_TABLE = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c;
    }
    return table;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

// Fixed DOS timestamp (1980-01-01) keeps the archive byte-identical across builds.
const DOS_TIME = 0;
const DOS_DATE = 33; // (1980-1980)<<9 | 1<<5 | 1

function buildZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;

    for (const rel of files) {
        const name = Buffer.from(rel, 'utf8');
        const data = fs.readFileSync(path.join(ROOT, rel));
        const deflated = zlib.deflateRawSync(data, { level: 9 });
        const useDeflate = deflated.length < data.length;
        const payload = useDeflate ? deflated : data;
        const method = useDeflate ? 8 : 0;
        const crc = crc32(data);

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);           // version needed
        local.writeUInt16LE(0x0800, 6);       // UTF-8 names
        local.writeUInt16LE(method, 8);
        local.writeUInt16LE(DOS_TIME, 10);
        local.writeUInt16LE(DOS_DATE, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(payload.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26);
        local.writeUInt16LE(0, 28);
        locals.push(local, name, payload);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);         // version made by
        central.writeUInt16LE(20, 6);         // version needed
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(method, 10);
        central.writeUInt16LE(DOS_TIME, 12);
        central.writeUInt16LE(DOS_DATE, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(payload.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE((0x81a4 << 16) >>> 0, 38); // unix mode 0644
        central.writeUInt32LE(offset, 42);
        centrals.push(central, name);

        offset += local.length + name.length + payload.length;
    }

    const centralBuf = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(centralBuf.length, 12);
    end.writeUInt32LE(offset, 16);

    return Buffer.concat([...locals, centralBuf, end]);
}

// ------------------------------------------------------------------- main ----

const files = collect(ROOT);
const zip = buildZip(files);
const zipPath = path.join(ROOT, ZIP_NAME);
fs.writeFileSync(zipPath, zip);

const sha256 = crypto.createHash('sha256').update(zip).digest('hex');

const catalog = {
    name: 'kyk',
    description: 'Plugins for KYK.it - short links, dynamic QR codes and click analytics.',
    owner: { name: manifest.author.name, url: manifest.author.url || manifest.homepage },
    plugins: [
        {
            name: manifest.name,
            source: {
                source: 'archive',
                url: `${PUBLIC_BASE.replace(/\/+$/, '')}/${ZIP_NAME}`,
                sha256,
            },
            version: VERSION,
            category: 'productivity',
            tags: manifest.keywords ? manifest.keywords.slice(0, 4) : undefined,
            description: manifest.description,
        },
    ],
};
fs.writeFileSync(path.join(ROOT, 'marketplace.json'), JSON.stringify(catalog, null, 2) + '\n');

// Remove archives of older versions so FTP sync does not keep stale copies.
for (const entry of fs.readdirSync(ROOT)) {
    if (/^kyk-links-.*\.zip$/.test(entry) && entry !== ZIP_NAME) {
        fs.unlinkSync(path.join(ROOT, entry));
        console.log(`removed stale archive ${entry}`);
    }
}

console.log(`${ZIP_NAME}  ${zip.length} bytes  ${files.length} files`);
console.log(`sha256       ${sha256}`);
console.log(`marketplace.json -> ${catalog.plugins[0].source.url}`);
