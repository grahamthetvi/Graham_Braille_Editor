import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    TIGER_LETTER_PORTRAIT,
    ViewPlusTigerEmbosser,
    brfCharToDots,
    splitBrfPages,
    tigerCellsPerLine,
    tigerLinesPerPage,
} from './ViewPlusTigerEmbosser';

/** The 32-cell x 25-line test page used for the ViewPlus Max print-to-file capture. */
function testPage(): string {
    const lines = ['='.repeat(32)];
    for (let n = 2; n <= 24; n++) {
        const digits = String(n).split('').map(d => 'jabcdefghi'[Number(d)]).join('');
        lines.push(`#${digits} `.padEnd(31, '=') + ' ');
    }
    lines.push('='.repeat(32));
    return lines.join('\r\n') + '\r\n';
}

const TEST_BRF = testPage() + '\f' + testPage() + '\f';

/**
 * SHA-256 of the file the ViewPlus Max driver (Tiger Software Suite 8) wrote for TEST_BRF
 * with print-to-file (24,564 bytes). The driver stopped each page after 155 rows, so the
 * encoder is run with maxRows: 155 to compare.
 */
const DRIVER_CAPTURE_SHA256 = 'baba3598a59c05b68549fa4fcf58141ae589108f0f318bd072ec2de19175b3b1';

function hex(bytes: Uint8Array, start: number, length: number): string {
    return Array.from(bytes.slice(start, start + length), b => b.toString(16).padStart(2, '0')).join(' ');
}

describe('ViewPlusTigerEmbosser', () => {
    it('reproduces the ViewPlus Max driver output byte for byte', () => {
        const emb = new ViewPlusTigerEmbosser('viewplus-tiger', 'test', { ...TIGER_LETTER_PORTRAIT, maxRows: 155 });
        const bytes = emb.generateBytes(TEST_BRF, { copies: 1 });
        expect(bytes.length).toBe(24564);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(DRIVER_CAPTURE_SHA256);
    });

    it('writes the page header with the paper size in 1/20 inch', () => {
        const bytes = new ViewPlusTigerEmbosser().generateBytes('A', {});
        expect(hex(bytes, 0, 16)).toBe('1b 04 42 00 01 aa 00 dc 00 00 00 00 00 00 eb 01');
    });

    it('places dots 1-2-3 / 4-5-6 on 3 rows, 4 columns apart, starting at column 13 row 6', () => {
        const bytes = new ViewPlusTigerEmbosser().generateBytes('=', {}); // = is all six dots
        const body = bytes.slice(16);
        // 6 blank rows, then three identical dot rows
        expect(hex(body, 0, 12)).toBe('c0 01 c0 01 c0 01 c0 01 c0 01 c0 01');
        // columns 0-11 blank (3 words), columns 12-15 and 16-19 each = 0 F 0 0 (a run of 2), rest blank
        const row = '80 03 00 00 80 02 0f 00 80 50 00 00 c0 01';
        expect(hex(body, 12, 42)).toBe([row, row, row].join(' '));
        expect(body.length).toBe(12 + 42);
    });

    it('accepts Unicode braille and lower-case ASCII', () => {
        expect(brfCharToDots('⠿')).toBe(0x3f);
        expect(brfCharToDots('a')).toBe(0x01);
        expect(brfCharToDots('|')).toBe(brfCharToDots('\\'));
        expect(brfCharToDots(' ')).toBe(0);
        const emb = new ViewPlusTigerEmbosser();
        expect(emb.generateBytes('⠁', {})).toEqual(emb.generateBytes('A', {}));
    });

    it('fits 33 cells and 31 lines on US Letter', () => {
        expect(tigerCellsPerLine(TIGER_LETTER_PORTRAIT)).toBe(33);
        expect(tigerLinesPerPage(TIGER_LETTER_PORTRAIT)).toBe(31);
    });

    it('starts a new page header for each form feed page and repeats for copies', () => {
        const emb = new ViewPlusTigerEmbosser();
        const count = (bytes: Uint8Array) => {
            let n = 0;
            for (let i = 0; i + 2 < bytes.length; i++) {
                if (bytes[i] === 0x1b && bytes[i + 1] === 0x04 && bytes[i + 2] === 0x42) n++;
            }
            return n;
        };
        expect(count(emb.generateBytes(TEST_BRF, {}))).toBe(2);
        expect(count(emb.generateBytes(TEST_BRF, { copies: 2 }))).toBe(4);
    });

    it('splits BRF without form feeds into 25-line pages', () => {
        const lines = Array.from({ length: 30 }, (_, i) => `line${i}`).join('\n');
        expect(splitBrfPages(lines, 25).map(p => p.length)).toEqual([25, 5]);
        expect(splitBrfPages('A\r\n\f\r\nB\r\n\f', 25)).toEqual([['A'], ['B']]);
    });
});
