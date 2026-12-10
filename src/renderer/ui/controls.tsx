/** Small, dense controls. Everything is keyboard reachable and scrubbable where numeric. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties, type ButtonHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { parseColor, toHex } from '@core/color';
import { Icon } from './Icon';
import { store } from '../state/project';
import { keyLabel } from '../services/commands';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export { cx };

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'ghost' | 'danger'; icon?: string; small?: boolean };
export function Button({ variant = 'default', icon, small, className, children, ...rest }: BtnProps) {
  return (
    <button type="button" className={cx('btn', `btn-${variant}`, small && 'btn-sm', className)} {...rest}>
      {icon && <Icon name={icon} size={14} />}
      {children && <span>{children}</span>}
    </button>
  );
}

export function IconButton({ icon, tip, keys, active, className, size = 16, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: string; tip: string; keys?: string; active?: boolean; size?: number }) {
  return (
    <button type="button" aria-label={tip} aria-pressed={active} data-tip={keys ? `${tip}\u0000${keyLabel(keys)}` : tip} className={cx('ibtn', active && 'on', className)} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Checkbox({ checked, onChange, label, disabled, title }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean; title?: string }) {
  return (
    <label className={cx('check', disabled && 'disabled')} title={title}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="check-box">{checked && <Icon name="check" size={12} />}</span>
      {label != null && <span className="check-label">{label}</span>}
    </label>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cx('switch', disabled && 'disabled')}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch-track" />
      {label != null && <span className="check-label">{label}</span>}
    </label>
  );
}

export function Select<T extends string | number>({ value, options, onChange, className, style, disabled, title }: { value: T; options: { value: T; label: string; disabled?: boolean }[]; onChange: (v: T) => void; className?: string; style?: CSSProperties; disabled?: boolean; title?: string }) {
  return (
    <span className={cx('select', className)} style={style} title={title}>
      <select
        value={String(value)}
        disabled={disabled}
        onChange={(e) => {
          const o = options.find((x) => String(x.value) === e.target.value);
          if (o) onChange(o.value);
        }}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="chevronDown" size={12} />
    </span>
  );
}

export function TextField({ value, onCommit, placeholder, className, autoFocus, style, onEscape, selectOnFocus = true }: { value: string; onCommit: (v: string) => void; placeholder?: string; className?: string; autoFocus?: boolean; style?: CSSProperties; onEscape?: () => void; selectOnFocus?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className={cx('field', className)}
      style={style}
      value={v}
      placeholder={placeholder}
      autoFocus={autoFocus}
      spellCheck={false}
      onFocus={(e) => selectOnFocus && e.target.select()}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onCommit(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          (e.target as HTMLInputElement).blur();
        } else if (e.key === 'Escape') {
          // First Escape reverts an edit; with nothing to revert it falls through (e.g. closes the dialog).
          if (v !== value) e.preventDefault();
          setV(value);
          onEscape?.();
          requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
        }
        e.stopPropagation();
      }}
    />
  );
}

export interface NumberFieldProps {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Pixels of drag per step. */
  sensitivity?: number;
  precision?: number;
  unit?: string;
  format?: (v: number) => string;
  parse?: (s: string) => number | null;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  title?: string;
  defaultValue?: number;
  /** Group a drag into one undo step (default true). */
  gesture?: boolean;
  width?: number;
}

