import type { DriverPort } from '@hi-harness/harness-adapter/driver';
import type { HarnessConfiguration } from '@hi-harness/harness-driver-trae/contract';
import { TraeDriver } from './adapters/trae.js';

export function createDriver(options: HarnessConfiguration): DriverPort {
  return new TraeDriver(options);
}
export const modelProtocols = TraeDriver.customModelProtocols;
