import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPrintJob, detectUsbDriverId } from './embossers/printJob';
import {
  canBeEmbosser,
  EMBOSSER_USB_FILTERS,
  getUsbSessionSnapshot,
  printBrfWebUSB,
  releaseUsbSession,
  type UsbHardwareDevice,
} from './webusb-client';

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

/** The Chromebook webcam from a real debug report: the editor held it and could never print. */
function fakeWebcam(): UsbHardwareDevice {
  const cam = fakeEmBraille([]);
  cam.vendorId = 0x04f2;
  cam.productId = 0xb774;
  cam.productName = 'ACER HD User Facing';
  cam.configurations = [{
    configurationValue: 1,
    interfaces: [{
      interfaceNumber: 0,
      alternates: [{
        alternateSetting: 0,
        interfaceClass: 14,
        interfaceSubclass: 1,
        interfaceProtocol: 0,
        endpoints: [{ endpointNumber: 3, direction: 'in', type: 'interrupt', packetSize: 32 }],
      }],
    }],
  }];
  return cam;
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

  it('ignores a webcam that was authorized earlier and asks for the embosser', async () => {
    const sent: Uint8Array[] = [];
    const cam = fakeWebcam();
    const requestDevice = vi.fn(async () => fakeEmBraille(sent));
    vi.stubGlobal('navigator', { usb: { requestDevice, getDevices: async () => [cam] } });

    await printBrfWebUSB(new TextEncoder().encode('A'));

    expect(cam.opened).toBe(false);
    expect(requestDevice).toHaveBeenCalledWith({ filters: EMBOSSER_USB_FILTERS });
    expect(sent).toHaveLength(1);
  });

  it('never opens or holds a webcam, even if it is picked', async () => {
    const cam = fakeWebcam();
    expect(canBeEmbosser(cam)).toBe(false);
    vi.stubGlobal('navigator', { usb: { requestDevice: async () => cam, getDevices: async () => [] } });

    await expect(printBrfWebUSB(new Uint8Array([65]))).rejects.toMatchObject({ kind: 'no-endpoint' });
    expect(cam.opened).toBe(false);
    expect(getUsbSessionSnapshot().held).toBe(false);
  });
});
