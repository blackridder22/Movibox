import { ArrowLeft, ChevronLeft, ChevronRight, Star } from "./icons";
import { usePhone } from "./phone";
import { runtimeLabel } from "./titles";
import { IconButton } from "./ui";
import type { Media } from "./types";

export function TitleMeta({ media, lead }: { media: Media; lead?: string }) {
  const parts = [
    lead,
    media.year,
    runtimeLabel(media.runtime),
    media.genres.slice(0, 2).join(" · "),
  ].filter(Boolean);
  return (
    <p className="title-meta">
      {parts.map((part) => (
        <span key={part}>{part}</span>
      ))}
      {media.rating > 0 && (
        <span className="rating mono">
          <Star size={12} weight="fill" />
          {media.rating.toFixed(1)}
        </span>
      )}
    </p>
  );
}

// Back and forward follow the window history, so a title opened from search returns to its results.
export function HistoryButtons() {
  const phone = usePhone();
  if (phone)
    return (
      <button type="button" className="phone-cap phone-back" onClick={() => window.history.back()}>
        <ArrowLeft size={18} />
        Back
      </button>
    );
  return (
    <>
      <IconButton label="Back" onClick={() => window.history.back()}>
        <ChevronLeft size={17} />
      </IconButton>
      <IconButton label="Forward" onClick={() => window.history.forward()}>
        <ChevronRight size={17} />
      </IconButton>
    </>
  );
}
