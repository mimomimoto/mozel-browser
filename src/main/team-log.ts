// The record of each lead's team: what the lead told its children, what they reported, what they said to each other,
// and what the user said in the team's chat. Stored in the profile, a few hundred notes per team, read by the score's
// routes and the team chat. A team's notes are removed with its lead.

import { randomUUID } from 'node:crypto';
import { NOTE_TEXT_MAX, noteFrom, TEAM_NOTES_MAX, type TeamNote } from '../shared/team.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';

export class TeamLog {
  private notes: TeamNote[] = [];
  private readonly saver = new DebouncedSaver(200);
  private readonly deps: { file: string; changed: (lead: string) => void; now?: () => number };

  constructor(deps: { file: string; changed: (lead: string) => void; now?: () => number }) {
    this.deps = deps;
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.deps.file);
    const kept = raw && typeof raw === 'object' && Array.isArray((raw as { notes?: unknown }).notes) ? (raw as { notes: unknown[] }).notes : [];
    this.notes = kept.map(noteFrom).filter((note): note is TeamNote => note !== null);
  }

  async shutdown(): Promise<void> {
    await this.saver.flush();
  }

  /** A team's notes, oldest first. */
  of(lead: string): TeamNote[] {
    return this.notes.filter((note) => note.lead === lead).map((note) => ({ ...note, to: [...note.to] }));
  }

  add(note: Omit<TeamNote, 'id' | 'at'> & { at?: number }): TeamNote {
    const made: TeamNote = { ...note, id: randomUUID(), at: note.at ?? (this.deps.now ?? Date.now)(), to: [...note.to], text: note.text.replace(/\r\n?/g, '\n').trim().slice(0, NOTE_TEXT_MAX) };
    this.notes.push(made);
    // A full team drops its oldest notes.
    const ours = this.notes.filter((one) => one.lead === made.lead);
    if (ours.length > TEAM_NOTES_MAX) {
      const drop = new Set(ours.slice(0, ours.length - TEAM_NOTES_MAX).map((one) => one.id));
      this.notes = this.notes.filter((one) => !drop.has(one.id));
    }
    this.touch(made.lead);
    return { ...made, to: [...made.to] };
  }

  /** Removes the team's notes when its lead is removed for good. */
  forget(lead: string): void {
    if (!this.notes.some((note) => note.lead === lead)) return;
    this.notes = this.notes.filter((note) => note.lead !== lead);
    this.touch(lead);
  }

  private touch(lead: string): void {
    this.saver.schedule(() => writeJsonFileAtomic(this.deps.file, { version: 1, notes: this.notes }));
    this.deps.changed(lead);
  }
}
