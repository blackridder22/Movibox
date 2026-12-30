import { Download } from "./icons";
import { Presence } from "./motion";
import { PhoneRow } from "./phone-parts";
import { PhoneSources } from "./phone-sources";
import { PhoneMonitorButton, PhoneTitlePage } from "./phone-title";
import { PosterCard } from "./poster-grid";
import { navigate } from "./routing";
import { useSimilarMovies } from "./similar-titles";
import { SearchNotes } from "./source-list";
import { PrepareConfirm, useSourceDownload, useTitleKeys } from "./title-download";
import { Credits } from "./title-inspector";
import { runtimeLabel } from "./titles";
import type { Media } from "./types";

const openTitle = (item: Media) => navigate("discover", item.id);

/** A movie's page on the phone: its sources in one list, the download in the bar below. */
export function PhoneMovie({
  media,
  onMonitor,
}: {
  media: Media;
  onMonitor: (id: string) => void;
}) {
  const download = useSourceDownload(media);
  const related = useSimilarMovies(media);
  const { release, search } = download;
  const monitor = () => onMonitor(media.id);
  useTitleKeys({ M: monitor, Enter: download.start });
  return (
    <>
      <PhoneTitlePage
        media={media}
        length={runtimeLabel(media.runtime)}
        actions={
          <>
            <button
              type="button"
              className="phone-cap lime phone-bar-main"
              disabled={!download.ready || download.busy}
              aria-busy={download.busy || undefined}
              onClick={download.start}
            >
              <Download size={18} />
              Download now
              {release?.size ? <span>{release.size.toFixed(1)} GB</span> : null}
            </button>
            <PhoneMonitorButton media={media} onMonitor={monitor} />
          </>
        }
      >
        <PhoneSources download={download} onMonitor={monitor} />
        <div className="phone-title-more">
          {!search.loading && search.report && <SearchNotes report={search.report} />}
          <Credits media={media} />
        </div>
        {related.length > 0 && (
          <PhoneRow title="More like this" action="Show more titles like this">
            {related.map((item) => (
              <PosterCard key={item.id} media={item} onOpen={openTitle} />
            ))}
          </PhoneRow>
        )}
      </PhoneTitlePage>
      <Presence>
        {download.confirm && <PrepareConfirm key="Confirm" download={download} />}
      </Presence>
    </>
  );
}
