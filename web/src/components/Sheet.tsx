import { useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Icon } from './Icon';

/**
 * A pop-up that slides up from the bottom of the app (D67), closed with ×, Esc or a tap outside. Focus moves
 * into it on opening and back to whatever opened it on closing.
 */
export function Sheet({
  title,
  closeLabel,
  onClose,
  footer,
  bodyClassName,
  initialFocus,
  stillPage = false,
  children,
}: {
  title: string;
  closeLabel: string;
  onClose: () => void;
  /** Buttons along the bottom edge. */
  footer?: ReactNode;
  /** Extra classes for the scrolling body, e.g. "flush" for a chat that brings its own spacing. */
  bodyClassName?: string;
  /** What gets the focus on opening, e.g. the chosen day of a calendar; the × button when left out. */
  initialFocus?: RefObject<HTMLElement | null>;
  /**
   * Keeps the page behind from moving while the sheet is open (D119): it cannot be scrolled, and the focus moves
   * into the sheet and back to what opened it without scrolling anything.
   */
  stillPage?: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  const firstFocus = useRef(initialFocus);
  const still = useRef(stillPage);
  useLayoutEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!still.current) return;
    // A visible scrollbar's room stays, so the page does not shift sideways when it can no longer scroll. Without one,
    // keeping room for it would be what shifts the page.
    const root = document.documentElement;
    const before = { overflow: root.style.overflow, gutter: root.style.scrollbarGutter };
    if (window.innerWidth > root.clientWidth) root.style.scrollbarGutter = 'stable';
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = before.overflow;
      root.style.scrollbarGutter = before.gutter;
    };
  }, []);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const options = { preventScroll: still.current };
    const first = firstFocus.current?.current ?? closeButton.current;
    first?.focus(options);
    // Inside a short sheet, the first thing to focus may sit below the fold of its own scrolling body.
    if (still.current) first?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') close.current();
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus(options);
    };
  }, []);

  return (
    <div
      className="sheet-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close.current();
      }}
    >
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <span className="sheet-grab" aria-hidden="true" />
        <div className="sheet-head">
          <h2 id={titleId}>{title}</h2>
          <button ref={closeButton} type="button" className="iconbtn" aria-label={closeLabel} onClick={() => close.current()}>
            <Icon name="x" />
          </button>
        </div>
        <div className={`sheet-body ${bodyClassName ?? ''}`}>{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </div>
  );
}
