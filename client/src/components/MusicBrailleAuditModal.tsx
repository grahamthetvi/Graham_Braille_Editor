import { useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  auditMusicBraille,
  diffBrfLines,
  extractCorrectedBrfFromAiResponse,
  type AuditIssue,
  type DiffLine,
  type MusicBrailleAuditResult,
} from '../utils/musicBrailleAudit';

export type AuditProgressStep =
  | 'idle'
  | 'math'
  | 'octave'
  | 'corruption'
  | 'hands'
  | 'done'
  | 'error';

interface MusicBrailleAuditModalProps {
  brfText: string;
  onClose: () => void;
  /** Write corrected BRF into the active editor buffer. */
  onApplyFixes: (correctedBrf: string) => void;
  /** Reveal a finding at a source character index in the editor. */
  onJumpToChar?: (charIndex: number) => void;
}

/** Finding text in the UI language; the English description stays in the AI payload. */
function issueDescription(issue: AuditIssue, t: TFunction): string {
  if (!issue.messageKey) return issue.description;
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(issue.messageParams ?? {})) {
    if (name.endsWith('Key') && typeof value === 'string') params[name.slice(0, -3)] = t(value);
    else params[name] = value;
  }
  return t(issue.messageKey, { ...params, defaultValue: issue.description });
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through
  }
  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textArea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Review drawer/modal for "Audit Music BRF".
 * Runs a local structural linter with staged progress, builds a copyable AI
 * payload (including local findings), shows a measure-by-measure issue table,
 * and offers Apply Fixes for local or pasted AI corrections.
 */
