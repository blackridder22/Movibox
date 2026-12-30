import "./notifications.css";
import { useRef, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { Tooltip } from "@base-ui/react/tooltip";
import { native } from "./backend";
import { ArrowUp, Bell, CheckCircle2, Clock3, Download, Warning } from "./icons";
import { destination, newestFirst, unreadCount, unreadLabel, whenLabel } from "./notifications";
import { navigate } from "./routing";
import { currentState, notify, runBackend, updateDemo, useSlice } from "./store";
import type { AppNotification } from "./types";
import { Button } from "./ui";

const icons = {
  ready: CheckCircle2,
  upgraded: ArrowUp,
  failed: Warning,
  attention: Warning,
  found: Download,
  stale: Clock3,
};
const needsAction = (item: AppNotification) => item.kind === "failed" || item.kind === "attention";

/** Marks the given entries read, or every entry when none are given. */
function markRead(ids?: string[]) {
  if (native) return void runBackend("notification.read", ids ? { ids } : {}).catch(() => {});
  updateDemo((state) => ({
    ...state,
    notifications: (state.notifications ?? []).map((item) =>
      !ids || ids.includes(item.id) ? { ...item, read: true } : item,
    ),
  }));
}

function clearAll() {
  if (native) return void runBackend("notification.clear").catch(() => {});
  updateDemo((state) => ({ ...state, notifications: [] }));
}

function Entry({ item, onOpen }: { item: AppNotification; onOpen: () => void }) {
  const Icon = icons[item.kind] ?? Bell;
  const when = whenLabel(item.at);
  return (
    <li>
      <button
        className={`notification-item ${item.read ? "" : "unread"}`}
        aria-label={`${item.read ? "" : "Unread. "}${item.title}. ${item.body} ${when}`}
        onClick={onOpen}
      >
        <span className={`notification-icon ${needsAction(item) ? "warning" : ""}`}>
          <Icon size={15} />
        </span>
        <span className="notification-copy">
          <strong>{item.title}</strong>
          <span className="notification-body">{item.body}</span>
          <time dateTime={new Date(item.at).toISOString()}>{when}</time>
        </span>
        {!item.read && <i className="dot" aria-hidden="true" />}
      </button>
    </li>
  );
}

/** The bell and the list it opens, on its `side`. `onNavigate` runs when an entry is followed. */
export function NotificationBell({
  onNavigate,
  side = "right",
}: {
  onNavigate: () => void;
  side?: "right" | "bottom";
}) {
  const items = useSlice("notifications") ?? [];
  const [open, setOpen] = useState(false);
  const bell = useRef<HTMLButtonElement>(null);
  const unread = unreadCount(items);
  const label = unread ? `Notifications · ${unread} unread` : "Notifications";
  const follow = (item: AppNotification) => {
    const { page, detail, gone } = destination(item, currentState());
    if (!item.read) markRead([item.id]);
    setOpen(false);
    onNavigate();
    navigate(page, detail);
    if (gone) notify(gone);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {/* In the phone's top bar the label would cover the buttons beside the bell. */}
      <Tooltip.Root disabled={open || side === "bottom"}>
        <Tooltip.Trigger
          render={
            <Popover.Trigger
              render={
                <button
                  ref={bell}
                  className="sidebar-toggle notification-bell"
                  aria-label={label}
                />
              }
            />
          }
        >
          <Bell size={16} weight={open ? "fill" : undefined} />
          {unread > 0 && <b aria-hidden="true">{unreadLabel(unread)}</b>}
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Positioner side="right" sideOffset={12} className="tooltip-positioner">
            <Tooltip.Popup className="tooltip">{label}</Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
      <Popover.Portal>
        {/* Opens beside the whole sidebar, so it never covers the buttons next to the bell. */}
        <Popover.Positioner
          anchor={() => bell.current?.closest(".sidebar") ?? bell.current}
          side={side}
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className="notification-positioner"
        >
          <Popover.Popup className="popover notification-panel">
            <div className="notification-panel-head">
              <Popover.Title className="popover-title">Notifications</Popover.Title>
              <Button variant="ghost" disabled={!unread} onClick={() => markRead()}>
                Mark all read
              </Button>
              <Button variant="ghost" disabled={!items.length} onClick={clearAll}>
                Clear
              </Button>
            </div>
            {items.length ? (
              <ul className="notification-list" aria-label="Notifications">
                {newestFirst(items).map((item) => (
                  <Entry key={item.id} item={item} onOpen={() => follow(item)} />
                ))}
              </ul>
            ) : (
              <div className="notification-empty">
                <Bell size={22} />
                <strong>Nothing to report yet</strong>
                <p>
                  Finished downloads, failed downloads and monitors that need you are listed here.
                </p>
              </div>
            )}
            <div className="notification-panel-foot">
              <span>
                {native
                  ? "Listed here whether or not system notifications are on."
                  : "Preview only: these entries are examples."}
              </span>
              <a
                href="#/settings/Notifications"
                onClick={() => {
                  setOpen(false);
                  onNavigate();
                }}
              >
                Settings
              </a>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
