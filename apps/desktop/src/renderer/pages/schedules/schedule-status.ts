import type { Schedule } from '@hh/contracts';

export function scheduleDisplayState(schedule: Pick<Schedule, 'state' | 'rule' | 'lastFiredAt'>) {
  if (schedule.state === 'completed' && schedule.rule.kind === 'once') {
    // An edited recurring schedule can retain a receipt from its previous rule.
    if (!schedule.lastFiredAt || Date.parse(schedule.lastFiredAt) !== Date.parse(schedule.rule.at))
      return 'missed';
  }
  return schedule.state;
}
