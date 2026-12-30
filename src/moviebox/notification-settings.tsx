import "./notifications.css";
import { useEffect, useRef, useState } from "react";
import { backend, native } from "./backend";
import { handheld, worded } from "./device";
import { testFeedback, type SystemStatus, type TestAnswer } from "./notifications";
import { preference, useSlice } from "./store";
import type { Preferences } from "./types";
import { ActionGroup, Banner, Button, Choice, SettingRow, Toggle } from "./ui";

type Switch = {
  [K in keyof Preferences]-?: Preferences[K] extends boolean ? K : never;
}[keyof Preferences];
type Feedback = ReturnType<typeof testFeedback>;

const events: { name: Switch; title: string; description: string }[] = [
  {
    name: "notifyComplete",
    title: "A download is ready to watch",
    description:
      "One notification when a movie or an episode is in your library. A whole season counts as one, sent when its last episode finishes.",
  },
  {
    name: "notifyError",
    title: "Something needs you",
    description:
      "A download failed, or a monitor cannot go on until you connect your debrid account or add a source.",
  },
  {
    name: "notifyMatch",
    title: "A monitor found something",
    description:
      "When a monitor finds a release and starts downloading it. You hear about it again when the download is ready.",
  },
  {
    name: "notifyStale",
    title: "A monitor found nothing for a week",
    description: "At most once a week for each monitor that is still searching.",
  },
];

function Row({
  name,
  title,
  description,
  disabled,
}: {
  name: Switch;
  title: string;
  description: string;
  disabled?: boolean;
}) {
  const preferences = useSlice("preferences");
  return (
    <SettingRow title={title} description={description}>
      <Toggle
        checked={preferences[name]}
        label={title}
        disabled={disabled}
        onChange={(value) => preference(name, value)}
      />
    </SettingRow>
  );
}

const failure = (error: unknown): Feedback => ({
  tone: "error",
  title: "MoviBox could not do that",
  text: (error as Error).message,
});

/** Settings › Notifications. Every switch here is read by the desktop app (notifications.rs). */
export function NotificationSettings() {
  const preferences = useSlice("preferences");
  const [system, setSystem] = useState<SystemStatus | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (!native) return;
    let current = true;
    void backend<SystemStatus>("notification.status")
      .then((status) => current && setSystem(status))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);
  // The answer appears under the button, which sits at the foot of a page that scrolls.
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (feedback) answer.current?.scrollIntoView({ block: "nearest" });
  }, [feedback]);
  const off = !preferences.notifications;
  const name = system?.system ?? "your system";
  const test = async () => {
    if (!native)
      return setFeedback({
        tone: "info",
        title: "Preview only",
        text: "The preview cannot send system notifications. The desktop app sends a real one here and tells you what the system answered.",
      });
    setSending(true);
    try {
      setFeedback(
        testFeedback(await backend<TestAnswer>("notification.test"), preferences.notifications),
      );
    } catch (error) {
      setFeedback(failure(error));
    } finally {
      setSending(false);
    }
  };
  return (
    <>
      <div className="settings-intro">
        <h2>Notifications</h2>
        <p>
          {worded(
            "Choose what MoviBox tells you about. Everything is also kept in the list behind the bell in the sidebar, whatever you choose here.",
            "Choose what MoviBox tells you about. Everything is also kept in the list behind the bell, whatever you choose here.",
          )}
        </p>
      </div>
      <div className="notification-group">
        <Row
          name="notifications"
          title="Show system notifications"
          description={worded(
            `Notifications from MoviBox appear through ${name}, also while the window is in the background. Turn this off to keep only the list in MoviBox.`,
            `Notifications from MoviBox appear through ${name}, also when another app is on the screen. Turn this off to keep only the list in MoviBox.`,
          )}
        />
      </div>
      <div className="notification-group">
        <h3>Tell me when</h3>
        {events.map((event) => (
          <Row key={event.name} {...event} disabled={off} />
        ))}
      </div>
      <div className="notification-group">
        <h3>How they appear</h3>
        <Row
          name="notifyTitles"
          title="Show titles"
          description="Turn this off to keep movie and series names out of system notifications. They then say only what happened, such as “A download is in your library.”"
          disabled={off}
        />
        {/* Android decides the sound in its own settings, so the switch would do nothing there. */}
        {!handheld && (
          <Row
            name="notifySound"
            title="Play a sound"
            description="Play the system notification sound with each one."
            disabled={off}
          />
        )}
        <SettingRow
          title="Quiet hours"
          description={`Nothing is shown during these hours. When they end you get one summary of what happened. Uses your schedule time zone, ${preferences.timezone}.`}
        >
          <Choice
            label="Quiet hours"
            value={preferences.quietHours}
            options={["Off", "22:00–08:00", "23:00–07:00"]}
            onChange={(value) => preference("quietHours", value)}
          />
        </SettingRow>
      </div>
      <div className="notification-test">
        <SettingRow
          title="Check that they reach you"
          description={
            system
              ? `${system.system} decides whether MoviBox may show notifications. You can change that in ${system.where}.`
              : "Your system decides whether MoviBox may show notifications."
          }
        >
          <ActionGroup>
            {system?.canOpen && (
              <Button
                variant="ghost"
                onClick={() =>
                  void backend("notification.settings").catch((error) =>
                    setFeedback(failure(error)),
                  )
                }
              >
                Open system settings
              </Button>
            )}
            <Button disabled={sending} onClick={() => void test()}>
              Send a test notification
            </Button>
          </ActionGroup>
        </SettingRow>
        <div role="status" ref={answer}>
          {feedback && (
            <Banner tone={feedback.tone} title={feedback.title}>
              {feedback.text}
            </Banner>
          )}
        </div>
      </div>
    </>
  );
}
