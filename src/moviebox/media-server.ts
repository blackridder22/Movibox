export type MediaServerKind = "plex" | "jellyfin";
export type MediaServerStatus =
  | { connected: false }
  | {
      connected: true;
      kind: MediaServerKind;
      url: string;
      name: string;
      enabled: boolean;
      lastRefreshAt: number | null;
      lastRefreshError: string | null;
    };

type MediaServer = {
  id: MediaServerKind;
  name: string;
  mark: string;
  /** What the server calls the secret it wants. */
  secret: string;
  address: string;
  help: string;
  guide?: string;
};

export const mediaServers: MediaServer[] = [
  {
    id: "plex",
    name: "Plex",
    mark: "P",
    secret: "Plex token",
    address: "http://localhost:32400",
    help: "In Plex Web, open a movie, choose Get Info, then View XML. The token is the X-Plex-Token value at the end of that page’s address. Use the server owner’s token.",
    guide:
      "https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/",
  },
  {
    id: "jellyfin",
    name: "Jellyfin",
    mark: "J",
    secret: "API key",
    address: "http://localhost:8096",
    help: "In Jellyfin, open the Dashboard as an administrator, choose API Keys, and create a key for MoviBox.",
  },
];

export const mediaServer = (kind: MediaServerKind) =>
  mediaServers.find((server) => server.id === kind)!;

/** Catches a missing scheme before the desktop app checks the address for real. */
export function addressError(address: string) {
  if (!address.trim() || /^https?:\/\/[^/\s]/i.test(address.trim())) return "";
  return "Start the address with http:// or https://.";
}

export function lastRefresh(status: MediaServerStatus, format: (at: number) => string) {
  if (!status.connected || !status.lastRefreshAt) return "Not yet";
  return `${status.lastRefreshError ? "Failed" : "Asked"} ${format(status.lastRefreshAt)}`;
}

/** The connection the browser preview pretends to have. Nothing the user typed is kept in it. */
export function previewConnection(kind: MediaServerKind): MediaServerStatus {
  return {
    connected: true,
    kind,
    url: mediaServer(kind).address,
    name: "Preview server",
    enabled: true,
    lastRefreshAt: null,
    lastRefreshError: null,
  };
}
