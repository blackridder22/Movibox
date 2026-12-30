// The in-app notification list: its order, where an entry leads, and what Settings says about a
// test notification. The desktop backend writes the entries (notifications.rs).
import type { AppNotification, DemoState, Page } from "./types";

const minute = 60 * 1000;
const hour = 60 * minute;

export const newestFirst = (items: AppNotification[]) => [...items].sort((a, b) => b.at - a.at);

export const unreadCount = (items: AppNotification[]) => items.filter((item) => !item.read).length;

/** "9+" once the bell has no room for the number. */
export const unreadLabel = (count: number) => (count > 9 ? "9+" : String(count));

export function whenLabel(at: number, now = Date.now()) {
  const age = now - at;
  if (age < minute) return "Just now";
  if (age < hour) return `${Math.floor(age / minute)} min ago`;
  const date = new Date(at);
  const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(date);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return `Today, ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    date,
  );
}

type Places = Pick<DemoState, "jobs" | "library" | "rules" | "history">;
export type Destination = { page: Page; detail?: string; gone?: string };

/**
 * Where an entry leads. What it was about can be gone by the time it is opened: a finished or
 * removed download still has its History record, and anything else opens its page with a note.
 */
export function destination({ target }: AppNotification, state: Places): Destination {
  const record = () => state.history.find((entry) => entry.jobId === target.id);
  if (target.page === "monitoring")
    return state.rules.some((rule) => rule.id === target.id)
      ? { page: "monitoring", detail: target.id }
      : { page: "monitoring", gone: "This monitor no longer exists." };
  if (target.page === "library") {
    if (state.library.some((file) => file.id === target.id))
      return { page: "library", detail: target.id };
    const entry = record();
    return entry
      ? { page: "history", detail: entry.id, gone: "This file is no longer in your library." }
      : { page: "library", gone: "This file is no longer in your library." };
  }
  if (state.jobs.some((job) => job.id === target.id && job.status !== "canceled"))
    return { page: "downloads", detail: target.id };
  const entry = record();
  return entry
    ? { page: "history", detail: entry.id }
    : { page: "downloads", gone: "This download is no longer in the list." };
}

/** What `notification.status` and `notification.test` answer on the desktop. */
export type SystemStatus = {
  /** "macOS", "Windows" or "your desktop". */
  system: string;
  /** Where the system keeps its notification settings, in words. */
  where: string;
  canOpen: boolean;
  /** True when the system says whether it accepted a notification. */
  confirms: boolean;
};
export type TestAnswer = SystemStatus & { sent: boolean; problem: string | null };

/** What to tell the user after "Send a test notification". Never more than the system said. */
export function testFeedback(answer: TestAnswer, enabled: boolean) {
  const off = enabled
    ? ""
    : " Notifications are turned off above, so MoviBox sends none on its own.";
  if (!answer.sent)
    return {
      tone: "error" as const,
      title: "The test notification was not shown",
      text: `${answer.problem ?? "The system refused it."} You can allow notifications for MoviBox in ${answer.where}.`,
    };
  if (answer.confirms)
    return {
      tone: "success" as const,
      title: "Test notification sent",
      text: `${answer.system === "Android" ? "Android" : "Your desktop"} accepted it. If you did not see it, check Do Not Disturb in ${answer.where}.${off}`,
    };
  return {
    tone: "info" as const,
    title: `Test notification handed to ${answer.system}`,
    text: `${answer.system} does not tell MoviBox whether it showed it. If nothing appeared, allow notifications for MoviBox in ${answer.where} and check that Focus or Do Not Disturb is off.${off}`,
  };
}
