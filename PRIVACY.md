# MoviBox privacy notice

Maintainer: **blackridder22**  
Public privacy contact: **[br22.dev@gmail.com](mailto:br22.dev@gmail.com)**  
Country of operation: **United States**  
Effective date: **December 30, 2026**

This notice describes the official MoviBox application, on a computer and on Android, and feedback submitted to its maintainers. It does not cover independently operated forks or the separate services you choose to connect.

## Information on your device

MoviBox stores settings, configured service and add-on addresses, account connection information, search activity, title metadata, download jobs and history, library file paths, monitoring rules, a list of recent notifications, and diagnostic events locally. Downloaded videos and subtitles are written to the destinations you select.

To answer the next search faster, and to keep a list on screen when a source is unreachable, MoviBox also remembers on your device which releases each of your sources listed for a title. It keeps each release's name, size and identifying hash for up to 14 days. It does not keep links, which can contain your own keys. This record is left out of backups, and clearing your recent searches deletes it.

When notifications are switched on, MoviBox hands them to your operating system. They name the titles involved, and your operating system may show them on the lock screen and keep them in its own notification history. MoviBox does not send notifications to any other device or service.

Dedicated provider tokens and supported integration credentials are stored using the operating system's credential store. They are read into memory when needed to contact the relevant service. Your operating system may ask permission to provide a stored credential to MoviBox. If you sign in to OpenSubtitles with a username and password, the password is kept there too, so MoviBox can sign in again when a session ends; disconnecting OpenSubtitles removes it. An add-on link that has your own configuration or key in it is kept there as well, and MoviBox's settings keep only the add-on's site; removing the add-on removes the link. MoviBox does not need your operating system login password as an application account password.

Local databases, caches, exported reports, and backups are not all encrypted by MoviBox. A custom service address may itself contain private configuration or credentials. So can an add-on link that your credential store did not accept: it then stays in MoviBox's settings, and Settings → Sources & add-ons says so next to the add-on. Protect your device, OS account, backups, and files accordingly.

Portable MoviBox backups exclude dedicated integration credentials and private source URLs, but can include media titles, recent searches, watched markers, file paths, and automation settings. Treat a backup as personal information. Recovery copies and files you export remain in their selected locations until removed.

## On Android

On an Android phone, MoviBox keeps its settings and library records in its own private storage. Saved keys, tokens and passwords are sealed there with a key held by the Android Keystore, which serves as the credential store this notice refers to; they cannot be read on another device. Android's cloud backup and phone-to-phone transfer are switched off for MoviBox, so none of this is copied to your Google account or to a new phone. Use MoviBox's own backup to move your library.

Downloaded videos and subtitles are written to MoviBox's own storage on the phone. Uninstalling MoviBox removes its settings, its saved keys and that storage, including the videos in it. If you allow "All files access" for MoviBox in Android's settings, new videos and subtitles are written to the phone's shared `Movies/MoviBox` folder instead, where other apps can read them and where they remain after MoviBox is uninstalled. That Android permission covers every file in the phone's shared storage; MoviBox uses it only to read and write its own folder there, and you can withdraw it in Android's settings at any time. Removing a library file on a phone deletes it at once; there is no Trash to recover it from.

When you press Play, MoviBox hands that one file to the video player app you choose and lets it read that file. While a download is running, Android shows a permanent MoviBox notification, which is what allows the download to continue while the app is out of sight. Android asks your permission before MoviBox shows any notification. A backup or subtitle file you pick with Android's file picker is copied into MoviBox's cache while it is read and removed afterwards.

MoviBox on a phone is not installed from an app store, so it fetches its own updates as described under "Diagnostics and updates" below. A new version is downloaded by itself only on a network that Android does not count as metered, is checked against the release's signature, and is then handed to Android to install. Android lets an app do that only after you turn on "Install unknown apps" for MoviBox in Android's settings. MoviBox uses that permission only for its own updates, and you can withdraw it there at any time. After an update, Android may show a MoviBox notification saying which version was installed.

## Connections to other services

The app contacts services needed for the features you use. These can include Cinemeta and other Stremio-compatible add-ons; TorBox and Real-Debrid; TMDB; OpenSubtitles; Trakt; a Plex or Jellyfin server you connect; configured indexers or local services; and hosts serving metadata, images, subtitles, or downloads.

Depending on the feature, a service may receive search terms, title or episode identifiers, torrent hashes or source links, file-selection requests, language preferences, authentication credentials for that service, and ordinary network information such as your IP address and request headers. Subtitle services can also receive a file hash, size, and original filename. The built-in Cinemeta catalog can be contacted without a separate provider login. Enabled monitoring and background jobs can make requests while the app is running, including when its main window is closed.

**TorBox.** While TorBox is connected, a search also asks TorBox whether the title is already among your own TorBox downloads. That request carries the title's name and your TorBox key, as other requests to TorBox do. If you connect TorBox with a sign-in code, MoviBox asks TorBox for a short code, sends only the app name "MoviBox" with that request, and checks with TorBox every few seconds until you approve the code in your browser. The API key TorBox then returns is kept only in your operating system's credential store, exactly like a pasted key. Neither the key nor the code is written to logs, settings, backups or exports.

**Trakt.** Connecting a Trakt account is optional. While it is connected, MoviBox reads your Trakt watch history, watchlist, and playback progress to show them in the app and to skip titles you have already watched. Unless you switch sending off, it also tells Trakt which movies and episodes you mark as watched or not watched, with the time of each change. Changes made while Trakt cannot be reached wait on your device and are sent later. Disconnecting asks Trakt to revoke MoviBox's access and removes the sign-in from your device; it does not delete history already stored in your Trakt account.

