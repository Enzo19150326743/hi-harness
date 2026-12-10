import type { DriverPort } from '@hh/harness-adapter/driver';
import type { HarnessConfiguration } from '@hh/harness-driver-antigravity/contract';
import { AntigravityDriver } from './adapters/antigravity.js';

export function createDriver(options: HarnessConfiguration): DriverPort {
  return new AntigravityDriver(options);
}
export const modelProtocols = AntigravityDriver.customModelProtocols;
