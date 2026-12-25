// The frames of a page that can be read. A frame whose process is gone (it crashed, or the system ended it) stays in the
// page's list until the page drops or reloads it, and asking it for anything throws.

import type { WebContents, WebFrameMain } from 'electron';

export const framesOf = (contents: WebContents): WebFrameMain[] => contents.mainFrame.framesInSubtree.filter((frame) => !frame.isDestroyed());
