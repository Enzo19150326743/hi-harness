import type { DriverPort } from '@hi-harness/harness-adapter/driver';
import type { HarnessConfiguration } from '@hi-harness/harness-driver-qwen-code/contract';
import { QwenCodeDriver } from './adapters/qwen-code.js';

export function createDriver(options: HarnessConfiguration): DriverPort {
  return new QwenCodeDriver(options);
}
export const modelProtocols = QwenCodeDriver.customModelProtocols;