/** Number field: drag to scrub (Shift = fine, Alt = coarse), click to type, arrow keys to step. */
export function NumberField({ value, onChange, min = -Infinity, max = Infinity, step = 1, sensitivity = 2, precision, unit, format, parse, className, style, disabled, title, defaultValue, gesture = true, width }: NumberFieldProps) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const prec = precision ?? (step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step))));
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const fmt = (v: number) => (format ? format(v) : `${Number.isFinite(v) ? v.toFixed(prec) : '–'}${unit ?? ''}`);

  const onPointerDown = (e: React.PointerEvent) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    const el = ref.current!;
    const startX = e.clientX;
    const start = value;
    let moved = false;
    let g: string | null = null;
    el.setPointerCapture(e.pointerId);
    document.body.dataset.dragging = 'true';
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 3) return;
      if (!moved) {
        moved = true;
        if (gesture) g = store.beginGesture();
        el.requestPointerLock?.();
      }
      const mult = ev.shiftKey ? 0.1 : ev.altKey ? 10 : 1;
      const raw = start + ((ev.clientX - startX + accum) / sensitivity) * step * mult;
      const v = clamp(Number(raw.toFixed(Math.max(prec, ev.shiftKey ? prec + 1 : prec))));
      if (v !== value) onChange(v);
    };
    let accum = 0;
    const moveLocked = (ev: PointerEvent) => {
      if (document.pointerLockElement === el) {
        accum += ev.movementX;
        const mult = ev.shiftKey ? 0.1 : ev.altKey ? 10 : 1;
        const v = clamp(Number((start + (accum / sensitivity) * step * mult).toFixed(Math.max(prec, ev.shiftKey ? prec + 1 : prec))));
        onChange(v);
      } else move(ev);
    };
    const up = () => {
      el.removeEventListener('pointermove', moveLocked);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (document.pointerLockElement) document.exitPointerLock();
      delete document.body.dataset.dragging;
      if (g) store.endGesture();
      if (!moved) {
        setText(format ? format(value) : value.toFixed(prec));
        setEditing(true);
      }
    };
    el.addEventListener('pointermove', moveLocked);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const commit = () => {
    setEditing(false);
    let v: number | null = parse ? parse(text) : null;
    if (v == null) {
      const expr = text.replace(unit ?? '\u0000', '').trim();
      // allow simple arithmetic like "+10" or "*2"
      const rel = /^([+\-*/])\s*(-?\d*\.?\d+)$/.exec(expr);
      if (rel && !/^-\d/.test(expr)) {
        const n = Number(rel[2]);
        v = rel[1] === '+' ? value + n : rel[1] === '-' ? value - n : rel[1] === '*' ? value * n : n ? value / n : value;
      } else {
        const n = Number(expr);
        v = Number.isFinite(n) && expr !== '' ? n : null;
      }
    }
    if (v != null && Number.isFinite(v)) onChange(clamp(v));
  };

  if (editing)
    return (
      <input
        className={cx('field num editing', className)}
        style={{ ...style, width }}
        autoFocus
        value={text}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setEditing(false);
        }}
      />
    );
  return (
    <div
      ref={ref}
      role="spinbutton"
      tabIndex={disabled ? -1 : 0}
      aria-valuenow={value}
      title={title}
      className={cx('field num', disabled && 'disabled', className)}
      style={{ ...style, width }}
      onPointerDown={onPointerDown}
      onDoubleClick={() => defaultValue != null && onChange(defaultValue)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
          onChange(clamp(Number((value + (e.key === 'ArrowUp' ? 1 : -1) * step * mult).toFixed(prec + 1))));
        } else if (e.key === 'Enter') {
          setText(format ? format(value) : value.toFixed(prec));
          setEditing(true);
        }
      }}
    >
      <span className="tnum">{fmt(value)}</span>
    </div>
  );
}

/** Horizontal slider; double-click resets to default. */
export function Slider({ value, min, max, onChange, defaultValue, step, className, bipolar, style, disabled }: { value: number; min: number; max: number; onChange: (v: number) => void; defaultValue?: number; step?: number; className?: string; bipolar?: boolean; style?: CSSProperties; disabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const frac = (Math.min(max, Math.max(min, value)) - min) / (max - min || 1);
  const zero = bipolar ? (0 - min) / (max - min) : 0;
  const set = (clientX: number, fine: boolean, startV: number, startX: number) => {
    const r = ref.current!.getBoundingClientRect();
    let v = fine ? startV + ((clientX - startX) / r.width) * (max - min) * 0.1 : min + ((clientX - r.left) / r.width) * (max - min);
    if (step) v = Math.round(v / step) * step;
    onChange(Math.min(max, Math.max(min, v)));
  };
  return (
    <div
      ref={ref}
      className={cx('slider', disabled && 'disabled', className)}
      style={style}
      role="slider"
      tabIndex={0}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      onDoubleClick={() => defaultValue != null && onChange(defaultValue)}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0 || e.detail > 1) return;
        const el = ref.current!;
        el.setPointerCapture(e.pointerId);
        const g = store.beginGesture();
        const sx = e.clientX;
        const sv = value;
        if (!e.shiftKey) set(e.clientX, false, sv, sx);
        document.body.dataset.dragging = 'true';
        const mv = (ev: PointerEvent) => set(ev.clientX, ev.shiftKey, sv, sx);
        const up = () => {
          el.removeEventListener('pointermove', mv);
          el.removeEventListener('pointerup', up);
          delete document.body.dataset.dragging;
          if (g) store.endGesture();
        };
        el.addEventListener('pointermove', mv);
        el.addEventListener('pointerup', up);
      }}
      onKeyDown={(e) => {
        const d = (max - min) / (e.shiftKey ? 10 : 100);
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') onChange(Math.max(min, value - d));
        else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') onChange(Math.min(max, value + d));
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="slider-track">
        <div className="slider-fill" style={{ left: `${Math.min(zero, frac) * 100}%`, width: `${Math.abs(frac - zero) * 100}%` }} />
      </div>
      <div className="slider-thumb" style={{ left: `${frac * 100}%` }} />
    </div>
  );
}

