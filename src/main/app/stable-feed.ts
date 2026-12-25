// The stable channel's update feed this build was made for, read once from the packaged package.json.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { stableFeedFromPackage } from '../../shared/updates.ts';

/** The stable channel's feed this build was made for (scripts/package.mjs writes it into the packaged package.json). */
export const stableFeed = stableFeedFromPackage(
  ((): string | null => {
    try {
      return readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8');
    } catch {
      return null;
    }
  })(),
);
