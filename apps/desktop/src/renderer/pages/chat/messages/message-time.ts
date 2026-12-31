import { useMemo } from 'react';
import { desktopLanguage } from '../../../i18n/locale.js';

function calendarPeriod(date: Date, now: Date) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (date >= today) return 'today';
  const week = new Date(today);
  week.setDate(week.getDate() - ((week.getDay() + 6) % 7));
  return date >= week ? 'week' : 'older';
}

export function useMessageTime(iso: string) {
  const locale = desktopLanguage();
  const date = new Date(iso);
  const instant = date.getTime();
  const period = calendarPeriod(date, new Date());
  // A time zone change can alter a past message's offset even when today's offset stays the same.
  const offset = date.getTimezoneOffset();
  return useMemo(() => {
    const local = new Date(instant);
    const time = local.toLocaleTimeString(locale, {
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    });
    const day =
      period === 'today'
        ? ''
        : local.toLocaleDateString(
            locale,
            period === 'week'
              ? { weekday: 'short' }
              : { year: 'numeric', month: '2-digit', day: '2-digit' },
          );
    return {
      label: day ? day + ' ' + time : time,
      tooltip: local.toLocaleString(locale, { hourCycle: 'h23' }),
    };
  }, [instant, locale, period, offset]);
}
