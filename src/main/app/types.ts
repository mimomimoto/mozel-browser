// The shapes the parts of bootstrap (main/app.ts and main/app/*.ts) share: what a chrome window holds besides its page,
// and what starting a conversation in a host takes.

import type { BrowserWindow } from 'electron';
import type { AgentAccess } from '../../shared/agent.ts';
import type { AgentHostId } from '../../shared/agent-hosts.ts';
import type { AiChoice } from '../../shared/mozel-ai.ts';
import type { AskView } from '../ask-view.ts';
import type { Asker } from '../asker.ts';
import type { ExtensionPopup } from '../extpopup.ts';
import type { FillView } from '../fill-view.ts';
import type { OverlayView } from '../overlay.ts';
import type { SheetSide, SheetWindow } from '../sheet-window.ts';
import type { TopReveal } from '../top-reveal.ts';

/** What a chrome window has besides its page (main/window-set.ts keeps it as the window's `parts`). */
export interface WindowParts {
  overlay: OverlayView;
  askView: AskView;
  asker: Asker<BrowserWindow>;
  fillView: FillView;
  extPopup: ExtensionPopup;
  /** The sidebars' sheets: a peeking sidebar is drawn in a child window of its own (main/sheet-window.ts). */
  sheets: Record<SheetSide, SheetWindow>;
  /** Focus mode's top row: when it comes back and goes (main/top-reveal.ts). */
  topReveal: TopReveal;
  /** What the window does when the keyboard leaves it (wireWindow); also when it leaves from the palette. */
  away?: () => void;
}

/** A start of a conversation in a host (`launchInT3` in main/app.ts). */
export interface T3Start {
  prompt: string;
  presetId?: string | null;
  /** The project's folder (one T3 knows); Mozel's scratch folder, or none, means T3's "No project". */
  cwd?: string | null;
  isolation?: 'worktree' | 'local';
  /** The ref a worktree starts from; a thread it stands on top of (its branch is the ref). */
  from?: string | null | undefined;
  onTop?: string | null | undefined;
  start?: { access?: AgentAccess | undefined; plan?: boolean | undefined; model?: string | null | undefined; behind?: boolean | undefined; after?: number | undefined } | undefined;
  images?: ReadonlyArray<{ mediaType: string; data: string }> | undefined;
  title?: string | undefined;
  tags?: string[] | undefined;
  context?: unknown;
  /** The agent chosen on the desk's chip: that host, its provider, model and effort, over the preset's. */
  agent?: AiChoice | undefined;
  /** The host whose project the task is for: it begins there alone; an agent of another host's is refused. */
  host?: AgentHostId | undefined;
  /** The one who begins it has a tab for it already (a new quick chat): none is made. */
  ownTab?: boolean | undefined;
}
