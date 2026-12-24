import { useEffect, useState } from 'react';

/** Reviewer verdicts on failed cases. Stored only in this browser (per-viewer working notes). */
export const NOTE_TAGS = [
  ['model_error', 'Real model error', '#c0603a'],
  ['label_wrong', 'Ground truth wrong', '#8173ba'],
  ['evaluator_strict', 'Evaluator too strict', '#d7a24a'],
  ['acceptable', 'Acceptable answer', '#29947a'],
  ['review', 'To review', '#64748b'],
] as const;
export type NoteTag = typeof NOTE_TAGS[number][0];
export interface CaseNote { tag: NoteTag | null; text: string; updated_at: string; model: string; cap: string; case: string }

const KEY = 'mcb-case-notes-v1';
const EVENT = 'mcb-case-notes';
export const noteKey = (model: string, cap: string, key: string) => `${model}|${cap}|${key}`;

function read(): Record<string, CaseNote> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, CaseNote>; } catch { return {}; }
}

export function saveNote(model: string, cap: string, key: string, patch: Partial<Pick<CaseNote, 'tag' | 'text'>>): void {
  const all = read();
  const id = noteKey(model, cap, key);
  const prev = all[id] as CaseNote | undefined;
  const next: CaseNote = { tag: prev?.tag ?? null, text: prev?.text ?? '', ...patch, model, cap, case: key, updated_at: new Date().toISOString() };
  if (!next.tag && !next.text.trim()) delete all[id]; else all[id] = next;
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* storage unavailable (private mode): the note cannot be kept */ }
  window.dispatchEvent(new Event(EVENT));
}

/** All notes, kept in sync across components and tabs. */
export function useCaseNotes(): Record<string, CaseNote> {
  const [notes, setNotes] = useState(read);
  useEffect(() => {
    const update = () => setNotes(read());
    window.addEventListener(EVENT, update);
    window.addEventListener('storage', update);
    return () => { window.removeEventListener(EVENT, update); window.removeEventListener('storage', update); };
  }, []);
  return notes;
}

export function notesCsv(notes: CaseNote[], label: (model: string) => string): string {
  const q = (v: unknown) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const tagName = (t: NoteTag | null) => NOTE_TAGS.find(x => x[0] === t)?.[1] ?? '';
  return [['configuration', 'model_signature', 'capability', 'case', 'verdict', 'note', 'updated_at'].join(','),
    ...notes.map(n => [label(n.model), n.model, n.cap, n.case, tagName(n.tag), n.text, n.updated_at].map(q).join(','))].join('\n');
}
