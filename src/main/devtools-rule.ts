// Whether a page may open DevTools: Mozel's own pages (the chrome page, its settings, panels, pop-outs: everything on
// the chrome page's session) have none in a packaged build; a development build keeps them. Web pages always keep
// theirs.
export function devToolsFor(packaged: boolean, ownPage: boolean): boolean {
  return !(packaged && ownPage);
}
