// The clear window: on macOS the desktop shows through Mozel's chrome window (vibrancy behind a chrome page with a
// translucent ground). Chromium has to know that the window's own picture has no ground of its own, or the glass
// breaks whenever a page in a tab makes Chromium compose the window into one picture.
//
// While every part of a frame goes to macOS as a layer of its own (Core Animation layers), the glass is right. A frame
// Chromium cannot hand over part by part is composed into one picture: a page with a backdrop filter, a video with
// alpha, a video under a rotation or a 3D transform, a page with many layers of its own. In a window made opaque
// (`transparent` false) and turned clear afterwards (vibrancy and a clear background colour), that picture is not
// cleared between frames: the sidebars' translucent glass is drawn over what the recycled buffer last held, turns paler
// and switches between a few states frame by frame (`--show-mac-overlay-borders` then frames the whole window instead
// of its parts). In a window made `transparent` from the start the picture is cleared before each frame, and the glass
// keeps its brightness. Only `transparent` at the window's making does it: a clear background colour, at the making or
// later, does not. So pages in the clear window need no rules of their own (no ban on backdrop filters, nothing laid
// on videos).

/**
 * What a chrome window is made with on `platform`: on macOS, where the window may be clear, `transparent` (it cannot be
 * given later). Whether the window is clear now is still the vibrancy and the background colour (main/window.ts).
 */
export function clearWindowOptions(platform: string): { transparent?: boolean } {
  return platform === 'darwin' ? { transparent: true } : {};
}
