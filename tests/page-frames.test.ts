import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WebContents } from 'electron';
import { framesOf } from '../src/main/page-frames.ts';

test('a frame whose process is gone is left out, and the others are given in their order', () => {
  const frame = (origin: string, gone = false) => ({
    isDestroyed: () => gone,
    get origin() {
      if (gone) throw new Error('Render frame was disposed before WebFrameMain could be accessed');
      return origin;
    },
  });
  const page = { mainFrame: { framesInSubtree: [frame('https://shop.example'), frame('https://ads.example', true), frame('https://pay.example')] } };
  assert.deepEqual(framesOf(page as unknown as WebContents).map((one) => one.origin), ['https://shop.example', 'https://pay.example']);
});
