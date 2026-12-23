import type { Embosser, EmbossingAttributeSet, Rectangle } from './Embosser';

/**
 * ViewPlus Tiger raster driver (Max / Cub family), EXPERIMENTAL.
 *
 * The EmBraille does take plain BRF text (tested on an EmBraille 25SN over USB,
 * December 2026), so it uses ViewPlusEmbosser. The same test gave a blank page
 * for this raster format, so do not use it for the EmBraille. Tiger Software Suite, Duxbury and BrailleBlaster
 * all go through the ViewPlus Windows driver, which turns each page into a
 * dot raster. This class writes that raster ourselves, so the editor can send
 * a job over WebUSB (ChromeOS) or a raw print queue (Linux / Bridge) with the
 * same dot positions the Windows driver uses.
 *
 * The format was worked out from print-to-file captures of the ViewPlus Max
 * driver (Tiger Software Suite 8, driver 3.110.49.63). For the 32 x 25 test
 * page, this encoder reproduces the captured file byte for byte (see the
 * test). Nothing was disassembled.
 *
 * Page format, as seen in the captures:
 *   header (16 bytes): 1B 04 42 00 01 <width u16 LE> <height u16 LE> 00 00 00 00 00 EB 01
 *     width and height are in 1/20 inch (US Letter portrait = 170 x 220).
 *   then one record per raster row, top to bottom:
 *     a blank row is just C0 01;
 *     a row with dots is (width * 2 / 4) 16-bit words, run-length coded, then C0 01:
 *       80 nn WW WW      repeat word WW WW nn times
 *       00 nn <nn words> nn literal words
 *   Each word holds 4 nibbles; each nibble is one column (1/40 inch) and its
 *   value is the dot level, 0 = no dot. Braille text came out as F; graphics
 *   embossed from Tiger Designer came out as 7.
 *   There is no form feed: the next page simply starts with a new header.
 *
 * Braille layout used by the driver (and reproduced here):
 *   first dot column 13, dot columns 4 apart, cells 10 columns apart;
 *   a braille line is 3 consecutive rows; lines are 7 rows apart; first line at row 6.
 *
 * Still unknown: how copies, duplex and the driver's "low/high dot" setting
 * reach the embosser (they are not in the print-to-file data), and whether
 * the embosser needs anything the driver's port monitor adds over USB.
 */

/** North American braille ASCII, indexed by dot bits (dot 1 = bit 0 ... dot 6 = bit 5). */
const DOTS_TO_ASCII = " A1B'K2L@CIF/MSP\"E3H9O6R^DJG>NTQ,*5<-U8V.%[$+X!&;:4\\0Z7(_?W]#Y)=";

const ASCII_TO_DOTS: Map<string, number> = (() => {
    const m = new Map<string, number>();
    for (let dots = 0; dots < DOTS_TO_ASCII.length; dots++) {
        m.set(DOTS_TO_ASCII[dots], dots);
    }
    m.set('|', m.get('\\')!); // some BRF sources use | for dots 1-2-5-6
    return m;
})();

/** Dot bits (dots 1-6) for one BRF character, or 0 for a blank / unknown character. */
export function brfCharToDots(ch: string): number {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x2800 && cp <= 0x28ff) {
        return (cp - 0x2800) & 0x3f; // dots 7 and 8 are not embossed in 6-dot braille
    }
    return ASCII_TO_DOTS.get(ch.toUpperCase()) ?? 0;
}

export interface TigerLayout {
    /** Page width in 1/20 inch. US Letter portrait = 170. */
    pageWidth: number;
    /** Page height in 1/20 inch. US Letter portrait = 220. */
    pageHeight: number;
    /** Column (1/40 inch) of dot 1 in the first cell. */
    firstDotColumn: number;
    /** Columns between the left and right dot columns of a cell. */
    dotColumnSpacing: number;
    /** Columns from one cell to the next. */
    cellPitch: number;
    /** Row (1/20 inch) of dot 1 on the first line. */
    firstDotRow: number;
    /** Rows from one braille line to the next. */
    linePitch: number;
    /** Nibble value written for a braille dot (1-15). The driver writes 15. */
    dotLevel: number;
    /** Rows after this are dropped (like the driver does past its printable area). Defaults to pageHeight. */
    maxRows?: number;
}

/** Layout that matches the ViewPlus Max driver output for US Letter portrait. */
export const TIGER_LETTER_PORTRAIT: TigerLayout = {
    pageWidth: 170,
    pageHeight: 220,
    firstDotColumn: 13,
    dotColumnSpacing: 4,
    cellPitch: 10,
    firstDotRow: 6,
    linePitch: 7,
    dotLevel: 15,
};

const ROW_END = [0xc0, 0x01];
// Dot bit pairs per cell row: [left column bit, right column bit]
const CELL_ROWS: Array<[number, number]> = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20]];

/** How many cells fit on one line with this layout. */
export function tigerCellsPerLine(layout: TigerLayout): number {
    const columns = layout.pageWidth * 2;
    const lastLeftColumn = columns - 1 - layout.dotColumnSpacing;
    if (lastLeftColumn < layout.firstDotColumn) return 0;
    return Math.floor((lastLeftColumn - layout.firstDotColumn) / layout.cellPitch) + 1;
}

/** How many braille lines fit on one page with this layout. */
export function tigerLinesPerPage(layout: TigerLayout): number {
    const rows = Math.min(layout.maxRows ?? layout.pageHeight, layout.pageHeight);
    const lastFirstRow = rows - CELL_ROWS.length;
    if (lastFirstRow < layout.firstDotRow) return 0;
    return Math.floor((lastFirstRow - layout.firstDotRow) / layout.linePitch) + 1;
}

