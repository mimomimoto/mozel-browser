// The record of each lead's team (shared/team.ts): what a lead said to its children after their task, what they
// reported, what they said to each other, and what the user said in the team's chat. Kept in the profile, a few hundred
// notes a team; read by the routes on the score and by the team's chat. A team's notes go with its lead.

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

  /** A team's notes, the oldest first. */
  of(lead: string): TeamNote[] {
    return this.notes.filter((note) => note.lead === lead).map((note) => ({ ...note, to: [...note.to] }));
  }

  add(note: Omit<TeamNote, 'id' | 'at'> & { at?: number }): TeamNote {
    const made: TeamNote = { ...note, id: randomUUID(), at: note.at ?? (this.deps.now ?? Date.now)(), to: [...note.to], text: note.text.replace(/\r\n?/g, '\n').trim().slice(0, NOTE_TEXT_MAX) };
    this.notes.push(made);
    // A team keeps its newest notes: the oldest of a full team give way.
    const ours = this.notes.filter((one) => one.lead === made.lead);
    if (ours.length > TEAM_NOTES_MAX) {
      const drop = new Set(ours.slice(0, ours.length - TEAM_NOTES_MAX).map((one) => one.id));
      this.notes = this.notes.filter((one) => !drop.has(one.id));
    }
    this.touch(made.lead);
    return { ...made, to: [...made.to] };
  }

  /** A lead put away for good takes its team's notes with it. */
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
