// Building blocks shared by the stage pages: a titled toolbar, the stat strip, grouped rows,
// and the pieces of the right-hand inspector. Pages compose these; they hold no page state.
import type { CSSProperties, ReactNode } from "react";
import { TitleArt, TitleMark } from "./artwork";
import { Maximize2, X } from "./icons";
import type { Media } from "./types";
import "./stage.css";

/** The sticky bar at the top of a stage: page title first, then tabs and actions. */
export function StageBar({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="stage-bar">
      <h1 className="stage-title">{title}</h1>
      {children}
    </header>
  );
}

export function Stats({ children }: { children: ReactNode }) {
  return (
    <div className="stats enter" style={{ "--i": 1 } as CSSProperties}>
      {children}
    </div>
  );
}

/** One figure in the stat strip. `children` is the adornment on the right (pips, meter, tag). */
export function Stat({
  label,
  value,
  unit,
  children,
}: {
  label: string;
  value: ReactNode;
  unit?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="stat">
      <div className="stat-copy">
        <small>{label}</small>
        <strong>
          {value}
          {unit !== undefined && <em>{unit}</em>}
        </strong>
      </div>
      {children}
    </div>
  );
}

export function Pips({ total, on }: { total: number; on: number }) {
  return (
    <span className="pips" aria-hidden="true">
      {Array.from({ length: total }, (_, index) => (
        <i key={index} className={index < on ? "on" : ""} />
      ))}
    </span>
  );
}

/** A thin fill bar. `value` runs from 0 to 1. */
export function Meter({ value, tone }: { value: number; tone?: "primary" }) {
  return (
    <span className={`meter-bar ${tone ?? ""}`} aria-hidden="true">
      <i style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} />
    </span>
  );
}

/** Bars for a short series of readings, scaled to the largest one. */
export function Spark({ values, tall = false }: { values: number[]; tall?: boolean }) {
  const peak = Math.max(...values, 0);
  if (!peak) return null;
  return (
    <span className={tall ? "spark tall" : "spark"} aria-hidden="true">
      {values.map((value, index) => (
        <i key={index} style={{ height: `${Math.max(6, (value / peak) * 100)}%` }} />
      ))}
    </span>
  );
}

export function GroupLabel({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <h2 className="group-label">
      {children}
      {note !== undefined && <span>{note}</span>}
    </h2>
  );
}

/**
 * A row in a stage list. The row's main button covers the whole row, so a click anywhere opens
 * it, while the controls in `RowActions` stay separate buttons above it.
 */
export function ListRow({
  selected = false,
  dim = false,
  className = "",
  children,
}: {
  selected?: boolean;
  dim?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`list-row ${selected ? "selected" : ""} ${dim ? "dim" : ""} ${className}`}>
      {children}
    </div>
  );
}

export function RowMain({
  title,
  subtitle,
  poster,
  label,
  onOpen,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  poster?: string;
  label: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="list-row-main" aria-label={label} onClick={onOpen}>
      {poster !== undefined && <img src={poster} alt="" loading="lazy" />}
      <span>
        <strong>{title}</strong>
        {subtitle !== undefined && <small>{subtitle}</small>}
      </span>
    </button>
  );
}

/** Progress with the amounts under it: what is done on the left, the pace on the right. */
export function RowProgress({
  value,
  label,
  idle = false,
  left,
  right,
}: {
  value: number;
  label: string;
  idle?: boolean;
  left?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="list-row-progress">
      <div
        className={`progress ${idle ? "" : "primary-text"}`}
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(value)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span style={{ width: `${value}%` }} />
      </div>
      {(left !== undefined || right !== undefined) && (
        <div className="list-row-numbers mono">
          <span>{left}</span>
          <span>{right}</span>
        </div>
      )}
    </div>
  );
}

export function RowActions({ children }: { children: ReactNode }) {
  return <div className="list-row-actions">{children}</div>;
}

/** The inspector's artwork header: title over the art, with expand and close on the glass. */
export function InspectorArt({
  media,
  title,
  subtitle,
  onExpand,
  expandLabel = "Open the full page",
  onClose,
  closeLabel = "Close details",
}: {
  media: Media;
  /** Replaces the title logo, for an episode or a job that is not the title itself. */
  title?: string;
  subtitle?: string;
  onExpand?: () => void;
  expandLabel?: string;
  onClose: () => void;
  closeLabel?: string;
}) {
  return (
    <div className="inspector-art-frame">
      <TitleArt key={media.id} media={media} className="inspector-art" size="w780" />
      {title || subtitle ? (
        <div className="inspector-title inspector-title-text">
          <h2>{title ?? media.title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
      ) : (
        <TitleMark media={media} className="inspector-title" as="h2" />
      )}
      <div className="inspector-art-actions">
        {onExpand && (
          <button className="glass-button" aria-label={expandLabel} onClick={onExpand}>
            <Maximize2 size={14} />
          </button>
        )}
        <button className="glass-button" aria-label={closeLabel} onClick={onClose}>
          <X size={14} />
        </button>
      </div>
    </div>
  );
}

/** An inspector header for panes that have no artwork. */
export function InspectorHead({
  title,
  children,
  onClose,
  closeLabel = "Close details",
}: {
  title: string;
  children?: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
}) {
  return (
    <div className="inspector-head">
      <h2>{title}</h2>
      {children}
      {onClose && (
        <button className="glass-button" aria-label={closeLabel} onClick={onClose}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}

export function SectionHead({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <div className="section-head">
      {children}
      {note !== undefined && <span>{note}</span>}
    </div>
  );
}

export function BigNumber({ value, note }: { value: ReactNode; note?: ReactNode }) {
  return (
    <div className="big-number">
      <b>{value}</b>
      {note !== undefined && <span>{note}</span>}
    </div>
  );
}

/** Small labelled figures, two to a row. */
export function Facts({ items }: { items: [label: string, value: ReactNode][] }) {
  return (
    <div className="facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <span>{label}</span>
          <b>{value}</b>
        </div>
      ))}
    </div>
  );
}

/** Label and value lines. Long values are cut with an ellipsis and kept in the tooltip. */
export function Details({ rows }: { rows: [label: string, value: ReactNode, mono?: boolean][] }) {
  return (
    <dl className="credits">
      {rows.map(([label, value, mono]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd
            className={mono ? "mono" : undefined}
            title={typeof value === "string" ? value : undefined}
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A one-line field: icon, text, and something on the right. A button when it does something. */
export function KeyRow({
  icon,
  children,
  trailing,
  onClick,
  label,
}: {
  icon?: ReactNode;
  children: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
  label?: string;
}) {
  const content = (
    <>
      {icon}
      <span>{children}</span>
      {trailing !== undefined && <em>{trailing}</em>}
    </>
  );
  return onClick ? (
    <button type="button" className="key-row" aria-label={label} onClick={onClick}>
      {content}
    </button>
  ) : (
    <div className="key-row">{content}</div>
  );
}

/** Rows of a setting name with its switch or value on the right. */
export function Options({ children }: { children: ReactNode }) {
  return <div className="options">{children}</div>;
}
export function Option({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="option">
      <span>{label}</span>
      {children}
    </div>
  );
}

/** Compact lines: a mark, a name and a figure, as for the files in a job. */
export function PickList({
  items,
}: {
  items: { key: string; icon?: ReactNode; label: ReactNode; value?: ReactNode }[];
}) {
  return (
    <div className="pick-list">
      {items.map((item) => (
        <div key={item.key}>
          {item.icon}
          <span>{item.label}</span>
          {item.value !== undefined && <em>{item.value}</em>}
        </div>
      ))}
    </div>
  );
}
