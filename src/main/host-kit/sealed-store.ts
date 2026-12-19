/** Seals and opens a host's credential: safeStorage in the app, a stand-in in unit tests. */
export interface Sealer {
  available(): boolean;
  seal(plain: string): string;
  open(sealed: string): string;
}
