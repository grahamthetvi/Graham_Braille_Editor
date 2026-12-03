import { useTranslation } from 'react-i18next';

interface StatusBarProps {
  bridgeConnected: boolean;
  bridgeUpdateAvailable?: boolean;
  useWebUSB?: boolean;
  /** Length of the translated BRF string in bytes. */
  brfLength: number;
  /** Word count of the source text. */
  wordCount: number;
  /** Character count of the source text. */
  charCount: number;
  /** True while a translation job is running. */
  isLoading: boolean;
  /** Translation progress 0–100 (only meaningful when isLoading is true). */
  progress: number;
  /** Optional polite status announcement (e.g. Music Braille auto-load). */
  announcement?: string;
}

/**
 * Displays bridge connection status, document statistics, and translation
 * progress at the bottom of the screen.
 */
export function StatusBar({
  bridgeConnected,
  bridgeUpdateAvailable,
  useWebUSB,
  brfLength,
  wordCount,
  charCount,
  isLoading,
  progress,
  announcement,
}: StatusBarProps) {
  const { t } = useTranslation();

  return (
    // A labelled footer landmark so screen reader users can jump straight to
    // it. Only the announcement / connection status are live; word and
    // character counts change on every keystroke and must not be spoken.
    <footer className="status-bar" aria-label={t('statusBar.ariaLabel')}>
      <span className="status-bar__live" role="status">
        {announcement ? (
          <span className="status-stat" title={announcement}>
            {announcement}
          </span>
        ) : null}
        {bridgeUpdateAvailable ? (
          <a
            href="https://github.com/grahamthetvi/Graham_Braille_Editor/releases/latest"
            target="_blank"
            rel="noopener noreferrer"
            className="bridge-indicator update-available"
            title={t('statusBar.bridgeUpdateRequired.title')}
            style={{ backgroundColor: '#d03f00', color: '#fff', textDecoration: 'none' }}
          >
            {t('statusBar.bridgeUpdateRequired.label')}
          </a>
        ) : (
          <span
            className={`bridge-indicator ${bridgeConnected ? 'connected' : 'disconnected'}`}
            title={useWebUSB ? t('statusBar.webUsbReady.title') : bridgeConnected ? t('statusBar.bridgeConnected.title') : t('statusBar.bridgeOffline.title')}
          >
            <span aria-hidden="true">
              {useWebUSB ? t('statusBar.webUsbReady.label') : bridgeConnected ? t('statusBar.bridgeConnected.label') : t('statusBar.bridgeOffline.label')}
            </span>
            <span className="visually-hidden">
              {useWebUSB ? t('statusBar.webUsbReady.ariaLabel') : bridgeConnected ? t('statusBar.bridgeConnected.ariaLabel') : t('statusBar.bridgeOffline.ariaLabel')}
            </span>
          </span>
        )}
      </span>

      {charCount > 0 && (
        <>
          <span className="status-stat" title={t('statusBar.wordCount.title')}>
            {t('statusBar.wordCount.label', { count: wordCount.toLocaleString() })}
          </span>
          <span className="status-stat" title={t('statusBar.charCount.title')}>
            {t('statusBar.charCount.label', { count: charCount.toLocaleString() })}
          </span>
        </>
      )}

      {brfLength > 0 && (
        <span className="status-stat" title={t('statusBar.brfSize.title')}>
          {t('statusBar.brfSize.label', { bytes: brfLength.toLocaleString() })}
        </span>
      )}

      {isLoading && progress > 0 && progress < 100 && (
        <span className="status-progress" title={t('statusBar.translating.title')}>
          {t('statusBar.translating.label', { progress })}
        </span>
      )}
    </footer>
  );
}
