// What a program said last, read off its terminal screen. Programs that draw their own interface
// (Claude Code, Codex) keep an input area at the bottom; the last thing they said is the
// paragraph above it. When they ask with a menu, the menu's choices are read too, so that the
// reply strip can offer them. `readTurn` reads the whole turn the same way, from the user's own
// line down, for the sheet that opens from the strip. Pure;
// tests/excerpt.test.ts holds screens captured from the real programs
// (tests/fixtures/real-screens.json).

export interface ScreenChoice {
  label: string;
  /** The key that picks it at once when the menu is numbered ("1", "2", …), else null. */
  key: string | null;
}

export interface ScreenReading {
  /** What the program said last; for a menu, what it asks. '' when there is nothing to quote. */
  text: string;
  /** The choices of a menu that waits for an answer, in order. Empty when no menu is up. */
  choices: ScreenChoice[];
  /** The choice Enter confirms (the highlighted one); -1 when no menu is up. */
  selected: number;
}

/** Rows that are only frame: box drawing, block elements, braille art, rules made of dashes. */
const FRAME = /^[\s\u2500-\u259f\u2800-\u28ff\u23af\u2014=_~-]*$/;
/** A box's bottom edge and the top edge that opens it. */
const BOX_BOTTOM = /^\s*[╰└┗╚]/;
const BOX_TOP = /^\s*[╭┌┏╔]/;
/** A prompt glyph at the start of a row: an input line, the user's own line further up, or a menu's highlighted choice. */
const GLYPH = /^(\s*)([>❯›»▸▶➜])(\s+|$)/;
/** A numbered choice, with or without the glyph in front. */
const NUMBERED = /^\s*(?:[>❯›▸▶]\s*)?(\d{1,2})[.)]\s+\S/;
/** Marks that programs put in front of what they say or do. */
const BULLET = /^\s*[⏺●•✦◆▪]\s+/;
/**
 * Rows about the turn, not of it: a spinner glyph ("✻ Crunched for 2s · done 10:40"), a line that
 * starts with "<Verb> for <time>" ("Worked for 56s • 10:47"), or a note pushed to the right edge.
 */
const STATUS = /^\s*[✢✱✳\u2736-\u273d∗·]\s|^\s*(?:\S\s)?[A-Z][a-z]+ for \d+(?:m \d+)?[smh]\b|^\s{40,}\S/;
/** Under a menu: how to confirm or leave it ("Enter to confirm · Esc to cancel", "enter confirm · esc skip"). */
const MENU_HINT = /\b(confirm|cancel)\b/i;
/** How far up from the bottom an input area may begin, and how many rows a quoted paragraph may span. */
const FOOTER_ROWS = 16;
const PARAGRAPH_ROWS = 7;

function clean(row: string): string {
  // Side borders of a box and a banner's block glyphs are not text.
  return row
    .replace(/^\s*[│┃║]\s?/, '')
    .replace(/\s*[│┃║]\s*$/, '')
    .replace(/^[\s\u2580-\u259f]*[\u2580-\u259f]\s*/, '')
    .replace(/\s+$/, '');
}