**Plex and Jellyfin.** Connecting your own Plex or Jellyfin server is optional. MoviBox then asks that server to rescan its libraries after downloads finish, or when you request it. Requests go only to the address you entered and carry the token or API key you saved for it. MoviBox reads the server's name and its list of libraries to do this. It does not send the server your searches, watched markers, or download history.

**Services on your own network.** An indexer, Plex server, or Jellyfin server can be reached at a private address on your own network. If that address starts with `http://` instead of `https://`, requests to it, including its API key or token, are not encrypted in transit and can be read by other devices on that network. MoviBox accepts an unencrypted indexer address only for your own computer or network. Your operating system may ask you to allow MoviBox to find and connect to devices on your local network; without that permission these local services cannot be reached.

If you use a peer-to-peer transfer path, peers and trackers can receive your IP address and torrent activity. Direct and cloud-provider download paths involve the selected provider or file host instead. MoviBox does not make these connections anonymous.

Third-party services handle information under their own policies. Uninstalling MoviBox, clearing local history, or disconnecting a service does not delete the provider's records or cancel its subscription. Use that service's account controls for those actions.

## Optional feedback

Opening the feedback dialog or its browser fallback loads a form hosted by **Tally**. MoviBox supplies the app version and operating-system label in the form URL at that time. Tally receives the network information needed to serve the form before you submit it.

When you submit, Tally receives your answers and any screenshot or contact email you choose to provide. The form also records a submission identifier and time. Responses are copied to the maintainers' **Airtable** feedback base so they can investigate problems, prioritize improvements, and reply if you provided contact details.

No MoviBox account is required. Feedback is optional. MoviBox does not automatically attach provider keys, download history, private service URLs, or diagnostic logs to the form. Screenshots and text may contain anything you include, so remove credentials and other people's personal information before submitting. Not providing an email does not guarantee that the content of a response is anonymous.

Feedback is used for product improvement, troubleshooting, and responding to your request. It is not a marketing subscription. The maintainers do not sell feedback or use it for targeted advertising. They will not publish identifiable feedback, contact details, or screenshots as public GitHub issues without permission; a summary with identifying details removed may inform development work.

See [Tally's privacy policy](https://tally.so/help/privacy-policy) and [Airtable's privacy policy](https://www.airtable.com/company/privacy). Their infrastructure, subprocessors, retention, and international transfer arrangements also apply. Feedback may be accessed by the maintainer in the United States and processed in countries where those providers operate. Do not assume that both services store information in the same country. Where legally required, processing and transfers must use the providers' applicable data-processing agreements and safeguards; you may ask the privacy contact for information about them.

## Diagnostics and updates

MoviBox keeps diagnostic events locally for troubleshooting. Copying or exporting a diagnostic report is an explicit action; exporting alone does not send it to the maintainers. Review a report before sharing it. Redaction is not a guarantee that every free-text error message or file name is free of personal information.

Builds configured with a signed update feed check it when MoviBox starts and once a day while automatic checking is enabled, or when you request a check. Release builds read the feed and download updates from the project's releases on GitHub, which receives ordinary request metadata and information needed to select an update; nothing about your library or accounts is sent. A local build has no update feed configured. A newer version is installed by itself while "Install automatically" is on; with it off, installing requires a separate action in the app.

The reviewed MoviBox interface does not include an automatic analytics or crash-report upload service. This is not a claim that connected providers, image hosts, GitHub, Tally, or Airtable make no logs of their own.

## Retention and deletion

Local information remains until you remove it through the app or delete its application data. Clearing history does not necessarily delete downloaded files, backups, provider records, or copies you exported. Removing the application alone may leave its data and OS credential entries behind. Disconnect accounts in Settings and revoke credentials at the provider if you no longer want them used.

Feedback is retained while needed to investigate the report, respond, maintain a relevant development record, or meet a specific legal or security obligation. Retention is reviewed manually, taking into account whether the report is resolved and whether identifying details are still needed. There is currently no automatic feedback-deletion schedule configured. Deletion requests and manual cleanup must cover **both Tally and Airtable**. Service backups and legal retention are governed by the relevant provider's arrangements.

You can request access, correction, or deletion of feedback using the privacy contact above. Include enough information to locate your response, such as its date or submission identifier, without sending a password or API key. If you submitted no contact information, the maintainer may need additional context to locate the response and verify the request.

Depending on applicable law, you may also have rights to object to processing, restrict processing, receive a portable copy, withdraw consent where processing relies on it, or complain to your local data-protection authority. Where a legal basis is required, ordinary feedback handling relies on the legitimate interests of understanding reports, improving the app, and answering requests; legally required records rely on the relevant legal obligation. **You may object to processing based on legitimate interests** by contacting the privacy address above. Consent will be requested for an additional use where required and can be withdrawn for that use.

Feedback is not used for solely automated decisions producing legal or similarly significant effects. You do not have to submit feedback to use MoviBox. Do not submit sensitive personal information or information about a child. If such information was submitted in error, contact the maintainer to request its removal.

## Security and changes

Access to feedback is limited to people who need it to maintain MoviBox and the providers processing it. Information may also be disclosed when required by law or necessary to respond to a specific security incident or legal claim. No application, device, or hosted service can promise absolute security. Report privacy or security issues to the contact above without including credentials or other unnecessary personal information.

Material changes to data handling will be explained in an updated notice with a new effective date. New integrations or processing purposes require a review of this notice before release.
