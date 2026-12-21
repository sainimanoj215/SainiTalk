// All take microseconds.
const date = (t: number) => new Date(t / 1000);
const DAY = 86_400_000;
const hm = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long" });
const long = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
const short = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit", year: "2-digit" });

export const dayKey = (t: number) => date(t).toDateString();
const isToday = (t: number) => dayKey(t) === new Date().toDateString();
const isYesterday = (t: number) => { const y = new Date(); y.setDate(y.getDate() - 1); return dayKey(t) === y.toDateString(); };

export const time = (t?: number) => (t ? hm.format(date(t)) : "");
export const listTime = (t?: number) =>
  !t ? "" : isToday(t) ? time(t) : isYesterday(t) ? "Yesterday" : Date.now() - t / 1000 < 6 * DAY ? weekday.format(date(t)) : short.format(date(t));
export const dayHeader = (t: number) =>
  isToday(t) ? "Today" : isYesterday(t) ? "Yesterday" : Date.now() - t / 1000 < 6 * DAY ? weekday.format(date(t)) : long.format(date(t));
