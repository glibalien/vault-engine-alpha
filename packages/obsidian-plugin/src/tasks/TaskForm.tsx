import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { WordsInput } from './WordsInput.js';
import type { NoteCandidate } from './candidates.js';
import { LinkPicker } from './LinkPicker.js';
import { canAdd, dayLink, fieldProblems, formProblems, linkedDay, type FormControl, type FormValues, type TaskFormModel } from './form-model.js';

/**
 * The task dialog's form (#814): the title, the fields the task kind has (form-model.ts decides
 * which and how), and the note's text. One form creates and edits. It holds what the user typed
 * until Save, and says what stops a save instead of saving half. For a note that is no task it is
 * the fields alone (`fieldsOnly`, #869).
 */

export interface TaskFormState { title: string; values: FormValues; body: string }

export interface TaskFormProps {
  mode: 'create' | 'edit';
  model: TaskFormModel;
  initial: TaskFormState;
  /** Only the fields can be changed: no title and no text. */
  fieldsOnly?: boolean;
  /** Notes to offer for a link field that links to `target`. */
  search(target: string | null, text: string): NoteCandidate[];
  /** Save. Resolves to null when saved, else to why not, in words, which the form shows. */
  onSave(state: TaskFormState): Promise<string | null>;
  onCancel(): void;
  onOpenNote?(): void;
  /** Hears whether the form holds changes not saved yet. */
  onDirty?(dirty: boolean): void;
  /** The dialog was asked to close with unsaved changes: the form asks whether to drop them. */
  askDiscard?: boolean;
  onDiscard?(): void;
  onKeep?(): void;
}

const asArray = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : value === '' || value === null || value === undefined ? [] : [String(value)];
const asString = (value: unknown): string => value === null || value === undefined ? '' : String(value);
/** A day as a date input takes it, or a day and time as a datetime-local input does. */
const dayInput = (raw: string): { type: 'date' | 'datetime-local'; value: string } => {
  const time = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(raw);
  return time ? { type: 'datetime-local', value: `${time[1]}T${time[2]}` } : { type: 'date', value: /^\d{4}-\d{2}-\d{2}/.exec(raw)?.[0] ?? '' };
};
/** A time written with its time zone (`…T01:00:00Z`, `…+02:00`). The boxes above hold a day or a
 *  local time: put through one, such a value would come back without its zone, on another day for
 *  some vaults. It is shown as it is and can be cleared; its note is the place to change it. */
const hasTimeZone = (raw: string): boolean => /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw.trim());

/** A text: one line, or several for one that started with line breaks, which a one-line box would drop. */
function TextBox({ label, value, set }: { label: string; value: string; set(next: string): void }): ReactNode {
  const [lines] = useState(value.includes('\n'));
  return lines
    ? <textarea className="vt-input vt-lines" aria-label={label} rows={3} value={value} onChange={e => set(e.target.value)} />
    : <input type="text" className="vt-input" aria-label={label} value={value} onChange={e => set(e.target.value)} />;
}

