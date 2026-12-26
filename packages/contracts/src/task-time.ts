import { z } from 'zod';

/** 模型侧时间入参：日期必填，时刻选填（缺省 15:00），时区缺省宿主时区。 */
export const TaskTimeInputSchema = z.strictObject({
  date: z.iso.date().describe('YYYY-MM-DD.'),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional()
    .describe('HH:mm (00:00-23:59); defaults to 15:00 if omitted.'),
  timezone: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe('IANA time zone (e.g. Asia/Shanghai); defaults to host time zone if omitted.'),
});
export type TaskTimeInput = z.infer<typeof TaskTimeInputSchema>;

/** 省略时刻时的默认钟点：下午三点，仍在工作时间内。 */
export const taskDefaultClock = '15:00';
/** 逾期的展示窗口；超过后只计数，不再逐条注入。 */
export const taskOverdueWindowDays = 7;
/** 提前提示窗口：进入该窗口的任务才会逐条注入。 */
export const taskUpcomingWindowDays = 3;

/** 宿主进程的本地时区；失败时按 UTC。 */
export function hostTimezone(fallback = 'UTC'): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || fallback;
  } catch {
    return fallback;
  }
}

/** Intl formatter 构造昂贵；按时区复用。无效时区在构造时抛错，因此缓存只含合法时区。 */
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();
function zoneFormatter(timezone: string): Intl.DateTimeFormat {
  const cached = zoneFormatters.get(timezone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  zoneFormatters.set(timezone, formatter);
  return formatter;
}

/** 按给定瞬间计算该时区的墙上时间分量。 */
function zoneParts(instant: number, timezone: string) {
  const parts = zoneFormatter(timezone).formatToParts(new Date(instant));
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour') % 24,
    minute: read('minute'),
    second: read('second'),
  };
}

function zoneOffsetMs(instant: number, timezone: string): number {
  const local = zoneParts(instant, timezone);
  const asUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
  );
  return asUtc - instant;
}

function offsetText(offsetMs: number): string {
  const sign = offsetMs < 0 ? '-' : '+';
  const minutes = Math.round(Math.abs(offsetMs) / 60_000);
  const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
  return `${sign}${hours}:${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * 把日期 + 可选时刻 + 时区解析成带偏移的绝对时刻。
 * 缺省时刻取 15:00；跨夏令时切换时按解析后的瞬间重新取偏移。
 */
export function resolveTaskTime(input: TaskTimeInput): string {
  const timezone = input.timezone ?? hostTimezone();
  const time = input.time ?? taskDefaultClock;
  const [year, month, day] = input.date.split('-').map(Number) as [number, number, number];
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  // 分别用切换日前后一天的偏移求候选瞬间：只有一个时就是普通日期。
  const candidates = [
    ...new Set([
      target - zoneOffsetMs(target - 86_400_000, timezone),
      target - zoneOffsetMs(target + 86_400_000, timezone),
    ]),
  ];
  // 墙上时间存在时取能精确回读的那个（回拨重叠取较早一次）；
  // 春季空档里没有精确解，按习惯顺延到空档之后。
  const exact = candidates
    .filter((instant) => zoneWallClock(instant, timezone) === target)
    .sort((a, b) => a - b);
  const instant = exact[0] ?? Math.max(...candidates);
  const local = zoneParts(instant, timezone);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${local.year}-${pad(local.month)}-${pad(local.day)}T${pad(local.hour)}:${pad(local.minute)}:00${offsetText(zoneOffsetMs(instant, timezone))}`;
}

/** 该瞬间在指定时区回读成「当作 UTC 的墙上时间」，用于比较墙上时间是否精确存在。 */
function zoneWallClock(instant: number, timezone: string): number {
  const local = zoneParts(instant, timezone);
  return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
}

/** 该瞬间在指定时区的本地日期序号，用于按天比较。 */
function localDayNumber(instant: number, timezone: string): number {
  const local = zoneParts(instant, timezone);
  return Math.round(Date.UTC(local.year, local.month - 1, local.day) / 86_400_000);
}

/** 显示用短时间：MM-DD HH:mm，按给定时区。 */
export function formatTaskTime(iso: string, timezone: string): string {
  const local = zoneParts(Date.parse(iso), timezone);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(local.month)}-${pad(local.day)} ${pad(local.hour)}:${pad(local.minute)}`;
}

export type TaskTimeBucket = 'overdue' | 'checkDue' | 'dueToday' | 'checkToday' | 'soon' | 'later';

export interface TaskTimeState {
  bucket: TaskTimeBucket;
  /** 逾期超过展示窗口：只在计数中出现。 */
  longOverdue: boolean;
  /** 用于稳定排序的最早时间；没有时间约束时为 null。 */
  at: number | null;
}

/**
 * 按警戒线与死线分桶。死线优先于警戒线；超过逾期窗口的只标记 longOverdue，
 * 是否逐条展示由调用方决定。
 */
export function taskTimeState(
  task: { checkAt: string | null; dueAt: string | null },
  now: number,
  timezone: string,
): TaskTimeState {
  const due = task.dueAt === null ? null : Date.parse(task.dueAt);
  const check = task.checkAt === null ? null : Date.parse(task.checkAt);
  const at = [due, check]
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b)[0];
  if (at === undefined) return { bucket: 'later', longOverdue: false, at: null };
  const today = localDayNumber(now, timezone);
  if (due !== null && due <= now) {
    const days = today - localDayNumber(due, timezone);
    return { bucket: 'overdue', longOverdue: days > taskOverdueWindowDays, at };
  }
  const dueDay = due === null ? null : localDayNumber(due, timezone);
  const checkDay = check === null ? null : localDayNumber(check, timezone);
  if (check !== null && check <= now) {
    // 只有警戒线、没有死线的任务同样会一直过点；超过窗口后只计数。
    // 有死线时以死线为准，不能因为警戒线旧就把临近的任务藏起来。
    const days = today - localDayNumber(check, timezone);
    return {
      bucket: 'checkDue',
      longOverdue: due === null && days > taskOverdueWindowDays,
      at,
    };
  }
  if (dueDay === today) return { bucket: 'dueToday', longOverdue: false, at };
  if (checkDay === today) return { bucket: 'checkToday', longOverdue: false, at };
  // 两个时间点里更早的那个决定进入提醒窗口的时机。
  const nearest = Math.min(...[dueDay, checkDay].filter((day): day is number => day !== null));
  if (nearest - today <= taskUpcomingWindowDays) return { bucket: 'soon', longOverdue: false, at };
  return { bucket: 'later', longOverdue: false, at };
}
