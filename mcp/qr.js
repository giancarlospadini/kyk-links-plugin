'use strict';

// Minimal, dependency-free QR Code encoder (byte mode, versions 1-10, ECC L/M/Q/H).
// Implements ISO/IEC 18004: RS error correction, module placement, masking,
// format/version information. Output: module matrix, SVG, PNG.

const TOTAL_CODEWORDS = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];

// [ecCodewordsPerBlock, numBlocks] per version (1-10) and level L, M, Q, H.
// Data codewords per block are derived: numBlocks - (data % numBlocks) blocks of
// floor(data / numBlocks), the rest with one extra codeword.
const EC_TABLE = {
    L: [[7, 1], [10, 1], [15, 1], [20, 1], [26, 1], [18, 2], [20, 2], [24, 2], [30, 2], [18, 4]],
    M: [[10, 1], [16, 1], [26, 1], [18, 2], [24, 2], [16, 4], [18, 4], [22, 4], [22, 5], [26, 5]],
    Q: [[13, 1], [22, 1], [18, 2], [26, 2], [18, 4], [24, 4], [18, 6], [22, 6], [20, 8], [24, 8]],
    H: [[17, 1], [28, 1], [22, 2], [16, 4], [22, 4], [28, 4], [26, 5], [26, 6], [24, 8], [28, 8]],
};

const EC_LEVEL_BITS = { L: 1, M: 0, Q: 3, H: 2 };

const ALIGNMENT_CENTERS = [
    [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];

// ---------------------------------------------------------------- GF(256) ----

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
        GF_EXP[i] = x;
        GF_LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
        const next = new Array(poly.length + 1).fill(0);
        for (let j = 0; j < poly.length; j++) {
            next[j] ^= poly[j];
            next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
        }
        poly = next;
    }
    return poly;
}

function rsEncode(data, ecLength) {
    const gen = rsGeneratorPoly(ecLength);
    const res = new Array(ecLength).fill(0);
    for (const byte of data) {
        const factor = byte ^ res[0];
        res.shift();
        res.push(0);
        if (factor !== 0) {
            for (let i = 0; i < ecLength; i++) {
                res[i] ^= gfMul(gen[i + 1], factor);
            }
        }
    }
    return res;
}

// ------------------------------------------------------------ BCH helpers ----

// Polynomial division in GF(2): remainder of `value` divided by `generator`,
// where `degree` is the degree of the generator polynomial.
function bchRemainder(value, generator, degree) {
    let v = value;
    for (let i = 31; i >= degree; i--) {
        if ((v >>> i) & 1) v ^= generator << (i - degree);
    }
    return v & ((1 << degree) - 1);
}

function formatInfoBits(level, mask) {
    const data = (EC_LEVEL_BITS[level] << 3) | mask;
    const rem = bchRemainder(data << 10, 0x537, 10);
    return ((data << 10) | rem) ^ 0x5412;
}

function versionInfoBits(version) {
    const rem = bchRemainder(version << 12, 0x1f25, 12);
    return (version << 12) | rem;
}

// ------------------------------------------------------------- bit stream ----

class BitBuffer {
    constructor() { this.bits = []; }
    put(value, length) {
        for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
    }
    get length() { return this.bits.length; }
}

function charCountBits(version) {
    return version < 10 ? 8 : 16;
}

function dataCapacityBits(version, level) {
    const [ecPerBlock, blocks] = EC_TABLE[level][version - 1];
    return (TOTAL_CODEWORDS[version - 1] - ecPerBlock * blocks) * 8;
}

function pickVersion(byteLength, level, minVersion) {
    for (let v = Math.max(1, minVersion || 1); v <= 10; v++) {
        const needed = 4 + charCountBits(v) + byteLength * 8;
        if (needed <= dataCapacityBits(v, level)) return v;
    }
    throw new Error(
        `Payload too long for this encoder: ${byteLength} bytes at ECC level ${level} ` +
        `exceeds QR version 10 capacity (max ${Math.floor((dataCapacityBits(10, level) - 4 - 16) / 8)} bytes). ` +
        'Use a shorter string - a short link is the recommended QR payload.'
    );
}

