import { useLayoutEffect, useRef, useState, type ImgHTMLAttributes } from "react";
import type { Media } from "./types";

// Cinemeta posters are served by Metahub, which keeps a wide backdrop under the same title id.
const metahubPoster = /^(https:\/\/images\.metahub\.space)\/poster\/[^/]+\//;

type BackdropSize = "w300" | "w780" | "w1280";

// TMDB serves each backdrop in several widths; small frames ask for a small file.
export function backdropFor(media: Media, size: BackdropSize = "w1280") {
  if (media.backdrop) return media.backdrop.replace("/t/p/w1280/", `/t/p/${size}/`);
  if (media.poster === "/moviebox/interstellar.jpg") return "/moviebox/interstellar-backdrop.jpg";
  return metahubPoster.test(media.poster)
    ? media.poster.replace(metahubPoster, "$1/background/medium/")
    : "";
}

// Artwork stays invisible until it has decoded, then fades in; a failed image leaves its frame.
export function Artwork({
  src,
  alt = "",
  onFail,
  ...props
}: Omit<ImgHTMLAttributes<HTMLImageElement>, "onLoad" | "onError"> & { onFail?: () => void }) {
  const ref = useRef<HTMLImageElement>(null);
  const [state, setState] = useState({ src, status: "loading" });
  const status = state.src === src ? state.status : "loading";
  useLayoutEffect(() => {
    if (ref.current?.complete && ref.current.naturalWidth) setState({ src, status: "ready" });
  }, [src]);
  return (
    <img
      decoding="async"
      {...props}
      ref={ref}
      src={src}
      alt={alt}
      data-state={status}
      onLoad={() => setState({ src, status: "ready" })}
      onError={() => {
        setState({ src, status: "failed" });
        onFail?.();
      }}
    />
  );
}

export function TitleArt({
  media,
  className = "",
  size,
}: {
  media: Media;
  className?: string;
  size?: BackdropSize;
}) {
  const wide = backdropFor(media, size);
  const [failed, setFailed] = useState("");
  const poster = !wide || failed === wide;
  return (
    <div className={`title-art ${poster ? "from-poster" : ""} ${className}`}>
      <Artwork
        key={poster ? "poster" : "wide"}
        src={poster ? media.poster : wide}
        loading="lazy"
        onFail={poster ? undefined : () => setFailed(wide)}
      />
    </div>
  );
}

// A title's logo when the catalog has one, its name in type when it does not.
export function TitleMark({
  media,
  className = "",
  as: Heading = "h1",
}: {
  media: Media;
  className?: string;
  /** `h2` where the page already has its own heading, as in an inspector beside a titled stage. */
  as?: "h1" | "h2";
}) {
  const [failed, setFailed] = useState("");
  return media.logo && failed !== media.logo ? (
    <Heading className={`title-mark ${className}`}>
      <Artwork src={media.logo} alt={media.title} onFail={() => setFailed(media.logo!)} />
    </Heading>
  ) : (
    <Heading className={className}>{media.title}</Heading>
  );
}
