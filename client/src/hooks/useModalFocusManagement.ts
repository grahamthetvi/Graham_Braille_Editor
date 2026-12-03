import { useEffect } from 'react';

const MODAL_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'summary',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function openModals(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(MODAL_SELECTOR));
}

/** The most recently rendered modal is the one the user is working in. */
function topModal(): HTMLElement | null {
  const modals = openModals();
  return modals.length ? modals[modals.length - 1] : null;
}

function isVisible(el: HTMLElement): boolean {
  if (el.hidden) return false;
  if (el.closest('[aria-hidden="true"], [inert]')) return false;
  return el.getClientRects().length > 0;
}

function focusableIn(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisible);
}

/**
 * App-wide focus management for modal dialogs, so screen reader and keyboard
 * users are never "lost" when a dialog opens or closes:
 *
 * - When a modal dialog opens and focus is still outside it, focus moves into
 *   the dialog (first focusable control, or the dialog itself).
 * - Tab / Shift+Tab wrap inside the top-most open dialog instead of escaping
 *   to the page behind it.
 * - When the last dialog closes and focus would otherwise fall back to
 *   <body> (top of the page), focus returns to the control that opened it.
 *
 * Works with every component that renders `role="dialog" aria-modal="true"`,
 * so individual dialogs do not need their own trap code.
 */
export function useModalFocusManagement(): void {
  useEffect(() => {
    // Last element that had focus outside any modal: the dialog's opener.
    let lastOutsideFocus: HTMLElement | null = null;
    let hadModal = openModals().length > 0;
    let rafId: number | null = null;
    // Dialogs we have already handled, so focus is only moved on open.
    const seen = new WeakSet<HTMLElement>();

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || target === document.body) return;
      if (!target.closest(MODAL_SELECTOR)) lastOutsideFocus = target;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented) return;
      const modal = topModal();
      if (!modal) return;
      const items = focusableIn(modal);
      if (items.length === 0) {
        e.preventDefault();
        modal.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const inside = !!active && modal.contains(active);
      if (e.shiftKey) {
        if (!inside || active === first || active === modal) {
          e.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    const restoreFocus = () => {
      const active = document.activeElement;
      // Something (e.g. the editor after an insert) already took focus.
      if (active && active !== document.body) return;
      if (lastOutsideFocus && lastOutsideFocus.isConnected && isVisible(lastOutsideFocus)) {
        lastOutsideFocus.focus();
        return;
      }
      // Opener is gone (its toolbar tab was switched): fall back to the
      // selected toolbar tab so the user lands somewhere predictable.
      document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    };

    const moveFocusIntoModal = (modal: HTMLElement) => {
      const active = document.activeElement;
      if (active && modal.contains(active)) return;
      const target = focusableIn(modal)[0];
      if (target) {
        target.focus();
      } else {
        if (!modal.hasAttribute('tabindex')) modal.setAttribute('tabindex', '-1');
        modal.focus();
      }
    };

    const check = () => {
      rafId = null;
      const modal = topModal();
      if (modal) {
        if (!seen.has(modal)) {
          seen.add(modal);
          moveFocusIntoModal(modal);
        }
        hadModal = true;
      } else if (hadModal) {
        hadModal = false;
        restoreFocus();
      }
    };

    // Wait one frame so dialog components can set their own initial focus
    // (e.g. a Close or primary button) before we step in.
    const schedule = () => {
      if (rafId != null) return;
      rafId = requestAnimationFrame(check);
    };

    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });

    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      observer.disconnect();
      if (rafId != null) cancelAnimationFrame(rafId);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
