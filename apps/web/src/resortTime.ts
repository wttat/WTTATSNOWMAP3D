export const DEFAULT_RESORT_TIME_ZONE = 'Asia/Shanghai';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const formatters = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'shortOffset',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

export function getResortLocalTime(instant: Date, timeZone = DEFAULT_RESORT_TIME_ZONE) {
  const parts = Object.fromEntries(getFormatter(timeZone).formatToParts(instant).map(({ type, value }) => [type, value]));
  return {
    dateIso: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour) + Number(parts.minute) / 60 + Number(parts.second) / 3600,
  };
}

function getOffsetMs(instantMs: number, timeZone: string): number {
  const label = getFormatter(timeZone).formatToParts(instantMs).find((p) => p.type === 'timeZoneName')?.value;
  if (label === 'GMT') return 0;
  const parts = label?.match(/^GMT([+-])(\d{1,2})(?::(\d{2}))?$/);
  if (!parts) throw new RangeError(`Unrecognized UTC offset for ${timeZone}: ${label}`);
  return (parts[1] === '-' ? -1 : 1) * (Number(parts[2]) + Number(parts[3] ?? 0) / 60) * HOUR_MS;
}

export function resortLocalTimeToUtcMs(dateIso: string, hour: number, timeZone = DEFAULT_RESORT_TIME_ZONE): number {
  const wallMs = Date.parse(`${dateIso}T00:00:00Z`) + hour * HOUR_MS;
  const before = getOffsetMs(wallMs - DAY_MS, timeZone);
  const after = getOffsetMs(wallMs + DAY_MS, timeZone);
  const first = wallMs - before;
  if (before === after || getOffsetMs(first, timeZone) === before) return first;
  const second = wallMs - after;
  // Use the earlier instant in a repeated hour; move forward through a skipped hour.
  return getOffsetMs(second, timeZone) === after ? second : Math.max(first, second);
}