function Control({ control, value, set, search, onPending }: {
  control: FormControl; value: unknown; set(next: unknown): void; search: TaskFormProps['search']; onPending(pending: boolean): void;
}): ReactNode {
  switch (control.kind) {
    case 'choice': {
      const current = asString(value);
      // A value the note holds that the kind no longer lists stays selectable, so saving keeps it.
      const options = current !== '' && !control.options.includes(current) ? [...control.options, current] : control.options;
      return (
        <select className="vt-input dropdown" aria-label={control.label} value={current} onChange={e => set(e.target.value)}>
          {(!control.required || current === '') && <option value="">—</option>}
          {options.map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      );
    }
    case 'choices': {
      const picked = asArray(value);
      const options = [...control.options, ...picked.filter(item => !control.options.includes(item))];
      return (
        <span className="vt-checks" role="group" aria-label={control.label}>
          {options.map(option => (
            <label key={option} className="vt-check">
              <input type="checkbox" checked={picked.includes(option)} disabled={!picked.includes(option) && !canAdd(control, picked, option)}
                onChange={e => set(e.target.checked ? [...picked, option] : picked.filter(item => item !== option))} />
              {option}
            </label>
          ))}
        </span>
      );
    }
    case 'day': {
      const raw = asString(value);
      const day = control.linked ? linkedDay(raw) : null;
      const input: ReturnType<typeof dayInput> = control.linked ? { type: 'date', value: day ?? '' } : dayInput(raw);
      const asWritten = control.linked ? (raw !== '' && day === null ? 'This links to a note that is not named by a day.' : null)
        : hasTimeZone(raw) ? 'This time is written with its time zone.' : null;
      const written = (typed: string) => control.linked && typed !== '' ? dayLink(typed) : typed;
      return (
        <span className="vt-day">
          {asWritten !== null
            ? <input type="text" className="vt-input" aria-label={control.label} value={raw} readOnly
                title={`${asWritten} Change it in the note, or clear it here.`} />
            : <input type={input.type} className="vt-input" aria-label={control.label} value={input.value} onChange={e => set(written(e.target.value))} />}
          {raw !== '' && <button type="button" className="vt-clear clickable-icon" aria-label={`Clear ${control.label}`} onClick={() => set('')}>×</button>}
        </span>
      );
    }
    case 'link':
      return (
        <LinkPicker label={control.label} many={control.many} value={asArray(value)} search={text => search(control.target, text)}
          onChange={next => set(control.many ? next : next[0] ?? '')} />
      );
    case 'words':
      // Tags are written without their `#`, as Obsidian's own tags property holds them. In any
      // other list a `#` is part of the word (an issue number, say) and stays.
      return (
        <WordsInput label={control.label} value={asArray(value)} onChange={set} onPending={onPending}
          clean={text => control.field === 'tags' ? text.trim().replace(/^#/, '') : text.trim()} />
      );
    case 'yesno':
      return (
        <select className="vt-input dropdown" aria-label={control.label} value={asString(value)} onChange={e => set(e.target.value)}>
          <option value="">—</option><option value="yes">Yes</option><option value="no">No</option>
        </select>
      );
    case 'number':
      return <input type="text" inputMode="decimal" className="vt-input" aria-label={control.label} value={asString(value)} onChange={e => set(e.target.value)} />;
    default:
      return <TextBox label={control.label} value={asString(value)} set={set} />;
  }
}

export function TaskForm({ mode, model, initial, fieldsOnly = false, search, onSave, onCancel, onOpenNote, onDirty, askDiscard, onDiscard, onKeep }: TaskFormProps) {
  const [title, setTitle] = useState(initial.title);
  const [values, setValues] = useState<FormValues>(initial.values);
  // The values as of the last change, for a save in the same keystroke that made it (Ctrl+Enter in
  // a box that adds what was typed): the state itself is a render behind.
  const latest = useRef<FormValues>(initial.values);
  const setField = (field: string, next: unknown) => {
    latest.current = { ...latest.current, [field]: next };
    setValues(latest.current);
  };
  const [body, setBody] = useState(initial.body);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  // The list boxes that hold text typed and not yet added: unsaved, like any other change.
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const setFieldPending = (field: string, has: boolean) => setPending((prev) => {
    if (prev.has(field) === has) return prev;
    const next = new Set(prev);
    if (has) next.add(field); else next.delete(field);
    return next;
  });

  const start = useMemo(() => JSON.stringify(initial), [initial]);
  const dirty = pending.size > 0 || JSON.stringify({ title, values, body }) !== start;
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  useEffect(() => {
    // Without a title, the first field that opens nothing when it is focused, as a note picker does.
    (titleInput.current ?? form.current?.querySelector<HTMLElement>('select, textarea, input:not([role=combobox])'))?.focus();
    if (mode === 'create') titleInput.current?.select();
  }, [mode]);

  const save = async () => {
    if (saving) return;
    const held = latest.current;
    const problems = fieldsOnly ? fieldProblems(held, model, initial.values) : formProblems(title, held, model);
    if (problems.length > 0) { setProblem(problems.join(' ')); return; }
    setSaving(true);
    setProblem(null);
    try {
      const refused = await onSave({ title: title.trim(), values: held, body });
      if (refused !== null) setProblem(refused);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally { setSaving(false); }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); }
  };
  // A div, not a label: a field can hold several controls (boxes, a picker with its own buttons),
  // each of which names itself.
  const field = (control: FormControl) => (
    <div key={control.field} className={`vt-field vt-field-${control.kind}`}>
      <span className="vt-label">{control.label}</span>
      <Control control={control} value={values[control.field]} set={next => setField(control.field, next)} search={search}
        onPending={has => setFieldPending(control.field, has)} />
    </div>
  );

  return (
    <form ref={form} className="vt-form" onSubmit={e => { e.preventDefault(); void save(); }} onKeyDown={onKeyDown}>
      {/* Nothing can be changed while a save is on its way: what is saved is what the form shows. */}
      <fieldset className="vt-fields" disabled={saving}>
        {!fieldsOnly && (
          <input ref={titleInput} type="text" className="vt-title" aria-label="Title" placeholder="What needs doing?" value={title}
            onChange={e => setTitle(e.target.value)} />
        )}
        {model.top.length > 0 && <div className="vt-top">{model.top.map(field)}</div>}
        {model.rest.length > 0 && <div className="vt-rest">{model.rest.map(field)}</div>}
        {!fieldsOnly && (
          <label className="vt-field vt-field-body">
            <span className="vt-label">Details</span>
            <textarea className="vt-body" aria-label="Details" rows={6} value={body} onChange={e => setBody(e.target.value)} />
          </label>
        )}
      </fieldset>
      {problem !== null && <p className="vt-problem" role="alert">{problem}</p>}
      {askDiscard ? (
        <div className="vt-actions vt-discard" role="alertdialog" aria-label="Discard changes?">
          <span className="vt-discard-text">Close without saving your changes?</span>
          <button type="button" className="mod-warning" disabled={saving} onClick={onDiscard}>Discard</button>
          <button type="button" disabled={saving} onClick={onKeep}>Keep editing</button>
        </div>
      ) : (
        <div className="vt-actions">
          {onOpenNote && <button type="button" className="vt-open" disabled={saving} onClick={onOpenNote}>Open note</button>}
          <span className="vt-hint">Ctrl/Cmd+Enter saves</span>
          <button type="button" disabled={saving} onClick={onCancel}>Cancel</button>
          <button type="submit" className="mod-cta" disabled={saving}>{mode === 'create' ? 'Create task' : 'Save'}</button>
        </div>
      )}
    </form>
  );
}
