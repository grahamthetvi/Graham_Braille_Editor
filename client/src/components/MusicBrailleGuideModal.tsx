import { useEffect, useRef, type ReactElement } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

interface MusicBrailleGuideModalProps {
  onClose: () => void;
  /** Insert plain-text instructions into the editor for braille translation / embossing. */
  onInsertIntoEditor: (text: string) => void;
}

const SUPPORT_EMAIL = 'grahamthetvi@icloud.com';

const LINKS = {
  museScore: 'https://musescore.org/',
  smbDesktop: 'https://saomaicenter.org/en/smsoft/smb',
  smbOnline: 'https://saomaicenter.org/en/smsoft/smb-online',
  banaCode: 'https://www.brailleauthority.org/music-braille-code',
} as const;

/**
 * Translation keys for each part of the guide. The dialog and the plain-text
 * version inserted into the editor are both built from these, so they always
 * say the same thing in the same language.
 *
 * Strings may contain <strong>, <code>, <kbd> and <a> tags. In the dialog
 * they become formatting and links; in the inserted text the tags are removed
 * and each <a>…</a> is replaced by its web address. (Not <link>: the
 * translation library treats that as an empty HTML element and drops its text.)
 */
const GUIDE = {
  workflow: ['musicGuide.workflow.museScore', 'musicGuide.workflow.smb', 'musicGuide.workflow.graham'],
  museScore: [
    'musicGuide.museScore.install',
    'musicGuide.museScore.create',
    'musicGuide.museScore.check',
    'musicGuide.museScore.export',
  ],
  smbDesktop: [
    'musicGuide.smb.desktop.newDocument',
    'musicGuide.smb.desktop.insert',
    'musicGuide.smb.desktop.translate',
    'musicGuide.smb.desktop.review',
  ],
  smbOnline: ['musicGuide.smb.online.select', 'musicGuide.smb.online.parts', 'musicGuide.smb.online.download'],
  emboss: ['musicGuide.emboss.import', 'musicGuide.emboss.preview'],
  tips: ['musicGuide.tips.review', 'musicGuide.tips.clean', 'musicGuide.tips.bana'],
} as const;

/** The web address each step's <a> tag points to. */
const STEP_LINKS: Partial<Record<string, string>> = {
  'musicGuide.museScore.install': LINKS.museScore,
  'musicGuide.tips.bana': LINKS.banaCode,
};

function toPlainText(text: string, link?: string): string {
  return text
    .replace(/<a>.*?<\/a>/g, link ?? '')
    .replace(/<\/?(strong|code|kbd)>/g, '');
}

/** Plain-text guide in the current UI language, for translating and embossing as braille. */
function buildMusicBrailleGuideText(t: TFunction): string {
  const line = (key: string) => toPlainText(t(key), STEP_LINKS[key]);
  const numbered = (keys: readonly string[]) => keys.map((key, i) => `${i + 1}. ${line(key)}`);
  return [
    t('musicGuide.title'),
    'Graham Braille Editor',
    '',
    line('musicGuide.insertIntro'),
    '',
    line('musicGuide.workflowLead'),
    '',
    ...numbered(GUIDE.workflow),
    '',
    t('musicGuide.stepByStep'),
    '',
    t('musicGuide.museScore.heading'),
    ...numbered(GUIDE.museScore),
    '',
    t('musicGuide.smb.heading'),
    `${line('musicGuide.smb.desktop.label')} ${LINKS.smbDesktop}`,
    ...numbered(GUIDE.smbDesktop),
    '',
    `${line('musicGuide.smb.online.label')} ${LINKS.smbOnline}`,
    ...numbered(GUIDE.smbOnline),
    '',
    t('musicGuide.emboss.heading'),
    ...numbered(GUIDE.emboss),
    '',
    t('musicGuide.tips.heading'),
    ...GUIDE.tips.map((key) => `- ${line(key)}`),
    '',
    `${t('musicGuide.support')} ${SUPPORT_EMAIL}`,
    '',
  ].join('\n');
}

