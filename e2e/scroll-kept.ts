// Checks that a scrollable surface keeps its place across being hidden and shown: read at its end, it is at its end
// again; read elsewhere, the same item stands at the same height in its view (whatever changed above it).
import { expect, type Page } from '@playwright/test';

/** Where a scroller stands: its top, how far its end is below the view, and the first item in sight with its offset. */
export interface ScrollPlace {
  top: number;
  below: number;
  height: number;
  client: number;
  /** The first item whose bottom is inside the view: its key (an attribute, else its index and first words). */
  anchor: string | null;
  /** How far that item's top stands from the top of the view (negative: it begins above it). */
  offset: number;
}

/** How a surface is read: its scroller, the items in it, and the attribute that names an item (else its index and words). */
export interface ScrollSurface {
  scroller: string;
  items: string;
  key?: string;
}

/** Where the surface stands now; null when its scroller is not on screen. */
export function scrollPlace(page: Page, surface: ScrollSurface): Promise<ScrollPlace | null> {
  return page.evaluate(({ scroller, items, key }) => {
    const el = document.querySelector<HTMLElement>(scroller);
    if (!el || el.clientHeight === 0) return null;
    const box = el.getBoundingClientRect();
    const list = [...el.querySelectorAll<HTMLElement>(items)];
    let anchor: string | null = null;
    let offset = 0;
    for (const [index, item] of list.entries()) {
      const rect = item.getBoundingClientRect();
      if (rect.height === 0 || rect.bottom <= box.top + 1) continue;
      anchor = (key ? item.getAttribute(key) : null) ?? `${index}:${(item.textContent ?? '').trim().slice(0, 40)}`;
      offset = Math.round(rect.top - box.top);
      break;
    }
    return { top: Math.round(el.scrollTop), below: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight), height: el.scrollHeight, client: el.clientHeight, anchor, offset };
  }, { scroller: surface.scroller, items: surface.items, key: surface.key ?? null });
}

/** Where the surface stands once it has stopped moving (two reads 150 ms apart agree, within 3 s). */
export async function settledPlace(page: Page, surface: ScrollSurface): Promise<ScrollPlace> {
  let last: ScrollPlace | null = null;
  const until = Date.now() + 3_000;
  for (;;) {
    await page.waitForTimeout(150);
    const now = await scrollPlace(page, surface);
    if (now && last && now.top === last.top && now.height === last.height && now.anchor === last.anchor) return now;
    if (Date.now() > until) {
      if (now) return now;
      throw new Error(`${surface.scroller} is not on screen`);
    }
    last = now;
  }
}

/** Scrolls the surface so that roughly the given share of it lies above the view, and returns where it then stands. */
export async function scrollToShare(page: Page, surface: ScrollSurface, share: number): Promise<ScrollPlace> {
  await page.evaluate(({ scroller, share }) => {
    const el = document.querySelector<HTMLElement>(scroller)!;
    el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * share);
    // As a reader's wheel: a surface that keeps a row in sight lets go of it at a wheel (one that moves nothing here).
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: 0, bubbles: true }));
  }, { scroller: surface.scroller, share });
  return settledPlace(page, surface);
}

/**
 * The place after is the place before: at the end again, else the same item at the same height (4 px either way). Soft:
 * a test that checks the middle and then the end reports both.
 */
export function expectKept(before: ScrollPlace, after: ScrollPlace, what: string): void {
  const said = `${what}: before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`;
  if (before.below <= 8) {
    expect.soft(after.below, said).toBeLessThanOrEqual(8);
    return;
  }
  expect.soft(after.anchor, said).toBe(before.anchor);
  expect.soft(Math.abs(after.offset - before.offset), said).toBeLessThanOrEqual(4);
}
