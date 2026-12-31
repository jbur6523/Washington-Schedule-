export function dateOnly(value: string) {
  return new Date(`${value}T12:00:00Z`);
}

export function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function todayInTimezone(timezone = "America/Los_Angeles") {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";

  return `${year}-${month}-${day}`;
}

export function addDaysToIsoDate(dateValue: string, days: number) {
  const date = dateOnly(dateValue);
  date.setUTCDate(date.getUTCDate() + days);
  return isoDate(date);
}
