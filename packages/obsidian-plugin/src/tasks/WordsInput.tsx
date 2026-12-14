import { useState, type KeyboardEvent } from 'react';

/**
 * A list of words in the task dialog (#814): tags, or any other list of text. Each item is shown
 * whole and removed whole, so an item that holds a comma stays one item. New ones are typed into
 * the box: Enter or a comma adds what was typed, and so does leaving the box.
 */
export function WordsInput({ label, value, clean, onChange, onPending }: {
  label: string;
  value: readonly string[];
  /** A typed word as it is kept: trimmed, and for tags without a leading `#`. */
  clean(text: string): string;
  onChange(next: string[]): void;
  /** Hears whether the box holds text not added yet: it is the user's too, and not to be lost unasked. */
  onPending?(pending: boolean): void;
}) {
  const [text, setTyped] = useState('');
  const setText = (next: string) => { setTyped(next); onPending?.(next.trim() !== ''); };
  /** Add what was typed (several, when separated by commas), without repeating an item. */
  const add = (typed: string) => {
    const next = [...value];
    for (const word of typed.split(',').map(clean)) if (word !== '' && !next.includes(word)) next.push(word);
    if (next.length !== value.length) onChange(next);
    setText('');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      if (text.trim() === '') return;
      // With Ctrl or Cmd the form saves in this same keystroke: the word is added first, and the
      // event goes on to the form. Alone, Enter only adds.
      add(text);
      if (!e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); }
    } else if (e.key === 'Backspace' && text === '' && value.length > 0) onChange(value.slice(0, -1));
  };
  return (
    <div className="vt-links">
      {value.map(word => (
        <span key={word} className="vt-link">
          {word}
          <button type="button" className="vt-link-x" aria-label={`Remove ${word}`} onClick={() => onChange(value.filter(other => other !== word))}>×</button>
        </span>
      ))}
      <span className="vt-links-box">
        <input type="text" className="vt-input" aria-label={label} placeholder="Add, then Enter" value={text}
          onChange={e => { if (e.target.value.includes(',')) add(e.target.value); else setText(e.target.value); }}
          onKeyDown={onKeyDown} onBlur={() => { if (text.trim() !== '') add(text); }} />
      </span>
    </div>
  );
}
