export const MENU: Array<{ group: string; items: Array<[string, string, string]> }>;
export const SHOPS: Array<[string, string]>;
export function startBrowseSite(): Promise<{ url: string; otherUrl: string; close: () => Promise<unknown> }>;
