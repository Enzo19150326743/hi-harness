import { AcpDriver } from '@hh/harness-adapter/driver-acp';
import type { DshOptions } from '@hh/harness-driver-dsh/contract';

export type { DshOptions } from '@hh/harness-driver-dsh/contract';

export class DshDriver extends AcpDriver {
  constructor(options: DshOptions) {
    super('dsh', options, 'deepseek-harness-acp', ['--profile', 'acp']);
  }
}
