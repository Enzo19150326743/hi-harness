import type { DriverPort } from '@hh/harness-adapter/driver';
import type { HarnessConfiguration } from '@hh/harness-driver-claude-code/contract';
import { ClaudeCodeDriver } from './adapters/claude-code.js';

export function createDriver(options: HarnessConfiguration): DriverPort {
  return new ClaudeCodeDriver(options);
}
export const modelProtocols = ClaudeCodeDriver.customModelProtocols;