function pushWord(out: number[], row: Uint8Array, wordIndex: number): void {
    const c = wordIndex * 4;
    out.push((row[c] << 4) | row[c + 1], (row[c + 2] << 4) | row[c + 3]);
}

function sameWord(row: Uint8Array, a: number, b: number): boolean {
    const ca = a * 4;
    const cb = b * 4;
    return row[ca] === row[cb] && row[ca + 1] === row[cb + 1] && row[ca + 2] === row[cb + 2] && row[ca + 3] === row[cb + 3];
}

/** Run-length codes one raster row (one nibble per column) the way the driver does. */
function encodeRow(row: Uint8Array, out: number[]): void {
    const words = row.length / 4;
    let literals: number[] = [];

    const flush = () => {
        for (let start = 0; start < literals.length; start += 255) {
            const chunk = literals.slice(start, start + 255);
            out.push(0x00, chunk.length);
            for (const w of chunk) pushWord(out, row, w);
        }
        literals = [];
    };

    let i = 0;
    while (i < words) {
        let j = i + 1;
        while (j < words && j - i < 255 && sameWord(row, i, j)) j++;
        const run = j - i;
        if (run >= 2) {
            flush();
            out.push(0x80, run);
            pushWord(out, row, i);
            i = j;
        } else {
            literals.push(i);
            i++;
        }
    }
    flush();
}

/** Encodes one page of BRF lines as a Tiger raster page. */
export function encodeTigerPage(lines: string[], layout: TigerLayout, out: number[]): void {
    const columns = layout.pageWidth * 2;
    const maxRows = Math.min(layout.maxRows ?? layout.pageHeight, layout.pageHeight);
    const cellsPerLine = tigerCellsPerLine(layout);
    const level = Math.max(1, Math.min(15, Math.round(layout.dotLevel)));

    out.push(
        0x1b, 0x04, 0x42, 0x00, 0x01,
        layout.pageWidth & 0xff, (layout.pageWidth >> 8) & 0xff,
        layout.pageHeight & 0xff, (layout.pageHeight >> 8) & 0xff,
        0x00, 0x00, 0x00, 0x00, 0x00,
        0xeb, 0x01,
    );

    const rows = new Map<number, Uint8Array>();
    let lastRow = -1;
    lines.forEach((line, lineIndex) => {
        const cells = Array.from(line).slice(0, cellsPerLine);
        cells.forEach((ch, cellIndex) => {
            const dots = brfCharToDots(ch);
            if (dots === 0) return;
            const x = layout.firstDotColumn + layout.cellPitch * cellIndex;
            CELL_ROWS.forEach(([leftBit, rightBit], k) => {
                if (!(dots & (leftBit | rightBit))) return;
                const y = layout.firstDotRow + layout.linePitch * lineIndex + k;
                if (y >= maxRows) return;
                let row = rows.get(y);
                if (!row) {
                    row = new Uint8Array(columns);
                    rows.set(y, row);
                }
                if (dots & leftBit) row[x] = level;
                if (dots & rightBit) row[x + layout.dotColumnSpacing] = level;
                if (y > lastRow) lastRow = y;
            });
        });
    });

    const rowCount = Math.max(lastRow + 1, 1);
    for (let y = 0; y < rowCount; y++) {
        const row = rows.get(y);
        if (row) encodeRow(row, out);
        out.push(...ROW_END);
    }
}

/** Splits a BRF document into pages of lines (form feed, or every `linesPerPage` lines). */
export function splitBrfPages(brf: string, linesPerPage: number): string[][] {
    const text = brf.replace(/\r\n?/g, '\n');
    if (text.includes('\f')) {
        const pages = text.split('\f').map(page => {
            const lines = page.split('\n');
            // formatBrfForOutput() writes "\r\n\f\r\n": drop the empty edges that leaves.
            if (lines.length && lines[0] === '' && page.startsWith('\n')) lines.shift();
            if (lines.length && lines[lines.length - 1] === '') lines.pop();
            return lines;
        });
        while (pages.length > 1 && pages[pages.length - 1].every(l => l.trim() === '')) pages.pop();
        return pages;
    }
    const lines = text.split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const pages: string[][] = [];
    const size = Math.max(1, linesPerPage);
    for (let i = 0; i < lines.length; i += size) pages.push(lines.slice(i, i + size));
    return pages.length ? pages : [[]];
}

export class ViewPlusTigerEmbosser implements Embosser {
    private readonly id: string;
    private readonly model: string;
    private readonly layout: TigerLayout;

    constructor(id: string = 'viewplus-tiger', model: string = 'Max / Cub (Tiger raster)', layout: TigerLayout = TIGER_LETTER_PORTRAIT) {
        this.id = id;
        this.model = model;
        this.layout = layout;
    }

    getId(): string { return this.id; }
    getManufacturer(): string { return 'ViewPlus'; }
    getModel(): string { return this.model; }
    getLayout(): TigerLayout { return this.layout; }

    /** Sizes in mm, matching the paper sizes the Max driver lists. */
    getMaximumPaper(): Rectangle { return { width: 355, height: 762 }; }
    getMinimumPaper(): Rectangle { return { width: 102, height: 152 }; }
    supportsInterpoint(): boolean { return false; }

    generateBytes(brf: string, attributes: EmbossingAttributeSet): Uint8Array {
        // Without form feeds, use the usual 25-line BRF page (or fewer if the layout cannot fit 25).
        const pages = splitBrfPages(brf, Math.min(25, tigerLinesPerPage(this.layout)));
        const copies = Math.max(1, Math.min(99, Math.floor(attributes.copies ?? 1)));
        const out: number[] = [];
        for (let c = 0; c < copies; c++) {
            for (const page of pages) encodeTigerPage(page, this.layout, out);
        }
        return Uint8Array.from(out);
    }
}
