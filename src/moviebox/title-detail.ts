import { useEffect, useState } from "react";
import { backend, native } from "./backend";
import { registerMedia } from "./model";
import type { Media } from "./types";

/**
 * A TMDB list names a title by its TMDB ID; sources are searched by the ID its full record has.
 * `ready` turns true once that record is here, or at once when nothing has to be fetched.
 */
export function useFullTitle(media: Media) {
  const listed = native && media.id.startsWith("tmdb:");
  const [found, setFound] = useState<{ id: string; media?: Media; error?: string }>();
  const { id, kind } = media;
  useEffect(() => {
    if (!listed) return;
    let canceled = false;
    void backend<Media>("detail", { id, kind })
      .then((full) => {
        if (canceled) return;
        registerMedia([full]);
        setFound({ id, media: full });
      })
      .catch((error: Error) => {
        if (!canceled) setFound({ id, error: error.message });
      });
    return () => {
      canceled = true;
    };
  }, [id, kind, listed]);
  const current = found?.id === id ? found : undefined;
  return {
    media: current?.media ?? media,
    ready: !listed || !!current?.media,
    error: current?.error ?? "",
  };
}
