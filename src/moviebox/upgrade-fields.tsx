import { useSlice } from "./store";
import { worded } from "./device";
import { Banner, SettingRow, Tabs, Toggle } from "./ui";
import { pictureNames, targetLabel, targetsAbove, type Picture } from "./upgrades";
import type { LibraryEntry, Media, Rule } from "./types";

/** The part of the rule form about upgrades: which job the rule has, and what happens to files. */
export function UpgradeFields({
  rule,
  kind,
  files,
  change,
}: {
  rule: Rule;
  kind: Media["kind"];
  /** The files of this title in the Library. */
  files: LibraryEntry[];
  change: (patch: Partial<Rule>) => void;
}) {
  const { quality } = useSlice("preferences");
  const series = kind === "series";
  const picture = rule.upgradePicture;
  const target = targetLabel(rule.quality, picture);
  const choose = (value: string) => {
    const upgrade = value === "upgrade";
    if (upgrade === !!rule.upgrade) return;
    if (!upgrade) {
      change({ upgrade, quality, trashReplaced: false, upgradePicture: undefined });
      return;
    }
    // A file already at the top resolution can only gain a picture format.
    const upgradePicture = ([undefined, "hdr", "dv"] as const).find(
      (format) => targetsAbove(files, kind, format).length,
    );
    const targets = targetsAbove(files, kind, upgradePicture);
    const wanted = targets.includes(quality) ? quality : (targets[0] ?? rule.quality);
    change({ upgrade, quality: wanted, upgradePicture });
  };
  const choosePicture = (upgradePicture?: Picture) => {
    const targets = targetsAbove(files, kind, upgradePicture);
    // Keeps the resolution when it still leads somewhere, else the nearest one that does.
    const keep = !targets.length || targets.includes(rule.quality);
    change({ upgradePicture, quality: keep ? rule.quality : targets.at(-1)! });
  };
  return (
    <>
      <SettingRow
        title="What to look for"
        description={
          rule.upgrade
            ? `A better copy of the ${series ? "episodes" : "file"} you already have.`
            : series
              ? "Episodes you do not have yet."
              : "The first release that matches."
        }
      >
        <Tabs
          segmented
          value={rule.upgrade ? "upgrade" : "releases"}
          onChange={choose}
          items={[
            { value: "releases", label: "New releases" },
            { value: "upgrade", label: "Quality upgrade" },
          ]}
        />
      </SettingRow>
      {rule.upgrade && (
        <>
          <Banner title="What happens to your files">
            {series
              ? `Each episode in your Library below ${target} is downloaded again in ${target}. `
              : `The ${target} file is downloaded next to the one you have. `}
            {rule.trashReplaced
              ? worded(
                  "Once it is complete, your Library opens the new file and the older one moves to the system Trash. If the older file is outside your library folder or the new one looks incomplete, both stay.",
                  "Once it is complete, your Library opens the new file and the older one is deleted from this phone. It cannot be brought back. If the new file looks incomplete, both stay.",
                )
              : worded(
                  "Once it is complete, your Library opens the new file. The older one stays on disk until you move it to the Trash yourself.",
                  "Once it is complete, your Library opens the new file. The older one stays on this phone until you delete it yourself.",
                )}
            {" Titles you marked as watched are skipped."}
          </Banner>
          <SettingRow
            title="Picture"
            description={
              picture
                ? `A file that does not say ${pictureNames[picture]} in its name is replaced by one that does, never at a lower resolution.`
                : "Only the resolution is compared. Choose HDR or Dolby Vision to ask for it as well."
            }
          >
            <Tabs
              segmented
              value={picture ?? "any"}
              onChange={(value) => choosePicture(value === "any" ? undefined : (value as Picture))}
              items={[
                { value: "any", label: "Any" },
                { value: "hdr", label: pictureNames.hdr },
                { value: "dv", label: pictureNames.dv },
              ]}
            />
          </SettingRow>
          <SettingRow
            title={worded("Move the replaced file to the Trash", "Delete the replaced file")}
            description={worded(
              `Off keeps both files. You can still move the older one later from ${series ? "this monitor" : "the Library"}.`,
              `When this is on, the older file is deleted from this phone and cannot be brought back. Off keeps both files. You can still delete the older one later from ${series ? "this monitor" : "the Library"}.`,
            )}
          >
            <Toggle
              checked={!!rule.trashReplaced}
              label={worded("Move the replaced file to the Trash", "Delete the replaced file")}
              onChange={(trashReplaced) => change({ trashReplaced })}
            />
          </SettingRow>
        </>
      )}
    </>
  );
}
