import { memo, useState } from "react";
import { catalog } from "./model";

const rows = 4;
const columns = 9;
const slots = rows * columns;

function wallPosters() {
  const posters: string[] = [];
  for (const media of catalog) {
    if (posters.length === slots) break;
    if (media.poster && !posters.includes(media.poster)) posters.push(media.poster);
  }
  // A handful of titles would read as a pattern, so only a fuller set is repeated.
  return Array.from({ length: slots }, (_, slot) =>
    posters.length < columns ? posters[slot] : posters[slot % posters.length],
  );
}

/** Still artwork behind the setup card, taken only from titles the app already holds. */
export const PosterWall = memo(function PosterWall() {
  const [posters] = useState(wallPosters);
  return (
    <div className="launch-wall" aria-hidden="true">
      {Array.from({ length: rows }, (_, row) => (
        <div key={row}>
          {posters.slice(row * columns, (row + 1) * columns).map((poster, column) => (
            <span key={column}>
              {poster && (
                <img src={poster} alt="" loading="lazy" decoding="async" draggable={false} />
              )}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
});
