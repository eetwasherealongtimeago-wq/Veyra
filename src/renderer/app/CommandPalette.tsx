/** Command palette: type to run any command; shows its shortcut. */
import { useEffect, useMemo, useState } from 'react';
import { COMMANDS, inMode, keysFor, runCommand } from '../services/commands';
import { Kbd, cx } from '../ui/controls';
import { createPortal } from 'react-dom';

function score(label: string, q: string): number {
  const l = label.toLowerCase();
  if (!q) return 1;
  if (l.startsWith(q)) return 3;
  if (l.includes(q)) return 2;
  // subsequence match
  let i = 0;
  for (const ch of l) if (ch === q[i]) i++;
  return i === q.length ? 1 : 0;
}

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  useEffect(() => {
    const on = () => {
      setOpen(true);
      setQ('');
      setI(0);
    };
    window.addEventListener('veyra:palette', on);
    return () => window.removeEventListener('veyra:palette', on);
  }, []);
  const list = useMemo(
    () =>
      COMMANDS.filter((c) => c.id !== 'view.palette' && inMode(c))
        .map((c) => ({ c, s: score(`${c.group} ${c.label}`, q.toLowerCase()) + score(c.label, q.toLowerCase()) }))
        .filter((x) => x.s > 0 && (!x.c.enabled || x.c.enabled()))
        .sort((a, b) => b.s - a.s)
        .slice(0, 12),
    [q],
  );
  if (!open) return null;
  const run = (id: string) => {
    setOpen(false);
    requestAnimationFrame(() => runCommand(id));
  };
  return createPortal(
    <div className="modal-backdrop palette-backdrop" onPointerDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="palette" role="dialog" aria-label="Command palette">
        <input
          className="field palette-input"
          autoFocus
          placeholder="Type a command"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setI(0);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') setOpen(false);
            else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setI((x) => Math.min(list.length - 1, x + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setI((x) => Math.max(0, x - 1));
            } else if (e.key === 'Enter' && list[i]) run(list[i].c.id);
          }}
        />
        <div className="palette-list">
          {list.map(({ c }, n) => (
            <div key={c.id} className={cx('palette-item', n === i && 'on')} onPointerEnter={() => setI(n)} onClick={() => run(c.id)}>
              <span className="palette-group">{c.group}</span>
              <span className="palette-label">{c.label}</span>
              {keysFor(c.id)[0] && <Kbd k={keysFor(c.id)[0]} />}
            </div>
          ))}
          {!list.length && <div className="palette-none">No matching commands</div>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