export function MusicBrailleAuditModal({
  brfText,
  onClose,
  onApplyFixes,
  onJumpToChar,
}: MusicBrailleAuditModalProps) {
  const { t } = useTranslation();
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const [step, setStep] = useState<AuditProgressStep>('idle');
  const [result, setResult] = useState<MusicBrailleAuditResult | null>(null);
  const [proposedBrf, setProposedBrf] = useState<string | null>(null);
  const [aiPaste, setAiPaste] = useState('');
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [applyStatus, setApplyStatus] = useState<'idle' | 'applied'>('idle');
  /** Translation key for an error, or null; raw messages (unexpected exceptions) go in errorDetail. */
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const errorMessage = errorDetail ?? (errorKey ? t(errorKey) : null);

  useEffect(() => {
    closeBtnRef.current?.focus();
  }, []);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  // Staged local audit so the UI shows real-time progress.
  useEffect(() => {
    let cancelled = false;
    const steps: Array<Exclude<AuditProgressStep, 'idle' | 'done' | 'error'>> = [
      'math',
      'octave',
      'corruption',
      'hands',
    ];

    async function run() {
      try {
        if (!brfText.trim()) {
          setErrorKey('musicAudit.errors.noBrf');
          setStep('error');
          return;
        }
        for (const s of steps) {
          if (cancelled) return;
          setStep(s);
          await new Promise((r) => setTimeout(r, 180));
        }
        if (cancelled) return;
        const audit = auditMusicBraille(brfText);
        setResult(audit);
        setProposedBrf(audit.correctedBrf);
        setStep('done');
      } catch (err) {
        if (cancelled) return;
        if (err instanceof Error && err.message) setErrorDetail(err.message);
        else setErrorKey('musicAudit.errors.failed');
        setStep('error');
      }
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, [brfText]);

  const diffLines: DiffLine[] = useMemo(() => {
    if (!result || !proposedBrf) return [];
    if (proposedBrf === result.asciiBrf) return [];
    return diffBrfLines(result.asciiBrf, proposedBrf);
  }, [result, proposedBrf]);

  const tableIssues = useMemo(() => {
    if (!result) return [];
    return result.issues.filter((i) => i.severity !== 'info' || i.issueType === 'accidental_scope');
  }, [result]);

  async function handleCopyPayload() {
    if (!result) return;
    const ok = await copyText(result.aiPayload);
    setCopyStatus(ok ? 'copied' : 'failed');
    setTimeout(() => setCopyStatus('idle'), 2000);
  }

  function handleParseAiPaste() {
    const extracted = extractCorrectedBrfFromAiResponse(aiPaste);
    if (extracted) {
      setProposedBrf(extracted);
      setApplyStatus('idle');
    } else {
      setErrorDetail(null);
      setErrorKey('musicAudit.errors.noBrfInPaste');
    }
  }

  function handleApply() {
    if (!proposedBrf?.trim()) return;
    onApplyFixes(proposedBrf);
    setApplyStatus('applied');
  }

  function handleJumpToIssue(issue: AuditIssue) {
    if (issue.charIndex == null || !onJumpToChar) return;
    onJumpToChar(issue.charIndex);
  }

  const progressPct =
    step === 'done' || step === 'error'
      ? 100
      : step === 'idle'
        ? 0
        : ({ math: 25, octave: 50, corruption: 75, hands: 90 } as const)[step];

  return (
    <div
      className="welcome-overlay music-braille-audit-overlay"
      onClick={onClose}
    >
      <div
        className="welcome-modal music-braille-audit-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="music-braille-audit-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="welcome-header">
          <h2 id="music-braille-audit-title">{t('musicAudit.title')}</h2>
          <button
            ref={closeBtnRef}
            className="welcome-close"
            onClick={onClose}
            aria-label={t('musicAudit.closeAriaLabel')}
            type="button"
          >
            ✕
          </button>
        </header>

        <div className="welcome-body music-braille-audit-body">
          <section className="music-braille-audit-progress" aria-live="polite">
            <div className="music-braille-audit-progress-label">
              {step === 'done'
                ? t('musicAudit.progress.done')
                : step === 'error'
                  ? errorMessage ?? t('musicAudit.errors.generic')
                  : step === 'idle'
                    ? t('musicAudit.progress.starting')
                    : t(`musicAudit.progress.${step}`)}
            </div>
            <div
              className="music-braille-audit-progress-bar"
              role="progressbar"
              aria-label={t('musicAudit.progress.label')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPct}
            >
              <div
                className="music-braille-audit-progress-fill"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </section>

          {result && step === 'done' && (
            <>
              <section className="music-braille-audit-summary">
                <p>
                  <Trans
                    i18nKey="musicAudit.summary"
                    values={{
                      critical: result.criticalCount,
                      warning: result.warningCount,
                      measures: result.score.totalMeasures,
                      meter: `${result.score.timeSignature.beatsPerMeasure}/${result.score.timeSignature.beatUnit}`,
                    }}
                    components={{ strong: <strong /> }}
                  />
                </p>
                <div className="music-braille-audit-actions">
                  <button
                    type="button"
                    className="toolbar-btn toolbar-btn--primary"
                    onClick={() => void handleCopyPayload()}
                  >
                    {copyStatus === 'copied'
                      ? t('musicAudit.copied')
                      : copyStatus === 'failed'
                        ? t('musicAudit.copyFailed')
                        : t('musicAudit.copyPayload')}
                  </button>
                  <button
                    type="button"
                    className="toolbar-btn"
                    onClick={handleApply}
                    disabled={!proposedBrf?.trim() || proposedBrf === result.asciiBrf}
                  >
                    {applyStatus === 'applied' ? t('musicAudit.applied') : t('musicAudit.apply')}
                  </button>
                </div>
              </section>

              <section aria-labelledby="audit-issues-heading">
                <h3 id="audit-issues-heading">{t('musicAudit.findingsHeading')}</h3>
                {tableIssues.length === 0 ? (
                  <p className="music-braille-audit-empty">
                    {t('musicAudit.noIssues')}
                  </p>
                ) : (
                  <>
                    <p className="music-braille-audit-hint">
                      {t('musicAudit.jumpHint')}
                    </p>
                    <div className="music-braille-audit-table-wrap">
                      <table className="music-braille-audit-table">
                        <thead>
                          <tr>
                            <th scope="col">{t('musicAudit.columns.measure')}</th>
                            <th scope="col">{t('musicAudit.columns.type')}</th>
                            <th scope="col">{t('musicAudit.columns.severity')}</th>
                            <th scope="col">{t('musicAudit.columns.description')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {tableIssues.map((issue) => {
                            const canJump =
                              issue.charIndex != null && typeof onJumpToChar === 'function';
                            return (
                              <tr
                                key={issue.id}
                                className={`music-braille-audit-row music-braille-audit-row--${issue.severity}${
                                  canJump ? ' music-braille-audit-row--jumpable' : ''
                                }`}
                                tabIndex={canJump ? 0 : undefined}
                                role={canJump ? 'button' : undefined}
                                aria-label={
                                  canJump
                                    ? t('musicAudit.jumpAriaLabel', {
                                        type: t(`musicAudit.issueTypes.${issue.issueType}`),
                                        measure: issue.measure ?? t('musicAudit.unknownMeasure'),
                                        description: issueDescription(issue, t),
                                      })
                                    : undefined
                                }
                                onClick={() => handleJumpToIssue(issue)}
                                onKeyDown={(e) => {
                                  if (!canJump) return;
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    handleJumpToIssue(issue);
                                  }
                                }}
                              >
                                <td>{issue.measure ?? '—'}</td>
                                <td>{t(`musicAudit.issueTypes.${issue.issueType}`)}</td>
                                <td>{t(`musicAudit.severity.${issue.severity}`)}</td>
                                <td>{issueDescription(issue, t)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </section>

              <section aria-labelledby="audit-diff-heading">
                <h3 id="audit-diff-heading">{t('musicAudit.diffHeading')}</h3>
                {diffLines.length === 0 ? (
                  <p className="music-braille-audit-empty">
                    {t('musicAudit.noDiff')}
                  </p>
                ) : (
                  <pre
                    className="music-braille-audit-diff"
                    tabIndex={0}
                    aria-label={t('musicAudit.diffAriaLabel')}
                  >
                    {diffLines.map((line, idx) => (
                      <div
                        key={`${line.type}-${idx}`}
                        className={`music-braille-audit-diff-line music-braille-audit-diff-line--${line.type}`}
                      >
                        <span className="music-braille-audit-diff-gutter" aria-hidden="true">
                          {line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '}
                        </span>
                        <span className="music-braille-audit-diff-text">
                          {line.text || ' '}
                        </span>
                      </div>
                    ))}
                  </pre>
                )}
              </section>

              <section aria-labelledby="audit-paste-heading">
                <h3 id="audit-paste-heading">{t('musicAudit.pasteHeading')}</h3>
                <p className="music-braille-audit-hint">
                  <Trans i18nKey="musicAudit.pasteHint" components={{ code: <code /> }} />
                </p>
                <textarea
                  className="music-braille-audit-paste"
                  value={aiPaste}
                  onChange={(e) => {
                    setAiPaste(e.target.value);
                    setErrorKey(null);
                    setErrorDetail(null);
                  }}
                  rows={6}
                  spellCheck={false}
                  aria-label={t('musicAudit.pasteAriaLabel')}
                  placeholder={t('musicAudit.pastePlaceholder')}
                />
                <div className="music-braille-audit-actions">
                  <button
                    type="button"
                    className="toolbar-btn"
                    onClick={handleParseAiPaste}
                    disabled={!aiPaste.trim()}
                  >
                    {t('musicAudit.loadFromPaste')}
                  </button>
                </div>
                {errorMessage && step === 'done' ? (
                  <p className="status-err" role="alert">
                    {errorMessage}
                  </p>
                ) : null}
              </section>
            </>
          )}
        </div>

        <footer className="welcome-footer music-braille-audit-footer">
          <button type="button" className="toolbar-btn" onClick={onClose}>
            {t('musicAudit.close')}
          </button>
        </footer>
      </div>
    </div>
  );
}
