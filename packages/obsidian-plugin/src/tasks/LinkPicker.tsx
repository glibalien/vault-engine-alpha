import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { linkName } from '@vault/viz-ui';
import type { NoteCandidate } from './candidates.js';

/** A written link's target, without brackets or what it shows. */
const targetOf = (link: string): string => link.replace(/^\[\[/, '').replace(/\]\]$/, '').split('|')[0]!.trim();

/**
 * A link field of the task dialog (#814): the notes picked, each removable, and a box that lists
 * matching notes as the user types. Arrow keys move through the list, Enter picks; Enter on text no
 * note matches links to a note of that name, as typing `[[Name]]` in a note would.
 */
export function LinkPicker({ label, value, many, search, onChange }: {
  label: string;
  /** The links picked, as written (`[[Note]]`). */
  value: readonly string[];
  many: boolean;
  search(text: string): NoteCandidate[];
  onChange(next: string[]): void;
}) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const picked = new Set(value.map(targetOf));
  const options = open ? search(text).filter(option => !picked.has(targetOf(option.link))) : [];
  const active = Math.min(at, Math.max(options.length - 1, 0));

  const pick = (link: string) => {
    onChange(many ? [...value, link] : [link]);
    setText('');
    setAt(0);
    setOpen(many);
    if (many) input.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt(Math.min(active + 1, Math.max(options.length - 1, 0))); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(active - 1, 0)); }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      const option = options[active];
      const typed = text.trim();
      if (!open || (option === undefined && typed === '')) return;
      e.preventDefault();
      e.stopPropagation();
      pick(option?.link ?? `[[${typed}]]`);
    } else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    else if (e.key === 'Backspace' && text === '' && value.length > 0) onChange(value.slice(0, -1));
  };

  return (
    <div className="vt-links">
      {value.map(link => (
        <span key={link} className="vt-link" title={targetOf(link)}>
          {linkName(targetOf(link))}
          <button type="button" className="vt-link-x" aria-label={`Remove ${linkName(targetOf(link))}`}
            onClick={() => onChange(value.filter(other => other !== link))}>×</button>
        </span>
      ))}
      {(many || value.length === 0) && (
        <span className="vt-links-box">
          <input ref={input} type="text" className="vt-input" role="combobox" aria-label={label} aria-expanded={options.length > 0}
            aria-controls={listId} aria-autocomplete="list" value={text} placeholder="Find a note…"
            onChange={e => { setText(e.target.value); setOpen(true); setAt(0); }}
            onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKeyDown} />
          {options.length > 0 && (
            <ul id={listId} className="vt-options" role="listbox">
              {options.map((option, i) => (
                // mousedown, not click: the box loses focus (and closes the list) before a click lands.
                <li key={option.link} role="option" aria-selected={i === active} className={`vt-option${i === active ? ' is-active' : ''}`}
                  onMouseDown={e => { e.preventDefault(); pick(option.link); }}>
                  <span className="vt-option-name">{option.label}</span>
                  {option.folder !== '' && <span className="vt-option-folder">{option.folder}</span>}
                </li>
              ))}
            </ul>
          )}
        </span>
      )}
    </div>
  );
}