function buildCodewords(bytes, version, level) {
    const [ecPerBlock, numBlocks] = EC_TABLE[level][version - 1];
    const totalCodewords = TOTAL_CODEWORDS[version - 1];
    const totalData = totalCodewords - ecPerBlock * numBlocks;
    const capacityBits = totalData * 8;

    const bb = new BitBuffer();
    bb.put(0b0100, 4);                        // byte mode
    bb.put(bytes.length, charCountBits(version));
    for (const b of bytes) bb.put(b, 8);

    // Terminator + pad to byte boundary.
    const terminator = Math.min(4, capacityBits - bb.length);
    bb.put(0, terminator);
    while (bb.length % 8 !== 0) bb.put(0, 1);

    const dataBytes = [];
    for (let i = 0; i < bb.length; i += 8) {
        let byte = 0;
        for (let j = 0; j < 8; j++) byte = (byte << 1) | bb.bits[i + j];
        dataBytes.push(byte);
    }
    // Pad codewords.
    const PAD = [0xec, 0x11];
    let padIndex = 0;
    while (dataBytes.length < totalData) dataBytes.push(PAD[padIndex++ % 2]);

    // Split into blocks.
    const shortBlockLen = Math.floor(totalData / numBlocks);
    const longBlocks = totalData % numBlocks;
    const shortBlocks = numBlocks - longBlocks;

    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let i = 0; i < numBlocks; i++) {
        const len = shortBlockLen + (i >= shortBlocks ? 1 : 0);
        const block = dataBytes.slice(offset, offset + len);
        offset += len;
        dataBlocks.push(block);
        ecBlocks.push(rsEncode(block, ecPerBlock));
    }

    // Interleave.
    const result = [];
    const maxDataLen = shortBlockLen + (longBlocks > 0 ? 1 : 0);
    for (let i = 0; i < maxDataLen; i++) {
        for (const block of dataBlocks) if (i < block.length) result.push(block[i]);
    }
    for (let i = 0; i < ecPerBlock; i++) {
        for (const block of ecBlocks) result.push(block[i]);
    }
    return result;
}

// -------------------------------------------------------- module placement ----

function remainderBits(version) {
    if (version === 1) return 0;
    if (version <= 6) return 7;
    return 0; // versions 7-13
}

function createMatrix(version) {
    const size = version * 4 + 17;
    const modules = [];
    const reserved = [];
    for (let i = 0; i < size; i++) {
        modules.push(new Uint8Array(size));
        reserved.push(new Uint8Array(size));
    }

    const setFn = (r, c, v) => {
        if (r < 0 || c < 0 || r >= size || c >= size) return;
        modules[r][c] = v;
        reserved[r][c] = 1;
    };

    // Finder patterns + separators.
    const placeFinder = (row, col) => {
        for (let r = -1; r <= 7; r++) {
            for (let c = -1; c <= 7; c++) {
                const inner = r >= 0 && r <= 6 && c >= 0 && c <= 6;
                let dark = 0;
                if (inner) {
                    const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
                    dark = ring !== 2 ? 1 : 0;
                }
                setFn(row + r, col + c, dark);
            }
        }
    };
    placeFinder(0, 0);
    placeFinder(0, size - 7);
    placeFinder(size - 7, 0);

    // Timing patterns.
    for (let i = 8; i < size - 8; i++) {
        const dark = i % 2 === 0 ? 1 : 0;
        setFn(6, i, dark);
        setFn(i, 6, dark);
    }

    // Alignment patterns.
    const centers = ALIGNMENT_CENTERS[version - 1];
    for (const r of centers) {
        for (const c of centers) {
            const nearFinder =
                (r <= 8 && c <= 8) ||
                (r <= 8 && c >= size - 9) ||
                (r >= size - 9 && c <= 8);
            if (nearFinder) continue;
            for (let dr = -2; dr <= 2; dr++) {
                for (let dc = -2; dc <= 2; dc++) {
                    const ring = Math.max(Math.abs(dr), Math.abs(dc));
                    setFn(r + dr, c + dc, ring !== 1 ? 1 : 0);
                }
            }
        }
    }

    // Reserve format information areas.
    for (let i = 0; i < 9; i++) {
        if (!reserved[8][i]) setFn(8, i, 0);
        if (!reserved[i][8]) setFn(i, 8, 0);
    }
    for (let i = 0; i < 8; i++) {
        setFn(8, size - 1 - i, 0);
        setFn(size - 1 - i, 8, 0);
    }
    // Dark module.
    setFn(size - 8, 8, 1);

    // Reserve version information areas (version >= 7).
    if (version >= 7) {
        for (let i = 0; i < 6; i++) {
            for (let j = 0; j < 3; j++) {
                setFn(size - 11 + j, i, 0);
                setFn(i, size - 11 + j, 0);
            }
        }
    }

    return { size, modules, reserved };
}

function placeData(matrix, codewords, version) {
    const { size, modules, reserved } = matrix;
    const bits = [];
    for (const cw of codewords) {
        for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);
    }
    for (let i = 0; i < remainderBits(version); i++) bits.push(0);

    let bitIndex = 0;
    let upward = true;
    for (let col = size - 1; col > 0; col -= 2) {
        if (col === 6) col--; // skip vertical timing pattern column
        for (let i = 0; i < size; i++) {
            const row = upward ? size - 1 - i : i;
            for (const c of [col, col - 1]) {
                if (reserved[row][c]) continue;
                modules[row][c] = bitIndex < bits.length ? bits[bitIndex] : 0;
                bitIndex++;
            }
        }
        upward = !upward;
    }
}

