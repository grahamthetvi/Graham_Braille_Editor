import { EmbosserFactory } from './EmbosserFactory';
import { VIEW_PLUS_DEFAULT_LEFT_PAD_CELLS, ViewPlusEmbosser, padBrfLinesLeft } from './ViewPlusEmbosser';

/** The parts of a USB device that identify the embosser model. */
export interface UsbIdentity {
    vendorId: number;
    productId: number;
    productName?: string;
}

export interface LeftPadSettings {
    /** False when the page layout does not use left padding (anything but US Letter). */
    paddingApplies: boolean;
    leftPadCells: number;
}

/** Driver id for a USB embosser we have tested, or null to leave the choice to the user. */
export function detectUsbDriverId(device: UsbIdentity | null | undefined): string | null {
    if (!device) return null;
    const isEmBraille =
        (device.vendorId === 0x12f2 && device.productId === 0x000d) ||
        /embraille/i.test(device.productName ?? '');
    return isEmBraille ? 'viewplus-embraille' : null;
}

/**
 * Left padding to use once a driver is picked automatically. The app-wide default (16) was
 * meant for the ViewPlus Max, so it gives way to the driver's own default. Any other value
 * was typed in by the user and is kept.
 */
export function leftPadForDetectedDriver(driverId: string, currentPad: number): number {
    if (currentPad !== VIEW_PLUS_DEFAULT_LEFT_PAD_CELLS) return currentPad;
    const embosser = EmbosserFactory.getEmbosser(driverId);
    return embosser instanceof ViewPlusEmbosser ? embosser.getDefaultLeftPadCells() : currentPad;
}

/** Turns BRF into the bytes for one embosser, applying the left padding setting exactly once. */
export function buildPrintJob(brf: string, driverId: string, pad: LeftPadSettings): Uint8Array {
    const embosser = EmbosserFactory.getEmbosser(driverId);
    // ViewPlusEmbosser pads the lines itself, and the Tiger raster has its own margins.
    const driverHandlesPadding = embosser instanceof ViewPlusEmbosser || driverId === 'viewplus-tiger';
    const text = pad.paddingApplies && !driverHandlesPadding ? padBrfLinesLeft(brf, pad.leftPadCells) : brf;
    return embosser.generateBytes(text, {
        copies: 1,
        viewPlusLeftPadCells: pad.paddingApplies ? pad.leftPadCells : undefined,
    });
}

/** Cells used by the longest line of the document, including left padding. */
export function widestLineCells(brf: string, pad: LeftPadSettings): number {
    let widest = 0;
    for (const line of brf.split(/[\r\n\f]+/)) widest = Math.max(widest, line.trimEnd().length);
    return widest === 0 || !pad.paddingApplies ? widest : Math.max(0, widest + pad.leftPadCells);
}
