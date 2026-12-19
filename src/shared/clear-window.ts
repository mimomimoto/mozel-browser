// The clear window: on macOS the desktop shows through Mozel's chrome window (vibrancy behind a chrome page with a
// translucent ground). Chromium must know the window has no ground of its own.
//
// While every part of a frame goes to macOS as its own Core Animation layer, the glass is right. A frame Chromium cannot
// hand over part by part (a page with a backdrop filter, a video with alpha or under a 3D transform, a page with many
// layers) is composed into one picture. In a window made opaque and turned clear later (vibrancy and a clear background
// colour), that picture is not cleared between frames: the translucent sidebars are drawn over the stale buffer, turn
// paler and flicker. A window made `transparent` at creation is cleared before each frame. Only `transparent` at
// creation does this; a clear background colour does not. So pages in the clear window need no rules of their own.

/**
 * What a chrome window is made with on `platform`: on macOS, where the window may be clear, `transparent` (it cannot be
 * given later). Whether the window is clear now is still the vibrancy and the background colour (main/window.ts).
 */
export function clearWindowOptions(platform: string): { transparent?: boolean } {
  return platform === 'darwin' ? { transparent: true } : {};
}
