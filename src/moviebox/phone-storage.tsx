import { backend } from "./backend";
import { os } from "./device";
import { keptIn, type VideoPlace } from "./phone-labels";
import { notify, useSlice } from "./store";
import { Banner, Button } from "./ui";

function AndroidSetting({ allow = false }: { allow?: boolean }) {
  return (
    <p className="phone-storage-action">
      <Button
        variant={allow ? "secondary" : "ghost"}
        onClick={() => void backend("storage.allow").catch((error: Error) => notify(error.message))}
      >
        {allow ? "Allow in Android’s settings" : "Open Android’s setting"}
      </Button>
    </p>
  );
}

/**
 * Where a phone keeps the videos. There is no folder to choose there: Android's "all files"
 * permission decides between the shared Movies folder and MoviBox's own storage.
 */
export function PhoneStorage({ folder, place }: { folder: string; place: VideoPlace | undefined }) {
  const library = useSlice("library");
  const path = <p className="mono phone-storage-path">{place?.folder ?? folder}</p>;
  if (place?.shared)
    return (
      <Banner title="Your videos are kept in Movies › MoviBox">
        Your Files app and other players find them there, and they stay on this phone if MoviBox is
        uninstalled. Play opens them in a player app.
        {keptIn(
          library.map((file) => file.path),
          place.own,
        ) && (
          <p>
            Videos downloaded before you allowed this are still in MoviBox’s own storage, which
            Android empties when MoviBox is uninstalled.
          </p>
        )}
        {path}
        <AndroidSetting />
      </Banner>
    );
  if (place?.offered)
    return (
      <Banner title="Your videos are kept in MoviBox’s own storage">
        Other apps cannot browse that storage, and Android empties it when MoviBox is uninstalled.
        <p>
          Allow access to all files, and new downloads go to Movies › MoviBox instead: your Files
          app and other players find them there, and they stay if MoviBox is uninstalled. Android
          has one switch for this and it covers every file on the phone. MoviBox reads and writes
          only its own folder.
        </p>
        {path}
        <AndroidSetting allow />
      </Banner>
    );
  // Until Android has answered, only the folder is certain.
  if (!place && os === "android") return <Banner title="Where your videos are kept">{path}</Banner>;
  return (
    <Banner title="Where your videos are kept">
      MoviBox keeps them in its own storage on this phone, and Play opens them in a player app.
      Android removes this storage, and the videos in it, when MoviBox is uninstalled.
      {path}
    </Banner>
  );
}
