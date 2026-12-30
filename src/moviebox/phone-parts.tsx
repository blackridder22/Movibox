// Small pieces the phone's Discover and title pages are built from.
import { useRef, type ReactNode } from "react";
import { TitleArt, TitleMark } from "./artwork";
import { native } from "./backend";
import { ChevronRight } from "./icons";
import { titleFacts } from "./phone-labels";
import { useTmdbCatalog } from "./titles";
import type { Media } from "./types";

/** The line under a title. `length` is its running time or season count, `mark` the boxed tag. */
export function PhoneFacts({
  media,
  length,
  mark,
}: {
  media: Media;
  length: string;
  mark?: string;
}) {
  const tmdb = useTmdbCatalog();
  // The preview's bundled titles carry IMDb ratings; TMDB titles carry TMDB's own.
  const facts = titleFacts(media, length, native && tmdb ? "TMDB" : "IMDb");
  return (
    <p className="phone-facts phone-mono">
      {facts.map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
      {mark && <span className="phone-mark">{mark}</span>}
    </p>
  );
}

/** A titled row that scrolls sideways. The arrow opens the full list, or shows the next cards. */
export function PhoneRow({
  title,
  note,
  action,
  onOpen,
  children,
}: {
  title: string;
  note?: string;
  /** What the arrow does, for a screen reader. */
  action: string;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const next = () => {
    const row = rail.current;
    if (!row) return;
    const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 1;
    row.scrollTo({ left: end ? 0 : row.scrollLeft + row.clientWidth * 0.8, behavior: "smooth" });
  };
  return (
    <section className="phone-row" aria-label={title}>
      <div className="phone-row-head">
        <h2>{title}</h2>
        {note && <span className="phone-mono">{note}</span>}
        <button type="button" aria-label={action} onClick={onOpen ?? next}>
          <ChevronRight size={18} />
        </button>
      </div>
      <div className="phone-rail" ref={rail}>
        {children}
      </div>
    </section>
  );
}

/** A wide card: artwork with the title over it and what is ready in the corner. */
export function PhoneWideCard({
  media,
  tag,
  onOpen,
}: {
  media: Media;
  tag: string;
  onOpen: (media: Media) => void;
}) {
  return (
    <button
      type="button"
      className="phone-wide"
      aria-label={`View ${media.title}, ${tag}`}
      onClick={() => onOpen(media)}
    >
      <TitleArt media={media} size="w780" />
      <span className="phone-wide-tag phone-mono">{tag}</span>
      <TitleMark media={media} as="h2" />
    </button>
  );
}

/** A poster with its place in the list behind it. */
export function PhoneRankCard({
  media,
  rank,
  onOpen,
}: {
  media: Media;
  rank: number;
  onOpen: (media: Media) => void;
}) {
  return (
    <button
      type="button"
      className={`phone-rank ${rank > 9 ? "two-digits" : ""}`}
      aria-label={`Number ${rank}: ${media.title}`}
      onClick={() => onOpen(media)}
    >
      <span aria-hidden="true">{rank}</span>
      <img src={media.poster} alt="" loading="lazy" />
    </button>
  );
}
