import { describe, expect, it } from 'vitest';
import { EMBOSSER_LIST } from './EmbosserFactory';
import { buildPrintJob, detectUsbDriverId, isFittedLayout, layoutForDriver, leftPadForDetectedDriver, widestLineCells } from './printJob';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const leading = (bytes: Uint8Array) => text(bytes).search(/\S/);

describe('detectUsbDriverId', () => {
  it('recognizes the EmBraille by USB id or by name', () => {
    expect(detectUsbDriverId({ vendorId: 0x12f2, productId: 0x000d })).toBe('viewplus-embraille');
    expect(detectUsbDriverId({ vendorId: 1, productId: 2, productName: 'ViewPlus EmBraille 25SN' })).toBe('viewplus-embraille');
  });

  it('leaves other embossers, including other ViewPlus models, to the user', () => {
    expect(detectUsbDriverId({ vendorId: 0x12f2, productId: 0x0001, productName: 'ViewPlus Max' })).toBeNull();
    expect(detectUsbDriverId(null)).toBeNull();
  });
});

describe('leftPadForDetectedDriver', () => {
  it('drops the Max default for the EmBraille but keeps a padding the user set', () => {
    expect(leftPadForDetectedDriver('viewplus-embraille', 16)).toBe(0);
    expect(leftPadForDetectedDriver('viewplus-embraille', 2)).toBe(2);
    expect(leftPadForDetectedDriver('viewplus-embraille', -1)).toBe(-1);
  });
});

describe('buildPrintJob', () => {
  it.each(['generic', 'viewplus', 'viewplus-embraille'])('applies the left padding once for %s', (driverId) => {
    expect(leading(buildPrintJob('A', driverId, { paddingApplies: true, leftPadCells: 5 }))).toBe(5);
    expect(text(buildPrintJob('ABCDEF', driverId, { paddingApplies: true, leftPadCells: -2 }))).toMatch(/^CDEF\r\n/);
  });

  it('does not pad when the paper format does not use padding', () => {
    expect(leading(buildPrintJob('A', 'generic', { paddingApplies: false, leftPadCells: 5 }))).toBe(0);
    expect(leading(buildPrintJob('A', 'viewplus-embraille', { paddingApplies: false, leftPadCells: 5 }))).toBe(0);
  });

  it('ignores the padding setting for the Tiger raster', () => {
    const plain = buildPrintJob('A', 'viewplus-tiger', { paddingApplies: true, leftPadCells: 0 });
    expect(buildPrintJob('A', 'viewplus-tiger', { paddingApplies: true, leftPadCells: 5 })).toEqual(plain);
  });

  it('sends the EmBraille the plain BRF bytes that were tested on the real device', () => {
    const job = buildPrintJob('TEXT TEST\n==========', 'viewplus-embraille', { paddingApplies: true, leftPadCells: 0 });
    expect(text(job)).toBe('TEXT TEST\r\n==========\r\n\f');
  });
});

describe('widestLineCells', () => {
  it('measures the longest line, ignoring trailing blanks and adding padding', () => {
    const brf = 'ABC   \r\n' + 'A'.repeat(34) + '\r\n\f\r\nAB';
    expect(widestLineCells(brf, { paddingApplies: false, leftPadCells: 16 })).toBe(34);
    expect(widestLineCells(brf, { paddingApplies: true, leftPadCells: 2 })).toBe(36);
    expect(widestLineCells('', { paddingApplies: true, leftPadCells: 16 })).toBe(0);
  });

  it('has the measured line limit for the EmBraille', () => {
    expect(EMBOSSER_LIST.find((e) => e.id === 'viewplus-embraille')?.maxCellsPerLine).toBe(30);
  });
});

describe('layoutForDriver', () => {
  const wide = { cellsPerRow: 40, linesPerPage: 25 };

  it('fits the page to the EmBraille and brings the old layout back for another embosser', () => {
    const fitted = layoutForDriver('viewplus-embraille', wide);
    expect(fitted).toMatchObject({ cellsPerRow: 30, linesPerPage: 25 });
    expect(isFittedLayout(fitted)).toBe(true);
    expect(layoutForDriver('viewplus-embraille', fitted)).toBe(fitted);

    const restored = layoutForDriver('viewplus', fitted);
    expect(restored).toMatchObject(wide);
    expect(isFittedLayout(restored)).toBe(false);
  });

  it('limits the lines per page too', () => {
    expect(layoutForDriver('viewplus-embraille', { cellsPerRow: 28, linesPerPage: 30 })).toMatchObject({ cellsPerRow: 28, linesPerPage: 27 });
  });

  it('leaves a layout that already fits, or that the user edited later, alone', () => {
    const small = { cellsPerRow: 28, linesPerPage: 20 };
    expect(layoutForDriver('viewplus-embraille', small)).toBe(small);
    const edited = { ...layoutForDriver('viewplus-embraille', wide), cellsPerRow: 26 };
    expect(layoutForDriver('generic', edited)).toBe(edited);
  });
});
