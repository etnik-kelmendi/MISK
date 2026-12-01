import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PublicPlan } from '../../api/types';
import { Icon } from '../../components/Icon';
import { euro } from '../../lib/format';
import { CATEGORY_COLORS } from './categoryColors';

/** Letters typed within this time of each other look for one name. */
const TYPE_AHEAD_MS = 700;

function PlanLine({ plan }: { plan: PublicPlan }) {
  const { t } = useTranslation();
  const icon = plan.categoryIcon ?? 'leaf';
  const color = CATEGORY_COLORS[icon];
  return (
    <>
      <span className="ci plan-icon" style={{ background: color.bg, color: color.fg }} aria-hidden="true">
        <Icon name={icon} />
      </span>
      <span className="grow">
        <span className="b small block">{plan.name}</span>{' '}
        <span className="tiny muted block">{t('plans.from', { price: euro(plan.fromCents) })}</span>
      </span>
    </>
  );
}

/**
 * The plan dropdown of the Plan builder (D120): a select-only combobox whose list lies over the page and scrolls by
 * itself. The focus stays on the button; arrows, Home, End and typing move the marked plan, Enter or Space picks it.
 */
export function PlanPicker({ plans, value, onChange }: { plans: PublicPlan[]; value: string; onChange: (id: string) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const chosen = Math.max(
    0,
    plans.findIndex((plan) => plan.id === value),
  );
  const optionId = (index: number) => `${id}-option-${index}`;

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', outside);
    document.addEventListener('touchstart', outside);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('touchstart', outside);
    };
  }, [open]);

  // Only the list scrolls to the marked plan, never the page.
  useLayoutEffect(() => {
    const box = list.current;
    const option = box?.children[active];
    if (!open || !box || !(option instanceof HTMLElement)) return;
    if (option.offsetTop < box.scrollTop) box.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = option.offsetTop + option.offsetHeight - box.clientHeight;
    }
  }, [open, active]);

  function show(index = chosen) {
    setActive(index);
    setOpen(true);
  }

  function choose(index: number) {
    const plan = plans[index];
    setOpen(false);
    button.current?.focus({ preventScroll: true });
    if (plan && plan.id !== value) onChange(plan.id);
  }

  function typeAhead(key: string) {
    const now = Date.now();
    const text = (now - typed.current.at > TYPE_AHEAD_MS ? '' : typed.current.text) + key.toLowerCase();
    typed.current = { text, at: now };
    // The same letter again goes to the next plan starting with it.
    const search = [...text].every((letter) => letter === text[0]) ? (text[0] ?? '') : text;
    const from = open ? active : chosen;
    const order = plans.map((_, offset) => (from + offset + (search.length === 1 ? 1 : 0)) % plans.length);
    const match = order.find((index) => (plans[index]?.name ?? '').toLowerCase().startsWith(search));
    if (match !== undefined) show(match);
    else if (!open) show();
  }

  function onKeyDown(event: KeyboardEvent) {
    const last = plans.length - 1;
    const moves: Record<string, () => void> = {
      ArrowDown: () => (open ? setActive(Math.min(last, active + 1)) : show()),
      ArrowUp: () => (open ? setActive(Math.max(0, active - 1)) : show()),
      Home: () => show(0),
      End: () => show(last),
      Enter: () => (open ? choose(active) : show()),
      ' ': () => (open ? choose(active) : show()),
    };
    if (event.key === 'Tab') {
      setOpen(false);
    } else if (event.key === 'Escape') {
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (moves[event.key]) {
      event.preventDefault();
      moves[event.key]?.();
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      typeAhead(event.key);
    }
  }

  const current = plans[chosen];
  return (
    <div className="plan-picker" ref={wrap}>
      <span id={`${id}-label`} className="h-sm block">
        {t('subscribe.choosePlan')}
      </span>
      <button
        ref={button}
        type="button"
        role="combobox"
        className="plan-picker-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open ? optionId(active) : undefined}
        aria-labelledby={`${id}-label`}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        {current && <PlanLine plan={current} />}
        <Icon name="chevD" />
      </button>
      {open && (
        // Pressing in the list, also on its scrollbar, leaves the focus on the button.
        <ul
          ref={list}
          id={`${id}-list`}
          className="plan-picker-list"
          role="listbox"
          aria-labelledby={`${id}-label`}
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
        >
          {plans.map((plan, index) => (
            // The keyboard is handled on the button, which keeps the focus (aria-activedescendant).
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
            <li
              key={plan.id}
              id={optionId(index)}
              role="option"
              tabIndex={-1}
              aria-selected={index === chosen}
              className={index === active ? 'active' : ''}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(index)}
            >
              <PlanLine plan={plan} />
              {index === chosen && <Icon name="check" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
