// The menu of a right click on a page: first what is under the pointer (a link, a video, a picture, a field, selected
// words), then what a conversation can be handed, then the page itself.

import { clipboard, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { searchUrl } from '../shared/url.ts';
import type { PickerAction } from '../shared/ipc.ts';
import { contextEntry } from './page-agent.ts';
import { decideNavigation } from './policy.ts';
import type { TabPips } from './tab-pips.ts';
import type { TabManagerDeps } from './tabs.ts';

interface ClickedPage {
  itemId: string;
  contents: WebContents;
  params: ContextMenuParams;
  /** Where the page stands in its window. */
  stands: { x: number; y: number };
  deps: Pick<TabManagerDeps, 'openInNewTab' | 'openLinkBeside' | 'searchTemplate' | 'pasteTargets' | 'pasteToTerminal' | 'agentTarget' | 'openPicker' | 'savePdf' | 'capturePage'>;
  pips: TabPips;
  go: { back: () => void; forward: () => void; reload: () => void };
}

export function pageMenuTemplate(page: ClickedPage): MenuItemConstructorOptions[] {
  const { itemId, contents, params, deps, pips } = page;
  const template: MenuItemConstructorOptions[] = [];
  // What a tab may not show (a mail address, a picture that is in the page itself) is not offered to be opened in one.
  const opens = (url: string): boolean => decideNavigation(url).action === 'allow';
  if (params.linkURL) {
    if (opens(params.linkURL)) {
      template.push(
        { label: 'Open Link in New Tab', click: () => deps.openInNewTab(params.linkURL, false, itemId) },
        { label: 'Open Link in Background', click: () => deps.openInNewTab(params.linkURL, true, itemId) },
        { label: 'Open Link Beside', click: () => deps.openLinkBeside?.(itemId, params.linkURL) },
      );
    }
    if (opens(params.linkURL)) template.push({ label: 'Download Linked File', click: () => contents.downloadURL(params.linkURL) });
    template.push(
      {
        label: 'Copy Link',
        click: () => {
          void clipboard.writeText(params.linkURL);
        },
      },
      { type: 'separator' },
    );
  }
  if (params.mediaType === 'video') {
    const frame = params.frame;
    template.push(
      {
        label: pips.isOut(itemId) ? 'Back into the Page' : 'Picture in Picture',
        click: () => void (pips.isOut(itemId) ? pips.leave(itemId) : frame ? pips.enter(itemId, false, { frame, x: params.x, y: params.y }) : pips.enter(itemId, false)),
      },
      { type: 'separator' },
    );
  }
  if (params.mediaType === 'image' && params.srcURL) {
    if (opens(params.srcURL)) template.push({ label: 'Open Image in New Tab', click: () => deps.openInNewTab(params.srcURL, false, itemId) });
    template.push(
      // (Saved as any download: into the folder of the settings, asking first where they say so.)
      ...(opens(params.srcURL) ? [{ label: 'Save Image', click: () => contents.downloadURL(params.srcURL) }] : []),
      { label: 'Copy Image', click: () => contents.copyImageAt(params.x, params.y) },
      {
        label: 'Copy Image Address',
        click: () => {
          void clipboard.writeText(params.srcURL);
        },
      },
      { type: 'separator' },
    );
  }
  if (params.isEditable) {
    for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
      template.push({ label: suggestion, click: () => contents.replaceMisspelling(suggestion) });
    }
    if (params.misspelledWord) {
      template.push({ label: 'Add to Dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
      template.push({ type: 'separator' });
    }
    template.push(
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
      { type: 'separator' },
    );
  } else if (params.selectionText.trim()) {
    const text = params.selectionText.trim();
    const shown = text.length > 30 ? `${text.slice(0, 30)}…` : text;
    template.push(
      { role: 'copy' },
      { label: `Search for “${shown}”`, click: () => deps.openInNewTab(searchUrl(text, deps.searchTemplate()), false, itemId) },
    );
    const targets = deps.pasteTargets();
    if (targets.length === 1) {
      template.push({ label: `Paste into terminal “${targets[0]!.title}”`, click: () => deps.pasteToTerminal(targets[0]!.sessionId, text) });
    } else if (targets.length > 1) {
      template.push({
        label: 'Paste into terminal',
        submenu: targets.map((t) => ({ label: t.title, click: () => deps.pasteToTerminal(t.sessionId, text) })),
      });
    }
    template.push({ type: 'separator' });
  }
  // A conversation can take what the page has: the selected text, the element under the pointer, the address, and how
  // the page looks. One entry opens the send picker at the pointer, on the action the pointer was on, listing every
  // conversation of the space with its figure and project.
  const agent = deps.agentTarget?.(itemId) ?? null;
  if (agent && !params.isEditable) {
    const selected = params.selectionText.trim();
    // What the pointer is on, in the page itself (a subframe is another document and is not asked).
    const onElement = !params.frame || params.frame === contents.mainFrame;
    // A right-click on a word selects that word (macOS). A multi-word selection is the user's and wins; a single word
    // defaults to the element, with the selection one click away in the picker.
    const entry = contextEntry(/\s/.test(selected), onElement);
    const at = { x: page.stands.x + params.x, y: page.stands.y + params.y };
    const how = (want: PickerAction) => ({ want, keys: params.menuSourceType === 'keyboard', selection: selected, element: onElement ? { x: params.x, y: params.y } : null });
    template.push(
      { label: entry.label, click: () => deps.openPicker?.(itemId, at, how(entry.want)) },
      // Pointing at page parts also goes to a conversation: the picker, with pointing chosen, says which.
      { label: 'Point at Parts of the Page…', click: () => deps.openPicker?.(itemId, at, how('point')) },
      { type: 'separator' },
    );
  }
  template.push(
    { label: 'Back', enabled: contents.navigationHistory.canGoBack(), click: () => page.go.back() },
    { label: 'Forward', enabled: contents.navigationHistory.canGoForward(), click: () => page.go.forward() },
    { label: 'Reload', click: () => page.go.reload() },
    { type: 'separator' },
    {
      label: 'Copy Page Address',
      click: () => {
        void clipboard.writeText(params.pageURL);
      },
    },
    // The system share menu for the page (macOS), also useful where a narrow pane's bar has no room for its Share button.
    ...(process.platform === 'darwin' && /^https?:\/\//i.test(params.pageURL) ? [{ role: 'shareMenu' as const, sharingItem: { urls: [params.pageURL] } }] : []),
    { label: 'Save as PDF…', click: () => deps.savePdf?.(itemId) },
    { label: 'Capture Page…', click: () => deps.capturePage?.(itemId) },
    { type: 'separator' },
    { label: 'Inspect Element', click: () => contents.inspectElement(params.x, params.y) },
  );
  return template;
}
