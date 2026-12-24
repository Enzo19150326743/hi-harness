import type { DriverPort } from '@hi-harness/harness-adapter/driver';
import { historyDriver } from './history.js';
import type { HarnessConfiguration } from '@hi-harness/harness-driver-claude-code/contract';
import { ClaudeCodeDriver } from './adapters/claude-code.js';

export function createDriver(options: HarnessConfiguration): DriverPort {
  if (options.historyOnly) return historyDriver(options);
  return new ClaudeCodeDriver(options);
}
export const modelProtocols = ClaudeCodeDriver.customModelProtocols;