function clip(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

const NOTHING: ScreenReading = { text: '', choices: [], selected: -1 };

/** The rows with what frames them taken off, where the input area begins, and the menu when one is up. */
function survey(screen: readonly string[], cols: number) {
  const rows = screen.map(clean);
  const blank = (i: number): boolean => rows[i]!.trim() === '';
  const quiet = (i: number): boolean => blank(i) || FRAME.test(rows[i]!) || STATUS.test(rows[i]!);
  const indent = (i: number): number => rows[i]!.length - rows[i]!.trimStart().length;
  /** Wrapped rows: a space between words; nothing between CJK characters or after a row filled to the edge. */
  const join = (from: number, to: number): string => {
    let out = '';
    for (let i = from; i <= to; i += 1) {
      const text = rows[i]!.trim();
      if (text === '' || FRAME.test(rows[i]!)) continue;
      const cjk = /[\u3001-\u9fff\uff00-\uffef]$/.test(out) && /^[\u3001-\u9fff\uff00-\uffef]/.test(text);
      const filled = cols > 0 && i > from && screen[i - 1]!.replace(/\s+$/, '').length >= cols;
      out += (out === '' || cjk || filled ? '' : ' ') + text;
    }
    return out;
  };

  let last = rows.length - 1;
  while (last >= 0 && blank(last)) last -= 1;
  if (last < 0) return null;
  const floor = Math.max(0, last - FOOTER_ROWS);

  // The input area: the lowest menu, prompt line or closed box near the bottom, with everything under it.
  let end = last;
  let inputArea = false;
  let choices: ScreenChoice[] = [];
  let selected = -1;
  for (let i = last; i >= floor; i -= 1) {
    const row = rows[i]!;
    const glyph = GLYPH.exec(row);
    if (glyph) {
      const menu = readMenu(i, glyph[0].length);
      if (menu) {
        ({ choices, selected } = menu);
        end = menu.top - 1;
      } else end = i - 1; // an input line
      inputArea = true;
      break;
    }
    if (BOX_BOTTOM.test(row)) {
      let top = i - 1;
      while (top >= floor && !BOX_TOP.test(rows[top]!)) top -= 1;
      if (top >= floor) {
        end = top - 1;
        inputArea = true;
        break;
      }
    }
  }

  /**
   * A menu around the highlighted row `at` (its text starts at column `col`): sibling rows at the
   * same column or numbered ones, deeper rows being the rest of a wrapped choice. It is a menu
   * only when its choices are numbered or a hint under it says how to confirm: a draft of several
   * lines in an input field looks the same otherwise.
   */
  function readMenu(at: number, col: number): { top: number; choices: ScreenChoice[]; selected: number } | null {
    const sibling = (i: number): boolean => !blank(i) && !FRAME.test(rows[i]!) && (NUMBERED.test(rows[i]!) || indent(i) === col);
    const more = (i: number): boolean => !blank(i) && !FRAME.test(rows[i]!) && !NUMBERED.test(rows[i]!) && indent(i) > col;
    let top = at;
    while (top - 1 >= 0 && (sibling(top - 1) || more(top - 1)) && !GLYPH.test(rows[top - 1]!)) top -= 1;
    while (top < at && more(top)) top += 1; // a block cannot start in the middle of a choice
    let bottom = at;
    while (bottom + 1 < rows.length && (sibling(bottom + 1) || more(bottom + 1)) && !GLYPH.test(rows[bottom + 1]!)) bottom += 1;
    const found: ScreenChoice[] = [];
    let chosen = -1;
    for (let i = top; i <= bottom; i += 1) {
      if (i !== at && more(i) && found.length > 0) {
        found[found.length - 1]!.label += ` ${rows[i]!.trim()}`;
        continue;
      }
      if (i === at) chosen = found.length;
      const text = (i === at ? rows[i]!.slice(col) : rows[i]!).trim();
      found.push({ label: text, key: /^(\d{1,2})[.)]\s/.exec(text)?.[1] ?? null });
    }
    if (found.length < 2) return null;
    const numbered = found.every((choice) => choice.key !== null);
    let hinted = false;
    for (let i = bottom + 1; i <= Math.min(rows.length - 1, bottom + 3); i += 1) hinted ||= MENU_HINT.test(rows[i]!);
    return numbered || hinted ? { top, choices: found, selected: chosen } : null;
  }

  return { rows, blank, quiet, indent, join, end, inputArea, choices, selected };
}

/**
 * Reads the screen (its rows, top to bottom). `cols` is the terminal's width when it is known: a
 * row filled to that edge was cut there by the program, so it joins the next one without a space.
 */
