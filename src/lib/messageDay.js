/**
 * Format submission dates for the inbox.
 *
 * New submissions carry the server-set created_at timestamp, shown in the viewer's
 * local timezone. Legacy submissions without created_at fall back to the stored UTC
 * day and show the date only.
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function parseUtcDay(day) {
  if (typeof day !== "string") return null;
  const match = DAY_RE.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  if (month < 1 || month > 12 || date < 1 || date > 31) return null;
  const utc = Date.UTC(year, month - 1, date);
  const parsed = new Date(utc);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== date
  ) {
    return null;
  }
  return { year, month, date, utc };
}

export function formatMessageDay(day, now = new Date()) {
  const parsed = parseUtcDay(day);
  if (!parsed) return typeof day === "string" ? day : "";
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  if (!Number.isFinite(nowMs)) return day;

  const todayUtc = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
  if (parsed.utc === todayUtc) return "Today";
  if (parsed.utc === todayUtc - DAY_MS) return "Yesterday";

  const label = `${parsed.date} ${MONTHS[parsed.month - 1]}`;
  return parsed.year === nowDate.getUTCFullYear() ? label : `${label} ${parsed.year}`;
}

function formatLocalDateTime(date) {
  const hours24 = date.getHours();
  const period = hours24 >= 12 ? "PM" : "AM";
  const hours12 = hours24 % 12 || 12;
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${hours12}:${minutes} ${period}`;
}

/**
 * Format a message's timestamp in the viewer's local timezone, e.g.
 * "31 Dec 2026, 9:42 PM". Legacy rows with no created_at show the date only.
 */
export function formatMessageDateTime(createdAt, day, now = new Date()) {
  if (typeof createdAt === "string" && createdAt.length > 0) {
    const date = new Date(createdAt);
    if (Number.isFinite(date.getTime())) return formatLocalDateTime(date);
  }
  return formatMessageDay(day, now);
}
