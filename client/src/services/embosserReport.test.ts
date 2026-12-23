import { describe, expect, it } from 'vitest';
import { buildEmbosserReport, embosserReportEmailLinks, REPORT_EMAIL, type EmbosserReportInput } from './embosserReport';
import type { UsbDeviceSummary } from './webusb-client';

const device: UsbDeviceSummary = {
  vendorId: 0x12f2,
  productId: 0x0008,
  vendorIdHex: '0x12F2',
  productIdHex: '0x0008',
  productName: 'ViewPlus Max',
  manufacturerName: 'ViewPlus',
  serialNumber: 'SECRET-SERIAL',
  deviceClass: 0,
  deviceClassLabel: '',
  deviceSubclass: 0,
  deviceProtocol: 0,
  opened: true,
  printerClass: true,
  configurations: [{
    configurationValue: 1,
    interfaces: [{
      interfaceNumber: 0,
      claimed: true,
      alternates: [{
        alternateSetting: 0,
        interfaceClass: 7,
        interfaceClassLabel: 'Printer',
        interfaceSubclass: 1,
        interfaceProtocol: 2,
        endpoints: [{ endpointNumber: 1, direction: 'out', type: 'bulk', packetSize: 64 }],
      }],
    }],
  }],
};

const input: EmbosserReportInput = {
  reason: 'untested-embosser',
  connection: 'webusb',
  model: ' ViewPlus Max ',
  paper: '11 x 11.5',
  note: 'Lines were cut off & shifted',
  driverId: 'generic',
  layout: { cellsPerRow: 40, linesPerPage: 25, leftPadCells: 0, paddingApplies: false },
  device,
  lastAttempt: {
    at: '2026-12-23T00:00:00.000Z',
    kind: 'print',
    steps: [{ name: 'open', ok: true }, { name: 'transferOut', ok: false, detail: 'stall' }],
    device,
    errorKind: 'transfer-failed',
    error: 'stall',
  },
  userAgent: 'CrOS',
  language: 'en',
  at: '2026-12-23T00:00:00.000Z',
};

describe('buildEmbosserReport', () => {
  it('has what we need to support a new embosser, without the serial number', () => {
    const report = buildEmbosserReport(input);
    expect(report.device).toEqual({
      name: 'ViewPlus Max',
      maker: 'ViewPlus',
      usbId: '0x12F2:0x0008',
      interfaces: ['class 7/1/2: bulk out 1 (64)'],
    });
    expect(report.user.model).toBe('ViewPlus Max');
    expect(report.lastAttempt?.steps).toEqual(['ok open', 'FAIL transferOut: stall']);
    expect(JSON.stringify(report)).not.toContain('SECRET-SERIAL');
  });

  it('describes a Bridge printer by name instead of USB details', () => {
    const report = buildEmbosserReport({ ...input, connection: 'bridge', printerName: 'Tiger-Max' });
    expect(report.printer).toBe('Tiger-Max');
    expect(report.device).toBeUndefined();
    expect(report.lastAttempt).toBeUndefined();
  });
});

describe('embosserReportEmailLinks', () => {
  it('puts the whole report in the message, addressed to us', () => {
    const report = buildEmbosserReport(input);
    const url = new URL(embosserReportEmailLinks(report, 'PASTE').gmail);
    expect(url.searchParams.get('to')).toBe(REPORT_EMAIL);
    expect(url.searchParams.get('su')).toBe('Embosser report: ViewPlus Max');
    expect(JSON.parse(url.searchParams.get('body')!)).toEqual(JSON.parse(JSON.stringify(report)));
  });

  it('asks the user to paste a report that is too long for a link', () => {
    const report = buildEmbosserReport({ ...input, note: '⠿'.repeat(1000) });
    const { gmail, mailto } = embosserReportEmailLinks(report, 'PASTE');
    expect(new URL(gmail).searchParams.get('body')).toContain('PASTE');
    expect(mailto).toContain(`mailto:${REPORT_EMAIL}?`);
    expect(mailto).toContain('PASTE');
    expect(mailto.length).toBeLessThan(1900);
  });
});
