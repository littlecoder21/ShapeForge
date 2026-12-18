import { useState, type KeyboardEvent } from 'react';

/**
 * A numeric text field you can actually edit: the text is kept as a draft while you type, so it can be emptied
 * (including a leading 0) and retyped. The value is committed on Enter, on blur and with the arrow keys; an empty or
 * invalid draft is simply discarded and the previous value comes back.
 */
export default function DraftNumber({ value, onCommit, min = -Infinity, max = Infinity, step = 1, integer = false, disabled, className, testId, label, id }: {
  value: number; onCommit: (value: number) => void; min?: number; max?: number; step?: number; integer?: boolean;
  disabled?: boolean; className?: string; testId?: string; label?: string; id?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, integer ? Math.round(n) : n));
  const shown = String(integer ? Math.round(value) : Number(value.toFixed(3)));
  const commit = (raw: string | null) => {
    setDraft(null);
    if (raw === null || raw.trim() === '') return;
    const parsed = parseFloat(raw.replace(',', '.'));
    if (Number.isFinite(parsed) && clamp(parsed) !== value) onCommit(clamp(parsed));
  };
  const bump = (direction: 1 | -1, big: boolean) => {
    const next = clamp(Math.round((value + direction * step * (big ? 10 : 1)) * 1000) / 1000);
    setDraft(null);
    if (next !== value) onCommit(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') { event.currentTarget.blur(); return; }
    if (event.key === 'Escape') { setDraft(null); event.currentTarget.blur(); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); bump(1, event.shiftKey); }
    if (event.key === 'ArrowDown') { event.preventDefault(); bump(-1, event.shiftKey); }
  };
  return <input id={id} className={className} type="text" inputMode={min >= 0 ? (integer ? 'numeric' : 'decimal') : undefined} autoComplete="off" disabled={disabled}
    value={draft ?? shown} aria-label={label} data-testid={testId}
    onFocus={event => event.currentTarget.select()} onChange={event => setDraft(event.target.value)} onBlur={() => commit(draft)} onKeyDown={onKeyDown} />;
}
