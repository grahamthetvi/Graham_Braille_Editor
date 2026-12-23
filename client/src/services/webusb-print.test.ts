import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPrintJob, detectUsbDriverId } from './embossers/printJob';
import { printBrfWebUSB, releaseUsbSession, type UsbHardwareDevice } from './webusb-client';

/** Fake with the USB descriptors read from a real EmBraille 25SN. */
function fakeEmBraille(sent: Uint8Array[]): UsbHardwareDevice {
  const device: UsbHardwareDevice = {
    opened: false,
    vendorId: 0x12f2,
    productId: 0x000d,
    productName: 'ViewPlus EmBraille 25SN',
    manufacturerName: 'ViewPlus Technologies, Inc.',
    configuration: null,
    configurations: [{
      configurationValue: 1,
      interfaces: [{
        interfaceNumber: 0,
        alternates: [{
          alternateSetting: 0,
          interfaceClass: 7,
          interfaceSubclass: 1,
          interfaceProtocol: 2,
          endpoints: [
            { endpointNumber: 1, direction: 'out', type: 'bulk', packetSize: 64 },
            { endpointNumber: 2, direction: 'in', type: 'bulk', packetSize: 64 },
          ],
        }],
      }],
    }],
    open: async () => { device.opened = true; },
    close: async () => { device.opened = false; },
    selectConfiguration: async (value) => { device.configuration = { configurationValue: value }; },
    claimInterface: async () => {},
    releaseInterface: async () => {},
    transferOut: async (endpoint, data) => {
      expect(endpoint).toBe(1);
      sent.push(data);
      return { status: 'ok' };
    },
  };
  return device;
}

afterEach(async () => {
  await releaseUsbSession();
  vi.unstubAllGlobals();
});

describe('printBrfWebUSB', () => {
  it('builds the first job after the user picks the device, so an EmBraille gets its own driver', async () => {
    const sent: Uint8Array[] = [];
    const requestDevice = vi.fn(async () => fakeEmBraille(sent));
    vi.stubGlobal('navigator', { usb: { requestDevice, getDevices: async () => [] } });

    let driver: string | null = null;
    await printBrfWebUSB((device) => {
      driver = detectUsbDriverId(device);
      return buildPrintJob('TEXT TEST', driver ?? 'generic', { paddingApplies: true, leftPadCells: 0 });
    });

    expect(requestDevice).toHaveBeenCalledTimes(1);
    expect(driver).toBe('viewplus-embraille');
    expect(sent.map((b) => new TextDecoder().decode(b))).toEqual(['TEXT TEST\r\n\f']);
  });
});
