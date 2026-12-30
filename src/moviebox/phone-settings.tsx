// Settings on the phone: a list of sections, and each section as a page of its own.
import { useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, Search, X } from "./icons";
import { useKeptScroll } from "./phone";
import { hashFor, navigate, stepBackFor } from "./routing";
import { groupedSections, matchingSections } from "./settings-sections";
import { GroupLabel, StageBar } from "./stage";
import { IconButton, Input } from "./ui";

export function PhoneSettingsList() {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<HTMLElement | null>(null);
  useKeptScroll(page, "settings");
  const found = matchingSections(query);
  return (
    <section key="list" className="page phone-settings-list" ref={setPage}>
      <StageBar title="Settings" />
      <label className="stage-search">
        <Search size={17} />
        <Input
          placeholder="Search settings"
          aria-label="Search settings"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // The Enter that starts editing has already been handled by the input.
            if (event.key === "Enter" && !event.defaultPrevented && query.trim() && found[0])
              navigate("settings", found[0].name);
          }}
        />
        {query && (
          <IconButton label="Clear the settings search" onClick={() => setQuery("")}>
            <X size={16} />
          </IconButton>
        )}
      </label>
      <nav aria-label="Settings sections">
        {groupedSections(found).map(({ group, sections }) => (
          <section key={group} aria-label={group}>
            <GroupLabel>{group}</GroupLabel>
            <div className="phone-list">
              {sections.map(({ name, icon: Icon }) => (
                <a key={name} className="phone-link-row" href={hashFor("settings", name)}>
                  <Icon size={19} />
                  <span>{name}</span>
                  <ChevronRight size={16} />
                </a>
              ))}
            </div>
          </section>
        ))}
        {!found.length && <p className="muted">No settings match “{query.trim()}”.</p>}
      </nav>
    </section>
  );
}

export function PhoneSettingsSection({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section key={name} className="page settings-page">
      <header className="stage-bar">
        <a
          className="phone-cap phone-back"
          aria-label="Back to Settings"
          href="#/settings"
          onClick={(event) => stepBackFor(event, "settings")}
        >
          <ArrowLeft size={18} />
          Settings
        </a>
      </header>
      {children}
    </section>
  );
}
