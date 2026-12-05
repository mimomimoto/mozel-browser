// Startup marks and process memory for the performance budget. Marks are milliseconds since the process started;
// the first call for a name wins.

import { app } from 'electron';
import type { PerfReport } from '../shared/ipc.ts';

const marks = new Map<string, number>();

export function mark(name: string): void {
  if (!marks.has(name)) marks.set(name, Math.round(process.uptime() * 1000));
}

export function perfReport(): PerfReport {
  const processes = app.getAppMetrics().map((m) => ({
    type: m.type,
    name: m.name ?? '',
    memoryMB: Math.round(m.memory.workingSetSize / 1024),
    cpu: Math.round(m.cpu.percentCPUUsage * 10) / 10,
  }));
  return { marks: Object.fromEntries(marks), processes, totalMB: processes.reduce((sum, p) => sum + p.memoryMB, 0) };
}
