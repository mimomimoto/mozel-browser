export interface Said { name: string; args: Record<string, unknown>; text: string; failed: boolean; bytes: number; ms: number; picture: boolean }
export interface McpSession {
  instructions: string;
  tools: string[];
  toolList: Array<{ name: string; description: string; inputSchema: { properties: Record<string, unknown> } }>;
  log: Said[];
  call(name: string, args?: Record<string, unknown>): Promise<Said>;
  read(uri: string): Promise<string>;
  close(): void;
}
export function openSession(bridge: string, who: { t3?: string; orca?: string }): Promise<McpSession>;