const MASK_FNS = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyMask(matrix, mask) {
    const { size, modules, reserved } = matrix;
    const fn = MASK_FNS[mask];
    const out = modules.map((row) => Uint8Array.from(row));
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            if (reserved[r][c]) continue;
            if (fn(r, c)) out[r][c] ^= 1;
        }
    }
    return out;
}

function writeFormatInfo(modules, size, level, mask) {
    const bits = formatInfoBits(level, mask);
    // Bit 14 (most significant) is placed first, per ISO/IEC 18004.
    const bitAt = (i) => (bits >>> (14 - i)) & 1;

    // Copy 1: around the top-left finder.
    for (let i = 0; i <= 5; i++) modules[8][i] = bitAt(i);
    modules[8][7] = bitAt(6);
    modules[8][8] = bitAt(7);
    modules[7][8] = bitAt(8);
    for (let i = 9; i <= 14; i++) modules[14 - i][8] = bitAt(i);

    // Copy 2: bits 14-8 run up the left column, bits 7-0 along the top row.
    for (let i = 0; i <= 6; i++) modules[size - 1 - i][8] = bitAt(i);
    for (let j = 0; j < 8; j++) modules[8][size - 8 + j] = bitAt(7 + j);

    modules[size - 8][8] = 1; // dark module
}

function writeVersionInfo(modules, size, version) {
    if (version < 7) return;
    const bits = versionInfoBits(version);
    for (let i = 0; i < 18; i++) {
        const bit = (bits >>> i) & 1; // version info is placed least-significant bit first
        const a = Math.floor(i / 3);
        const b = i % 3;
        modules[size - 11 + b][a] = bit;
        modules[a][size - 11 + b] = bit;
    }
}

function maskPenalty(modules, size) {
    let penalty = 0;

    // Rule 1: runs of 5+ same-colour modules in a row/column.
    const runPenalty = (getter) => {
        let total = 0;
        for (let i = 0; i < size; i++) {
            let runColor = -1;
            let runLength = 0;
            for (let j = 0; j < size; j++) {
                const v = getter(i, j);
                if (v === runColor) {
                    runLength++;
                } else {
                    if (runLength >= 5) total += runLength - 2;
                    runColor = v;
                    runLength = 1;
                }
            }
            if (runLength >= 5) total += runLength - 2;
        }
        return total;
    };
    penalty += runPenalty((i, j) => modules[i][j]);
    penalty += runPenalty((i, j) => modules[j][i]);

    // Rule 2: 2x2 blocks of the same colour.
    for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
            const v = modules[r][c];
            if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
                penalty += 3;
            }
        }
    }

    // Rule 3: 1:1:3:1:1 finder-like pattern with 4 light modules on either side,
    // i.e. the 11-module windows 10111010000 and 00001011101.
    const PAT_A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const PAT_B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    for (const getter of [(i, j) => modules[i][j], (i, j) => modules[j][i]]) {
        for (let i = 0; i < size; i++) {
            for (let j = 0; j <= size - 11; j++) {
                let matchA = true;
                let matchB = true;
                for (let k = 0; k < 11; k++) {
                    const v = getter(i, j + k);
                    if (v !== PAT_A[k]) matchA = false;
                    if (v !== PAT_B[k]) matchB = false;
                    if (!matchA && !matchB) break;
                }
                if (matchA) penalty += 40;
                if (matchB) penalty += 40;
            }
        }
    }

    // Rule 4: deviation of dark module proportion from 50%.
    let dark = 0;
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) dark += modules[r][c];
    const total = size * size;
    const k = Math.abs(Math.ceil((dark * 100) / total / 5) - 10);
    penalty += k * 10;

    return penalty;
}

/**
 * Encode text into a QR module matrix.
 * @param {string} text payload (UTF-8 encoded, byte mode)
 * @param {{ ecLevel?: 'L'|'M'|'Q'|'H', minVersion?: number }} [options]
 * @returns {{ matrix: number[][], size: number, version: number, ecLevel: string, mask: number }}
 */