export function readScreen(screen: readonly string[], cols = 0, maxLength = 320): ScreenReading {
  const found = survey(screen, cols);
  if (!found) return NOTHING;
  const { rows, quiet, join, end, inputArea, choices, selected } = found;

  // Up over blank rows, frame and status rows to the paragraph, then to the row it starts on.
  const paragraphAbove = (below: number): { start: number; end: number } | null => {
    let e = below;
    while (e >= 0 && quiet(e)) e -= 1;
    if (e < 0) return null;
    let s = e;
    while (s > 0 && !quiet(s - 1) && !BULLET.test(rows[s]!) && !GLYPH.test(rows[s]!) && e - s < PARAGRAPH_ROWS) s -= 1;
    return { start: s, end: e };
  };

  const first = paragraphAbove(end);
  if (!first) return { text: '', choices, selected };

  if (choices.length > 0) {
    // What a menu asks: the nearest paragraph above it with a question mark, and what stands
    // between that and the choices (the command, the file). Not what the program did before.
    let from = first;
    let probe: { start: number; end: number } | null = first;
    for (let hops = 0; hops < 4 && probe; hops += 1) {
      if (BULLET.test(rows[probe.start]!) || GLYPH.test(rows[probe.start]!)) break;
      if (/[?？]/.test(join(probe.start, probe.end))) {
        from = probe;
        break;
      }
      probe = paragraphAbove(probe.start - 1);
    }
    const parts: string[] = [];
    for (let p: { start: number; end: number } | null = paragraphAbove(end); p && p.start >= from.start; p = paragraphAbove(p.start - 1)) parts.unshift(join(p.start, p.end));
    return { text: clip(parts.join(' ').replace(BULLET, ''), maxLength), choices, selected };
  }

  // The user's own line with nothing under it: the program has not said anything since.
  if (GLYPH.test(rows[first.start]!)) return NOTHING;
  // Above an input area, text without a mark is said only when a conversation stands above it
  // (the user's line, or a marked block). A banner or a list of tips on a fresh screen is not.
  if (inputArea && !BULLET.test(rows[first.start]!)) {
    let conversation = false;
    for (let i = first.start - 1; i >= 0 && !conversation; i -= 1) conversation = GLYPH.test(rows[i]!) || BULLET.test(rows[i]!);
    if (!conversation) return NOTHING;
  }
  return { text: clip(join(first.start, first.end).replace(BULLET, ''), maxLength), choices, selected };
}

/** The quote alone. */
export function screenExcerpt(screen: readonly string[], maxLength = 320): string {
  return readScreen(screen, 0, maxLength).text;
}

// ----- the whole turn ---------------------------------------------------------------------

/** One part of a turn, as it reads. */
export interface TurnBlock {
  /**
   * 'you': the user's own line, which opened the turn; 'said': what the program said; 'did': what
   * it did (a tool it ran, with what came back); 'asks': what stands above a menu that waits.
   */
  kind: 'you' | 'said' | 'did' | 'asks';
  /** Its lines: rows the program wrapped are one line again, its own line breaks are kept, a blank line parts paragraphs. */
  text: string;
}

export interface TurnReading {
  blocks: TurnBlock[];
  /** The user's own line was found: the turn is read from where it began. */
  opened: boolean;
}

/** A prompt glyph at the left edge with words after it: the user's own line. */
const YOU = /^[>❯›]\s+\S/;
/** The row a tool's result stands on (Claude Code: ⎿, Codex: └). */
const RESULT = /^\s*[⎿└]/;
/** A tool as Claude Code names it: "Write(note.txt)", "Bash(npm test)". */
const TOOL = /^[A-Z][A-Za-z]*\(/;
/** A note about something that was allowed (Codex: "✔ You approved codex to run …"). */
const ALLOWED = /^\s*✔\s+/;
/** A row that begins something of its own inside a paragraph: a list item, a mark, a result. */
const ITEM = /^\s*(?:[-*+•◦▪–]|\d{1,3}[.)]|[⏺●✦◆⎿└✔])\s/;
/** How much of a turn is kept: its end, when it is longer. */
const TURN_CHARS = 24_000;
const NO_TURN: TurnReading = { blocks: [], opened: false };

/**
 * Reads the turn that ends at the bottom of `screen`: from the user's own line (or from the
 * first row when it is not among them) down to the input area or the menu. `screen` may reach
 * back into what has scrolled away. `cols` is the terminal's width; `wrapped[i]` says that the
 * terminal itself broke row i off the row above it (a line longer than the screen is wide).
 *
 * Rows are joined into the lines they were written as only when that is known: the terminal
 * broke the line, or the next row's first word would not have fit on this one. Everything else
 * keeps its line breaks and its indentation, so code, lists and tables read as they were drawn.
 */