/** Colour picker showing hex. Picking a colour keeps the current alpha, or makes a transparent colour opaque. */
export function ColorField({ value, onChange, title }: { value: string; onChange: (v: string) => void; title?: string }) {
  const c = parseColor(value) ?? { r: 0, g: 0, b: 0, a: 1 };
  const hex = toHex(c);
  return (
    <label className="colorfield" title={title}>
      <span className="swatch" style={{ background: hex }} />
      <input
        type="color"
        value={hex.slice(0, 7)}
        onChange={(e) => {
          const picked = parseColor(e.target.value);
          if (picked) onChange(toHex({ ...picked, a: c.a > 0 ? c.a : 1 }));
        }}
      />
      <span className="tnum">{hex.toUpperCase()}</span>
    </label>
  );
}

export function Segmented<T extends string>({ value, options, onChange, className }: { value: T; options: { value: T; label?: string; icon?: string; tip?: string }[]; onChange: (v: T) => void; className?: string }) {
  return (
    <div className={cx('segmented', className)} role="tablist">
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value} className={cx(o.value === value && 'on')} data-tip={o.tip} onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} size={14} />}
          {o.label && <span>{o.label}</span>}
        </button>
      ))}
    </div>
  );
}

/* ---------------- menus ---------------- */

export interface MenuItem {
  label?: string;
  keys?: string;
  icon?: string;
  run?: () => void;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
  separator?: boolean;
  submenu?: MenuItem[];
  heading?: boolean;
}

let openMenu: ((items: MenuItem[], x: number, y: number, opts?: { minWidth?: number; onClose?: () => void }) => void) | null = null;
export function showMenu(items: MenuItem[], x: number, y: number, opts?: { minWidth?: number; onClose?: () => void }) {
  openMenu?.(items, x, y, opts);
}
export function contextMenu(e: React.MouseEvent | MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  showMenu(items, e.clientX, e.clientY);
}

