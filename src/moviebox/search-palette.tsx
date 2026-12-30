import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { usePresence } from "motion/react";
import { ChevronRight, History, Search, X } from "./icons";
import { Artwork } from "./artwork";
import { usePhone } from "./phone";
import { navigate } from "./routing";
import { clearRecentSearches, recordRecentSearch, removeRecentSearch, useSlice } from "./store";
import { matchesQuery, mergeTitles, ofKind, useTitles } from "./titles";
import type { Media } from "./types";

const optionId = (index: number) => `moviebox-search-option-${index}`;

function Option({
  index,
  active,
  onSelect,
  children,
}: {
  index: number;
  active: number;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="option"
      id={optionId(index)}
      tabIndex={-1}
      className="palette-option"
      aria-selected={index === active}
      onClick={onSelect}
    >
      {children}
    </button>
  );
}

function Results({
  query,
  active,
  onOpen,
  onViewAll,
}: {
  query: string;
  active: number;
  onOpen: (item: Media) => void;
  onViewAll: () => void;
}) {
  const { movies, series } = useTitles(query);
  const items = useMemo(
    () =>
      mergeTitles(ofKind(movies.items, "movie"), ofKind(series.items, "series")).filter((item) =>
        matchesQuery(item, query),
      ),
    [movies.items, series.items, query],
  );
  const shown = items.slice(0, 6);
  const loading = movies.loading || series.loading;
  return (
    <>
      <div className="palette-heading">Titles</div>
      {shown.map((item, index) => (
        <Option key={item.id} index={index} active={active} onSelect={() => onOpen(item)}>
          <span className="palette-thumb">
            <Artwork src={item.poster} loading="lazy" />
          </span>
          <span className="palette-copy">
            {item.title}
            <small>
              {item.year} · {item.kind === "movie" ? "Movie" : "Series"}
            </small>
          </span>
        </Option>
      ))}
      {!shown.length && (
        <p className="palette-note" role="status">
          {loading ? "Searching…" : movies.error && series.error ? movies.error : "No titles found"}
        </p>
      )}
      <div className="palette-heading">Actions</div>
      <Option index={shown.length} active={active} onSelect={onViewAll}>
        <span className="palette-icon">
          <Search size={15} />
        </span>
        <span className="palette-copy">
          {loading && !items.length
            ? "View all results"
            : `View all ${items.length} ${items.length === 1 ? "result" : "results"}`}
        </span>
        <ChevronRight size={14} />
      </Option>
    </>
  );
}

export function SearchPalette({ onClose }: { onClose: () => void }) {
  const recentSearches = useSlice("recentSearches");
  const [present, safeToRemove] = usePresence();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const phone = usePhone();
  const deferredQuery = useDeferredValue(query);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const searching = Boolean(query.trim());
  const recents = recentSearches.slice(0, 8);
  useEffect(() => {
    document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const options = () => listRef.current?.querySelectorAll<HTMLElement>("[role=option]") ?? [];
  const open = (item: Media) => {
    recordRecentSearch({
      mediaId: item.id,
      title: item.title,
      kind: item.kind,
      query: query.trim(),
    });
    onClose();
    navigate("discover", item.id);
  };
  const viewAll = (value = query.trim()) => {
    if (!value) return;
    recordRecentSearch({ query: value });
    onClose();
    navigate("discover", undefined, { q: value });
  };
  return (
    <Dialog.Root
      open={present}
      onOpenChangeComplete={(next) => {
        if (!next) safeToRemove?.();
      }}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal className="modal-layer">
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Viewport className="palette-viewport">
          <Dialog.Popup className="palette" initialFocus={inputRef} finalFocus={restore}>
            <Dialog.Title className="sr-only">Search movies and series</Dialog.Title>
            <div className="palette-field">
              <Search size={17} />
              {/* Opening the palette is the activation, so its field is editable at once. */}
              <input
                ref={inputRef}
                id="moviebox-search"
                autoFocus
                role="combobox"
                aria-label="Search movies and series"
                aria-expanded="true"
                aria-controls="moviebox-search-list"
                aria-activedescendant={optionId(active)}
                autoComplete="off"
                spellCheck={false}
                placeholder="Search movies and series"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActive(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    const last = options().length - 1;
                    setActive((i) =>
                      e.key === "ArrowDown" ? Math.min(i + 1, last) : Math.max(i - 1, 0),
                    );
                  }
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const option = options()[active];
                    if (option) option.click();
                    else viewAll();
                  }
                }}
              />
              <kbd>Esc</kbd>
              {phone && <Dialog.Close className="button ghost">Cancel</Dialog.Close>}
            </div>
            <div className="palette-list" id="moviebox-search-list" role="listbox" ref={listRef}>
              {searching ? (
                <Results
                  query={deferredQuery.trim() || query.trim()}
                  active={active}
                  onOpen={open}
                  onViewAll={() => viewAll()}
                />
              ) : recents.length ? (
                <>
                  <div className="palette-heading">
                    Recent
                    <button type="button" onClick={clearRecentSearches}>
                      Clear all
                    </button>
                  </div>
                  {recents.map((item, index) => (
                    <div className="palette-row" key={item.id}>
                      <Option
                        index={index}
                        active={active}
                        onSelect={() => {
                          if (item.mediaId) {
                            onClose();
                            navigate("discover", item.mediaId);
                          } else viewAll(item.query);
                        }}
                      >
                        <span className="palette-icon">
                          <History size={15} />
                        </span>
                        <span className="palette-copy">{item.title || item.query}</span>
                        {item.kind && <small>{item.kind === "movie" ? "Movie" : "Series"}</small>}
                      </Option>
                      <button
                        type="button"
                        className="palette-remove"
                        aria-label={`Remove ${item.title || item.query} from recent searches`}
                        onClick={() => removeRecentSearch(item.id)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ))}
                </>
              ) : (
                <p className="palette-note">Your recent searches will appear here.</p>
              )}
            </div>
            <div className="palette-footer" aria-hidden="true">
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> Navigate
              </span>
              <span>
                <kbd>Enter</kbd> Open
              </span>
              <span>
                <kbd>Esc</kbd> Close
              </span>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
