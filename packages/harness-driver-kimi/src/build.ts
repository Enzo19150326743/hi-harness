import type { DriverPort } from '@hi-harness/harness-adapter/driver';
import type { HarnessConfiguration } from '@hi-harness/harness-driver-kimi/contract';
import { KimiDriver } from './adapters/kimi.js';

export function createDriver(options: HarnessConfiguration): DriverPort {
  return new KimiDriver(options);
}
export const modelProtocols = KimiDriver.customModelProtocols;
