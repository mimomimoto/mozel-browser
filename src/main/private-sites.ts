// What the user chose for a site from the menu of a page in a private space: forced dark, trackers let through. It holds
// in that space only, over what was chosen for the site outside, in memory, and goes with the space: outside, such a
// choice is written with the site's name (settings.json, blocker.json), which no private page may leave behind.

type SiteChoice = 'dark' | 'trackers';

export class PrivateSites {
  private readonly bySpace = new Map<string, Map<string, boolean>>();

  /**
   * What was chosen for the site in this space; null when nothing was, or for no private space (null). Trackers let
   * through on a site are let through on the hosts under it, as outside.
   */
  chosen(spaceId: string | null, what: SiteChoice, host: string): boolean | null {
    const choices = spaceId === null ? undefined : this.bySpace.get(spaceId);
    for (let at = host; choices && at !== ''; at = what === 'trackers' && at.includes('.') ? at.slice(at.indexOf('.') + 1) : '') {
      const found = choices.get(`${what} ${at}`);
      if (found !== undefined) return found;
    }
    return null;
  }

  choose(spaceId: string, what: SiteChoice, host: string, on: boolean): void {
    const choices = this.bySpace.get(spaceId) ?? new Map<string, boolean>();
    this.bySpace.set(spaceId, choices.set(`${what} ${host}`, on));
  }

  forget(spaceId: string): void {
    this.bySpace.delete(spaceId);
  }
}
