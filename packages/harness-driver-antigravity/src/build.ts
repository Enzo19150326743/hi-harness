import type { DriverPort } from '@hi-harness/harness-adapter/driver';
import { historyDriver } from './history.js';
import type { HarnessConfiguration } from '@hi-harness/harness-driver-antigravity/contract';
import { AntigravityDriver } from './adapters/antigravity.js';

export function createDriver(options: HarnessConfiguration): DriverPort {
  if (options.historyOnly) return historyDriver(options);
  return new AntigravityDriver(options);
}
export const modelProtocols = AntigravityDriver.customModelProtocols;
