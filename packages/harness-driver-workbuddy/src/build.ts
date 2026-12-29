import type { DriverPort } from '@hi-harness/harness-adapter/driver';
import type { HarnessConfiguration } from '@hi-harness/harness-driver-workbuddy/contract';
import { WorkBuddyDriver } from './index.js';
export function createDriver(options: HarnessConfiguration): DriverPort {
  return new WorkBuddyDriver(options);
}
export const modelProtocols = [] as const;