export function readTurn(screen: readonly string[], cols = 0, wrapped: readonly boolean[] = []): TurnReading {
  const found = survey(screen, cols);
  if (!found) return NO_TURN;
  const { rows, blank, indent, end, choices } = found;
  let start = -1;
  for (let i = end; i >= 0 && start === -1; i -= 1) if (YOU.test(rows[i]!)) start = i;

  // Paragraphs: rows that stand together between empty rows and rules. A line about the turn stands alone and is left out.
  const paragraphs: Array<{ from: number; to: number }> = [];
  for (let i = Math.max(0, start); i <= end; i += 1) {
    if (blank(i) || FRAME.test(rows[i]!)) continue;
    let to = i;
    while (to + 1 <= end && !blank(to + 1) && !FRAME.test(rows[to + 1]!)) to += 1;
    if (!(to === i && STATUS.test(rows[i]!))) paragraphs.push({ from: i, to });
    i = to;
  }

  const width = (i: number): number => screen[i]!.replace(/\s+$/, '').length;
  /** The lines of rows `from`..`to`, with `lead` columns of indentation taken off each. */
  const lines = (from: number, to: number, lead: number): string[] => {
    const out: string[] = [];
    for (let i = from; i <= to; i += 1) {
      const row = rows[i]!;
      const text = row.slice(Math.min(lead, indent(i)));
      const word = /^\S+/.exec(row.trimStart())?.[0] ?? '';
      const broken = i > from && wrapped[i] === true;
      // The program wrapped it: the first word of this row would not have fit at the end of the row above.
      const folded = i > from && !broken && cols > 0 && !ITEM.test(row) && width(i - 1) + 1 + word.length > cols - 2;
      if (!broken && !folded) {
        out.push(text);
        continue;
      }
      const before = out[out.length - 1]!;
      const cjk = /[\u3001-\u9fff\uff00-\uffef]$/.test(before) && /^[\u3001-\u9fff\uff00-\uffef]/.test(row.trimStart());
      // Cut in the middle of a word: the row reaches the edge, or stops a column or two short of it on a joint of a path or a name.
      const cut = width(i - 1) >= cols || (width(i - 1) >= cols - 2 && /[-/_]$/.test(before));
      out[out.length - 1] = before + (broken || cjk || cut ? '' : ' ') + row.trimStart();
    }
    return out;
  };

  const blocks: TurnBlock[] = [];
  const add = (kind: TurnBlock['kind'], text: string, join: boolean): void => {
    const lastBlock = blocks[blocks.length - 1];
    if (join && lastBlock && lastBlock.kind === kind) lastBlock.text += `\n\n${text}`;
    else blocks.push({ kind, text });
  };
  // Under the last marked block, what stands above a menu is its question (the command, the file, the reason).
  let lastMarked = -1;
  paragraphs.forEach((p, index) => {
    if (BULLET.test(rows[p.from]!) || YOU.test(rows[p.from]!)) lastMarked = index;
  });
  paragraphs.forEach((p, index) => {
    const first = rows[p.from]!;
    if (index === 0 && start !== -1) {
      add('you', lines(p.from, p.to, 2).join('\n').replace(/^[>❯›]\s+/, ''), false);
      return;
    }
    const mark = BULLET.exec(first) ?? ALLOWED.exec(first);
    if (mark) {
      // Without its mark; the rows under it stand as far in as the mark is wide.
      const body = lines(p.from, p.to, mark[0].length);
      body[0] = body[0]!.replace(BULLET, '').replace(ALLOWED, '');
      let tool = TOOL.test(body[0]) || ALLOWED.test(first);
      for (let i = p.from + 1; i <= p.to && !tool; i += 1) tool = RESULT.test(rows[i]!);
      add(tool ? 'did' : 'said', body.join('\n'), false);
      return;
    }
    let lead = Number.POSITIVE_INFINITY;
    for (let i = p.from; i <= p.to; i += 1) lead = Math.min(lead, indent(i));
    const text = lines(p.from, p.to, lead).join('\n');
    if (choices.length > 0 && index > lastMarked) add('asks', text, true);
    else {
      const before = blocks[blocks.length - 1];
      // Indented under a marked block: its next paragraph. After the user's line, a note about what was done; else plain words.
      if (before && before.kind !== 'you' && before.kind !== 'asks' && lead > 0) before.text += `\n\n${text}`;
      else add(before?.kind === 'you' && lead > 0 ? 'did' : 'said', text, true);
    }
  });

  // A very long turn keeps its end: that is where the answer is.
  let room = TURN_CHARS;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]!;
    if (block.text.length > room) {
      const kept = room > 200 ? [{ kind: block.kind, text: `…${block.text.slice(block.text.length - room)}` }] : [];
      return { blocks: [...kept, ...blocks.slice(i + 1)], opened: false };
    }
    room -= block.text.length;
  }
  return { blocks, opened: start !== -1 };
}
