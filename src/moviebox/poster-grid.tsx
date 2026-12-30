import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Artwork } from "./artwork";
import type { Media } from "./types";

export const PosterCard = memo(function PosterCard({
  media,
  onOpen,
  selected = false,
  owned = false,
  subtitle,
  badge,
}: {
  media: Media;
  onOpen: (media: Media) => void;
  selected?: boolean;
  owned?: boolean;
  subtitle?: string;
  /** A short tag over the poster's top-left corner, such as "New". */
  badge?: ReactNode;
}) {
  return (
    <button
      className={`poster-card ${selected ? "selected" : ""}`}
      onClick={() => onOpen(media)}
      aria-label={`View ${media.title}`}
    >
      <span className="poster-wrap">
        <Artwork src={media.poster} alt={`${media.title} poster`} loading="lazy" />
        {badge !== undefined && <span className="tag tag-dark poster-badge">{badge}</span>}
      </span>
      <span className="poster-title">{media.title}</span>
      <small>
        {owned && <i className="dot" />}
        {subtitle ??
          (owned ? "In your library" : [media.year, media.genre].filter(Boolean).join(" · "))}
      </small>
    </button>
  );
});

export function PosterSkeletons({ count }: { count: number }) {
  return Array.from({ length: count }, (_, i) => <div className="skeleton" key={i} />);
}

// Matches the stylesheet: card width floor, gaps, and the two text lines under a poster.
const minCard = 146;
const columnGap = 16;
const rowGap = 20;
const captionHeight = 44;
const overscan = 2;
const offsets = new Map<string, number>();

/**
 * A poster grid that only mounts the rows on screen. Every row has the same height, so the
 * visible range is plain arithmetic on the scroll offset. The list can grow without limit:
 * `onEnd` fires when the last rows come into view so the next page can be appended.
 */
export function PosterGrid({
  items,
  scroller,
  selected,
  owned,
  subtitle,
  memoryKey,
  onOpen,
  onEnd,
}: {
  items: Media[];
  /** The scrolling element, held in state by the owner so the grid measures once it exists. */
  scroller: HTMLElement | null;
  selected?: string;
  owned?: Set<string>;
  subtitle?: (media: Media) => string | undefined;
  /** Remembers the scroll offset under this key and returns to it on the next visit. */
  memoryKey?: string;
  onOpen: (media: Media) => void;
  onEnd?: () => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ width: 0, top: 0 });
  const [range, setRange] = useState({ first: 0, last: -1 });
  // Runs when the grid resizes and when the list changes, which is when blocks above it
  // (filters, banners) appear and push it down.
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element || !scroller) return;
    const measure = () => {
      const width = element.clientWidth;
      const top =
        element.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop;
      setLayout((old) =>
        old.width === width && Math.abs(old.top - top) < 1 ? old : { width, top },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [items.length, scroller]);
  const columns = Math.max(2, Math.floor((layout.width + columnGap) / (minCard + columnGap)));
  const card = (layout.width - columnGap * (columns - 1)) / columns;
  const rowHeight = Math.round(card * 1.5 + captionHeight + rowGap);
  const rows = layout.width ? Math.ceil(items.length / columns) : 0;
  const restored = useRef("");
  useLayoutEffect(() => {
    if (!scroller || !memoryKey || !rows || restored.current === memoryKey) return;
    restored.current = memoryKey;
    scroller.scrollTo({ top: offsets.get(memoryKey) ?? 0, behavior: "instant" });
  }, [memoryKey, rows, scroller]);
  useLayoutEffect(() => {
    if (!scroller || !rows) return;
    const read = () => {
      const start = scroller.scrollTop - layout.top;
      const first = Math.max(0, Math.floor(start / rowHeight) - overscan);
      const last = Math.min(
        rows - 1,
        Math.floor((start + scroller.clientHeight) / rowHeight) + overscan,
      );
      setRange((old) => (old.first === first && old.last === last ? old : { first, last }));
      if (memoryKey && restored.current === memoryKey) offsets.set(memoryKey, scroller.scrollTop);
    };
    read();
    scroller.addEventListener("scroll", read, { passive: true });
    const observer = new ResizeObserver(read);
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", read);
      observer.disconnect();
    };
  }, [layout.top, memoryKey, rowHeight, rows, scroller]);
  const last = Math.min(range.last, rows - 1);
  const end = useRef(onEnd);
  useEffect(() => {
    end.current = onEnd;
  });
  useEffect(() => {
    if (rows > 0 && last >= rows - 3) end.current?.();
  }, [items.length, last, rows]);
  const visible = [];
  for (let row = range.first; row <= last; row++) visible.push(row);
  return (
    <div
      className="poster-grid enter"
      ref={grid}
      style={{ height: rows ? rows * rowHeight - rowGap : undefined }}
    >
      {visible.map((row) => (
        <div
          className="poster-grid-row"
          key={row}
          style={{
            transform: `translateY(${row * rowHeight}px)`,
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          }}
        >
          {items.slice(row * columns, (row + 1) * columns).map((media) => (
            <PosterCard
              key={media.id}
              media={media}
              selected={media.id === selected}
              owned={owned?.has(media.id)}
              subtitle={subtitle?.(media)}
              onOpen={onOpen}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
