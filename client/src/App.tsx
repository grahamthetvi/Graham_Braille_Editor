import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WordMapData } from './workers/braille.worker';
import { changeUiLocale } from './i18n';
import {
  UI_LOCALES,
  type UiLocaleId,
  readStoredUiLocale,
  readStoredAutoPairTable,
  defaultTableForLocale,
  persistUiLocaleChoice,
  AUTO_PAIR_TABLE_STORAGE_KEY,
  applyDocumentLocale,
} from './i18n/locales';
import { Editor, type EditorHandle } from './components/Editor';
import { GraphicGeneratorModal } from './components/GraphicGeneratorModal';
import type { GraphicsSection } from './utils/shapeCatalog';
import { PrintPanel } from './components/PrintPanel';
import { ExportPanel } from './components/ExportPanel';
import { AudioExportDialog } from './components/AudioExportDialog';
import { StatusBar } from './components/StatusBar';
import { WelcomeModal } from './components/WelcomeModal';
import { StlExportDialog } from './components/StlExportDialog';
import { PrivacyPolicyModal } from './components/PrivacyPolicyModal';
import { RestoreModal } from './components/RestoreModal';
import { PerkinsViewer } from './components/PerkinsViewer';
import type { BrailleCellVariant } from './components/BrailleCell';
import { AlphabetGeneratorModal } from './components/AlphabetGeneratorModal';
import { WordDocGeneratorModal } from './components/WordDocGeneratorModal';
import { AiDocumentModal } from './components/AiDocumentModal';
import { TableEditorModal } from './components/TableEditorModal';
import { useModalFocusManagement } from './hooks/useModalFocusManagement';
import { MusicBrailleGuideModal } from './components/MusicBrailleGuideModal';
import { MusicBrailleAuditModal } from './components/MusicBrailleAuditModal';
import { MusicPlayerControls } from './components/MusicPlayer/MusicPlayerControls';
import { MusicDebugPanel } from './components/MusicPlayer/MusicDebugPanel';
import { WebUsbDebugPanel } from './components/WebUsbDebugPanel';
import {
  BraillePreviewPages,
  type BraillePreviewPagesHandle,
} from './components/BraillePreview/BraillePreviewPages';
import {
  MusicBraillePreview,
  type MusicBraillePreviewHandle,
} from './components/BraillePreview/MusicBraillePreview';
import { GradingPrintLayoutDialog } from './components/GradingPrintLayoutDialog';
import { BackTranslatedEditModal } from './components/BackTranslatedEditModal';
import { startBridgeStatusPolling } from './services/bridge-client';
import {
  synthesizeMp3InBrowser,
  TTS_ENGINE_STORAGE_KEY,
  DEFAULT_TTS_ENGINE,
  isTtsEngineId,
  wrapTtsFailure,
  type TtsEngineId,
} from './services/tts';
import { useBraille, type MathCode } from './hooks/useBraille';
import { useMusicPlayback } from './hooks/useMusicPlayback';
import { useAutosave } from './hooks/useAutosave';
import { useActiveInstances } from './hooks/useActiveInstances';
import { useScrollSync } from './hooks/useScrollSync';
import { generateSessionId, markExported, discardSession, discardAllSessions, getSessionContents, getRecoverableSessions, type SessionMetadata } from './services/sessionStore';
import { asciiToUnicodeBraille, isPredominantlyUnicodeBraille, unicodeBrailleToAscii } from './utils/braille';
import {
  formatBrfPages,
  formatBrfForOutput,
  buildBrfDownloadPayload,
  triggerBrowserDownload,
  buildGmailComposeUrl,
  defaultPrintLayoutTextFilename,
  defaultGradingPrintLayoutFilename,
  defaultMp3DownloadFilename,
  buildPrintLayoutRtf,
  buildGradingPrintLayoutRtf,
} from './utils/brailleFormat';
import {
  classifyBrfContent,
  normalizeBrfBuffer,
  type ContentKind,
} from './utils/brfIntake';
import { TABLE_GROUPS, DEFAULT_TABLE, migrateTableFilename, isKnownTable, getGrade2TableFor } from './utils/tableRegistry';
import { useCompactViewport } from './hooks/useCompactViewport';
import { canUseWebUSB, fittedBrailleDisplaySize, fittedEditorFontSize } from './utils/os';
import {
  createHyphenator,
  hyphenDictionaryForTable,
  type HyphenateAsciiWord,
} from './utils/hyphenation';
import { applyParagraphIndentToRange } from './utils/paragraphIndent';
import {
  DOCX_MAX_BYTES,
  DocxImportError,
  importDocxToEditorText,
  isDocxFile,
  isLegacyDocFile,
} from './utils/docxImport';
import {
  BBZ_MAX_BYTES,
  BbzImportError,
  importBbzToEditorText,
  isBbzFile,
} from './utils/bbzImport';
import { startUsbHolder } from './services/webusb-client';
import { isFittedLayout, layoutForDriver, type DriverLayout } from './services/embossers/printJob';
import { VIEW_PLUS_LEFT_PAD_PRESETS } from './services/embossers/ViewPlusEmbosser';
import { defaultBanaBrailleDimensionsMm } from './utils/banaBrailleDimensions';
import type { BuildBrailleStlOptions } from './utils/brailleStl';
import './App.css';

/**
 * Root application component.
 *
 * Architecture:
 *   • Monaco Editor captures text (debounced 500 ms).
 *   • Text + selected table → braille Web Worker (liblouis WASM, off-main-thread).
 *   • Worker translates in chunks for large documents, streaming PROGRESS events.
 *   • Translated BRF is paginated by page layout settings and displayed as
 *     discrete page blocks (Word-like scrolling view).
 *   • Import file loads plain text, .docx (translate), .bbz (BrailleBlaster archive → text), or .brf (back-translate + BRF preview).
 *     Word files are converted to editor text in the browser; they never leave the device.
 *     Word tables become print-source `:::table` blocks; the preview worker
 *     translates cells with the current liblouis table and Braille Formats layout.
 *     .brf import back-translates as literary unless Music Player Mode is already on.
 *     Import/paste does not auto-enable Music mode.
 *   • Pasted/typed Unicode braille in the left editor auto back-translates to plain text
 *     (skipped in Music Braille mode). After BRF/Unicode back-translate, the left pane is
 *     locked until the user chooses to edit print (regenerate braille) or edit braille
 *     directly with 6-key input (imported braille remains source of truth).
 *   • Export expands a bar (like Print) for BRF, Email BRF (Gmail compose helper), print layout, and MP3 audio.
 *   • MP3 synthesizes speech in the browser (Kitten default; eSpeak NG / Piper optional).
 *   • Export STL builds a paginated Unicode layout into binary STL (BANA midpoint spacing, mm) in a Web Worker.
 *   • PrintPanel sends BRF to the optional local Go bridge for embosser printing.
 *   • Narrow viewports (see isCompactViewport) compact the header, stack the
 *     editor and preview, and scale the braille row so more of each line is visible.
 *   • Theme toggle cycles dark → light → high-contrast, persisted to localStorage.
 *   • Page layout settings (cells, lines, paper format, ViewPlus padding) persist to localStorage.
 */

type Theme = 'dark' | 'light' | 'high-contrast';

/**
 * Literary-mode source after BRF/Unicode back-translate:
 *   none            — normal print → braille
 *   importedLocked  — RHS holds imported braille; LHS print is read-only until dialog
 *   printEditing    — user unlocked print; edits forward-translate (may overwrite RHS)
 *   brailleEditing  — LHS is Unicode braille source with 6-key; RHS mirrors LHS
 */
type ToolbarTabId = 'file' | 'view' | 'languages-codes' | 'graphics' | 'tools' | 'help';

/** Ribbon tabs in display order (labels are i18n keys). */
const TOOLBAR_TABS: ReadonlyArray<{ id: ToolbarTabId; labelKey: string }> = [
  { id: 'file', labelKey: 'app.tabs.file' },
  { id: 'view', labelKey: 'app.tabs.view' },
  { id: 'languages-codes', labelKey: 'app.tabs.languagesCodes' },
  { id: 'graphics', labelKey: 'app.tabs.graphics' },
  { id: 'tools', labelKey: 'app.tabs.tools' },
  { id: 'help', labelKey: 'app.tabs.help' },
];

type LiterarySourceMode = 'none' | 'importedLocked' | 'printEditing' | 'brailleEditing';

async function waitForFlag(get: () => boolean, timeoutMs: number): Promise<boolean> {
  if (get()) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (get()) return true;
  }
  return false;
}

const monacoThemeMap: Record<Theme, string> = {
  dark: 'vs-dark',
  light: 'vs',
  'high-contrast': 'hc-black',
};

/** Maps the current theme to the i18n key for the label of the *next* theme (what cycling shows). */
const nextThemeLabelKey: Record<Theme, string> = {
  dark: 'app.view.theme.labels.light',
  light: 'app.view.theme.labels.highContrast',
  'high-contrast': 'app.view.theme.labels.dark',
};

type PaperFormat = 'us-letter' | 'wide' | 'custom';

interface PageSettings {
  cellsPerRow: number;
  linesPerPage: number;
  showPageNumbers?: boolean;
  /** Drives ViewPlus left-padding: only applied when `us-letter` (8.5×11 layout preset). */
  paperFormat: PaperFormat;
  /** ViewPlus: extra blank cells per line when printing US Letter (see Layout panel). */
  viewPlusLeftPadCells: number;
  /**
   * Literary line starts (1-based Braille cells). Each Enter-started line is a new paragraph:
   * first physical line begins at `paragraphFirstLineStartCell`, wrapped continuations at `paragraphRunoverStartCell`.
   * Values are clamped to the row width. ViewPlus left padding adds the same offset to every line, preserving alignment.
   */
  paragraphFirstLineStartCell: number;
  paragraphRunoverStartCell: number;
  /** Set while the layout was fitted to the selected embosser; remembers the user's own layout. */
  fittedLayout?: DriverLayout['fittedLayout'];
}

function inferPaperFormat(cellsPerRow: number, linesPerPage: number): PaperFormat {
  if (cellsPerRow === 32 && linesPerPage === 25) return 'us-letter';
  if (cellsPerRow === 40 && linesPerPage === 25) return 'wide';
  return 'custom';
}

const MATH_CODE_STORAGE_KEY = 'graham-math-code';

function readStoredMathCode(): MathCode {
  try {
    const v = localStorage.getItem(MATH_CODE_STORAGE_KEY);
    if (v === 'ueb' || v === 'nemeth') return v;
  } catch {
    /* ignore */
  }
  return 'nemeth';
}

const DEFAULT_PAGE_SETTINGS: PageSettings = {
  cellsPerRow: 40,
  linesPerPage: 25,
  showPageNumbers: false,
  paperFormat: 'wide',
  // Choosing a ViewPlus driver sets that model's padding; other embossers need none.
  viewPlusLeftPadCells: VIEW_PLUS_LEFT_PAD_PRESETS.none,
  paragraphFirstLineStartCell: 1,
  paragraphRunoverStartCell: 1,
};

