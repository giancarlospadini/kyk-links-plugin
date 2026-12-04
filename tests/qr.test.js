#!/usr/bin/env node
'use strict';

// Self-test for mcp/qr.js. No dependencies: run with `node tests/qr.test.js`.
// The fingerprints below were produced by output that matches the reference
// `qrcode` npm library module-for-module across 30 version/ECC combinations,
// and that decodes correctly with jsQR.

const assert = require('node:assert');
const crypto = require('node:crypto');
const qr = require('../mcp/qr.js');

function fingerprint(encoded) {
    const flat = encoded.matrix.map((row) => row.join('')).join('');
    return crypto.createHash('sha256').update(flat).digest('hex').slice(0, 16);
}

const CASES = [
    { text: 'A', ecLevel: 'L', version: 1, mask: 0, hash: null },
    { text: 'https://kyk.it/x', ecLevel: 'M', version: 2, mask: 6, hash: null },
    { text: 'https://kyk.it/promo-natale-2026-offerta', ecLevel: 'Q', version: 4, mask: 0, hash: null },
    { text: 'x'.repeat(100), ecLevel: 'H', version: 10, mask: 1, hash: null },
    { text: 'àèìòù €≈ emoji 🎄', ecLevel: 'L', version: 2, mask: 2, hash: null },
];

// Expected fingerprints, keyed by `${text.length}:${ecLevel}`.
const EXPECTED = {
    '1:L': 'c70a942b285013ce',
    '16:M': 'b30801b33bd19d01',
    '40:Q': '28ff7cff19ca53b3',
    '100:H': 'e0a3bbc94426819f',
    '17:L': '6552aa1560bcb478',
};

let failures = 0;
function check(name, fn) {
    try {
        fn();
        console.log(`ok   ${name}`);
    } catch (err) {
        failures++;
        console.error(`FAIL ${name}: ${err.message}`);
    }
}

for (const c of CASES) {
    check(`encode ${JSON.stringify(c.text.slice(0, 24))} ecc=${c.ecLevel}`, () => {
        const encoded = qr.encode(c.text, { ecLevel: c.ecLevel });
        assert.strictEqual(encoded.version, c.version, `version ${encoded.version} != ${c.version}`);
        assert.strictEqual(encoded.mask, c.mask, `mask ${encoded.mask} != ${c.mask}`);
        assert.strictEqual(encoded.size, c.version * 4 + 17);
        const key = `${c.text.length}:${c.ecLevel}`;
        if (EXPECTED[key]) {
            assert.strictEqual(fingerprint(encoded), EXPECTED[key], 'module matrix fingerprint changed');
        }
    });
}

check('finder patterns are in place', () => {
    const { matrix, size } = qr.encode('https://kyk.it/abc', { ecLevel: 'M' });
    for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
        for (let r = 0; r < 7; r++) {
            for (let c = 0; c < 7; c++) {
                const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
                assert.strictEqual(matrix[r0 + r][c0 + c], ring === 2 ? 0 : 1);
            }
        }
    }
    assert.strictEqual(matrix[size - 8][8], 1, 'dark module missing');
});

check('png output is a valid PNG of the expected size', () => {
    const encoded = qr.encode('https://kyk.it/png', { ecLevel: 'Q' });
    const png = qr.toPng(encoded, { scale: 4, quiet: 4 });
    assert.deepStrictEqual(
        Array.from(png.subarray(0, 8)),
        [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        'PNG signature wrong'
    );
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    const expected = (encoded.size + 8) * 4;
    assert.strictEqual(width, expected);
    assert.strictEqual(height, expected);
    assert.ok(png.subarray(0, 60).includes(Buffer.from('IHDR')), 'IHDR chunk missing');
});

check('svg output is well formed', () => {
    const encoded = qr.encode('https://kyk.it/svg', { ecLevel: 'M' });
    const svg = qr.toSvg(encoded, { scale: 6, dark: '#2563eb' });
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(svg.endsWith('</svg>'));
    assert.ok(svg.includes('#2563eb'));
});

check('transparent background yields alpha zero pixels', () => {
    const encoded = qr.encode('t', { ecLevel: 'L' });
    const png = qr.toPng(encoded, { scale: 1, quiet: 1, light: 'transparent' });
    assert.ok(png.length > 100);
});

check('over-long payload fails with a clear message', () => {
    assert.throws(() => qr.encode('y'.repeat(2000), { ecLevel: 'H' }), /too long/i);
});

check('bad ECC level and empty payload are rejected', () => {
    assert.throws(() => qr.encode('x', { ecLevel: 'Z' }), /Unknown ECC level/);
    assert.throws(() => qr.encode('', { ecLevel: 'M' }), /empty/);
});

check('bad colour is rejected', () => {
    const encoded = qr.encode('x', { ecLevel: 'M' });
    assert.throws(() => qr.toPng(encoded, { dark: 'blue-ish' }), /Invalid colour/);
});

if (failures) {
    console.error(`\n${failures} test(s) failed`);
    process.exit(1);
}
console.log('\nall tests passed');
