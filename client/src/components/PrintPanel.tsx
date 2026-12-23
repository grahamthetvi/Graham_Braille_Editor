import { useState, useCallback, useEffect, useMemo, useRef, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { printBrf, getPrinters, BRIDGE_DEBUG_URL, BRIDGE_SETTINGS_URL, type PrintTarget } from '../services/bridge-client';
import { connectUsbEmbosser, printBrfWebUSB, WebUsbPrintError, USB_SESSION_EVENT, USB_ATTEMPT_EVENT, getUsbSessionSnapshot } from '../services/webusb-client';
import { webUsbDebug } from '../services/webusb-debug';
import { EmbosserFactory, EMBOSSER_LIST } from '../services/embossers/EmbosserFactory';
import { buildPrintJob, detectUsbDriverId, layoutForDriver, leftPadForDetectedDriver, widestLineCells } from '../services/embossers/printJob';
import { dismissUntestedNotice, isUntestedNoticeDismissed, type ReportReason } from '../services/embosserReport';
import { EmbosserReportDialog, type EmbosserReportContext } from './EmbosserReportDialog';
import { isMac, isWindows } from '../utils/os';

/** Maps known embosser driver ids to their `print.drivers.*` translation keys. */
const EMBOSSER_ID_TO_TRANSLATION_KEY: Record<string, string> = {
  generic: 'print.drivers.genericFallback',
  'enabling-romeo': 'print.drivers.enablingTechnologies',
  'index-basic': 'print.drivers.indexBraille',
  'braillo-200': 'print.drivers.braillo',
  'aph-pageblaster': 'print.drivers.aphPageBlaster',
  'aph-pixblaster': 'print.drivers.aphPixBlaster',
  'viewplus-embraille': 'print.drivers.viewPlusEmBraille',
  viewplus: 'print.drivers.viewPlusFamily',
};

interface PrintPanelProps {
  brf: string;
  bridgeConnected: boolean;
  useWebUSB?: boolean;
  /** Renders as a compact horizontal bar for use inside the app header. */
  compact?: boolean;
  /** From Layout: stored ViewPlus left padding (cells). */
  viewPlusLeftPadCells?: number;
  onViewPlusLeftPadCellsChange?: (cells: number) => void;
  /** From Layout: true only when paper format is US Letter 8.5×11. */
  viewPlusPaddingApplies?: boolean;
  /** Callback fired when a document is successfully sent to the printer. */
  onExport?: () => void;
  /** Current editor layout parameters */
  cellsPerRow?: number;
  linesPerPage?: number;
  /** True while the braille is being re-translated, so `brf` may be about to change. */
  brfBusy?: boolean;
  /** True while the page layout is one fitted to the selected embosser. */
  layoutFitted?: boolean;
  /** Fired when a driver is selected, so the page layout can be fitted to it. */
  onDriverLayout?: (driverId: string) => void;
}

const LAYOUT_SETTLE_POLL_MS = 100;
const LAYOUT_SETTLE_TIMEOUT_MS = 30_000;

/**
 * Printer selection and print button panel.
 * Sends the translated BRF content to the local bridge binary.
 * When `compact` is true, renders horizontally for use inside the header toolbar.
 */
export function PrintPanel({
  brf,
  bridgeConnected,
  useWebUSB,
  compact,
  viewPlusLeftPadCells = 0,
  onViewPlusLeftPadCellsChange,
  viewPlusPaddingApplies = false,
  onExport,
  cellsPerRow = 32,
  linesPerPage = 25,
  brfBusy = false,
  layoutFitted = false,
  onDriverLayout,
}: PrintPanelProps) {
  const { t } = useTranslation();

  function printErrorMessage(err: unknown): string {
    if (err instanceof WebUsbPrintError && err.kind === 'access-denied') {
      return t('print.errors.usbAccessDenied');
    }
    if (err instanceof WebUsbPrintError && err.kind === 'not-selected') return t('print.errors.usbNotSelected');
    return err instanceof Error ? err.message : t('print.errors.unknown');
  }
  const embosserDisplayName = (id: string, fallbackName: string): string => {
    const key = EMBOSSER_ID_TO_TRANSLATION_KEY[id];
    return key ? t(key) : fallbackName;
  };
  const [printerName, setPrinterName] = useState('');
  const [selectedDriverId, setSelectedDriverId] = useState('generic');
  const [status, setStatus] = useState<'idle' | 'printing' | 'success' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [availablePrinters, setAvailablePrinters] = useState<PrintTarget[]>([]);
  const [isLoadingPrinters, setIsLoadingPrinters] = useState(false);
  const [printRange, setPrintRange] = useState<'all' | 'custom'>('all');
  const [customRange, setCustomRange] = useState('');
  /** True once the user picks a driver, so USB detection never overrides their choice. */
  const driverChosenRef = useRef(false);
  /** Latest layout and braille, for a print that waits for the page to be fitted first. */
  const latestRef = useRef({ brf, brfBusy, cellsPerRow, linesPerPage, viewPlusLeftPadCells, viewPlusPaddingApplies });
  useEffect(() => {
    latestRef.current = { brf, brfBusy, cellsPerRow, linesPerPage, viewPlusLeftPadCells, viewPlusPaddingApplies };
  });
  const [usbHeld, setUsbHeld] = useState(() => getUsbSessionSnapshot().opened);
  const [usbDevice, setUsbDevice] = useState(() => getUsbSessionSnapshot().device);
  /** True after a print failed for a reason worth reporting (not a closed device picker). */
  const [printFailed, setPrintFailed] = useState(false);
  const [untestedDismissed, setUntestedDismissed] = useState(false);
  const [reportContext, setReportContext] = useState<EmbosserReportContext | null>(null);
  const closeReport = useCallback(() => setReportContext(null), []);

  useEffect(() => {
    if (!useWebUSB) return;
    const sync = () => {
      const session = getUsbSessionSnapshot();
      setUsbHeld(session.opened);
      setUsbDevice(session.device);
    };
    sync();
    window.addEventListener(USB_SESSION_EVENT, sync);
    window.addEventListener(USB_ATTEMPT_EVENT, sync);
    return () => {
      window.removeEventListener(USB_SESSION_EVENT, sync);
      window.removeEventListener(USB_ATTEMPT_EVENT, sync);
    };
  }, [useWebUSB]);

  function parseCustomRange(rangeStr: string, maxPages: number): number[] {
    const pages = new Set<number>();
    const parts = rangeStr.split(',');
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      if (trimmed.includes('-')) {
        const [start, end] = trimmed.split('-');
        const s = parseInt(start.trim(), 10);
        const e = parseInt(end.trim(), 10);
        if (!isNaN(s) && !isNaN(e)) {
          for (let i = Math.max(1, s); i <= Math.min(maxPages, e); i++) {
            pages.add(i);
          }
        }
      } else {
        const p = parseInt(trimmed, 10);
        if (!isNaN(p) && p >= 1 && p <= maxPages) {
          pages.add(p);
        }
      }
    }
    return Array.from(pages).sort((a, b) => a - b);
  }

  useEffect(() => {
    if (bridgeConnected && !useWebUSB) {
      setIsLoadingPrinters(true);
      getPrinters().then(printers => {
        setAvailablePrinters(printers);
        setIsLoadingPrinters(false);
        if (printers.length > 0 && !printerName) {
          handlePrinterSelect(printers[0].id, printers[0]);
        }
      }).catch(() => setIsLoadingPrinters(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridgeConnected, useWebUSB]);

  function handleDriverSelect(driverId: string) {
    setSelectedDriverId(driverId);
    const embosser = EmbosserFactory.getEmbosser(driverId);
    if (embosser && typeof (embosser as any).getDefaultLeftPadCells === 'function') {
      const defaultPad = (embosser as any).getDefaultLeftPadCells();
      onViewPlusLeftPadCellsChange?.(defaultPad);
    }
    onDriverLayout?.(driverId);
  }

  function handlePrinterSelect(id: string, targetHint?: PrintTarget) {
    setPrinterName(id);
    const target = targetHint ?? availablePrinters.find(p => p.id === id);
    const lower = (target?.printer || target?.name || id).toLowerCase();
    let driverId = selectedDriverId;
    if (lower.includes('embraille')) {
      driverId = 'viewplus-embraille';
    } else if (lower.includes('viewplus') || lower.includes('columbia') || lower.includes('emprint') || lower.includes('max') || lower.includes('premier') || lower.includes('rogue')) {
      driverId = 'viewplus';
    } else if (lower.includes('romeo') || lower.includes('juliet') || lower.includes('enabling') || lower.includes('marathon') || lower.includes('thomas')) {
      driverId = 'enabling-romeo';
    } else if (lower.includes('index') || lower.includes('everest') || lower.includes('basic-') || lower.includes('braille box')) {
      driverId = 'index-basic';
    } else if (lower.includes('braillo')) {
      driverId = 'braillo-200';
    } else if (lower.includes('pageblaster')) {
      driverId = 'aph-pageblaster';
    } else if (lower.includes('pixblaster')) {
      driverId = 'aph-pixblaster';
    }

    if (driverId !== selectedDriverId) {
      handleDriverSelect(driverId);
    }
  }

  // Over WebUSB there is no printer list to pick from, so choose the driver from the device itself.
  useEffect(() => {
    if (!useWebUSB || !usbHeld || driverChosenRef.current) return;
    const detected = detectUsbDriverId(getUsbSessionSnapshot().device);
    if (!detected || detected === selectedDriverId) return;
    setSelectedDriverId(detected);
    const pad = leftPadForDetectedDriver(detected, viewPlusLeftPadCells);
    if (pad !== viewPlusLeftPadCells) onViewPlusLeftPadCellsChange?.(pad);
    onDriverLayout?.(detected);
  }, [useWebUSB, usbHeld, selectedDriverId, viewPlusLeftPadCells, onViewPlusLeftPadCellsChange, onDriverLayout]);

  /**
   * Connects over WebUSB and, on the first print, waits until the page has been fitted to the
   * embosser that was just picked. Returns false if the page changed and should be checked first.
   */
  async function connectAndFitPage(): Promise<boolean> {
    if (!useWebUSB) return true;
    const page = () => ({ cellsPerRow: latestRef.current.cellsPerRow, linesPerPage: latestRef.current.linesPerPage });
    // Read before connecting: the USB session event can fit the page before connect returns.
    const before = page();
    const device = await connectUsbEmbosser();
    const detected = driverChosenRef.current ? null : detectUsbDriverId(device);
    if (!detected) return true;
    const fits = (size: { cellsPerRow: number; linesPerPage: number }) => layoutForDriver(detected, size) === size;
    if (fits(before)) return true;

    onDriverLayout?.(detected);
    const deadline = Date.now() + LAYOUT_SETTLE_TIMEOUT_MS;
    // The new width re-translates the document; wait until it has been idle for a few polls.
    for (let idle = 0; idle < 5; ) {
      if (Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, LAYOUT_SETTLE_POLL_MS));
      idle = fits(page()) && !latestRef.current.brfBusy ? idle + 1 : 0;
    }
    // A custom page range was chosen from the old page numbers, so let the user look again.
    return printRange === 'all';
  }

  async function sendJob(jobBrf: string): Promise<void> {
    const { viewPlusLeftPadCells: leftPadCells, viewPlusPaddingApplies: paddingApplies } = latestRef.current;
    if (!useWebUSB) {
      await printBrf(printerName.trim(), buildPrintJob(jobBrf, selectedDriverId, { paddingApplies, leftPadCells }));
      return;
    }
    await printBrfWebUSB((device) => {
      const detected = driverChosenRef.current ? null : detectUsbDriverId(device);
      return buildPrintJob(jobBrf, detected ?? selectedDriverId, {
        paddingApplies,
        leftPadCells: detected ? leftPadForDetectedDriver(detected, leftPadCells) : leftPadCells,
      });
    });
  }

  const maxCells = EMBOSSER_LIST.find(e => e.id === selectedDriverId)?.maxCellsPerLine;
  const widestLine = useMemo(
    () => maxCells === undefined
      ? 0
      : widestLineCells(brf, { paddingApplies: viewPlusPaddingApplies, leftPadCells: viewPlusLeftPadCells }),
    [brf, maxCells, viewPlusPaddingApplies, viewPlusLeftPadCells],
  );

  function openReport(reason: ReportReason) {
    setReportContext({
      reason,
      connection: useWebUSB ? 'webusb' : 'bridge',
      driverId: selectedDriverId,
      printerName: useWebUSB ? undefined : availablePrinters.find(p => p.id === printerName)?.name ?? printerName,
      error: printFailed ? errorMsg : undefined,
      layout: { cellsPerRow, linesPerPage, leftPadCells: viewPlusLeftPadCells, paddingApplies: viewPlusPaddingApplies },
      device: useWebUSB ? usbDevice : null,
    });
  }

  const showUntested = Boolean(useWebUSB && usbDevice && !untestedDismissed
    && detectUsbDriverId(usbDevice) === null && !isUntestedNoticeDismissed(usbDevice));

  const reportButton = (
    <button
      type="button"
      className="toolbar-btn"
      aria-haspopup="dialog"
      onClick={() => openReport(printFailed ? 'print-failed' : showUntested ? 'untested-embosser' : 'user')}
      style={compact ? { marginLeft: '0.4rem', border: '1px solid #cbd5e1' } : undefined}
    >
      {t('print.report.button')}
    </button>
  );

  /** Offers a report right where the problem shows up: after a failed print, or with a new embosser. */
  const renderReportNotice = () => (
    <>
      {printFailed && status === 'error' ? (
        <div className="embosser-report-notice">
          <p>{t('print.report.failedPrompt')}</p>
          <button type="button" className="toolbar-btn" aria-haspopup="dialog" onClick={() => openReport('print-failed')}>
            {t('print.report.sendReport')}
          </button>
        </div>
      ) : showUntested && usbDevice ? (
        <div className="embosser-report-notice">
          <p role="status">{t('print.report.untested', { name: usbDevice.productName ?? t('print.report.thisEmbosser') })}</p>
          <button type="button" className="toolbar-btn" aria-haspopup="dialog" onClick={() => openReport('untested-embosser')}>
            {t('print.report.sendReport')}
          </button>
          <button
            type="button"
            className="toolbar-btn"
            onClick={() => { dismissUntestedNotice(usbDevice); setUntestedDismissed(true); }}
          >
            {t('print.report.dontShow')}
          </button>
        </div>
      ) : null}
      {reportContext && (
        <EmbosserReportDialog
          context={reportContext}
          onClose={closeReport}
          onOpenAdvanced={useWebUSB ? () => { closeReport(); webUsbDebug.setEnabled(true); } : undefined}
        />
      )}
    </>
  );

  const renderLayoutNotes = () => {
    if (maxCells === undefined) return null;
    if (widestLine <= maxCells) {
      if (!layoutFitted) return null;
      return (
        <p className="settings-hint" role="status" style={compact ? { flexBasis: '100%', marginTop: '0.35rem' } : undefined}>
          {t('print.layoutFittedNotice', { cells: cellsPerRow, lines: linesPerPage })}
        </p>
      );
    }
    return (
      <p className="status-err" role="status" style={compact ? { flexBasis: '100%', marginTop: '0.35rem' } : undefined}>
        {t('print.lineTooLongWarning', { cells: widestLine, max: maxCells })}
      </p>
    );
  };

  async function handlePrint() {
    if (!useWebUSB && !printerName.trim()) {
      setErrorMsg(t('print.errors.enterPrinterName'));
      return;
    }
    if (!brf) {
      setErrorMsg(t('print.errors.noContent'));
      return;
    }
    setStatus('printing');
    setErrorMsg('');
    setPrintFailed(false);
    try {
      if (!(await connectAndFitPage())) {
        setStatus('idle');
        return;
      }
      let activeBrf = latestRef.current.brf;

      const allPages = activeBrf.split('\f');
      if (printRange === 'custom') {
        const selectedPageNums = parseCustomRange(customRange, allPages.length);
        if (selectedPageNums.length === 0) {
          setErrorMsg(t('print.errors.invalidRange'));
          setStatus('error');
          return;
        }
        activeBrf = selectedPageNums.map(n => allPages[n - 1]).join('\f');
      }

      await sendJob(activeBrf);
      setStatus('success');
      onExport?.();
    } catch (err) {
      setStatus('error');
      setErrorMsg(printErrorMessage(err));
      setPrintFailed(!(err instanceof WebUsbPrintError && (err.kind === 'not-selected' || err.kind === 'unsupported')));
    }
  }

  async function handlePrintBoundaryTest() {
    setStatus('printing');
    setErrorMsg('');
    setPrintFailed(false);
    try {
      await connectAndFitPage();
      await sendJob(generateBoundaryTestBrf(latestRef.current.cellsPerRow, latestRef.current.linesPerPage));
      setStatus('success');
      onExport?.();
    } catch (err) {
      setStatus('error');
      setErrorMsg(printErrorMessage(err));
      setPrintFailed(!(err instanceof WebUsbPrintError && (err.kind === 'not-selected' || err.kind === 'unsupported')));
    }
  }

  const renderViewPlusNotice = () => {
    const style = { fontSize: '0.8rem', marginTop: '0.4rem', lineHeight: 1.35 };

    if (selectedDriverId === 'viewplus-tiger') {
      return (
        <div style={compact ? { flexBasis: '100%', marginTop: '0.35rem' } : undefined}>
          <div style={{ ...style, color: '#0369a1' }}>
            {t('print.viewPlusTigerNotice', {
              defaultValue: 'Experimental: sends dots in the ViewPlus Tiger format, laid out like the Windows driver (US Letter, up to 33 cells and 31 lines). The left padding setting is not used. Try the boundary test page first.',
            })}
          </div>
        </div>
      );
    }

    if (selectedDriverId !== 'viewplus' && selectedDriverId !== 'viewplus-embraille') return null;

    return (
      <div style={compact ? { flexBasis: '100%', marginTop: '0.35rem' } : undefined}>
        <div style={{ ...style, color: '#0369a1' }}>
          {t('print.viewPlusNotice.body')}
        </div>
        {isWindows() || isMac() ? (
          <div style={{ ...style, color: '#0369a1' }}>
            {t('print.viewPlusNotice.driver')}
          </div>
        ) : null}

      </div>
    );
  };

  if (compact) {
    return (
      <div className="print-panel-compact">
        {!useWebUSB && !bridgeConnected && (
          <span className="bridge-badge" role="status">{t('print.compact.bridgeOffline')}</span>
        )}
        {!useWebUSB && (
          <>
            <label htmlFor="printer-name-compact">{t('print.compact.printer')}</label>
            <select
              id="printer-name-compact"
              className="printer-input"
              value={printerName}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => handlePrinterSelect(e.target.value)}
              disabled={!bridgeConnected || isLoadingPrinters}
            >
              {isLoadingPrinters ? (
                <option>{t('print.compact.loading')}</option>
              ) : availablePrinters.length === 0 ? (
                <option value="">{t('print.compact.noPrintersFound')}</option>
              ) : (
                availablePrinters.map(p => <option key={p.id} value={p.id}>{p.name}</option>)
              )}
            </select>
          </>
        )}
        <select
          className="printer-input"
          aria-label={t('print.compact.driverAriaLabel')}
          value={selectedDriverId}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => { driverChosenRef.current = true; handleDriverSelect(e.target.value); }}
          style={{ width: '130px', marginLeft: '0.4rem' }}
        >
          {EMBOSSER_LIST.map(e => <option key={e.id} value={e.id}>{embosserDisplayName(e.id, e.name)}</option>)}
        </select>
        <select
          className="printer-input"
          aria-label={t('print.compact.rangeAriaLabel')}
          value={printRange}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => setPrintRange(e.target.value as 'all' | 'custom')}
          style={{ width: '80px', marginLeft: '0.4rem' }}
        >
          <option value="all">{t('print.compact.allPages')}</option>
          <option value="custom">{t('print.compact.custom')}</option>
        </select>
        {printRange === 'custom' && (
          <input
            type="text"
            className="printer-input"
            placeholder={t('print.compact.customPlaceholder')}
            value={customRange}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setCustomRange(e.target.value)}
            style={{ width: '80px', marginLeft: '0.4rem' }}
            aria-label={t('print.compact.customRangeAriaLabel')}
          />
        )}
        <button
          className="toolbar-btn toolbar-btn--primary"
          onClick={handlePrint}
          disabled={(!useWebUSB && !bridgeConnected) || status === 'printing'}
        >
          {status === 'printing' ? t('print.compact.sending') : useWebUSB ? (usbHeld ? t('print.compact.print') : t('print.compact.selectAndPrint')) : t('print.compact.print')}
        </button>
        <button
          className="toolbar-btn"
          onClick={handlePrintBoundaryTest}
          disabled={(!useWebUSB && !bridgeConnected) || status === 'printing'}
          title={t('print.compact.boundaryTest.title')}
          style={{ marginLeft: '0.4rem', border: '1px solid #cbd5e1' }}
        >
          {t('print.compact.boundaryTest.label')}
        </button>
        {reportButton}
        {bridgeConnected && !useWebUSB && (
          <>
            <button
              className="toolbar-btn"
              onClick={() => window.open(BRIDGE_SETTINGS_URL, '_blank')}
              title={t('print.compact.settings.title')}
              style={{ marginLeft: '0.4rem', border: '1px solid #cbd5e1' }}
            >
              {t('print.compact.settings.label')}
            </button>
            <button
              className="toolbar-btn"
              onClick={() => window.open(BRIDGE_DEBUG_URL, '_blank')}
              title={t('print.compact.debug.title')}
              style={{ marginLeft: '0.4rem', border: '1px solid #cbd5e1' }}
            >
              {t('print.compact.debug.label')}
            </button>
          </>
        )}
        {renderLayoutNotes()}
        {renderViewPlusNotice()}
        {status === 'success' && (
          <span className="print-status-ok" aria-live="polite">{t('print.compact.sent')}</span>
        )}
        {(status === 'error' || (errorMsg && status === 'idle')) && (
          <span className="print-status-err" role="alert">{errorMsg}</span>
        )}
        {renderReportNotice()}
      </div>
    );
  }

  return (
    <div className="print-panel">
      <h3>{useWebUSB ? t('print.full.webUsbHeading') : t('print.full.heading')}</h3>

      {!useWebUSB && !bridgeConnected && (
        <p className="bridge-warning" role="status">
          {t('print.full.bridgeNotConnected')}
        </p>
      )}
      {bridgeConnected && !useWebUSB && (
        <p className="bridge-hint" role="note" style={{ fontSize: '0.85rem', marginBottom: '0.75rem', color: 'var(--text-secondary, #666)' }}>
          {t('print.full.sharedHint')}
        </p>
      )}

      {useWebUSB ? (
        <p className="webusb-info" style={{ marginBottom: '1rem', fontSize: '0.9rem', color: '#666' }}>
          {t('print.full.selectSecurely')}
        </p>
      ) : (
        <>
          <label htmlFor="printer-name">{t('print.full.selectPrinter')}</label>
          <select
            id="printer-name"
            value={printerName}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => handlePrinterSelect(e.target.value)}
            disabled={!bridgeConnected || isLoadingPrinters}
            style={{ padding: '0.4rem', marginBottom: '1rem' }}
          >
            {isLoadingPrinters ? (
              <option>{t('print.compact.loading')}</option>
            ) : availablePrinters.length === 0 ? (
              <option value="">{t('print.full.noPrintersFound')}</option>
            ) : (
              availablePrinters.map(p => <option key={p.id} value={p.id}>{p.name}</option>)
            )}
          </select>
        </>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', marginBottom: '1rem' }}>
        <label htmlFor="embosser-driver">{t('print.full.driverModel')}</label>
        <select
          id="embosser-driver"
          value={selectedDriverId}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => { driverChosenRef.current = true; handleDriverSelect(e.target.value); }}
          style={{ padding: '0.4rem' }}
        >
          {EMBOSSER_LIST.map(e => <option key={e.id} value={e.id}>{embosserDisplayName(e.id, e.name)}</option>)}
        </select>
        {renderLayoutNotes()}
        {renderViewPlusNotice()}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', marginBottom: '1rem' }}>
        <label>{t('print.full.pagesToPrint')}</label>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginTop: '0.2rem' }}>
          <label style={{ display: 'flex', alignItems: 'center', fontWeight: 'normal', fontSize: '0.9rem' }}>
            <input
              type="radio"
              value="all"
              checked={printRange === 'all'}
              onChange={() => setPrintRange('all')}
              style={{ marginRight: '0.3rem' }}
            />
            {t('print.full.allPages')}
          </label>
          <label style={{ display: 'flex', alignItems: 'center', fontWeight: 'normal', fontSize: '0.9rem', marginLeft: '1rem' }}>
            <input
              type="radio"
              value="custom"
              checked={printRange === 'custom'}
              onChange={() => setPrintRange('custom')}
              style={{ marginRight: '0.3rem' }}
            />
            {t('print.full.custom')}
          </label>
          {printRange === 'custom' && (
            <input
              type="text"
              placeholder={t('print.full.customPlaceholder')}
              value={customRange}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setCustomRange(e.target.value)}
              style={{ padding: '0.3rem', width: '150px' }}
              aria-label={t('print.compact.customRangeAriaLabel')}
            />
          )}
        </div>
      </div>

      <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem' }}>
        <button
          onClick={handlePrint}
          disabled={(!useWebUSB && !bridgeConnected) || status === 'printing'}
        >
          {status === 'printing' ? t('print.full.printing') : useWebUSB ? (usbHeld ? t('print.full.print') : t('print.full.selectEmbosserAndPrint')) : t('print.full.print')}
        </button>
        <button
          onClick={handlePrintBoundaryTest}
          disabled={(!useWebUSB && !bridgeConnected) || status === 'printing'}
          style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1' }}
        >
          {t('print.full.printBoundaryTest')}
        </button>
        
        {reportButton}
        {bridgeConnected && !useWebUSB && (
          <>
            <button
              onClick={() => window.open(BRIDGE_SETTINGS_URL, '_blank')}
              title={t('print.full.bridgeSettingsTitle')}
              style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1' }}
            >
              {t('print.full.bridgeSettings')}
            </button>
            <button
              onClick={() => window.open(BRIDGE_DEBUG_URL, '_blank')}
              style={{ background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1' }}
            >
              {t('print.full.debugDashboard')}
            </button>
          </>
        )}
      </div>

      {status === 'success' && (
        <p className="status-ok" aria-live="polite">{t('print.full.sentSuccess')}</p>
      )}
      {status === 'error' && (
        <p className="status-err" role="alert">{t('print.full.errorPrefix', { error: errorMsg })}</p>
      )}
      {errorMsg && status === 'idle' && (
        <p className="status-err" role="alert">{errorMsg}</p>
      )}
      {renderReportNotice()}
    </div>
  );
}

export function generateBoundaryTestBrf(width: number, height: number): string {
  let brf = '';
  for (let r = 0; r < height; r++) {
    let line = '';
    if (r === 0) {
      line += '  ';
      for (let c = 3; c <= width; c++) {
        const tens = Math.floor(c / 10);
        line += tens > 0 ? tens.toString() : ' ';
      }
    } else if (r === 1) {
      line += '  ';
      for (let c = 3; c <= width; c++) {
        line += (c % 10).toString();
      }
    } else {
      const rowNum = r + 1;
      const tens = Math.floor(rowNum / 10);
      line += tens > 0 ? tens.toString() : ' ';
      line += (rowNum % 10).toString();

      for (let c = 3; c <= width; c++) {
        const isBorder = (r === 2 || r === height - 1 || c === 3 || c === width);
        line += isBorder ? '=' : ' ';
      }
    }
    brf += line;
    if (r < height - 1) {
      brf += '\r\n';
    }
  }
  return brf;
}
