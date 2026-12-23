/**
 * Website-only WebUSB debug panel for ChromeOS (no Bridge).
 *
 * Hidden unless enabled via Ctrl+Shift+Alt+U, ?usbDebug=1, localStorage,
 * or "Advanced USB tools" in the Print bar's Report a problem dialog.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  USB_ATTEMPT_EVENT,
  USB_SESSION_EVENT,
  forgetAuthorizedUsbDevices,
  getLastUsbAttempt,
  getUsbEnvironment,
  getUsbSessionSnapshot,
  listAuthorizedUsbDevices,
  probeUsbDevice,
  releaseUsbSession,
  requestUsbDeviceForDebug,
  startUsbHolder,
  type UsbAttemptLog,
  type UsbDeviceSummary,
  type UsbEnvironmentSnapshot,
  type UsbSessionSnapshot,
} from '../services/webusb-client';
import {
  formatUsbDebugExportJson,
  webUsbDebug,
} from '../services/webusb-debug';
import './WebUsbDebugPanel.css';

function downloadJson(json: string, capturedAt: string): void {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `usb-debug-${capturedAt.replace(/[:.]/g, '-')}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

async function copyJson(json: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(json);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = json;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

function deviceLabel(device: UsbDeviceSummary): string {
  const name = device.productName || device.manufacturerName || 'USB device';
  return `${name} ${device.vendorIdHex}:${device.productIdHex}`;
}

export function WebUsbDebugPanel() {
  const [enabled, setEnabled] = useState(() => webUsbDebug.isEnabled());
  const [minimized, setMinimized] = useState(false);
  const [copyMsg, setCopyMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [env, setEnv] = useState<UsbEnvironmentSnapshot>(() => getUsbEnvironment());
  const [authorized, setAuthorized] = useState<UsbDeviceSummary[]>([]);
  const [lastAttempt, setLastAttempt] = useState<UsbAttemptLog | null>(() => getLastUsbAttempt());
  const [session, setSession] = useState<UsbSessionSnapshot>(() => getUsbSessionSnapshot());

  const panelRef = useRef<HTMLElement>(null);

  const refresh = useCallback(async () => {
    setEnv(getUsbEnvironment());
    setLastAttempt(getLastUsbAttempt());
    setSession(getUsbSessionSnapshot());
    try {
      setAuthorized(await listAuthorizedUsbDevices());
    } catch {
      setAuthorized([]);
    }
  }, []);

  useEffect(() => {
    return webUsbDebug.subscribe(() => {
      setEnabled(webUsbDebug.isEnabled());
      // It opens at the end of the page, so take keyboard and screen reader users there.
      if (webUsbDebug.isEnabled()) window.setTimeout(() => panelRef.current?.focus(), 50);
    });
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey && e.shiftKey && e.altKey && (e.key === 'u' || e.key === 'U')) {
        e.preventDefault();
        webUsbDebug.toggle();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    function onAttempt() {
      setLastAttempt(getLastUsbAttempt());
      setSession(getUsbSessionSnapshot());
    }
    window.addEventListener(USB_ATTEMPT_EVENT, onAttempt);
    window.addEventListener(USB_SESSION_EVENT, onAttempt);
    return () => {
      window.removeEventListener(USB_ATTEMPT_EVENT, onAttempt);
      window.removeEventListener(USB_SESSION_EVENT, onAttempt);
    };
  }, []);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  const handleCopy = useCallback(async () => {
    const ok = await copyJson(formatUsbDebugExportJson(authorized));
    setCopyMsg(ok ? 'Copied USB debug JSON' : 'Copy failed — try Download');
    window.setTimeout(() => setCopyMsg(null), 2500);
  }, [authorized]);

  const handleDownload = useCallback(() => {
    const json = formatUsbDebugExportJson(authorized);
    downloadJson(json, new Date().toISOString());
    setCopyMsg('Downloaded USB debug JSON');
    window.setTimeout(() => setCopyMsg(null), 2500);
  }, [authorized]);

  const run = useCallback(async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      setCopyMsg(done);
      window.setTimeout(() => setCopyMsg(null), 2500);
    } catch (err) {
      setCopyMsg(err instanceof Error ? err.message : 'USB action failed');
      window.setTimeout(() => setCopyMsg(null), 4000);
    } finally {
      setLastAttempt(getLastUsbAttempt());
      setSession(getUsbSessionSnapshot());
      try {
        setAuthorized(await listAuthorizedUsbDevices());
      } catch {
        /* keep previous list */
      }
      setBusy(false);
    }
  }, []);

  if (!enabled) return null;

  const accessDenied = lastAttempt?.errorKind === 'access-denied';
  const showChromeHelp = env.chromeOS || accessDenied;

  return (
    <aside
      className={`usb-debug${minimized ? ' usb-debug--min' : ''}`}
      aria-label="Advanced USB tools"
      ref={panelRef}
      tabIndex={-1}
    >
      <header className="usb-debug__header">
        <h2 className="usb-debug__title">Advanced USB tools</h2>
        <span className="usb-debug__hint">Ctrl+Shift+Alt+U</span>
        <div className="usb-debug__header-actions">
          <button
            type="button"
            className="usb-debug__icon-btn"
            onClick={() => setMinimized((v) => !v)}
            aria-label="Show advanced USB tools"
            aria-expanded={!minimized}
          >
            {minimized ? '▴' : '▾'}
          </button>
          <button
            type="button"
            className="usb-debug__icon-btn"
            onClick={() => webUsbDebug.setEnabled(false)}
            aria-label="Close advanced USB tools"
          >
            ✕
          </button>
        </div>
      </header>

      {!minimized && (
        <div className="usb-debug__body">
          <section className="usb-debug__section">
            <h3>Environment</h3>
            <ul className="usb-debug__kv">
              <li><span>ChromeOS</span><span>{env.chromeOS ? 'yes' : 'no'}</span></li>
              <li><span>WebUSB</span><span>{env.webUsb ? 'yes' : 'no'}</span></li>
              <li><span>HTTPS</span><span>{env.secureContext ? 'yes' : 'no'} ({env.protocol})</span></li>
              <li><span>Host</span><span>{env.host || '—'}</span></li>
            </ul>
          </section>

          {showChromeHelp && (
            <section className="usb-debug__section">
              <h3>Access Denied on ChromeOS</h3>
              <p className="usb-debug__help">
                Many embossers are USB printers. ChromeOS can grab one after the first
                {' '}<code>close()</code>, so later <code>open()</code> calls fail even though choosing it still works.
                Graham now keeps the USB port open after a successful grab.
              </p>
              <p className="usb-debug__help">
                Recover: leave this tab open → unplug the embosser → remove it under
                {' '}<strong>Settings → Print → Printers</strong> while unplugged → plug it back in.
                Grab-on-connect will retry <code>open()</code> for about two seconds to beat ChromeOS.
                After it works, do not unplug and do not close this tab.
              </p>
            </section>
          )}

          <section className="usb-debug__section">
            <h3>Held connection</h3>
            <ul className="usb-debug__kv">
              <li><span>Held</span><span>{session.held ? 'yes' : 'no'}</span></li>
              <li><span>Opened</span><span>{session.opened ? 'yes' : 'no'}</span></li>
              <li><span>Claimed</span><span>{session.claimed ? 'yes' : 'no'}</span></li>
              <li><span>Grab plug</span><span>{session.grabOnConnect ? 'armed' : 'off'}</span></li>
              {session.device && (
                <li><span>Device</span><span>{deviceLabel(session.device)}</span></li>
              )}
            </ul>
            {!session.opened && (
              <p className="usb-debug__muted">
                Not holding an embosser. Plug it in with this tab already open, or use Connect to an approved device.
              </p>
            )}
          </section>

          <section className="usb-debug__section">
            <h3>Authorized devices</h3>
            {authorized.length === 0 ? (
              <p className="usb-debug__muted">None yet — use Choose from all USB devices or Test connection.</p>
            ) : (
              <ul className="usb-debug__log">
                {authorized.map((d) => (
                  <li key={`${d.vendorIdHex}:${d.productIdHex}:${d.serialNumber ?? ''}`}>
                    {deviceLabel(d)}
                    {d.printerClass ? ' · printer class' : ''}
                    {d.opened ? ' · open' : ''}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="usb-debug__section">
            <h3>Last attempt</h3>
            {!lastAttempt ? (
              <p className="usb-debug__muted">No print or probe yet this session.</p>
            ) : (
              <>
                <ul className="usb-debug__kv">
                  <li><span>Kind</span><span>{lastAttempt.kind}</span></li>
                  <li><span>When</span><span>{lastAttempt.at}</span></li>
                  {lastAttempt.device && (
                    <li>
                      <span>Device</span>
                      <span>
                        {deviceLabel(lastAttempt.device)}
                        {lastAttempt.device.printerClass ? ' · printer class' : ''}
                      </span>
                    </li>
                  )}
                  {lastAttempt.error && (
                    <li><span>Error</span><span className="usb-debug__err">{lastAttempt.error}</span></li>
                  )}
                </ul>
                <ol className={`usb-debug__log${accessDenied ? ' usb-debug__log--warn' : ''}`}>
                  {lastAttempt.steps.map((step, i) => (
                    <li key={`${step.name}-${i}`}>
                      {step.ok ? 'ok' : 'fail'} {step.name}
                      {step.detail ? `: ${step.detail}` : ''}
                    </li>
                  ))}
                </ol>
                {lastAttempt.device?.configurations.map((cfg) => (
                  <div key={cfg.configurationValue} className="usb-debug__cfg">
                    <p className="usb-debug__muted">
                      Config {cfg.configurationValue}
                      {cfg.configurationName ? ` (${cfg.configurationName})` : ''}
                    </p>
                    {cfg.interfaces.map((intf) =>
                      intf.alternates.map((alt) => (
                        <p key={`${intf.interfaceNumber}-${alt.alternateSetting}`} className="usb-debug__muted">
                          iface {intf.interfaceNumber} alt {alt.alternateSetting}: {alt.interfaceClassLabel}
                          {alt.endpoints.length
                            ? ` · ${alt.endpoints.map((ep) => `${ep.type} ${ep.direction} ep${ep.endpointNumber}`).join(', ')}`
                            : ''}
                        </p>
                      )),
                    )}
                  </div>
                ))}
              </>
            )}
          </section>

          <div className="usb-debug__actions">
            <button type="button" className="toolbar-btn" disabled={busy} onClick={() => void run(startUsbHolder, 'Grab armed / tried authorized devices')}>
              Connect to an approved device
            </button>
            <button type="button" className="toolbar-btn" disabled={busy} onClick={() => void run(requestUsbDeviceForDebug, 'Device authorized and held')}>
              Choose from all USB devices
            </button>
            <button type="button" className="toolbar-btn" disabled={busy} onClick={() => void run(probeUsbDevice, 'Probe finished — port kept open')}>
              Test connection
            </button>
            <button type="button" className="toolbar-btn" disabled={busy} onClick={() => void refresh()}>
              Refresh
            </button>
            <button
              type="button"
              className="toolbar-btn"
              disabled={busy || !session.held}
              onClick={() => void run(releaseUsbSession, 'Released USB port')}
            >
              Disconnect
            </button>
            <button
              type="button"
              className="toolbar-btn"
              disabled={busy}
              onClick={() => void run(async () => {
                const n = await forgetAuthorizedUsbDevices();
                return n;
              }, 'Forgot authorized devices')}
            >
              Forget all devices
            </button>
            <button type="button" className="toolbar-btn" onClick={() => void handleCopy()}>
              Copy JSON
            </button>
            <button type="button" className="toolbar-btn" onClick={handleDownload}>
              Download
            </button>
          </div>
          <p className="usb-debug__toast" role="status">{copyMsg}</p>
          <p className="usb-debug__footer">
            Website-only USB diagnostics. Test connection and Choose keep the port open on ChromeOS. Disconnect and Forget give the embosser back to ChromeOS.
          </p>
        </div>
      )}
    </aside>
  );
}
