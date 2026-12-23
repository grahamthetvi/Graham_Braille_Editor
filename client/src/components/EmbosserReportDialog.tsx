import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  buildEmbosserReport,
  embosserReportEmailLinks,
  embosserReportFilename,
  formatEmbosserReport,
  REPORT_EMAIL,
  REPORT_NOTE_MAX_LENGTH,
  type EmbosserReportInput,
} from '../services/embosserReport';
import { getLastUsbAttempt } from '../services/webusb-client';
import { triggerBrowserDownload } from '../utils/brailleFormat';
import './EmbosserReportDialog.css';

export type EmbosserReportContext = Pick<
  EmbosserReportInput,
  'reason' | 'connection' | 'driverId' | 'printerName' | 'error' | 'layout' | 'device'
>;

interface EmbosserReportDialogProps {
  context: EmbosserReportContext;
  onClose: () => void;
  /** Opens the technical USB panel. Left out when printing goes through the Bridge. */
  onOpenAdvanced?: () => void;
}

function currentAppBuild(): string | undefined {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
  return script?.src.split('/').pop();
}

/** Plain-language form that turns an embosser problem into a JSON report the user emails to us. */
export function EmbosserReportDialog({ context, onClose, onOpenAdvanced }: EmbosserReportDialogProps) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [model, setModel] = useState(context.device?.productName ?? context.printerName ?? '');
  const [paper, setPaper] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [openedAt] = useState(() => new Date().toISOString());

  // Start at the heading so a screen reader reads the dialog from the top.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const report = useMemo(
    () => buildEmbosserReport({
      ...context,
      model,
      paper,
      note,
      lastAttempt: getLastUsbAttempt(),
      userAgent: navigator.userAgent,
      language: i18n.language,
      appBuild: currentAppBuild(),
      at: openedAt,
    }),
    [context, model, paper, note, i18n.language, openedAt],
  );
  const json = formatEmbosserReport(report);
  const links = embosserReportEmailLinks(report, t('print.report.pasteHere'));

  async function copyReport(): Promise<void> {
    try {
      await navigator.clipboard.writeText(json);
      setMessage(t('print.report.copied'));
    } catch {
      setMessage(t('print.report.copyFailed'));
    }
  }

  function downloadReport(): void {
    triggerBrowserDownload(new Blob([json], { type: 'application/json' }), embosserReportFilename(report));
    setMessage(t('print.report.downloaded', { email: REPORT_EMAIL }));
  }

  return createPortal(
    <div className="welcome-overlay" onClick={onClose}>
      <div
        className="welcome-modal embosser-report"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-intro`}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="welcome-header">
          <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1}>{t('print.report.title')}</h2>
          <button type="button" className="toolbar-btn" onClick={onClose}>{t('print.report.close')}</button>
        </header>

        <div className="welcome-body">
          <div id={`${id}-intro`}>
            {context.reason === 'untested-embosser' && (
              <p>{t('print.report.untested', { name: context.device?.productName ?? t('print.report.thisEmbosser') })}</p>
            )}
            {context.error && <p>{t('print.report.lastError', { error: context.error })}</p>}
            <p>{t('print.report.intro')}</p>
          </div>

          <div className="embosser-report__fields">
            <label htmlFor={`${id}-model`}>{t('print.report.modelLabel')}</label>
            <input id={`${id}-model`} type="text" maxLength={100} value={model} onChange={(e) => setModel(e.target.value)} />
            <label htmlFor={`${id}-paper`}>{t('print.report.paperLabel')}</label>
            <input id={`${id}-paper`} type="text" maxLength={100} value={paper} onChange={(e) => setPaper(e.target.value)} />
            <label htmlFor={`${id}-note`}>{t('print.report.noteLabel')}</label>
            <p id={`${id}-note-hint`} className="embosser-report__hint">{t('print.report.noteHint')}</p>
            <textarea
              id={`${id}-note`}
              aria-describedby={`${id}-note-hint`}
              rows={4}
              maxLength={REPORT_NOTE_MAX_LENGTH}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>

          <section aria-labelledby={`${id}-send`}>
            <h3 id={`${id}-send`}>{t('print.report.sendHeading')}</h3>
            <p>{t('print.report.sendHint', { email: REPORT_EMAIL })}</p>
            <div className="embosser-report__actions">
              {/* The report is also copied, in case the email app drops or shortens the message. */}
              <a className="toolbar-btn toolbar-btn--primary" href={links.gmail} target="_blank" rel="noopener noreferrer" onClick={() => void copyReport()}>
                {t('print.report.gmail')}
              </a>
              <a className="toolbar-btn" href={links.mailto} onClick={() => void copyReport()}>{t('print.report.otherEmail')}</a>
              <button type="button" className="toolbar-btn" onClick={() => void copyReport()}>{t('print.report.copy')}</button>
              <button type="button" className="toolbar-btn" onClick={downloadReport}>{t('print.report.download')}</button>
            </div>
            <p role="status" className="embosser-report__status">{message}</p>
          </section>

          <section>
            <p className="embosser-report__hint">{t('print.report.privacy')}</p>
            <details>
              <summary>{t('print.report.details')}</summary>
              <pre tabIndex={0} dir="ltr" aria-label={t('print.report.details')}>{json}</pre>
            </details>
            {onOpenAdvanced && (
              <button type="button" className="toolbar-btn embosser-report__advanced" onClick={onOpenAdvanced}>
                {t('print.report.advanced')}
              </button>
            )}
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}
