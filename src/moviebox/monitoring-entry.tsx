import { Monitor } from "./icons";
import { ruleState } from "./monitoring-rules";
import { navigate } from "./routing";
import { useTitleRule } from "./title-rule";
import { IconButton } from "./ui";
import type { Media } from "./types";
import "./monitoring.css";

/** A title's Monitor button: it creates a monitor, or opens the one the title already has. */
export function MonitorButton({
  media,
  onMonitor,
}: {
  media: Media;
  onMonitor: (id: string) => void;
}) {
  const rule = useTitleRule(media);
  if (!rule)
    return (
      <IconButton label="Monitor availability" onClick={() => onMonitor(media.id)}>
        <Monitor size={17} />
      </IconButton>
    );
  return (
    <IconButton
      label={`Already monitored: ${ruleState(rule, !!rule.running).label}. Open the monitor`}
      className="monitored"
      onClick={() => navigate("monitoring", rule.id)}
    >
      <Monitor size={17} />
    </IconButton>
  );
}
