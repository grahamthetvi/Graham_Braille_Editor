/**
 * Embosser problem reports.
 *
 * Builds a small JSON report about the embosser, the page layout and the last print attempt,
 * for the user to email to us. Nothing is sent from here. The report never contains the
 * user's document, and USB serial numbers are left out.
 */
import { buildGmailComposeUrl } from '../utils/brailleFormat';
import type { UsbAttemptLog, UsbDeviceSummary } from './webusb-client';

export const REPORT_EMAIL = 'grahamthetvi@icloud.com';
export const REPORT_NOTE_MAX_LENGTH = 1000;

/** Longest links that work reliably. Past these the user pastes the report into the message. */
const MAX_GMAIL_URL = 7000;
const MAX_MAILTO_URL = 1900;

export type ReportReason = 'untested-embosser' | 'print-failed' | 'user';

export interface EmbosserReportInput {
  reason: ReportReason;
  connection: 'webusb' | 'bridge';
  /** What the user typed. */
  model: string;
  paper: string;
  note: string;
  driverId: string;
  printerName?: string;
  error?: string;
  layout: { cellsPerRow: number; linesPerPage: number; leftPadCells: number; paddingApplies: boolean };
  device: UsbDeviceSummary | null;
  lastAttempt: UsbAttemptLog | null;
  userAgent: string;
  language: string;
  /** Script file name, which tells us whether the user had an old saved copy of the app. */
  appBuild?: string;
  at?: string;
}

/** e.g. "class 7/1/2: bulk out 1 (64), bulk in 2 (64)" */
function describeInterfaces(device: UsbDeviceSummary): string[] {
  return device.configurations.flatMap((cfg) =>
    cfg.interfaces.flatMap((intf) =>
      intf.alternates.map((alt) => {
        const endpoints = alt.endpoints.map((ep) => `${ep.type} ${ep.direction} ${ep.endpointNumber} (${ep.packetSize})`);
        return `class ${alt.interfaceClass}/${alt.interfaceSubclass}/${alt.interfaceProtocol}: ${endpoints.join(', ') || 'no endpoints'}`;
      }),
    ),
  );
}

function describeDevice(device: UsbDeviceSummary | null) {
  if (!device) return null;
  return {
    name: device.productName,
    maker: device.manufacturerName,
    usbId: `${device.vendorIdHex}:${device.productIdHex}`,
    interfaces: describeInterfaces(device),
  };
}

export function buildEmbosserReport(input: EmbosserReportInput) {
  const attempt = input.connection === 'webusb' ? input.lastAttempt : null;
  return {
    report: 'graham-embosser',
    v: 1,
    at: input.at ?? new Date().toISOString(),
    reason: input.reason,
    user: {
      model: input.model.trim(),
      paper: input.paper.trim(),
      note: input.note.trim().slice(0, REPORT_NOTE_MAX_LENGTH),
    },
    connection: input.connection,
    printer: input.connection === 'bridge' ? input.printerName : undefined,
    driver: input.driverId,
    error: input.error || undefined,
    layout: input.layout,
    device: input.connection === 'webusb' ? describeDevice(input.device ?? attempt?.device ?? null) : undefined,
    lastAttempt: attempt
      ? {
          at: attempt.at,
          kind: attempt.kind,
          errorKind: attempt.errorKind,
          error: attempt.error,
          steps: attempt.steps.map((s) => `${s.ok ? 'ok' : 'FAIL'} ${s.name}${s.detail ? `: ${s.detail}` : ''}`),
        }
      : undefined,
    app: { build: input.appBuild, language: input.language, userAgent: input.userAgent },
  };
}

export type EmbosserReport = ReturnType<typeof buildEmbosserReport>;

export function formatEmbosserReport(report: EmbosserReport): string {
  return JSON.stringify(report, null, 1);
}

export function embosserReportFilename(report: EmbosserReport): string {
  return `embosser-report-${report.at.slice(0, 19).replace(/[:T]/g, '-')}.json`;
}

/** Email links with the report in the message, or `pasteHint` in its place when it would not fit. */
export function embosserReportEmailLinks(report: EmbosserReport, pasteHint: string): { gmail: string; mailto: string } {
  const name = report.user.model || report.device?.name || report.printer || 'unknown model';
  const subject = `Embosser report: ${name}`;
  const compact = JSON.stringify(report);
  const gmailFor = (body: string) => `${buildGmailComposeUrl(subject, body)}&to=${encodeURIComponent(REPORT_EMAIL)}`;
  const mailtoFor = (body: string) =>
    `mailto:${REPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const gmail = gmailFor(compact);
  const mailto = mailtoFor(compact);
  return {
    gmail: gmail.length <= MAX_GMAIL_URL ? gmail : gmailFor(`${pasteHint}\n\n`),
    mailto: mailto.length <= MAX_MAILTO_URL ? mailto : mailtoFor(`${pasteHint}\n\n`),
  };
}

const DISMISSED_KEY = 'graham-untested-embossers-dismissed';

function dismissedIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

const usbId = (device: UsbDeviceSummary) => `${device.vendorIdHex}:${device.productIdHex}`;

export function isUntestedNoticeDismissed(device: UsbDeviceSummary): boolean {
  return dismissedIds().includes(usbId(device));
}

export function dismissUntestedNotice(device: UsbDeviceSummary): void {
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify([...new Set([...dismissedIds(), usbId(device)])]));
  } catch {
    /* storage is blocked: the notice comes back next time */
  }
}