function MenuList({ items, x, y, close, minWidth, level = 0 }: { items: MenuItem[]; x: number; y: number; close: () => void; minWidth?: number; level?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [sub, setSub] = useState<{ i: number; x: number; y: number } | null>(null);
  const [focus, setFocus] = useState(-1);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let nx = x;
    let ny = y;
    if (nx + r.width > window.innerWidth - 4) nx = level ? x - r.width - (minWidth ?? 0) : window.innerWidth - r.width - 4;
    if (ny + r.height > window.innerHeight - 4) ny = Math.max(4, window.innerHeight - r.height - 4);
    setPos({ x: Math.max(4, nx), y: ny });
    if (level === 0) el.focus();
  }, [x, y, level, minWidth]);
  const actionable = items.map((it, i) => (!it.separator && !it.heading && !it.disabled ? i : -1)).filter((i) => i >= 0);
  return (
    <>
      <div
        ref={ref}
        className="menu"
        role="menu"
        tabIndex={-1}
        style={{ left: pos.x, top: pos.y, minWidth }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') close();
          else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const idx = actionable.indexOf(focus);
            const n = e.key === 'ArrowDown' ? actionable[(idx + 1) % actionable.length] : actionable[(idx - 1 + actionable.length) % actionable.length];
            setFocus(n ?? -1);
          } else if (e.key === 'Enter' && focus >= 0) {
            const it = items[focus];
            if (it.run) {
              close();
              it.run();
            }
          }
        }}
      >
        {items.map((it, i) =>
          it.separator ? (
            <div key={i} className="menu-sep" />
          ) : it.heading ? (
            <div key={i} className="menu-heading">
              {it.label}
            </div>
          ) : (
            <div
              key={i}
              role="menuitem"
              aria-disabled={it.disabled}
              className={cx('menu-item', it.disabled && 'disabled', it.danger && 'danger', focus === i && 'focus', sub?.i === i && 'open')}
              onPointerEnter={(e) => {
                setFocus(i);
                if (it.submenu?.length && !it.disabled) {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  setSub({ i, x: r.right, y: r.top - 4 });
                } else setSub(null);
              }}
              onClick={() => {
                if (it.disabled || it.submenu) return;
                close();
                it.run?.();
              }}
            >
              <span className="menu-check">{it.checked ? <Icon name="check" size={12} /> : it.icon ? <Icon name={it.icon} size={14} /> : null}</span>
              <span className="menu-label">{it.label}</span>
              {it.keys && <span className="menu-keys">{keyLabel(it.keys)}</span>}
              {it.submenu && <Icon name="chevronRight" size={12} />}
            </div>
          ),
        )}
      </div>
      {sub && !!items[sub.i]?.submenu?.length && !items[sub.i].disabled && <MenuList items={items[sub.i].submenu!} x={sub.x} y={sub.y} close={close} level={level + 1} minWidth={ref.current?.offsetWidth} />}
    </>
  );
}

export function MenuHost() {
  const [m, setM] = useState<{ items: MenuItem[]; x: number; y: number; minWidth?: number; onClose?: () => void } | null>(null);
  useEffect(() => {
    openMenu = (items, x, y, opts) => setM({ items, x, y, ...opts });
    return () => {
      openMenu = null;
    };
  }, []);
  useEffect(() => {
    if (!m) return;
    const close = (e: Event) => {
      if (e.target instanceof Node && (e.target as HTMLElement).closest?.('.menu')) return;
      m.onClose?.();
      setM(null);
    };
    const onBlur = () => {
      m.onClose?.();
      setM(null);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
  }, [m]);
  if (!m) return null;
  const close = () => {
    m.onClose?.();
    setM(null);
  };
  return createPortal(<MenuList items={m.items} x={m.x} y={m.y} close={close} minWidth={m.minWidth} />, document.body);
}

/* ---------------- tooltip ---------------- */

/** One shared tooltip for every element with a data-tip attribute. */
export function TooltipHost() {
  const [tip, setTip] = useState<{ text: string; keys?: string; x: number; y: number; below: boolean } | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let current: HTMLElement | null = null;
    let warm = 0;
    const over = (e: PointerEvent) => {
      const el = (e.target as HTMLElement).closest?.('[data-tip]') as HTMLElement | null;
      if (el === current) return;
      current = el;
      if (timer) clearTimeout(timer);
      if (!el) {
        if (tip) warm = Date.now();
        setTip(null);
        return;
      }
      const show = () => {
        if (!current || document.body.dataset.dragging) return;
        const [text, keys] = (current.dataset.tip ?? '').split('\u0000');
        if (!text) return;
        const r = current.getBoundingClientRect();
        const below = r.top < 60;
        setTip({ text, keys, x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, below });
      };
      timer = setTimeout(show, Date.now() - warm < 600 ? 60 : 550);
    };
    const hide = () => {
      if (timer) clearTimeout(timer);
      current = null;
      warm = Date.now();
      setTip(null);
    };
    window.addEventListener('pointerover', over);
    window.addEventListener('pointerdown', hide, true);
    window.addEventListener('wheel', hide, { passive: true });
    return () => {
      window.removeEventListener('pointerover', over);
      window.removeEventListener('pointerdown', hide, true);
      window.removeEventListener('wheel', hide);
    };
  }, []);
  const ref = useRef<HTMLDivElement>(null);
  const [dx, setDx] = useState(0);
  useLayoutEffect(() => {
    if (!tip || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const over = r.right - (window.innerWidth - 6);
    const under = 6 - r.left;
    setDx(over > 0 ? -over : under > 0 ? under : 0);
  }, [tip]);
  if (!tip) return null;
  return createPortal(
    <div ref={ref} className={cx('tooltip', tip.below && 'below')} style={{ left: tip.x + dx, top: tip.y }}>
      {tip.text}
      {tip.keys && <kbd>{tip.keys}</kbd>}
    </div>,
    document.body,
  );
}

