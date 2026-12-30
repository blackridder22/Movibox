// Quality-upgrade rules: what the library already has, what would be better, and how to say it.
// The desktop scheduler decides with the same comparison, in upgrades.rs.
import type { LibraryEntry, Media, Rule } from "./types";

/** The resolution a quality label or file name states, read like `resolution_height`; 0 if none. */
export function qualityHeight(label: string) {
  const value = label.toLowerCase();
  if (value.includes("2160") || value.includes("4k")) return 2160;
  return [1080, 720, 480].find((height) => value.includes(String(height))) ?? 0;
}

export type Picture = NonNullable<Rule["upgradePicture"]>;

export const pictureNames: Record<Picture, string> = { hdr: "HDR", dv: "Dolby Vision" };

const pictureLevel = (picture?: Picture) => (picture === "dv" ? 2 : picture === "hdr" ? 1 : 0);

/** The picture format a quality label or file name states: 0 none, 1 HDR, 2 Dolby Vision. */
export function statedPicture(label: string) {
  if (/\b(dv|dovi|dolby[ .]?vision)\b/i.test(label)) return 2;
  return /\b(hdr(10)?|hlg)\b|\bhdr10\+/i.test(label) ? 1 : 0;
}

/** "4K or better" as "4K", and with a picture format as "4K Dolby Vision". */
export function targetLabel(quality: string, picture?: Picture) {
  const height = qualityHeight(quality);
  const label = height === 2160 ? "4K" : height ? `${height}p` : quality;
  return picture ? `${label} ${pictureNames[picture]}` : label;
}

export const upgradeLabel = (rule: Rule) =>
  `${targetLabel(rule.quality, rule.upgradePicture)} upgrade`;

/** Highest first. An upgrade needs a real target, so "Any quality" is not one. */
export const upgradeTargets = ["4K or better", "1080p or better", "720p or better"];

type File = Pick<LibraryEntry, "path" | "quality" | "missing">;

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? "";

/** A file's resolution and picture format, from its label or its name, whichever says more. */
const fileGrade = ({ path, quality }: File) => ({
  height: Math.max(qualityHeight(quality ?? ""), qualityHeight(fileName(path))),
  picture: Math.max(statedPicture(quality ?? ""), statedPicture(fileName(path))),
});

/**
 * The targets that would improve at least one of these files. Unknown qualities do not count.
 * With a picture format, a file at the target's resolution that lacks the format counts too.
 */
export function targetsAbove(files: File[], kind: Media["kind"], picture?: Picture) {
  const grades = files
    .filter((file) => !file.missing)
    .map(fileGrade)
    .filter((grade) => grade.height);
  if (!grades.length) return [];
  const wanted = pictureLevel(picture);
  const best = grades.reduce((a, b) =>
    b.height > a.height || (b.height === a.height && b.picture > a.picture) ? b : a,
  );
  // Only the best copy of a movie matters; each episode of a series is upgraded on its own.
  const compared = kind === "movie" ? [best] : grades;
  return upgradeTargets.filter((target) => {
    const height = qualityHeight(target);
    return compared.some(
      (file) => height > file.height || (height === file.height && file.picture < wanted),
    );
  });
}

/** Whether any upgrade could apply to these files, by resolution or by picture format. */
export const canUpgrade = (files: File[], kind: Media["kind"]) =>
  targetsAbove(files, kind, "dv").length > 0;

/** What the library offers to watch for: the preferred quality, when it beats the file. */
export const offeredTarget = (files: File[], kind: Media["kind"], preferred: string) =>
  targetsAbove(files, kind).find((target) => qualityHeight(target) === qualityHeight(preferred));

const ruleName = (
  title: string,
  { upgrade, quality, upgradePicture }: Pick<Rule, "upgrade" | "quality" | "upgradePicture">,
) => `${title} · ${upgrade ? `${targetLabel(quality, upgradePicture)} upgrade` : quality}`;

/** Changes what a rule is for. Its name follows along until the user has written another one. */
export function retarget(rule: Rule, title: string, change: Partial<Rule>): Rule {
  const next = { ...rule, ...change };
  return rule.name === ruleName(title, rule) ? { ...next, name: ruleName(title, next) } : next;
}

/** What a check would find for the files of the preview. Nothing is searched or downloaded. */
export function demoUpgradeCheck(rule: Rule, files: File[], kind: Media["kind"]): Partial<Rule> {
  const present = files.some((file) => !file.missing);
  if (present && targetsAbove(files, kind, rule.upgradePicture).includes(rule.quality))
    return {
      status: "active",
      upgradeFound: true,
      result: "Upgrade found · preview only, nothing is downloaded",
    };
  return {
    status: present && kind === "movie" ? "complete" : "active",
    upgradeFound: false,
    result: present ? "Nothing left to upgrade" : "No file in the Library to upgrade",
  };
}