function encode(text, options = {}) {
    const level = (options.ecLevel || 'M').toUpperCase();
    if (!EC_TABLE[level]) throw new Error(`Unknown ECC level "${options.ecLevel}". Use L, M, Q or H.`);
    if (typeof text !== 'string' || text.length === 0) throw new Error('QR payload is empty.');

    const bytes = Array.from(Buffer.from(text, 'utf8'));
    const version = pickVersion(bytes.length, level, options.minVersion);
    const codewords = buildCodewords(bytes, version, level);

    const base = createMatrix(version);
    placeData(base, codewords, version);

    let best = null;
    const maskRange = options.mask === undefined ? [0, 1, 2, 3, 4, 5, 6, 7] : [options.mask];
    for (const mask of maskRange) {
        const modules = applyMask(base, mask);
        writeFormatInfo(modules, base.size, level, mask);
        writeVersionInfo(modules, base.size, version);
        const penalty = maskPenalty(modules, base.size);
        if (!best || penalty < best.penalty) best = { penalty, mask, modules };
    }

    return {
        matrix: best.modules.map((row) => Array.from(row)),
        size: base.size,
        version,
        ecLevel: level,
        mask: best.mask,
    };
}

// ------------------------------------------------------------------ output ----

/**
 * Render a module matrix as SVG.
 */
function toSvg(qr, options = {}) {
    const scale = options.scale || 8;
    const quiet = options.quiet === undefined ? 4 : options.quiet;
    const dark = options.dark || '#000000';
    const light = options.light || '#ffffff';
    const dim = (qr.size + quiet * 2) * scale;

    let path = '';
    for (let r = 0; r < qr.size; r++) {
        for (let c = 0; c < qr.size; c++) {
            if (!qr.matrix[r][c]) continue;
            path += `M${(c + quiet) * scale} ${(r + quiet) * scale}h${scale}v${scale}h-${scale}z`;
        }
    }

    const bg = light === 'transparent' ? '' : `<rect width="${dim}" height="${dim}" fill="${light}"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${dim}" height="${dim}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges">${bg}<path d="${path}" fill="${dark}"/></svg>`;
}

/**
 * Render a module matrix as a PNG buffer (zlib stored/deflate via node:zlib).
 */
function toPng(qr, options = {}) {
    const zlib = require('node:zlib');
    const scale = options.scale || 8;
    const quiet = options.quiet === undefined ? 4 : options.quiet;
    const dark = hexToRgb(options.dark || '#000000');
    const lightOpt = options.light || '#ffffff';
    const transparent = lightOpt === 'transparent';
    const light = transparent ? { r: 255, g: 255, b: 255 } : hexToRgb(lightOpt);
    const dim = (qr.size + quiet * 2) * scale;

    // RGBA raw image data with per-row filter byte 0.
    const rowBytes = dim * 4;
    const raw = Buffer.alloc((rowBytes + 1) * dim);
    for (let y = 0; y < dim; y++) {
        const rowStart = y * (rowBytes + 1);
        raw[rowStart] = 0;
        const moduleRow = Math.floor(y / scale) - quiet;
        for (let x = 0; x < dim; x++) {
            const moduleCol = Math.floor(x / scale) - quiet;
            const inside =
                moduleRow >= 0 && moduleRow < qr.size && moduleCol >= 0 && moduleCol < qr.size;
            const isDark = inside && qr.matrix[moduleRow][moduleCol] === 1;
            const px = rowStart + 1 + x * 4;
            const color = isDark ? dark : light;
            raw[px] = color.r;
            raw[px + 1] = color.g;
            raw[px + 2] = color.b;
            raw[px + 3] = isDark ? 255 : (transparent ? 0 : 255);
        }
    }

    const chunks = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(dim, 0);
    ihdr.writeUInt32BE(dim, 4);
    ihdr[8] = 8;    // bit depth
    ihdr[9] = 6;    // colour type RGBA
    ihdr[10] = 0;   // compression
    ihdr[11] = 0;   // filter
    ihdr[12] = 0;   // interlace
    chunks.push(pngChunk('IHDR', ihdr));
    chunks.push(pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })));
    chunks.push(pngChunk('IEND', Buffer.alloc(0)));
    return Buffer.concat(chunks);
}

function pngChunk(type, data) {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
    return out;
}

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
    return c ^ 0xffffffff;
}

function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex).trim());
    if (!m) throw new Error(`Invalid colour "${hex}". Use a hex value such as #1d4ed8.`);
    let h = m[1];
    if (h.length === 3) h = h.split('').map((ch) => ch + ch).join('');
    return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
    };
}

/**
 * ASCII rendering, handy for terminal previews.
 */
function toAscii(qr, quiet = 2) {
    const line = (row) => row.map((v) => (v ? '██' : '  ')).join('');
    const blank = '  '.repeat(qr.size + quiet * 2);
    const out = [];
    for (let i = 0; i < quiet; i++) out.push(blank);
    for (const row of qr.matrix) {
        out.push('  '.repeat(quiet) + line(row) + '  '.repeat(quiet));
    }
    for (let i = 0; i < quiet; i++) out.push(blank);
    return out.join('\n');
}

module.exports = { encode, toSvg, toPng, toAscii };
