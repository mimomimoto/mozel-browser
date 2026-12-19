/** The socket as Electron's main process has it (the global WebSocket), or a stand-in in a test. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (event: { data?: unknown; code?: number; reason?: string }) => void): void;
}
export type SocketMaker = (url: string) => SocketLike;