/* ---------------- dialog ---------------- */

/** Open dialogs, innermost last: Escape closes the top one wherever focus is. */
const modalStack: { close: () => void }[] = [];
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || !modalStack.length) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  modalStack[modalStack.length - 1].close();
});

export function Modal({ title, onClose, children, footer, width = 520, className, closeOnBackdrop = true }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number | string; className?: string; closeOnBackdrop?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    // Focus a field only when the dialog asks for it; otherwise the dialog itself (no stray focus ring).
    const first = ref.current?.querySelector<HTMLElement>('[autofocus]');
    (first ?? ref.current)?.focus();
    const entry = { close: () => closeRef.current() };
    modalStack.push(entry);
    return () => {
      modalStack.splice(modalStack.indexOf(entry), 1);
      prev?.focus?.();
    };
  }, []);
  return createPortal(
    <div
      className="modal-backdrop"
      onPointerDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className={cx('modal', className)}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        style={{ width }}
      >
        <header className="modal-head">
          <h2>{title}</h2>
          <IconButton icon="close" tip="Close" className="modal-x" onClick={onClose} />
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/* ---------------- split pane ---------------- */

/** Resizable split. Sizes are fractions; persisted by the caller. */
export function Split({ dir, sizes, onSizes, children, min = 120, className }: { dir: 'row' | 'col'; sizes: number[]; onSizes: (s: number[]) => void; children: ReactNode[]; min?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const kids = children.filter(Boolean);
  const n = kids.length;
  const sz = sizes.length === n ? sizes : Array(n).fill(1 / n);
  return (
    <div ref={ref} className={cx('split', `split-${dir}`, className)}>
      {kids.map((child, i) => (
        <SplitCell key={i} size={sz[i]} last={i === n - 1}>
          {child}
          {i < n - 1 && (
            <div
              className="split-handle"
              onPointerDown={(e) => {
                e.preventDefault();
                const el = ref.current!;
                const r = el.getBoundingClientRect();
                const total = dir === 'row' ? r.width : r.height;
                const start = dir === 'row' ? e.clientX : e.clientY;
                const a0 = sz[i];
                const b0 = sz[i + 1];
                const h = e.currentTarget;
                h.setPointerCapture(e.pointerId);
                document.body.dataset.dragging = 'true';
                document.body.style.cursor = dir === 'row' ? 'col-resize' : 'row-resize';
                const mv = (ev: PointerEvent) => {
                  const d = ((dir === 'row' ? ev.clientX : ev.clientY) - start) / total;
                  const mf = min / total;
                  const a = Math.max(mf, Math.min(a0 + b0 - mf, a0 + d));
                  const next = [...sz];
                  next[i] = a;
                  next[i + 1] = a0 + b0 - a;
                  onSizes(next);
                };
                const up = () => {
                  h.removeEventListener('pointermove', mv);
                  h.removeEventListener('pointerup', up);
                  delete document.body.dataset.dragging;
                  document.body.style.cursor = '';
                };
                h.addEventListener('pointermove', mv);
                h.addEventListener('pointerup', up);
              }}
            />
          )}
        </SplitCell>
      ))}
    </div>
  );
}
function SplitCell({ size, children, last }: { size: number; children: ReactNode; last: boolean }) {
  return (
    <div className={cx('split-cell', last && 'last')} style={{ flex: `${size} 1 0` }}>
      {children}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <Icon name={icon} size={20} />}
      <div className="empty-title">{title}</div>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

export function Kbd({ k }: { k: string }) {
  return <kbd className="kbd">{keyLabel(k)}</kbd>;
}