const listStyle = { paddingLeft: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' } as const;

/**
 * Recommends MuseScore + Sao Mai Braille for Music Braille production.
 * Users can insert the guide into the editor to translate/emboss as braille.
 */
export function MusicBrailleGuideModal({ onClose, onInsertIntoEditor }: MusicBrailleGuideModalProps) {
  const { t } = useTranslation();
  const primaryBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    primaryBtnRef.current?.focus();
  }, []);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  function handleInsert() {
    onInsertIntoEditor(buildMusicBrailleGuideText(t).trimEnd() + '\n');
  }

  function handlePrint() {
    window.print();
  }

  /** One guide string with its formatting tags; <a> opens `href` in a new tab. */
  function rich(key: string, href?: string): ReactElement {
    const components: Record<string, ReactElement> = {
      strong: <strong />,
      code: <code />,
      kbd: <kbd />,
    };
    if (href) {
      components.a = <a href={href} target="_blank" rel="noopener noreferrer" />;
    }
    return <Trans i18nKey={key} components={components} />;
  }

  const items = (keys: readonly string[]) =>
    keys.map((key) => <li key={key}>{rich(key, STEP_LINKS[key])}</li>);

  return (
    <div className="welcome-overlay music-braille-guide-overlay" onClick={onClose}>
      <div
        className="welcome-modal music-braille-guide-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="music-braille-guide-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="welcome-header">
          <h2 id="music-braille-guide-title">{t('musicGuide.title')}</h2>
          <button className="welcome-close" onClick={onClose} aria-label={t('musicGuide.closeAriaLabel')}>
            ✕
          </button>
        </header>

        <div className="welcome-body">
          <section className="welcome-section">
            <div>
              <h3>{t('musicGuide.introHeading')}</h3>
              <p>{rich('musicGuide.introText')}</p>
              <ol style={{ ...listStyle, margin: '0.75rem 0' }}>{items(GUIDE.workflow)}</ol>
              <p className="welcome-tip">{rich('musicGuide.screenReaderTip')}</p>
            </div>
          </section>

          <section className="welcome-section">
            <div>
              <h3>{t('musicGuide.museScore.heading')}</h3>
              <ol style={{ ...listStyle, margin: '0.5rem 0' }}>{items(GUIDE.museScore)}</ol>
            </div>
          </section>

          <section className="welcome-section">
            <div>
              <h3>{t('musicGuide.smb.heading')}</h3>
              <p style={{ marginBottom: '0.5rem' }}>
                <strong>{t('musicGuide.smb.desktop.label')}</strong>{' '}
                <a href={LINKS.smbDesktop} target="_blank" rel="noopener noreferrer">
                  {t('musicGuide.smb.desktop.link')}
                </a>
              </p>
              <ol style={{ ...listStyle, margin: '0.35rem 0 1rem' }}>{items(GUIDE.smbDesktop)}</ol>
              <p style={{ marginBottom: '0.5rem' }}>
                <strong>{t('musicGuide.smb.online.label')}</strong>{' '}
                <a href={LINKS.smbOnline} target="_blank" rel="noopener noreferrer">
                  {t('musicGuide.smb.online.link')}
                </a>
              </p>
              <ol style={{ ...listStyle, margin: '0.35rem 0' }}>{items(GUIDE.smbOnline)}</ol>
            </div>
          </section>

          <section className="welcome-section">
            <div>
              <h3>{t('musicGuide.emboss.heading')}</h3>
              <ol style={{ ...listStyle, margin: '0.5rem 0' }}>{items(GUIDE.emboss)}</ol>
            </div>
          </section>

          <section className="welcome-section">
            <div>
              <h3>{t('musicGuide.tips.heading')}</h3>
              <ul style={{ ...listStyle, margin: '0.5rem 0' }}>{items(GUIDE.tips)}</ul>
            </div>
          </section>
        </div>

        <footer className="welcome-footer music-braille-guide-footer">
          <p className="welcome-footer-meta">
            {t('musicGuide.support')} <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          </p>
          <div className="music-braille-guide-actions">
            <button
              className="welcome-btn-secondary"
              type="button"
              onClick={handleInsert}
              title={t('musicGuide.addToPageTitle')}
            >
              {t('musicGuide.addToPage')}
            </button>
            <button
              className="welcome-btn-secondary music-braille-print-btn"
              type="button"
              onClick={handlePrint}
              title={t('musicGuide.printTitle')}
            >
              {t('musicGuide.print')}
            </button>
            <button ref={primaryBtnRef} className="welcome-btn-primary" type="button" onClick={onClose}>
              {t('musicGuide.close')}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