export default function App() {
  const { t } = useTranslation();
  const [hasSeenWelcome, setHasSeenWelcome] = useState(
    () => !!localStorage.getItem('graham-braille-welcome-seen')
  );
  const [showWelcome, setShowWelcome] = useState(!hasSeenWelcome);

  const [hasSeenPrivacyPolicy, setHasSeenPrivacyPolicy] = useState(
    () => !!localStorage.getItem('graham-braille-privacy-seen')
  );
  const [showGraphicsEditor, setShowGraphicsEditor] = useState(false);
  const [graphicsInitialSection, setGraphicsInitialSection] =
    useState<GraphicsSection>('math');
  const [showAlphabetGenerator, setShowAlphabetGenerator] = useState(false);
  const [showWordDocGenerator, setShowWordDocGenerator] = useState(false);
  const [showAiDocument, setShowAiDocument] = useState(false);
  const [showTableEditor, setShowTableEditor] = useState(false);
  const [hasSeenMusicGuide, setHasSeenMusicGuide] = useState(
    () => !!localStorage.getItem('graham-braille-music-guide-seen')
  );
  const [showMusicBrailleGuide, setShowMusicBrailleGuide] = useState(false);
  const [showMusicBrailleAudit, setShowMusicBrailleAudit] = useState(false);
  const [showStlExportDialog, setShowStlExportDialog] = useState(false);
  const [showGradingPrintLayoutDialog, setShowGradingPrintLayoutDialog] = useState(false);
  const [showPrivacyPolicy, setShowPrivacyPolicy] = useState(hasSeenWelcome && !hasSeenPrivacyPolicy);
  const [activeTab, setActiveTab] = useState<ToolbarTabId>('file');
  const tabRefs = useRef<Partial<Record<ToolbarTabId, HTMLButtonElement | null>>>({});
  const [copyAiPromptDone, setCopyAiPromptDone] = useState(false);
  useModalFocusManagement();

  /** WAI-ARIA tabs keyboard model: arrows / Home / End move between tabs. */
  const handleToolbarTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const idx = TOOLBAR_TABS.findIndex((tab) => tab.id === activeTab);
    const rtl = document.documentElement.dir === 'rtl';
    let next = -1;
    if (e.key === (rtl ? 'ArrowLeft' : 'ArrowRight')) next = (idx + 1) % TOOLBAR_TABS.length;
    else if (e.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) next = (idx - 1 + TOOLBAR_TABS.length) % TOOLBAR_TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TOOLBAR_TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const id = TOOLBAR_TABS[next].id;
    setActiveTab(id);
    tabRefs.current[id]?.focus();
  };
  const compactViewport = useCompactViewport();
  const [compactPane, setCompactPane] = useState<'text' | 'both' | 'preview'>('both');
  const editorRef = useRef<EditorHandle>(null);

  const { isSecondaryInstance, isChecking } = useActiveInstances();
  const [sessionId] = useState(() => generateSessionId());

  function handleWelcomeClose() {
    if (!hasSeenWelcome) {
      localStorage.setItem('graham-braille-welcome-seen', '1');
      setHasSeenWelcome(true);
      if (!hasSeenPrivacyPolicy) {
        setShowPrivacyPolicy(true);
      }
    }
    setShowWelcome(false);
  }

  function handlePrivacyPolicyClose() {
    if (!hasSeenPrivacyPolicy) {
      localStorage.setItem('graham-braille-privacy-seen', '1');
      setHasSeenPrivacyPolicy(true);
    }
    setShowPrivacyPolicy(false);
  }

  function openMusicGuideIfFirstTime() {
    if (!hasSeenMusicGuide) {
      setShowMusicBrailleGuide(true);
    }
  }

  function handleMusicBrailleGuideClose() {
    if (!hasSeenMusicGuide) {
      localStorage.setItem('graham-braille-music-guide-seen', '1');
      setHasSeenMusicGuide(true);
    }
    setShowMusicBrailleGuide(false);
  }

  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [bridgeUpdateAvailable, setBridgeUpdateAvailable] = useState(false);
  const [ttsEngine, setTtsEngine] = useState<TtsEngineId>(() => {
    try {
      const v = localStorage.getItem(TTS_ENGINE_STORAGE_KEY);
      return v && isTtsEngineId(v) ? v : DEFAULT_TTS_ENGINE;
    } catch {
      return DEFAULT_TTS_ENGINE;
    }
  });
  const [mp3Exporting, setMp3Exporting] = useState(false);
  const [mp3ExportStatus, setMp3ExportStatus] = useState<string | null>(null);
  const [mp3ExportError, setMp3ExportError] = useState<string | null>(null);
  const [emailBrfFallbackUrl, setEmailBrfFallbackUrl] = useState<string | null>(null);
  const [selectedTable, setSelectedTable] = useState(() => {
    try {
      const v = localStorage.getItem('graham-braille-selected-table');
      if (!v) return DEFAULT_TABLE;
      const migrated = migrateTableFilename(v);
      return isKnownTable(migrated) ? migrated : DEFAULT_TABLE;
    } catch {
      return DEFAULT_TABLE;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('graham-braille-selected-table', selectedTable);
    } catch {
      /* ignore */
    }
  }, [selectedTable]);

  const [hyphenateWord, setHyphenateWord] = useState<HyphenateAsciiWord | undefined>();

  useEffect(() => {
    const dict = hyphenDictionaryForTable(selectedTable);
    const base = (import.meta.env.BASE_URL as string).replace(/\/$/, '');
    let cancelled = false;
    fetch(`${base}/tables/${dict}`)
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.text();
      })
      .then((text) => {
        if (!cancelled) setHyphenateWord(() => createHyphenator(text));
      })
      .catch(() => {
        if (!cancelled) setHyphenateWord(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTable]);

  // ── UI locale & table auto-pairing ───────────────────────────────────────
  const [uiLocale, setUiLocale] = useState<UiLocaleId>(() => readStoredUiLocale());
  const [autoPairTable, setAutoPairTable] = useState<boolean>(() => readStoredAutoPairTable());

  useEffect(() => {
    void changeUiLocale(uiLocale);
    applyDocumentLocale(uiLocale);
  }, [uiLocale]);

  useEffect(() => {
    try {
      localStorage.setItem(AUTO_PAIR_TABLE_STORAGE_KEY, String(autoPairTable));
    } catch {
      /* ignore */
    }
  }, [autoPairTable]);

  function handleLanguageChange(id: UiLocaleId) {
    persistUiLocaleChoice(id);
    setUiLocale(id);
    if (autoPairTable) {
      setSelectedTable(defaultTableForLocale(id));
    }
  }

  function handleAutoPairToggle() {
    setAutoPairTable(prev => {
      const next = !prev;
      if (next) {
        setSelectedTable(defaultTableForLocale(uiLocale));
      }
      return next;
    });
  }

  const [mathCode, setMathCode] = useState<MathCode>(() => readStoredMathCode());

  // ── Perkins Viewer ───────────────────────────────────────────────────────
  const [isPerkinsMode, setIsPerkinsMode] = useState(false);
  /** When on, editor text is treated as ASCII Music Braille BRF (no literary translate). */
  const [isMusicBrailleMode, setIsMusicBrailleMode] = useState(false);
  const isMusicBrailleModeRef = useRef(isMusicBrailleMode);
  isMusicBrailleModeRef.current = isMusicBrailleMode;

  /** After BRF/Unicode back-translate: protect imported braille until user chooses edit mode. */
  const [literarySourceMode, setLiterarySourceMode] = useState<LiterarySourceMode>('none');
  const literarySourceModeRef = useRef(literarySourceMode);
  literarySourceModeRef.current = literarySourceMode;
  const importedBrailleRef = useRef('');
  const [showBackTranslatedEditModal, setShowBackTranslatedEditModal] = useState(false);

  /** Editor caret offset — used when "From cursor" play mode is on. */
  const [musicCursorCharIndex, setMusicCursorCharIndex] = useState(0);
  /** When on (default), Play starts at the caret; Music start always jumps to score. */
  const [musicPlayFromCursor, setMusicPlayFromCursor] = useState(true);

  // ── Theme management ─────────────────────────────────────────────────────
  const [theme, setTheme] = useState<Theme>(() => {
    const stored = localStorage.getItem('graham-braille-theme') as Theme | null;
    return stored ?? 'dark';
  });

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', theme);
    }
    localStorage.setItem('graham-braille-theme', theme);
  }, [theme]);

  const [gradingSheetOnAllPages, setGradingSheetOnAllPages] = useState<boolean>(() => {
    try {
      return localStorage.getItem('graham-braille-grading-all-pages') === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('graham-braille-grading-all-pages', gradingSheetOnAllPages ? 'true' : 'false');
    } catch {
      /* ignore */
    }
  }, [gradingSheetOnAllPages]);

  function cycleTheme() {
    setTheme(prev =>
      prev === 'dark' ? 'light' : prev === 'light' ? 'high-contrast' : 'dark'
    );
  }

  // ── Page layout settings ─────────────────────────────────────────────────
  const [pageSettings, setPageSettings] = useState<PageSettings>(() => {
    try {
      const s = localStorage.getItem('graham-braille-page-settings');
      if (!s) return DEFAULT_PAGE_SETTINGS;
      const parsed = JSON.parse(s) as Partial<PageSettings>;
      const merged: PageSettings = { ...DEFAULT_PAGE_SETTINGS, ...parsed };
      if (!parsed.paperFormat) {
        merged.paperFormat = inferPaperFormat(merged.cellsPerRow, merged.linesPerPage);
      }
      if (typeof merged.viewPlusLeftPadCells !== 'number' || Number.isNaN(merged.viewPlusLeftPadCells)) {
        merged.viewPlusLeftPadCells = DEFAULT_PAGE_SETTINGS.viewPlusLeftPadCells;
      }
      if (typeof merged.paragraphFirstLineStartCell !== 'number' || Number.isNaN(merged.paragraphFirstLineStartCell)) {
        merged.paragraphFirstLineStartCell = DEFAULT_PAGE_SETTINGS.paragraphFirstLineStartCell;
      }
      if (typeof merged.paragraphRunoverStartCell !== 'number' || Number.isNaN(merged.paragraphRunoverStartCell)) {
        merged.paragraphRunoverStartCell = DEFAULT_PAGE_SETTINGS.paragraphRunoverStartCell;
      }
      return merged;
    } catch {
      return DEFAULT_PAGE_SETTINGS;
    }
  });

  useEffect(() => {
    localStorage.setItem('graham-braille-page-settings', JSON.stringify(pageSettings));
  }, [pageSettings]);

  const [showPageSettings, setShowPageSettings] = useState(false);
  const [brailleSize, setBrailleSize] = useState<number>(() => {
    const saved = localStorage.getItem('graham-braille-display-size');
    return saved ? parseInt(saved, 10) : 20;
  });
  const [showEmptyDots, setShowEmptyDots] = useState<boolean>(() => {
    const saved = localStorage.getItem('graham-braille-show-empty-dots');
    return saved ? saved === 'true' : true;
  });
  /** Unicode glyphs by default for scroll performance; optional detailed dots. */
  const [brailleCellVariant, setBrailleCellVariant] = useState<BrailleCellVariant>(() => {
    const saved = localStorage.getItem('graham-braille-cell-style');
    return saved === 'dots' ? 'dots' : 'unicode';
  });
  const [inactiveDotSize, setInactiveDotSize] = useState<number>(() => {
    const saved = localStorage.getItem('graham-braille-inactive-dot-size');
    const parsed = saved ? parseFloat(saved) : 4.0;
    return Math.max(2.0, Math.min(5.0, parsed));
  });

  useEffect(() => {
    localStorage.setItem('graham-braille-display-size', String(brailleSize));
  }, [brailleSize]);

  useEffect(() => {
    localStorage.setItem('graham-braille-show-empty-dots', String(showEmptyDots));
  }, [showEmptyDots]);

  useEffect(() => {
    localStorage.setItem('graham-braille-cell-style', brailleCellVariant);
  }, [brailleCellVariant]);

  useEffect(() => {
    localStorage.setItem('graham-braille-inactive-dot-size', String(inactiveDotSize));
  }, [inactiveDotSize]);
  const [showPrint, setShowPrint] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showAudioExport, setShowAudioExport] = useState(false);
  const [viewPlusPresetKey, setViewPlusPresetKey] = useState(0);

  const { translate, backTranslateBrf, translatedText, isLoading, progress, error, workerReady, wordMap } =
    useBraille();
  const workerReadyRef = useRef(workerReady);
  workerReadyRef.current = workerReady;

  // ── Track input stats for the status bar ────────────────────────────────
  const [inputText, setInputText] = useState('');
  const inputTextRef = useRef(inputText);
  inputTextRef.current = inputText;
  const wordCount = inputText.trim() === '' ? 0 : inputText.trim().split(/\s+/).length;
  const charCount = inputText.length;

  // ── Bridge status polling ────────────────────────────────────────────────
  const useWebUSB = canUseWebUSB();
  useEffect(() => {
    if (useWebUSB) return; // No need to poll bridge on ChromeOS
    const stopPolling = startBridgeStatusPolling((status) => {
      setBridgeConnected(status.connected);
      setBridgeUpdateAvailable(status.updateAvailable);
    });
    return stopPolling;
  }, [useWebUSB]);

  useEffect(() => {
    if (!useWebUSB) return;
    void startUsbHolder();
  }, [useWebUSB]);

  useEffect(() => {
    try {
      localStorage.setItem(MATH_CODE_STORAGE_KEY, mathCode);
    } catch {
      /* ignore */
    }
  }, [mathCode]);

  // Separate state that is only set on file load or math conversion; passed as `value` to Editor
  // so Monaco's content is replaced. Kept out of inputText feedback loop.
  const [fileContent, setFileContent] = useState<string | undefined>(undefined);

  // ── Text change handler (called by Editor with debounced value) ──────────
  // When the left pane is (almost) entirely Unicode braille cells, treat it as
  // BRF and back-translate into plain text instead of forward-translating.
  const unicodeBackTranslateGenRef = useRef(0);

  const applyBackTranslatedPlain = useCallback((plainText: string, importedBraille: string) => {
    importedBrailleRef.current = importedBraille;
    setLiterarySourceMode('importedLocked');
    setShowBackTranslatedEditModal(false);
    setIsMusicBrailleMode(false);
    setInputText(plainText);
    setFileContent(plainText);
  }, []);

  const [musicIntakeAnnouncement, setMusicIntakeAnnouncement] = useState('');
  const [importError, setImportError] = useState<string | null>(null);

  const announceStatus = useCallback((message: string) => {
    setMusicIntakeAnnouncement(message);
  }, []);

  const messageForDocxImportError = useCallback(
    (err: unknown): string => {
      const limitMb = Math.round(DOCX_MAX_BYTES / (1024 * 1024));
      if (err instanceof DocxImportError) {
        switch (err.code) {
          case 'too-large':
            return t('app.file.import.errors.tooLarge', { limitMb });
          case 'not-docx':
            return t('app.file.import.errors.notDocx');
          case 'encrypted':
            return t('app.file.import.errors.encrypted');
          case 'empty':
            return t('app.file.import.errors.empty');
        }
      }
      return t('app.file.import.errors.generic');
    },
    [t],
  );

  const messageForBbzImportError = useCallback(
    (err: unknown): string => {
      const limitMb = Math.round(BBZ_MAX_BYTES / (1024 * 1024));
      if (err instanceof BbzImportError) {
        switch (err.code) {
          case 'too-large':
            return t('app.file.import.errors.bbzTooLarge', { limitMb });
          case 'not-bbz':
            return t('app.file.import.errors.notBbz');
          case 'invalid-bbx':
            return t('app.file.import.errors.invalidBbx');
          case 'empty':
            return t('app.file.import.errors.bbzEmpty');
        }
      }
      return t('app.file.import.errors.bbzGeneric');
    },
    [t],
  );

  const applyMusicBrfToEditor = useCallback((asciiBrf: string) => {
    setIsMusicBrailleMode(true);
    setLiterarySourceMode('none');
    setShowBackTranslatedEditModal(false);
    importedBrailleRef.current = '';
    setInputText(asciiBrf);
    setFileContent(asciiBrf);
  }, []);

  const announceMusicLoaded = useCallback(() => {
    setMusicIntakeAnnouncement('Loaded as Music Braille.');
  }, []);

  useEffect(() => {
    if (!musicIntakeAnnouncement) return;
    const timer = window.setTimeout(() => setMusicIntakeAnnouncement(''), 4000);
    return () => window.clearTimeout(timer);
  }, [musicIntakeAnnouncement]);

  const tryAutoBackTranslateUnicode = useCallback(
    (text: string): boolean => {
      if (isMusicBrailleModeRef.current) return false;
      if (literarySourceModeRef.current === 'brailleEditing') return false;
      if (!isPredominantlyUnicodeBraille(text)) return false;

      const { normalized, isContracted, cleaned } = classifyBrfContent(text);
      let targetTable = selectedTable;
      if (isContracted) {
        const g2 = getGrade2TableFor(selectedTable);
        if (g2 && g2 !== selectedTable) {
          targetTable = g2;
          setSelectedTable(g2);
        }
      }
      const candidateBrf = cleaned || normalized;

      const gen = ++unicodeBackTranslateGenRef.current;
      void backTranslateBrf(candidateBrf, targetTable)
        .then(({ plainText, brf }) => {
          if (gen !== unicodeBackTranslateGenRef.current) return;
          // Keep the Unicode source if liblouis returned nothing useful.
          if (!plainText.trim() && candidateBrf.trim()) return;
          applyBackTranslatedPlain(plainText, brf || candidateBrf);
        })
        .catch((err: unknown) => {
          console.error('[unicode auto back-translate]', err);
        });
      return true;
    },
    [applyBackTranslatedPlain, backTranslateBrf, selectedTable],
  );

  const handleTextChange = useCallback(
    (text: string) => {
      setInputText(text);
      if (isMusicBrailleModeRef.current) return;
      if (literarySourceModeRef.current === 'importedLocked') return;
      if (literarySourceModeRef.current === 'brailleEditing') return;

      if (tryAutoBackTranslateUnicode(text)) return;
      if (text.trim()) {
        translate(text, selectedTable, mathCode, pageSettings.cellsPerRow);
      }
    },
    [tryAutoBackTranslateUnicode, translate, selectedTable, mathCode, pageSettings.cellsPerRow],
  );
  // ── Re-translate when literary table, math code, or music-mode toggle changes ──
  useEffect(() => {
    if (isMusicBrailleMode) return;
    if (literarySourceMode === 'importedLocked') {
      const sourceBrf = importedBrailleRef.current;
      if (sourceBrf && sourceBrf.trim()) {
        void backTranslateBrf(sourceBrf, selectedTable)
          .then(({ plainText, brf }) => {
            applyBackTranslatedPlain(plainText, brf || sourceBrf);
          })
          .catch((err: unknown) => {
            console.error('[re-back-translate on table change]', err);
          });
      }
      return;
    }
    if (literarySourceMode === 'brailleEditing') return;
    const text = inputTextRef.current;
    if (!text.trim()) return;
    if (isPredominantlyUnicodeBraille(text)) {
      tryAutoBackTranslateUnicode(text);
      return;
    }
    translate(text, selectedTable, mathCode, pageSettings.cellsPerRow);
  }, [selectedTable, mathCode, translate, isMusicBrailleMode, literarySourceMode, tryAutoBackTranslateUnicode, backTranslateBrf, applyBackTranslatedPlain, pageSettings.cellsPerRow]);

  // ── File import (plain text or .brf) ─────────────────────────────────────
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Autosave ────────────────────────────────────────────────────────────
  const [drafts, setDrafts] = useState<SessionMetadata[]>([]);
  const [showDrafts, setShowDrafts] = useState(false);

  const sessionContentKind = useMemo((): ContentKind => {
    if (isMusicBrailleMode) return 'music-brf';
    if (literarySourceMode === 'importedLocked' || literarySourceMode === 'brailleEditing') {
      return 'literary-brf';
    }
    return 'plain';
  }, [isMusicBrailleMode, literarySourceMode]);

  useAutosave(
    sessionId,
    inputText,
    true, // always autosaving current session
    isSecondaryInstance,
    isChecking,
    (sessions) => {
      setDrafts(sessions);
    },
    {
      contentKind: sessionContentKind,
      isMusicBrailleMode,
    },
  );

  function handleOpenDrafts() {
    getRecoverableSessions().then(sessions => {
      setDrafts(sessions);
      setShowDrafts(true);
    }).catch(err => {
      console.error('Failed to open drafts', err);
    });
  }

  function handleRestoreSession(id: string) {
    getSessionContents(id).then(contents => {
      if (!contents?.text) return;
      const text = contents.text;
      setShowBackTranslatedEditModal(false);
      importedBrailleRef.current = '';

      // Only restore Music mode from an explicit session flag — never re-heuristic.
      if (contents.isMusicBrailleMode || contents.contentKind === 'music-brf') {
        applyMusicBrfToEditor(normalizeBrfBuffer(text));
        announceMusicLoaded();
        return;
      }

      const { kind, normalized, isContracted, cleaned } = classifyBrfContent(text);

      setIsMusicBrailleMode(false);
      setLiterarySourceMode('none');
      setInputText(text);
      setFileContent(text);
      if (!text.trim()) return;

      if (kind === 'literary-brf') {
        let targetTable = selectedTable;
        if (isContracted) {
          const g2 = getGrade2TableFor(selectedTable);
          if (g2 && g2 !== selectedTable) {
            targetTable = g2;
            setSelectedTable(g2);
          }
        }
        const candidateBrf = cleaned || normalized;
        void backTranslateBrf(candidateBrf, targetTable)
          .then(({ plainText, brf }) => {
            applyBackTranslatedPlain(plainText, brf || candidateBrf);
          })
          .catch((err: unknown) => {
            console.error('[session restore brf]', err);
          });
        return;
      }

      if (tryAutoBackTranslateUnicode(text)) return;
      translate(text, selectedTable, mathCode, pageSettings.cellsPerRow);
    }).catch(err => {
      console.error('Failed to restore session', err);
    });
  }

  function handleDiscardSessionItem(id: string) {
    discardSession(id).then(() => {
      setDrafts(prev => prev.filter(s => s.id !== id));
    }).catch(err => {
      console.error('Failed to discard session', err);
    });
  }

  function handleDiscardAllSessions() {
    discardAllSessions().then(() => {
      setDrafts([]);
    }).catch(err => {
      console.error('Failed to discard all sessions', err);
    });
  }

  function handleFileImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (isLegacyDocFile(file)) {
      const msg = t('app.file.import.errors.legacyDoc');
      setImportError(msg);
      announceStatus(msg);
      return;
    }

    if (isDocxFile(file)) {
      void (async () => {
        try {
          if (file.size > DOCX_MAX_BYTES) {
            throw new DocxImportError('too-large');
          }
          const buffer = await file.arrayBuffer();
          await waitForFlag(() => workerReadyRef.current, 20000);
          const { text } = await importDocxToEditorText(buffer);
          setLiterarySourceMode('none');
          importedBrailleRef.current = '';
          setShowBackTranslatedEditModal(false);
          setIsMusicBrailleMode(false);
          setInputText(text);
          setFileContent(text);
          setImportError(null);
          announceStatus(t('app.file.import.success'));
          translate(text, selectedTable, mathCode, pageSettings.cellsPerRow);
        } catch (err) {
          console.error('[docx import]', err);
          const msg = messageForDocxImportError(err);
          setImportError(msg);
          announceStatus(msg);
        }
      })();
      return;
    }

    if (isBbzFile(file)) {
      void (async () => {
        try {
          if (file.size > BBZ_MAX_BYTES) {
            throw new BbzImportError('too-large');
          }
          const buffer = await file.arrayBuffer();
          const { text } = await importBbzToEditorText(buffer);
          setLiterarySourceMode('none');
          importedBrailleRef.current = '';
          setShowBackTranslatedEditModal(false);
          setIsMusicBrailleMode(false);
          setInputText(text);
          setFileContent(text);
          setImportError(null);
          announceStatus(t('app.file.import.bbzSuccess'));
          translate(text, selectedTable, mathCode, pageSettings.cellsPerRow);
        } catch (err) {
          console.error('[bbz import]', err);
          const msg = messageForBbzImportError(err);
          setImportError(msg);
          announceStatus(msg);
        }
      })();
      return;
    }

    const isBrf = file.name.toLowerCase().endsWith('.brf');
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      setImportError(null);
      if (isBrf) {
        const { normalized, isContracted, cleaned } = classifyBrfContent(raw, { isBrfFile: true });
        // Music only if the user already opted into Music mode.
        if (isMusicBrailleModeRef.current) {
          applyMusicBrfToEditor(normalized);
          return;
        }
        let targetTable = selectedTable;
        if (isContracted) {
          const g2 = getGrade2TableFor(selectedTable);
          if (g2 && g2 !== selectedTable) {
            targetTable = g2;
            setSelectedTable(g2);
          }
        }
        const candidateBrf = cleaned || normalized;
        void backTranslateBrf(candidateBrf, targetTable)
          .then(({ plainText, brf }) => {
            applyBackTranslatedPlain(plainText, brf || candidateBrf);
          })
          .catch((err: unknown) => {
            console.error('[brf import]', err);
          });
      } else {
        const { kind, normalized, isContracted, cleaned } = classifyBrfContent(raw);
        if (isMusicBrailleModeRef.current) {
          applyMusicBrfToEditor(normalized);
          return;
        }
        setLiterarySourceMode('none');
        importedBrailleRef.current = '';
        setInputText(raw);
        setFileContent(raw);
        if (kind === 'literary-brf') {
          let targetTable = selectedTable;
          if (isContracted) {
            const g2 = getGrade2TableFor(selectedTable);
            if (g2 && g2 !== selectedTable) {
              targetTable = g2;
              setSelectedTable(g2);
            }
          }
          const candidateBrf = cleaned || normalized;
          void backTranslateBrf(candidateBrf, targetTable)
            .then(({ plainText, brf }) => {
              applyBackTranslatedPlain(plainText, brf || candidateBrf);
            })
            .catch((err: unknown) => {
              console.error('[file import brf]', err);
            });
          return;
        }
        if (tryAutoBackTranslateUnicode(raw)) return;
        translate(raw, selectedTable, mathCode, pageSettings.cellsPerRow);
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  const handleAttemptEditWhileLocked = useCallback(() => {
    if (literarySourceModeRef.current !== 'importedLocked') return;
    setShowBackTranslatedEditModal(true);
  }, []);

  const handleEditPrintFromBackTranslate = useCallback(() => {
    setShowBackTranslatedEditModal(false);
    setLiterarySourceMode('printEditing');
    // Keep current plain text; next edits forward-translate and may overwrite RHS.
    requestAnimationFrame(() => editorRef.current?.focus());
  }, []);

  const handleEditBrailleFromBackTranslate = useCallback(() => {
    setShowBackTranslatedEditModal(false);
    const raw = importedBrailleRef.current;
    const unicodeSource = raw
      ? isPredominantlyUnicodeBraille(raw)
        ? raw
        : asciiToUnicodeBraille(raw)
      : '';
    setLiterarySourceMode('brailleEditing');
    setInputText(unicodeSource);
    setFileContent(unicodeSource);
    requestAnimationFrame(() => editorRef.current?.focus());
  }, []);

  // ── BRF download ─────────────────────────────────────────────────────────
  /** ASCII BRF used for download/print/playback eligibility across modes. */
  const canonicalBrfAscii = useMemo(() => {
    if (isMusicBrailleMode) {
      return inputText ? unicodeBrailleToAscii(inputText) : '';
    }
    if (literarySourceMode === 'brailleEditing') {
      return inputText ? unicodeBrailleToAscii(inputText) : '';
    }
    return translatedText;
  }, [isMusicBrailleMode, literarySourceMode, inputText, translatedText]);

  /** @deprecated alias — literary download historically used this name. */
  const literaryBrfSource = canonicalBrfAscii;

  function buildCurrentBrfDownload() {
    return buildBrfDownloadPayload(
      canonicalBrfAscii,
      pageSettings.cellsPerRow,
      pageSettings.linesPerPage,
      pageSettings.showPageNumbers,
      {
        firstLineStartCell: pageSettings.paragraphFirstLineStartCell,
        runoverStartCell: pageSettings.paragraphRunoverStartCell,
      },
      hyphenateWord,
    );
  }

  function handleDownloadBrf() {
    if (!canonicalBrfAscii) return;
    const { blob, filename } = buildCurrentBrfDownload();
    triggerBrowserDownload(blob, filename);
    markExported(sessionId).catch(err => {
      console.error('Failed to mark session as exported', err);
    });
  }

  function handleEmailBrf() {
    if (!canonicalBrfAscii) return;
    const { blob, filename } = buildCurrentBrfDownload();
    triggerBrowserDownload(blob, filename);
    markExported(sessionId).catch(err => {
      console.error('Failed to mark session as exported', err);
    });
    const url = buildGmailComposeUrl(
      t('exportPanel.email.subject'),
      t('exportPanel.email.body', { filename }),
    );
    // Do not pass noopener in windowFeatures — that makes open() return null even on success.
    const win = window.open(url, '_blank');
    if (!win) {
      setEmailBrfFallbackUrl(url);
      return;
    }
    try {
      win.opener = null;
    } catch {
      /* ignore */
    }
    setEmailBrfFallbackUrl(null);
  }

  async function handleDownloadMp3() {
    const text = inputText.trim();
    if (!text || mp3Exporting) return;
    setMp3ExportError(null);
    setMp3ExportStatus(t('app.file.downloadMp3.status.starting'));
    setMp3Exporting(true);
    try {
      const blob = await synthesizeMp3InBrowser(inputText, ttsEngine, progress => {
        setMp3ExportStatus(t(progress.messageKey, progress.messageParams));
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = defaultMp3DownloadFilename();
      a.click();
      URL.revokeObjectURL(url);
      markExported(sessionId).catch(err => {
        console.error('Failed to mark session as exported', err);
      });
      setMp3ExportStatus(null);
      setShowAudioExport(false);
    } catch (err) {
      const mapped = wrapTtsFailure(err);
      setMp3ExportError(t(mapped.i18nKey, mapped.i18nParams));
      setMp3ExportStatus(null);
      console.error('MP3 export failed', err);
    } finally {
      setMp3Exporting(false);
    }
  }

  function handleTtsEngineChange(engine: TtsEngineId) {
    setTtsEngine(engine);
    try {
      localStorage.setItem(TTS_ENGINE_STORAGE_KEY, engine);
    } catch {
      /* ignore */
    }
  }

  function handleDownloadPrintLayoutText() {
    if (!inputText.trim() || !workerReady || !translatedText) return;

    const rtfContent = buildPrintLayoutRtf(inputText, translatedText, {
      cellsPerRow: pageSettings.cellsPerRow,
      linesPerPage: pageSettings.linesPerPage,
      paperFormat: pageSettings.paperFormat,
      includePageNumbers: pageSettings.showPageNumbers ?? false,
      paragraphStarts,
      hyphenateWord,
    });
    const blob = new Blob([rtfContent], { type: 'application/rtf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultPrintLayoutTextFilename();
    a.click();
    URL.revokeObjectURL(url);
    markExported(sessionId).catch(err => {
      console.error('Failed to mark session as exported', err);
    });
  }

  function handleDownloadGradingPrintLayoutText() {
    if (!inputText.trim() || !workerReady || !translatedText) return;

    const rtfContent = buildGradingPrintLayoutRtf(
      inputText,
      translatedText,
      wordCount,
      charCount,
      gradingSheetOnAllPages,
      {
        cellsPerRow: pageSettings.cellsPerRow,
        linesPerPage: pageSettings.linesPerPage,
        paperFormat: pageSettings.paperFormat,
        includePageNumbers: pageSettings.showPageNumbers ?? false,
        paragraphStarts,
        hyphenateWord,
      },
    );
    const blob = new Blob([rtfContent], { type: 'application/rtf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultGradingPrintLayoutFilename();
    a.click();
    URL.revokeObjectURL(url);
    markExported(sessionId).catch(err => {
      console.error('Failed to mark session as exported', err);
    });
  }


  // ── Paginated braille output ─────────────────────────────────────────────
  // Music Braille mode treats the editor as Music BRF (ASCII and/or Unicode cells).
  // Normalize Unicode→ASCII so playback and preview share the same 1:1 indices.
  const musicBrfSource = isMusicBrailleMode
    ? unicodeBrailleToAscii(inputText)
    : translatedText;
  const {
    playbackState: musicPlayback,
    score: musicScore,
    musicStartCharIndex,
    play: playMusic,
    pause: pauseMusic,
    stop: stopMusic,
    setBPM: setMusicBpm,
    restClicksEnabled,
    setRestClicksEnabled,
    stepNext: stepMusicNext,
    stepPrev: stepMusicPrev,
  } = useMusicPlayback(
    isMusicBrailleMode ? musicBrfSource : '',
    isMusicBrailleMode ? musicCursorCharIndex : 0,
    musicPlayFromCursor,
  );

  const unicodeBraille = useMemo(() => {
    if (isMusicBrailleMode) {
      return musicBrfSource ? asciiToUnicodeBraille(musicBrfSource) : '';
    }
    if (literarySourceMode === 'brailleEditing') {
      if (!inputText) return '';
      return isPredominantlyUnicodeBraille(inputText)
        ? inputText
        : asciiToUnicodeBraille(inputText);
    }
    return translatedText ? asciiToUnicodeBraille(translatedText) : '';
  }, [isMusicBrailleMode, musicBrfSource, translatedText, literarySourceMode, inputText]);
  const paragraphStarts = useMemo(
    () => ({
      firstLineStartCell: pageSettings.paragraphFirstLineStartCell,
      runoverStartCell: pageSettings.paragraphRunoverStartCell,
    }),
    [pageSettings.paragraphFirstLineStartCell, pageSettings.paragraphRunoverStartCell],
  );

  // The editor normally wraps purely visually (using Monaco's native wordWrapColumn).
  // Wrap-matching so print lines follow braille rows stays download-only (print layout).

  // Music mode: build lines that preserve source char indices for playback highlight.
  const musicPreviewLines = useMemo(() => {
    if (!isMusicBrailleMode || !unicodeBraille) return null;
    const lines: Array<Array<{ char: string; index: number }>> = [];
    let row: Array<{ char: string; index: number }> = [];
    const maxCells = Math.max(1, pageSettings.cellsPerRow);
    for (let i = 0; i < unicodeBraille.length; i++) {
      const ch = unicodeBraille[i];
      if (ch === '\n') {
        lines.push(row);
        row = [];
        continue;
      }
      if (row.length >= maxCells) {
        lines.push(row);
        row = [];
      }
      row.push({ char: ch, index: i });
    }
    lines.push(row);
    return lines;
  }, [isMusicBrailleMode, unicodeBraille, pageSettings.cellsPerRow]);

  const brfPages = useMemo(
    () =>
      !isMusicBrailleMode && unicodeBraille
        ? formatBrfPages(
            unicodeBraille,
            pageSettings.cellsPerRow,
            pageSettings.linesPerPage,
            pageSettings.showPageNumbers,
            paragraphStarts,
            hyphenateWord,
          )
        : [],
    [
      isMusicBrailleMode,
      unicodeBraille,
      pageSettings.cellsPerRow,
      pageSettings.linesPerPage,
      pageSettings.showPageNumbers,
      paragraphStarts,
      hyphenateWord,
    ],
  );
  const formattedBrfForPrint = useMemo(() => {
    if (!canonicalBrfAscii) return '';
    return formatBrfForOutput(
      canonicalBrfAscii,
      pageSettings.cellsPerRow,
      pageSettings.linesPerPage,
      pageSettings.showPageNumbers,
      paragraphStarts,
      hyphenateWord,
    );
  }, [
    canonicalBrfAscii,
    pageSettings.cellsPerRow,
    pageSettings.linesPerPage,
    pageSettings.showPageNumbers,
    paragraphStarts,
    hyphenateWord,
  ]);

  const stlBuildBase = useMemo(
    (): Omit<BuildBrailleStlOptions, 'unicodeLines'> => ({
      dimensions: defaultBanaBrailleDimensionsMm(),
      plateThicknessMm: 2,
      plateBorderMm: 2,
      cylinderSegments: 12,
    }),
    [],
  );

  // ── Scroll & Highlight Sync ──────────────────────────────────────────────
  const brfPagesRef = useRef<BraillePreviewPagesHandle>(null);
  const musicPreviewRef = useRef<MusicBraillePreviewHandle>(null);
  const { syncFrom } = useScrollSync();
  const [activeWordRange, setActiveWordRange] = useState<[number, number] | null>(null);
  const [syncHighlight, setSyncHighlight] = useState(true);
  const [currentPreviewPage, setCurrentPreviewPage] = useState(1);

  const scrollToPage = useCallback((pageIndex: number) => {
    brfPagesRef.current?.scrollToPage(pageIndex);
  }, []);

  const handleInsertPageBreak = useCallback(() => {
    editorRef.current?.insertTextAtCursor('\f');
  }, []);

  useEffect(() => {
    if (brfPages.length > 0 && currentPreviewPage > brfPages.length) {
      setCurrentPreviewPage(brfPages.length);
    }
  }, [brfPages.length, currentPreviewPage]);

  const activeBrfWordRange = useMemo((): [number, number] | null => {
    if (!syncHighlight || !activeWordRange) return null;
    if (!wordMap || wordMap.srcToBrf.length === 0) return activeWordRange;
    const [srcStart, srcEnd] = activeWordRange;
    const { srcToBrf, srcToBrfEnd } = wordMap as WordMapData;
    if (srcStart >= srcToBrf.length || srcEnd >= srcToBrfEnd.length) return null;
    return [srcToBrf[srcStart], srcToBrfEnd[srcEnd]];
  }, [syncHighlight, activeWordRange, wordMap]);

  const handleEditorScroll = useCallback(
    (percentage: number) => {
      syncFrom('editor', () => {
        if (isMusicBrailleModeRef.current) {
          musicPreviewRef.current?.setScrollPercentage(percentage);
        } else {
          brfPagesRef.current?.setScrollPercentage(percentage);
        }
      });
    },
    [syncFrom],
  );

  const handlePreviewScrollPercentage = useCallback(
    (percentage: number) => {
      syncFrom('preview', () => {
        editorRef.current?.setScrollPercentage(percentage);
      });
    },
    [syncFrom],
  );

  const handleActivePageChange = useCallback((pageNumber1Based: number) => {
    setCurrentPreviewPage(pageNumber1Based);
  }, []);

  // ── Page settings input handlers ─────────────────────────────────────────
  function handleCellsChange(e: React.ChangeEvent<HTMLInputElement>) {
    const v = parseInt(e.target.value, 10);
    if (!isNaN(v) && v >= 10 && v <= 100) {
      setPageSettings(s => ({
        ...s,
        cellsPerRow: v,
        paperFormat: inferPaperFormat(v, s.linesPerPage),
      }));
    }
  }

  /** Fits the page to the selected embosser, or restores the earlier layout for one that has room. */
  const handleDriverLayout = useCallback((driverId: string) => {
    setPageSettings(s => {
      const next = layoutForDriver(driverId, s);
      return next === s ? s : { ...next, paperFormat: inferPaperFormat(next.cellsPerRow, next.linesPerPage) };
    });
  }, []);

  function handleLinesChange(e: React.ChangeEvent<HTMLInputElement>) {
    const v = parseInt(e.target.value, 10);
    if (!isNaN(v) && v >= 5 && v <= 50) {
      setPageSettings(s => ({
        ...s,
        linesPerPage: v,
        paperFormat: inferPaperFormat(s.cellsPerRow, v),
      }));
    }
  }

  function handleViewPlusPadChange(e: React.ChangeEvent<HTMLInputElement>) {
    const v = parseInt(e.target.value, 10);
    if (!isNaN(v) && v >= -80 && v <= 80) {
      setPageSettings(s => ({ ...s, viewPlusLeftPadCells: v }));
    }
  }

  const handleApplyIndentToSelection = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || isPerkinsMode || isMusicBrailleMode) return;
    if (literarySourceMode === 'importedLocked' || literarySourceMode === 'brailleEditing') return;
    const offsets = editor.getSelectionOffsets();
    if (!offsets) return;
    const current = inputText;
    const applied = applyParagraphIndentToRange(
      current,
      offsets.start,
      offsets.end,
      {
        firstLineStartCell: pageSettings.paragraphFirstLineStartCell,
        runoverStartCell: pageSettings.paragraphRunoverStartCell,
      },
    );
    if (applied.text === current) return;
    editor.setValuePreservingUndo(applied.text, {
      start: applied.selStart,
      end: applied.selEnd,
    });
    setInputText(applied.text);
    setFileContent(applied.text);
  }, [
    inputText,
    isPerkinsMode,
    isMusicBrailleMode,
    literarySourceMode,
    pageSettings.paragraphFirstLineStartCell,
    pageSettings.paragraphRunoverStartCell,
  ]);

  const previewBrailleSize = compactViewport.compact
    ? fittedBrailleDisplaySize(
        brailleSize,
        compactViewport.width,
        pageSettings.cellsPerRow,
      )
    : brailleSize;
  const editorFontSize = compactViewport.compact
    ? fittedEditorFontSize(compactViewport.width, pageSettings.cellsPerRow)
    : 16;

  return (
    <div className="app-layout" data-viewport={compactViewport.compact ? 'compact' : 'wide'}>
      {/* Skip navigation link for keyboard and screen reader users */}
      <a className="skip-link" href="#main-content">{t('app.brand.skipLink')}</a>
      <a className="skip-link" href="#braille-output">{t('app.brand.skipToPreview')}</a>

      {/* ── Header toolbar ───────────────────────────────────────────────── */}
      <header className="app-header">
        <div className="app-title">
          <h1>{t('app.brand.title')}</h1>
          <span className="subtitle">{t('app.brand.subtitle')}</span>
        </div>

        <div className="toolbar-container">
          <div className="tab-list" role="tablist" aria-label={t('app.tabs.listLabel')}>
            {TOOLBAR_TABS.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => { tabRefs.current[tab.id] = el; }}
                  type="button"
                  id={`toolbar-tab-${tab.id}`}
                  className={`tab-btn${selected ? ' tab-btn--active' : ''}`}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={handleToolbarTabKeyDown}
                  role="tab"
                  aria-selected={selected}
                  aria-controls="toolbar-tabpanel"
                  tabIndex={selected ? 0 : -1}
                >
                  {t(tab.labelKey)}
                </button>
              );
            })}
          </div>

          <div
            className="tab-content"
            role="tabpanel"
            id="toolbar-tabpanel"
            aria-labelledby={`toolbar-tab-${activeTab}`}
          >
            {activeTab === 'file' && (
              <>
              <div className="toolbar">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.text,.md,.rst,.adoc,.brf,.bbz,.docx,.doc,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/msword,application/zip"
                  aria-hidden="true"
                  tabIndex={-1}
                  style={{ display: 'none' }}
                  onChange={handleFileImport}
                  disabled={isPerkinsMode}
                />
                <button
                  className="toolbar-btn"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isPerkinsMode}
                  title={t('app.file.import.title')}
                  aria-label={t('app.file.import.ariaLabel')}
                >
                  {t('app.file.import.label')}
                </button>

                <button
                  className="toolbar-btn"
                  onClick={handleOpenDrafts}
                  disabled={isPerkinsMode}
                  title={t('app.file.drafts.title')}
                  aria-label={t('app.file.drafts.ariaLabel')}
                >
                  {drafts.length > 0
                    ? t('app.file.drafts.labelWithCount', { count: drafts.length })
                    : t('app.file.drafts.label')}
                </button>

                <button
                  className={`toolbar-btn toolbar-btn--primary${showExport ? ' toolbar-btn--active' : ''}`}
                  onClick={() => {
                    setShowExport(s => !s);
                    setShowPrint(false);
                  }}
                  disabled={isPerkinsMode}
                  aria-expanded={showExport}
                  aria-controls="export-panel"
                  title={t('app.file.export.title')}
                  aria-label={t('app.file.export.ariaLabel')}
                >
                  {t('app.file.export.label')}
                </button>

                <button
                  className={`toolbar-btn${showPrint ? ' toolbar-btn--active' : ''}`}
                  onClick={() => {
                    setShowPrint(s => !s);
                    setShowExport(false);
                  }}
                  disabled={isPerkinsMode}
                  aria-expanded={showPrint}
                  aria-controls="print-panel"
                  title={t('app.file.print.title')}
                >
                  {t('app.file.print.label')}
                </button>
              </div>
              {importError ? (
                <p className="translation-error import-error" role="alert">
                  {importError}
                </p>
              ) : null}
              </>
            )}

            {activeTab === 'view' && (
              <div className="toolbar">
                <button
                  className={`toolbar-btn${showPageSettings ? ' toolbar-btn--active' : ''}`}
                  onClick={() => setShowPageSettings(s => !s)}
                  aria-expanded={showPageSettings}
                  aria-controls="page-settings-panel"
                  title={t('app.view.layoutSettings.title')}
                >
                  {t('app.view.layoutSettings.label')}
                </button>

                <button
                  className={`toolbar-btn${syncHighlight ? ' toolbar-btn--active' : ''}`}
                  onClick={() => setSyncHighlight(s => !s)}
                  disabled={isPerkinsMode}
                  aria-pressed={syncHighlight}
                  title={t('app.view.syncHighlight.title')}
                >
                  {t('app.view.syncHighlight.label')}
                </button>

                <button
                  className="theme-toggle"
                  onClick={cycleTheme}
                  aria-label={t('app.view.theme.cycleAriaLabel', { theme, nextTheme: t(nextThemeLabelKey[theme]) })}
                  title={t('app.view.theme.cycleTitle')}
                >
                  {t(nextThemeLabelKey[theme])}
                </button>
              </div>
            )}

            {activeTab === 'languages-codes' && (
              <div className="toolbar">
                <label className="toolbar-label" htmlFor="table-select">
                  {t('app.languages.table.label')}
                </label>
                <select
                  id="table-select"
                  className="table-select"
                  value={selectedTable}
                  onChange={(e) => setSelectedTable(e.target.value)}
                  disabled={isPerkinsMode}
                  title={t('app.languages.table.title')}
                  aria-label={t('app.languages.table.ariaLabel')}
                >
                  {TABLE_GROUPS.map((group) => (
                    <optgroup key={group.group} label={group.group}>
                      {group.tables.map((table) => (
                        <option key={table.file} value={table.file}>
                          {table.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>

                <label className="toolbar-label" htmlFor="language-select" style={{ marginInlineStart: '0.5rem' }}>
                  {t('app.languages.language.label')}
                </label>
                <select
                  id="language-select"
                  className="language-select"
                  value={uiLocale}
                  onChange={(e) => handleLanguageChange(e.target.value as UiLocaleId)}
                  title={t('app.languages.language.label')}
                  aria-label={t('app.languages.language.ariaLabel')}
                >
                  {UI_LOCALES.map((locale) => (
                    <option key={locale.id} value={locale.id}>
                      {locale.nativeLabel}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  className={`toolbar-btn${autoPairTable ? ' toolbar-btn--active' : ''}`}
                  onClick={handleAutoPairToggle}
                  aria-pressed={autoPairTable}
                  style={{ marginInlineStart: '0.5rem' }}
                  title={autoPairTable ? t('app.languages.autoPair.on.title') : t('app.languages.autoPair.off.title')}
                  aria-label={autoPairTable ? t('app.languages.autoPair.on.label') : t('app.languages.autoPair.off.label')}
                >
                  {autoPairTable ? t('app.languages.autoPair.on.label') : t('app.languages.autoPair.off.label')}
                </button>
              </div>
            )}

            {activeTab === 'graphics' && (
              <div className="toolbar">
                <button
                  className={`toolbar-btn${
                    showGraphicsEditor && graphicsInitialSection === 'math'
                      ? ' toolbar-btn--active'
                      : ''
                  }`}
                  onClick={() => {
                    setGraphicsInitialSection('math');
                    setShowGraphicsEditor(true);
                  }}
                  disabled={isPerkinsMode}
                  title={t('app.tools.graphicsMath.title')}
                  aria-label={t('app.tools.graphicsMath.ariaLabel')}
                >
                  {t('app.tools.graphicsMath.label')}
                </button>

                <button
                  className={`toolbar-btn${
                    showGraphicsEditor && graphicsInitialSection === 'shapes'
                      ? ' toolbar-btn--active'
                      : ''
                  }`}
                  onClick={() => {
                    setGraphicsInitialSection('shapes');
                    setShowGraphicsEditor(true);
                  }}
                  disabled={isPerkinsMode}
                  title={t('app.tools.graphicsShapes.title')}
                  aria-label={t('app.tools.graphicsShapes.ariaLabel')}
                >
                  {t('app.tools.graphicsShapes.label')}
                </button>

                <button
                  className={`toolbar-btn${
                    showGraphicsEditor && graphicsInitialSection === 'drawing'
                      ? ' toolbar-btn--active'
                      : ''
                  }`}
                  onClick={() => {
                    setGraphicsInitialSection('drawing');
                    setShowGraphicsEditor(true);
                  }}
                  disabled={isPerkinsMode}
                  title={t('app.tools.graphicsDrawing.title')}
                  aria-label={t('app.tools.graphicsDrawing.ariaLabel')}
                >
                  {t('app.tools.graphicsDrawing.label')}
                </button>

                <button
                  className={`toolbar-btn${showTableEditor ? ' toolbar-btn--active' : ''}`}
                  onClick={() => setShowTableEditor(s => !s)}
                  disabled={isPerkinsMode}
                  title={t('app.tools.table.title')}
                  aria-label={t('app.tools.table.ariaLabel')}
                >
                  {t('app.tools.table.label')}
                </button>

                <button
                  className="toolbar-btn"
                  onClick={() => setShowStlExportDialog(true)}
                  disabled={isPerkinsMode}
                  title={t('app.tools.stl.title')}
                  aria-label={t('app.tools.stl.ariaLabel')}
                >
                  {t('app.tools.stl.label')}
                </button>
              </div>
            )}

            {activeTab === 'tools' && (
              <div className="toolbar">
                <button
                  className={`toolbar-btn${isPerkinsMode ? ' toolbar-btn--active' : ''}`}
                  onClick={() => setIsPerkinsMode(s => !s)}
                  aria-pressed={isPerkinsMode}
                  title={t('app.tools.perkins.title')}
                >
                  {t('app.tools.perkins.label')}
                </button>

                <button
                  className={`toolbar-btn${showAlphabetGenerator ? ' toolbar-btn--active' : ''}`}
                  onClick={() => setShowAlphabetGenerator(s => !s)}
                  disabled={isPerkinsMode}
                  title={t('app.tools.alphabet.title')}
                  aria-label={t('app.tools.alphabet.ariaLabel')}
                >
                  {t('app.tools.alphabet.label')}
                </button>

                <button
                  className={`toolbar-btn${isMusicBrailleMode ? ' toolbar-btn--active' : ''}`}
                  onClick={() => {
                    setIsMusicBrailleMode((s) => {
                      const next = !s;
                      if (next) {
                        // Prefer locked imported BRF when leaving literary lock;
                        // otherwise normalize whatever is in the left pane.
                        const locked =
                          literarySourceModeRef.current === 'importedLocked' ||
                          literarySourceModeRef.current === 'brailleEditing';
                        const source =
                          locked && importedBrailleRef.current
                            ? importedBrailleRef.current
                            : inputTextRef.current;
                        const candidate = normalizeBrfBuffer(source);
                        setInputText(candidate);
                        setFileContent(candidate);
                        setLiterarySourceMode('none');
                        setShowBackTranslatedEditModal(false);
                        importedBrailleRef.current = '';
                        openMusicGuideIfFirstTime();
                      }
                      return next;
                    });
                  }}
                  disabled={isPerkinsMode}
                  title={t('app.tools.musicMode.title')}
                  aria-label={t('app.tools.musicMode.ariaLabel')}
                  aria-pressed={isMusicBrailleMode}
                >
                  {t('app.tools.musicMode.label')}
                </button>

                <button
                  className={`toolbar-btn${showMusicBrailleGuide ? ' toolbar-btn--active' : ''}`}
                  onClick={() => setShowMusicBrailleGuide(true)}
                  disabled={isPerkinsMode}
                  title={t('app.tools.musicGuide.title')}
                  aria-haspopup="dialog"
                >
                  {t('app.tools.musicGuide.label')}
                </button>

                <button
                  className={`toolbar-btn${showMusicBrailleAudit ? ' toolbar-btn--active' : ''}`}
                  onClick={() => setShowMusicBrailleAudit(true)}
                  disabled={isPerkinsMode || !isMusicBrailleMode || !inputText.trim()}
                  title={t('app.tools.auditBrf.title')}
                  aria-label={t('app.tools.auditBrf.ariaLabel')}
                  aria-expanded={showMusicBrailleAudit}
                >
                  {t('app.tools.auditBrf.label')}
                </button>

                <button
                  className={`toolbar-btn${showGradingPrintLayoutDialog ? ' toolbar-btn--active' : ''}`}
                  onClick={() => setShowGradingPrintLayoutDialog(true)}
                  disabled={!inputText.trim() || isPerkinsMode || !workerReady || !translatedText}
                  title={t('app.tools.grading.title')}
                  aria-label={t('app.tools.grading.ariaLabel')}
                  aria-expanded={showGradingPrintLayoutDialog}
                >
                  {t('app.tools.grading.label')}
                </button>

                <span className="toolbar-label" style={{ margin: '0 0.5rem' }}>
                  {t('app.tools.uebMathHint')}
                </span>
                <button
                  className={`toolbar-btn${showWordDocGenerator ? ' toolbar-btn--active' : ''}`}
                  onClick={() => setShowWordDocGenerator((open) => !open)}
                  title={t('app.tools.wordDoc.title')}
                  aria-label={t('app.tools.wordDoc.ariaLabel')}
                  aria-expanded={showWordDocGenerator}
                >
                  {t('app.tools.wordDoc.label')}
                </button>

                <button
                  className={`toolbar-btn${showAiDocument ? ' toolbar-btn--active' : ''}`}
                  onClick={() => setShowAiDocument((open) => !open)}
                  title={t('app.tools.aiDocument.title')}
                  aria-haspopup="dialog"
                  aria-expanded={showAiDocument}
                >
                  {t('app.tools.aiDocument.label')}
                </button>

                <button
                  className="toolbar-btn"
                  id="ai-prompt-btn"
                  onClick={() => {
                    const promptText = t('app.tools.copyAiPrompt.promptText');
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                      navigator.clipboard.writeText(promptText);
                    } else {
                      const textArea = document.createElement("textarea");
                      textArea.value = promptText;
                      document.body.appendChild(textArea);
                      textArea.focus();
                      textArea.select();
                      try {
                        document.execCommand('copy');
                      } catch (err) {
                        console.error('Fallback format copy failed', err);
                      }
                      document.body.removeChild(textArea);
                    }
                    setCopyAiPromptDone(true);
                    announceStatus(t('app.tools.copyAiPrompt.copiedAnnouncement'));
                    window.setTimeout(() => setCopyAiPromptDone(false), 2000);
                  }}
                  title={t('app.tools.copyAiPrompt.title')}
                >
                  {copyAiPromptDone ? t('app.tools.copied') : t('app.tools.copyAiPrompt.label')}
                </button>
              </div>
            )}

            {activeTab === 'help' && (
              <div className="toolbar">
                <button
                  className="toolbar-btn guide-btn"
                  onClick={() => setShowWelcome(true)}
                  aria-label={t('app.help.userGuide.ariaLabel')}
                  title={t('app.help.userGuide.title')}
                >
                  {t('app.help.userGuide.label')}
                </button>

                <button
                  className="toolbar-btn guide-btn"
                  onClick={() => setShowMusicBrailleGuide(true)}
                  title={t('app.tools.musicGuide.title')}
                  aria-haspopup="dialog"
                >
                  {t('app.tools.musicGuide.label')}
                </button>

                <button
                  className="toolbar-btn guide-btn"
                  onClick={() => setShowPrivacyPolicy(true)}
                  aria-label={t('app.help.privacy.ariaLabel')}
                  title={t('app.help.privacy.title')}
                >
                  {t('app.help.privacy.label')}
                </button>

                <a
                  href="https://buymeacoffee.com/grahamthetvi"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="toolbar-btn tip-me-btn"
                  title={t('app.help.tipMe.title')}
                  aria-label={t('app.help.tipMe.ariaLabel')}
                >
                  {t('app.help.tipMe.label')}
                </a>

                <span className="toolbar-version" style={{ marginInlineStart: 'auto', alignSelf: 'center', paddingInlineEnd: '1rem', fontSize: '0.8rem', opacity: 0.6 }}>
                  {t('app.help.build', { buildNumber: import.meta.env.VITE_GITHUB_BUILD_NUMBER || 'dev' })}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Compact export / print bars — full-width rows below the toolbar */}
        {showExport && (
          <div className="header-print-bar" id="export-panel">
            <ExportPanel
              onDownloadBrf={handleDownloadBrf}
              onEmailBrf={handleEmailBrf}
              onDownloadPrintLayout={handleDownloadPrintLayoutText}
              onOpenAudio={() => setShowAudioExport(true)}
              canDownloadBrf={Boolean(literaryBrfSource)}
              canEmailBrf={Boolean(literaryBrfSource)}
              canDownloadPrintLayout={Boolean(inputText.trim()) && workerReady && Boolean(translatedText) && literarySourceMode !== 'brailleEditing'}
              canExportAudio={Boolean(inputText.trim()) && literarySourceMode !== 'brailleEditing'}
              mp3Exporting={mp3Exporting}
              mp3ExportStatus={mp3ExportStatus}
              emailBrfFallbackUrl={emailBrfFallbackUrl}
              onDismissEmailBrfFallback={() => setEmailBrfFallbackUrl(null)}
              disabled={isPerkinsMode}
            />
          </div>
        )}
        {showPrint && (
          <div className="header-print-bar" id="print-panel">
            <PrintPanel
              brf={formattedBrfForPrint || literaryBrfSource}
              bridgeConnected={bridgeConnected}
              useWebUSB={useWebUSB}
              compact
              cellsPerRow={pageSettings.cellsPerRow}
              linesPerPage={pageSettings.linesPerPage}
              viewPlusLeftPadCells={pageSettings.viewPlusLeftPadCells}
              onViewPlusLeftPadCellsChange={cells => setPageSettings(s => ({ ...s, viewPlusLeftPadCells: cells }))}
              viewPlusPaddingApplies={pageSettings.paperFormat === 'us-letter'}
              brfBusy={isLoading}
              layoutFitted={isFittedLayout(pageSettings)}
              onDriverLayout={handleDriverLayout}
              onExport={() => markExported(sessionId)}
            />
          </div>
        )}
      </header>

      {compactViewport.compact && (
        <div
          className="compact-pane-switch"
          role="group"
          aria-label={t('app.compact.paneSwitchLabel')}
        >
          <button
            type="button"
            aria-pressed={compactPane === 'text'}
            className={`compact-pane-switch__btn${compactPane === 'text' ? ' compact-pane-switch__btn--active' : ''}`}
            onClick={() => setCompactPane('text')}
          >
            {t('app.compact.text')}
          </button>
          <button
            type="button"
            aria-pressed={compactPane === 'both'}
            className={`compact-pane-switch__btn${compactPane === 'both' ? ' compact-pane-switch__btn--active' : ''}`}
            onClick={() => setCompactPane('both')}
          >
            {t('app.compact.both')}
          </button>
          <button
            type="button"
            aria-pressed={compactPane === 'preview'}
            className={`compact-pane-switch__btn${compactPane === 'preview' ? ' compact-pane-switch__btn--active' : ''}`}
            onClick={() => setCompactPane('preview')}
          >
            {t('app.compact.preview')}
          </button>
        </div>
      )}

      {/* ── Main two-pane layout ─────────────────────────────────────────── */}
      <main id="main-content" className="app-main" data-compact-pane={compactPane} tabIndex={-1}>
        {/* Left pane: text editor */}
        <section className="editor-pane" aria-labelledby="editor-pane-title">
          <div className="pane-title-row">
            <h2 id="editor-pane-title" className="pane-title" style={{ margin: 0 }}>
              {t('app.panes.textInput.title')}
            </h2>
            <button
              className="layout-settings-btn"
              onClick={handleInsertPageBreak}
              title={t('app.pageBreak.title')}
              aria-label={t('app.pageBreak.ariaLabel')}
            >
              {t('app.pageBreak.label')}
            </button>
          </div>
          {literarySourceMode === 'brailleEditing' && (
            <p className="toolbar-label" style={{ margin: '0 0 0.5rem', fontSize: '0.8rem', opacity: 0.85 }}>
              {t('app.panes.textInput.brailleEditHint')}
            </p>
          )}
          {literarySourceMode === 'importedLocked' && (
            <p className="toolbar-label" style={{ margin: '0 0 0.5rem', fontSize: '0.8rem', opacity: 0.85 }}>
              {t('app.panes.textInput.importedLockedHint')}
            </p>
          )}
          {literarySourceMode === 'printEditing' && (
            <p className="toolbar-label" style={{ margin: '0 0 0.5rem', fontSize: '0.8rem', opacity: 0.85 }}>
              {t('app.panes.textInput.printUnlockedHint')}
            </p>
          )}
          
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <Editor
              ref={editorRef}
              onTextChange={handleTextChange}
              monacoTheme={monacoThemeMap[theme]}
              value={fileContent}
              cellsPerRow={pageSettings.cellsPerRow}
              onScrollPercentageChange={handleEditorScroll}
              onSelectionChange={setActiveWordRange}
              onCursorOffsetChange={setMusicCursorCharIndex}
              readOnly={literarySourceMode === 'importedLocked'}
              onAttemptEdit={handleAttemptEditWhileLocked}
              sixKeyInput={literarySourceMode === 'brailleEditing'}
              fontSize={editorFontSize}
              ariaLabel={
                literarySourceMode === 'brailleEditing'
                  ? t('app.panes.textInput.editorAriaLabelBraille')
                  : t('app.panes.textInput.editorAriaLabel')
              }
            />
          </div>
        </section>

        {/* Right pane: braille preview + print panel */}
        <div className="side-pane" id="braille-output" tabIndex={-1}>
          {isPerkinsMode ? (
            <PerkinsViewer rawText={inputText} />
          ) : (
            <section
              className="brf-preview"
              aria-labelledby="brf-preview-title"
            >
              {/* Pane title row with settings toggle */}
              <div className="pane-title-row">
                <h2 className="pane-title">
                  <span id="brf-preview-title">
                    {isMusicBrailleMode
                      ? t('app.musicPlayer.previewTitle')
                      : t('app.panes.brfPreview.title')}
                  </span>
                  {!isMusicBrailleMode && isLoading && translatedText && (
                    <span className="preview-loading">{t('app.panes.brfPreview.translatingSuffix')}</span>
                  )}
                </h2>
                {brfPages.length > 1 && (
                  <div
                    className="preview-page-navigation"
                    role="group"
                    aria-label={t('app.pageNav.groupLabel')}
                    style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    <button
                      className="layout-settings-btn"
                      onClick={() => scrollToPage(currentPreviewPage - 2)}
                      disabled={currentPreviewPage <= 1}
                      title={t('app.pageNav.prev.title')}
                      aria-label={t('app.pageNav.prev.ariaLabel')}
                    >
                      {t('app.pageNav.prev.symbol')}
                    </button>
                    <span className="toolbar-label" style={{ fontSize: '0.75rem', minWidth: '70px', textAlign: 'center', userSelect: 'none' }}>
                      {t('app.pageNav.pageOf', { current: currentPreviewPage, total: brfPages.length })}
                    </span>
                    <button
                      className="layout-settings-btn"
                      onClick={() => scrollToPage(currentPreviewPage)}
                      disabled={currentPreviewPage >= brfPages.length}
                      title={t('app.pageNav.next.title')}
                      aria-label={t('app.pageNav.next.ariaLabel')}
                    >
                      {t('app.pageNav.next.symbol')}
                    </button>
                  </div>
                )}
              </div>

              {/* Page layout settings panel */}
              {showPageSettings && (
                <div
                  id="page-settings-panel"
                  className="page-settings-panel"
                  role="region"
                  aria-labelledby="page-settings-title"
                >
                  <h3 id="page-settings-title" className="visually-hidden">{t('app.view.layoutSettings.label')}</h3>
                  <div
                    className="layout-presets"
                    role="group"
                    aria-label={t('app.layoutSettings.presets.groupLabel')}
                    style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}
                  >
                    <button
                      type="button"
                      className={`toolbar-btn ${pageSettings.paperFormat === 'us-letter' ? 'toolbar-btn--active' : ''}`}
                      aria-pressed={pageSettings.paperFormat === 'us-letter'}
                      onClick={() =>
                        setPageSettings(s => ({
                          ...s,
                          cellsPerRow: 32,
                          linesPerPage: 25,
                          paperFormat: 'us-letter',
                        }))
                      }
                      title={t('app.layoutSettings.presets.usLetter.title')}
                    >
                      {t('app.layoutSettings.presets.usLetter.label')}
                    </button>
                    <button
                      type="button"
                      className={`toolbar-btn ${pageSettings.paperFormat === 'wide' ? 'toolbar-btn--active' : ''}`}
                      aria-pressed={pageSettings.paperFormat === 'wide'}
                      onClick={() =>
                        setPageSettings(s => ({
                          ...s,
                          cellsPerRow: 40,
                          linesPerPage: 25,
                          paperFormat: 'wide',
                        }))
                      }
                      title={t('app.layoutSettings.presets.wideTractor.title')}
                    >
                      {t('app.layoutSettings.presets.wideTractor.label')}
                    </button>
                    <button
                      type="button"
                      className={`toolbar-btn ${pageSettings.paperFormat === 'custom' ? 'toolbar-btn--active' : ''}`}
                      aria-pressed={pageSettings.paperFormat === 'custom'}
                      style={{ cursor: 'default' }}
                      title={t('app.layoutSettings.presets.custom.title')}
                    >
                      {t('app.layoutSettings.presets.custom.label')}
                    </button>
                  </div>
                  <label className="settings-field">
                    <span>{t('app.layoutSettings.cellsPerRow.label')}</span>
                    <input
                      type="number"
                      min={10}
                      max={100}
                      value={pageSettings.cellsPerRow}
                      onChange={handleCellsChange}
                      aria-label={t('app.layoutSettings.cellsPerRow.ariaLabel')}
                    />
                  </label>
                  <label className="settings-field">
                    <span>{t('app.layoutSettings.linesPerPage.label')}</span>
                    <input
                      type="number"
                      min={5}
                      max={50}
                      value={pageSettings.linesPerPage}
                      onChange={handleLinesChange}
                      aria-label={t('app.layoutSettings.linesPerPage.ariaLabel')}
                    />
                  </label>
                  <label className="settings-field">
                    <input
                      type="checkbox"
                      checked={pageSettings.showPageNumbers || false}
                      onChange={(e) => setPageSettings(s => ({ ...s, showPageNumbers: e.target.checked }))}
                      aria-label={t('app.layoutSettings.showPageNums.ariaLabel')}
                    />
                    <span>{t('app.layoutSettings.showPageNums.label')}</span>
                  </label>

                  <div
                    className="paragraph-format-block"
                    role="group"
                    aria-labelledby="paragraph-format-heading"
                  >
                    <h4 id="paragraph-format-heading" className="paragraph-format-heading">{t('app.layoutSettings.paragraphFormat.heading')}</h4>
                    <p className="settings-hint paragraph-format-note">
                      {t('app.layoutSettings.paragraphFormat.note')}
                    </p>
                    <div className="paragraph-matrix">
                      <div className="paragraph-matrix-corner" aria-hidden="true" />
                      {[1, 2, 3, 4, 5].map((run) => (
                        <div key={`col-${run}`} className="paragraph-matrix-colhead" aria-hidden="true">
                          {run}
                        </div>
                      ))}
                      {[1, 2, 3, 4, 5].map((first) => (
                        <Fragment key={`row-${first}`}>
                          <div className="paragraph-matrix-rowhead" aria-hidden="true">{t('app.layoutSettings.paragraphFormat.rowHead', { n: first })}</div>
                          {[1, 2, 3, 4, 5].map((run) => {
                            const active =
                              pageSettings.paragraphFirstLineStartCell === first &&
                              pageSettings.paragraphRunoverStartCell === run;
                            return (
                              <button
                                key={`${first}-${run}`}
                                type="button"
                                className={`paragraph-matrix-cell${active ? ' paragraph-matrix-cell--active' : ''}`}
                                aria-label={t('app.layoutSettings.paragraphFormat.matrixCellAriaLabel', { first, run })}
                                aria-pressed={active}
                                onClick={() =>
                                  setPageSettings((s) => ({
                                    ...s,
                                    paragraphFirstLineStartCell: first,
                                    paragraphRunoverStartCell: run,
                                  }))
                                }
                              >
                                {t('app.layoutSettings.paragraphFormat.cellLabel', { first, run })}
                              </button>
                            );
                          })}
                        </Fragment>
                      ))}
                    </div>
                    <div className="paragraph-format-quick">
                      <span className="paragraph-format-quick-label">{t('app.layoutSettings.paragraphFormat.quickLabel')}</span>
                      <button
                        type="button"
                        className="toolbar-btn"
                        onClick={() =>
                          setPageSettings((s) => ({
                            ...s,
                            paragraphFirstLineStartCell: 1,
                            paragraphRunoverStartCell: 1,
                          }))
                        }
                      >
                        {t('app.layoutSettings.paragraphFormat.quickFlush')}
                      </button>
                      <button
                        type="button"
                        className="toolbar-btn"
                        onClick={() =>
                          setPageSettings((s) => ({
                            ...s,
                            paragraphFirstLineStartCell: 3,
                            paragraphRunoverStartCell: 5,
                          }))
                        }
                      >
                        {t('app.layoutSettings.paragraphFormat.quickLiterary')}
                      </button>
                      <button
                        type="button"
                        className="toolbar-btn"
                        onClick={handleApplyIndentToSelection}
                        disabled={
                          isPerkinsMode ||
                          isMusicBrailleMode ||
                          literarySourceMode === 'importedLocked' ||
                          literarySourceMode === 'brailleEditing' ||
                          !inputText.trim()
                        }
                        title={t('app.layoutSettings.paragraphFormat.applyToSelectionTitle')}
                        aria-label={t('app.layoutSettings.paragraphFormat.applyToSelectionAria')}
                      >
                        {t('app.layoutSettings.paragraphFormat.applyToSelection')}
                      </button>
                    </div>
                    <p className="settings-hint paragraph-format-note">
                      {t('app.layoutSettings.paragraphFormat.selectionNote')}
                    </p>
                  </div>

                  <p className="settings-hint">
                    {t('app.layoutSettings.sizeHint')}
                  </p>

                  <div className="viewplus-layout-block" role="group" aria-labelledby="embosser-padding-heading">
                    <h4 id="embosser-padding-heading" className="viewplus-layout-heading">{t('app.layoutSettings.embosserPadding.heading')}</h4>
                    <p className="viewplus-layout-note">
                      {t('app.layoutSettings.embosserPadding.note')}
                    </p>
                    <label className="settings-field">
                      <span>{t('app.layoutSettings.embosserPadding.leftPadding.label')}</span>
                      <input
                        type="number"
                        min={-80}
                        max={80}
                        value={pageSettings.viewPlusLeftPadCells}
                        onChange={handleViewPlusPadChange}
                        aria-label={t('app.layoutSettings.embosserPadding.leftPadding.ariaLabel')}
                      />
                    </label>
                    <p className="settings-hint viewplus-padding-hint">
                      {t('app.layoutSettings.embosserPadding.appliedHint')}
                    </p>
                    <label className="settings-field">
                      <span>{t('app.layoutSettings.embosserPadding.quickPreset.label')}</span>
                      <select
                        key={viewPlusPresetKey}
                        className="viewplus-preset-select"
                        aria-label={t('app.layoutSettings.embosserPadding.quickPreset.ariaLabel')}
                        defaultValue=""
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === 'max') {
                            setPageSettings(s => ({ ...s, viewPlusLeftPadCells: VIEW_PLUS_LEFT_PAD_PRESETS.max }));
                          } else if (v === 'rogue') {
                            setPageSettings(s => ({ ...s, viewPlusLeftPadCells: VIEW_PLUS_LEFT_PAD_PRESETS.rogue }));
                          } else if (v === 'premier') {
                            setPageSettings(s => ({ ...s, viewPlusLeftPadCells: VIEW_PLUS_LEFT_PAD_PRESETS.premier }));
                          } else if (v === 'embraille') {
                            setPageSettings(s => ({ ...s, viewPlusLeftPadCells: VIEW_PLUS_LEFT_PAD_PRESETS.embraille }));
                          } else if (v === 'none') {
                            setPageSettings(s => ({ ...s, viewPlusLeftPadCells: VIEW_PLUS_LEFT_PAD_PRESETS.none }));
                          }
                          if (v) setViewPlusPresetKey(k => k + 1);
                        }}
                      >
                        <option value="">{t('app.layoutSettings.embosserPadding.quickPreset.placeholder')}</option>
                        <option value="none">{t('app.layoutSettings.embosserPadding.quickPreset.none')}</option>
                        <option value="max">{t('app.layoutSettings.embosserPadding.quickPreset.viewPlusMax')}</option>
                        <option value="rogue">{t('app.layoutSettings.embosserPadding.quickPreset.viewPlusRogue')}</option>
                        <option value="premier">{t('app.layoutSettings.embosserPadding.quickPreset.viewPlusPremier')}</option>
                        <option value="embraille">{t('app.layoutSettings.embosserPadding.quickPreset.viewPlusEmBraille')}</option>
                      </select>
                    </label>
                  </div>

                  <div className="display-settings-block" role="group" aria-labelledby="braille-display-heading">
                    <h4 id="braille-display-heading" className="display-settings-heading">{t('app.layoutSettings.brailleDisplay.heading')}</h4>
                    <label className="settings-field">
                      <span>{t('app.layoutSettings.brailleDisplay.displaySize.label')}</span>
                      <input
                        type="range"
                        min={14}
                        max={36}
                        value={brailleSize}
                        onChange={(e) => setBrailleSize(parseInt(e.target.value, 10))}
                        aria-label={t('app.layoutSettings.brailleDisplay.displaySize.ariaLabel')}
                      />
                      <span className="settings-value-label">{t('app.layoutSettings.brailleDisplay.displaySize.valueSuffix', { px: previewBrailleSize })}</span>
                    </label>
                    {previewBrailleSize < brailleSize && (
                      <p className="settings-hint">
                        {t('app.layoutSettings.brailleDisplay.displaySize.fittedHint', {
                          px: previewBrailleSize,
                          preferred: brailleSize,
                        })}
                      </p>
                    )}
                    <label className="settings-field">
                      <input
                        type="checkbox"
                        checked={brailleCellVariant === 'dots'}
                        onChange={(e) => setBrailleCellVariant(e.target.checked ? 'dots' : 'unicode')}
                        aria-label={t('app.layoutSettings.brailleDisplay.cellStyle.ariaLabel')}
                      />
                      <span>{t('app.layoutSettings.brailleDisplay.cellStyle.label')}</span>
                    </label>
                    {brailleCellVariant === 'dots' && (
                      <label className="settings-field">
                        <input
                          type="checkbox"
                          checked={showEmptyDots}
                          onChange={(e) => setShowEmptyDots(e.target.checked)}
                          aria-label={t('app.layoutSettings.brailleDisplay.showEmptyDots.ariaLabel')}
                        />
                        <span>{t('app.layoutSettings.brailleDisplay.showEmptyDots.label')}</span>
                      </label>
                    )}
                    {brailleCellVariant === 'dots' && showEmptyDots && (
                      <label className="settings-field">
                        <span>{t('app.layoutSettings.brailleDisplay.emptyDotSize.label')}</span>
                        <input
                          type="range"
                          min={2.0}
                          max={5.0}
                          step={0.1}
                          value={inactiveDotSize}
                          onChange={(e) => setInactiveDotSize(parseFloat(e.target.value))}
                          aria-label={t('app.layoutSettings.brailleDisplay.emptyDotSize.ariaLabel')}
                        />
                        <span className="settings-value-label">{t('app.layoutSettings.brailleDisplay.emptyDotSize.value', { px: inactiveDotSize.toFixed(1) })}</span>
                      </label>
                    )}
                  </div>
                </div>
              )}

              {/* Progress bar for chunked large-document translation */}
              {isLoading && progress > 0 && progress < 100 && (
                <div
                  className="progress-bar-wrap"
                  role="progressbar"
                  aria-valuenow={progress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={t('app.panes.translating', { progress })}
                >
                  <div className="progress-bar-fill" style={{ width: `${progress}%` }} />
                  <span className="progress-label">{progress}%</span>
                </div>
              )}

              {error && !isMusicBrailleMode && (
                <p className="translation-error" role="alert">
                  {t('app.layoutSettings.translationErrorPrefix', { error })}
                </p>
              )}

              {isMusicBrailleMode && (
                <MusicPlayerControls
                  playbackState={musicPlayback}
                  score={musicScore}
                  onPlay={() => playMusic()}
                  onPlayFromMusicStart={() => playMusic({ from: 'music' })}
                  onPause={pauseMusic}
                  onStop={stopMusic}
                  onBpmChange={setMusicBpm}
                  restClicksEnabled={restClicksEnabled}
                  onRestClicksChange={setRestClicksEnabled}
                  onStepPrev={stepMusicPrev}
                  onStepNext={stepMusicNext}
                  playFromCursor={musicPlayFromCursor}
                  onPlayFromCursorChange={setMusicPlayFromCursor}
                  musicStartCharIndex={musicStartCharIndex}
                  documentBrf={musicBrfSource}
                  disabled={isPerkinsMode}
                />
              )}
              {isMusicBrailleMode ? <MusicDebugPanel /> : null}

              {/* Music Braille preview (source-index preserving for playback highlight) */}
              {isMusicBrailleMode && musicPreviewLines && musicPreviewLines.some((l) => l.length > 0) ? (
                <MusicBraillePreview
                  ref={musicPreviewRef}
                  lines={musicPreviewLines}
                  brailleSize={previewBrailleSize}
                  inactiveDotSize={inactiveDotSize}
                  showEmptyDots={showEmptyDots}
                  cellVariant={brailleCellVariant}
                  activeCharIndex={musicPlayback.activeCharIndex}
                  onScrollPercentage={handlePreviewScrollPercentage}
                  ariaLabel={t('app.musicPlayer.previewAriaLabel')}
                  pageLabel={t('app.musicPlayer.previewPageLabel')}
                />
              ) : /* Paginated Word-like braille output */
              brfPages.length > 0 ? (
                <BraillePreviewPages
                  ref={brfPagesRef}
                  pages={brfPages}
                  brailleSize={previewBrailleSize}
                  inactiveDotSize={inactiveDotSize}
                  showEmptyDots={showEmptyDots}
                  cellVariant={brailleCellVariant}
                  linesPerPage={pageSettings.linesPerPage}
                  cellsPerRow={pageSettings.cellsPerRow}
                  activeWordRange={activeBrfWordRange}
                  onScrollPercentage={handlePreviewScrollPercentage}
                  onActivePageChange={handleActivePageChange}
                  ariaLabel={t('app.layoutSettings.braillePreviewAriaLabel')}
                  skipTrailingPageNumbers={Boolean(pageSettings.showPageNumbers)}
                />
              ) : (
                <p className="brf-placeholder" aria-live="polite">
                  {isMusicBrailleMode
                    ? t('app.musicPlayer.placeholder')
                    : workerReady
                      ? t('app.layoutSettings.placeholders.typeToSee')
                      : t('app.layoutSettings.placeholders.loading')}
                </p>
              )}
            </section>
          )}

        </div>
      </main>

      {/* ── Status bar ───────────────────────────────────────────────────── */}
      <StatusBar
        bridgeConnected={bridgeConnected}
        bridgeUpdateAvailable={bridgeUpdateAvailable}
        useWebUSB={useWebUSB}
        brfLength={canonicalBrfAscii.length}
        wordCount={wordCount}
        charCount={charCount}
        isLoading={isLoading}
        progress={progress}
        announcement={musicIntakeAnnouncement}
      />
      <WebUsbDebugPanel />

      {/* ── Graphic Generator Modal ──────────────────────────────────────────── */}
      {showGraphicsEditor && (
        <GraphicGeneratorModal
          key={graphicsInitialSection}
          mathCode={mathCode}
          onMathCodeChange={setMathCode}
          defaultCellsPerRow={pageSettings.cellsPerRow}
          defaultLinesPerPage={pageSettings.linesPerPage}
          brailleTable={selectedTable}
          initialSection={graphicsInitialSection}
          onInsert={(brf) => {
            editorRef.current?.insertTextAtCursor(brf);
            setShowGraphicsEditor(false);
          }}
          onClose={() => setShowGraphicsEditor(false)}
        />
      )}

      {showAlphabetGenerator && (
        <AlphabetGeneratorModal
          onInsert={(text) => {
            editorRef.current?.insertTextAtCursor(text);
            setShowAlphabetGenerator(false);
          }}
          onClose={() => setShowAlphabetGenerator(false)}
        />
      )}

      {showWordDocGenerator && (
        <WordDocGeneratorModal
          onInsertText={(text) => {
            setShowWordDocGenerator(false);
            void (async () => {
              await waitForFlag(() => workerReadyRef.current, 20000);
              setLiterarySourceMode('none');
              importedBrailleRef.current = '';
              setShowBackTranslatedEditModal(false);
              setIsMusicBrailleMode(false);
              setInputText(text);
              setFileContent(text);
              setImportError(null);
              announceStatus(t('app.file.import.success'));
              translate(text, selectedTable, mathCode, pageSettings.cellsPerRow);
            })();
          }}
          onClose={() => setShowWordDocGenerator(false)}
        />
      )}

      {showAiDocument && (
        <AiDocumentModal
          brailleTable={selectedTable}
          mathCode={mathCode}
          cellsPerRow={pageSettings.cellsPerRow}
          linesPerPage={pageSettings.linesPerPage}
          onInsert={(text) => {
            editorRef.current?.insertTextAtCursor(text);
            setShowAiDocument(false);
            announceStatus(t('aiDocument.inserted'));
          }}
          onClose={() => setShowAiDocument(false)}
        />
      )}

      {showTableEditor && (
        <TableEditorModal
          brailleTable={selectedTable}
          mathCode={mathCode}
          cellsPerRow={pageSettings.cellsPerRow}
          onInsert={(text) => {
            editorRef.current?.insertTextAtCursor(text);
            setShowTableEditor(false);
          }}
          onClose={() => setShowTableEditor(false)}
        />
      )}

      {showMusicBrailleGuide && (
        <MusicBrailleGuideModal
          onInsertIntoEditor={(text) => {
            editorRef.current?.insertTextAtCursor(text);
            handleMusicBrailleGuideClose();
            setActiveTab('file');
          }}
          onClose={handleMusicBrailleGuideClose}
        />
      )}

      {showMusicBrailleAudit && (
        <MusicBrailleAuditModal
          brfText={
            isMusicBrailleMode
              ? musicBrfSource || inputText
              : inputText
          }
          onClose={() => setShowMusicBrailleAudit(false)}
          onJumpToChar={(charIndex) => {
            setShowMusicBrailleAudit(false);
            setActiveTab('file');
            requestAnimationFrame(() => {
              editorRef.current?.setCursorOffset(charIndex);
            });
          }}
          onApplyFixes={(correctedBrf) => {
            setInputText(correctedBrf);
            setFileContent(correctedBrf);
            setIsMusicBrailleMode(true);
            setLiterarySourceMode('none');
            setShowMusicBrailleAudit(false);
            setActiveTab('file');
          }}
        />
      )}

      {/* ── First-visit welcome / onboarding modal ────────────────────── */}
      {showWelcome && <WelcomeModal onClose={handleWelcomeClose} isFirstVisit={!hasSeenWelcome} />}
      {showPrivacyPolicy && <PrivacyPolicyModal onClose={handlePrivacyPolicyClose} />}

      {showStlExportDialog && (
        <StlExportDialog
          onClose={() => setShowStlExportDialog(false)}
          pageCount={brfPages.length}
          unicodePages={brfPages}
          buildBase={stlBuildBase}
          disabled={!literaryBrfSource || isPerkinsMode}
          printText={inputText}
          selectedTable={selectedTable}
          mathCode={mathCode}
        />
      )}

      {showAudioExport && (
        <AudioExportDialog
          open={showAudioExport}
          onClose={() => {
            if (!mp3Exporting) {
              setShowAudioExport(false);
              setMp3ExportError(null);
            }
          }}
          engine={ttsEngine}
          onEngineChange={handleTtsEngineChange}
          onExport={() => { void handleDownloadMp3(); }}
          exporting={mp3Exporting}
          exportStatus={mp3ExportStatus}
          exportError={mp3ExportError}
          canExport={Boolean(inputText.trim()) && !isPerkinsMode}
        />
      )}

      {showGradingPrintLayoutDialog && (
        <GradingPrintLayoutDialog
          onClose={() => setShowGradingPrintLayoutDialog(false)}
          onDownload={handleDownloadGradingPrintLayoutText}
          gradingSheetOnAllPages={gradingSheetOnAllPages}
          onGradingSheetOnAllPagesChange={setGradingSheetOnAllPages}
          disabled={!inputText.trim() || isPerkinsMode || !workerReady || !translatedText}
        />
      )}

      {/* ── Drafts Modal ───────────────────────────────────────── */}
      {showDrafts && !isChecking && (
        <RestoreModal
          sessions={drafts}
          onRestore={handleRestoreSession}
          onDiscardItem={handleDiscardSessionItem}
          onDiscardAll={handleDiscardAllSessions}
          onClose={() => setShowDrafts(false)}
        />
      )}

      {showBackTranslatedEditModal && (
        <BackTranslatedEditModal
          onClose={() => setShowBackTranslatedEditModal(false)}
          onEditPrint={handleEditPrintFromBackTranslate}
          onEditBraille={handleEditBrailleFromBackTranslate}
        />
      )}
    </div>
  );
}
