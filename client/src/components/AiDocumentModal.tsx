import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBraille, type MathCode } from '../hooks/useBraille';
import {
  buildAiDocument,
  buildAiInstructions,
  buildAiProblemReport,
  describeAiDocIssue,
  hasAiDocErrors,
  type AiDocResult,
} from '../utils/aiDocument';
import { asciiToUnicodeBraille } from '../utils/braille';

interface AiDocumentModalProps {
  brailleTable: string;
  mathCode: MathCode;
  cellsPerRow: number;
  linesPerPage: number;
  onInsert: (text: string) => void;
  onClose: () => void;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  }
}

export function AiDocumentModal({
  brailleTable,
  mathCode,
  cellsPerRow,
  linesPerPage,
  onInsert,
  onClose,
}: AiDocumentModalProps) {
  const { t } = useTranslation();
  const { translateAsync, workerReady } = useBraille();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const resultRef = useRef<HTMLHeadingElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [reply, setReply] = useState('');
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<AiDocResult | null>(null);
  const [status, setStatus] = useState('');
  const [errorText, setErrorText] = useState('');

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  // Move to the outcome after each check, so it is read first and Tab continues from there.
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  function updateReply(text: string) {
    setReply(text);
    setResult(null);
    setStatus('');
    setErrorText('');
  }

  /** The button's own focus must survive the fallback copy, which selects a temporary text box. */
  async function handleCopy(button: HTMLButtonElement, text: string, message: string) {
    setErrorText('');
    const copied = await copyText(text);
    button.focus();
    setStatus(copied ? message : '');
    if (!copied) setErrorText(t('aiDocument.copyFailed'));
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    try {
      updateReply(await file.text());
    } catch (err) {
      console.error(err);
      setErrorText(t('aiDocument.fileError'));
    }
  }

  async function handleCheck() {
    setChecking(true);
    setResult(null);
    setStatus('');
    setErrorText('');
    try {
      setResult(
        await buildAiDocument(reply, {
          cellsPerRow,
          linesPerPage,
          translateLabel: (text) => translateAsync(text, brailleTable, mathCode),
        }),
      );
    } catch (err) {
      console.error(err);
      setErrorText(t('aiDocument.checkFailed'));
    } finally {
      setChecking(false);
    }
  }

  const blocked = result ? hasAiDocErrors(result.issues) : false;
  const number = result?.issues.length ?? 0;
  let outcome = '';
  if (result) {
    if (number === 0) outcome = t('aiDocument.ready');
    else outcome = blocked ? t('aiDocument.hasErrors', { number }) : t('aiDocument.hasWarnings', { number });
  }

  return (
    <div className="welcome-overlay" onClick={onClose}>
      <div
        className="welcome-modal word-doc-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-document-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="welcome-header">
          <h2 id="ai-document-title" tabIndex={-1} ref={titleRef}>
            {t('aiDocument.title')}
          </h2>
          <button className="welcome-close" onClick={onClose} aria-label={t('aiDocument.close')}>
            ✕
          </button>
        </header>
        <div className="welcome-body word-doc-body">
          <p className="word-doc-note">{t('aiDocument.intro')}</p>
          <p className="word-doc-note">{t('aiDocument.privacyNote')}</p>

          <h3 className="ai-doc-heading">{t('aiDocument.step1')}</h3>
          <p className="word-doc-note">{t('aiDocument.step1Text')}</p>
          <div className="word-doc-actions">
            <button
              type="button"
              className="toolbar-btn toolbar-btn--primary"
              onClick={(event) =>
                void handleCopy(
                  event.currentTarget,
                  buildAiInstructions({ cellsPerRow, linesPerPage }),
                  t('aiDocument.instructionsCopied'),
                )
              }
            >
              {t('aiDocument.copyInstructions')}
            </button>
          </div>

          <h3 className="ai-doc-heading">{t('aiDocument.step2')}</h3>
          <label className="word-doc-label" htmlFor="ai-document-reply">
            {t('aiDocument.pasteLabel')}
          </label>
          <textarea
            id="ai-document-reply"
            className="word-doc-code ai-doc-reply"
            dir="auto"
            value={reply}
            onChange={(event) => updateReply(event.target.value)}
            spellCheck={false}
            readOnly={checking}
          />
          <div className="word-doc-actions">
            <button
              type="button"
              className="toolbar-btn toolbar-btn--primary"
              onClick={() => void handleCheck()}
              disabled={checking || !workerReady}
              aria-busy={checking}
            >
              {checking ? t('aiDocument.checking') : t('aiDocument.check')}
            </button>
            <button type="button" className="toolbar-btn" onClick={() => fileRef.current?.click()} disabled={checking}>
              {t('aiDocument.openFile')}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.md,.json,text/plain"
              hidden
              onChange={(event) => {
                void handleFile(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </div>

          <p className="word-doc-status" role="status">
            {status || (workerReady ? '' : t('aiDocument.loading'))}
          </p>
          {errorText && (
            <p className="word-doc-error-lead" role="alert">
              {errorText}
            </p>
          )}

          {result && (
            <section className="ai-doc-result" aria-labelledby="ai-document-outcome">
              <h3 id="ai-document-outcome" className="ai-doc-heading" tabIndex={-1} ref={resultRef}>
                {outcome}
              </h3>

              {number > 0 && (
                <>
                  <ul className="ai-doc-issues" aria-label={t('aiDocument.problemsHeading')}>
                    {result.issues.map((issue, index) => (
                      <li key={index} dir="auto">
                        <strong>
                          {issue.severity === 'error' ? t('aiDocument.mustFix') : t('aiDocument.worthChecking')}:
                        </strong>{' '}
                        {describeAiDocIssue(issue, (key, params) => t(key, params ?? {}))}
                      </li>
                    ))}
                  </ul>
                  <div className="word-doc-actions">
                    <button
                      type="button"
                      className="toolbar-btn"
                      onClick={(event) =>
                        void handleCopy(
                          event.currentTarget,
                          buildAiProblemReport(result.issues),
                          t('aiDocument.problemsCopied'),
                        )
                      }
                    >
                      {t('aiDocument.copyProblems')}
                    </button>
                  </div>
                </>
              )}

              {result.drawings.length > 0 && (
                <>
                  <h3 className="ai-doc-heading">{t('aiDocument.drawingsHeading')}</h3>
                  {result.drawings.map((drawing) => (
                    <figure key={drawing.drawing} className="ai-doc-drawing">
                      <figcaption>
                        {t('aiDocument.drawingLabel', {
                          drawing: drawing.drawing,
                          cells: drawing.widthCells,
                          lines: drawing.heightCells,
                        })}
                      </figcaption>
                      {/* Scrollable, so it needs to be reachable from the keyboard. */}
                      <pre
                        dir="ltr"
                        tabIndex={0}
                        role="img"
                        aria-label={t('aiDocument.places.drawing', { drawing: drawing.drawing })}
                      >
                        {asciiToUnicodeBraille(drawing.brf).replace(/ /g, '\u2800')}
                      </pre>
                    </figure>
                  ))}
                </>
              )}

              {!blocked && (
                <>
                  <p className="word-doc-note">{t('aiDocument.reviewNote')}</p>
                  <div className="word-doc-actions">
                    <button
                      type="button"
                      className="toolbar-btn toolbar-btn--primary"
                      onClick={() => onInsert(result.text)}
                    >
                      {t('aiDocument.insert')}
                    </button>
                  </div>
                </>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
