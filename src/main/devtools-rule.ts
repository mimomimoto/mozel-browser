// Mozel's own pages (everything on the chrome session) get no DevTools in a packaged build. Web pages keep theirs.
export function devToolsFor(packaged: boolean, ownPage: boolean): boolean {
  return !(packaged && ownPage);
}
