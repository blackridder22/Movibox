import { Banner } from "./ui";

/** Where a phone keeps the videos. There is no folder to choose there, so it is only told. */
export function PhoneStorage({ folder }: { folder: string }) {
  return (
    <Banner title="Where your videos are kept">
      MoviBox keeps them in its own storage on this phone, and Play opens them in a player app.
      Android removes this storage, and the videos in it, when MoviBox is uninstalled.
      <p className="mono phone-storage-path">{folder}</p>
    </Banner>
  );
}
