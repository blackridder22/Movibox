// Connecting TorBox with a sign-in code: what to show, and when to ask again. No React here.

/** A code to type on the TorBox website. The half that redeems the key never leaves native. */
export type SignInCode = {
  attempt: string;
  code: string;
  /** The page "Open TorBox" opens. */
  verificationUrl: string;
  /** That page opens with the code already typed in. */
  prefilled?: boolean;
  friendlyUrl: string;
  /** When the code stops working, in milliseconds. */
  expiresAt: number;
  /** Seconds to wait between checks. */
  interval: number;
};
/** What a successful connection reports back; the same answer a pasted key gets. */
export type Account = { connected?: boolean; plan?: unknown; expiresAt?: unknown } | null;
export type PollResult =
  | { state: "waiting" | "expired" | "used" }
  | { state: "connected"; account?: Account };

export type Phase = "idle" | "starting" | "waiting" | "connected" | "expired" | "used" | "failed";

/** "123456" reads more easily as "123 456". */
export function groupCode(code: string) {
  const size = code.length % 3 !== 0 && code.length % 4 === 0 ? 4 : 3;
  return code.match(new RegExp(`.{1,${size}}`, "g"))?.join(" ") ?? "";
}

/** One character at a time, so a screen reader says digits rather than a number. */
export const spellCode = (code: string) => code.split("").join(" ");

/** The address as someone would type it: no scheme, no trailing slash. */
export const shortAddress = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

export const secondsLeft = (expiresAt: number, now: number) =>
  Math.max(0, Math.ceil((expiresAt - now) / 1000));

export function timeLeft(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  return minutes ? `${minutes} min ${String(whole % 60).padStart(2, "0")} s` : `${whole} s`;
}

/** Where a check leaves the sign-in. An answer this app does not know stops the wait. */
export function phaseAfter(result: PollResult | null | undefined): Phase {
  const state = result?.state;
  return state === "waiting" || state === "connected" || state === "expired" || state === "used"
    ? state
    : "failed";
}

/** What is happening, in the words shown under the code. */
export function statusText(phase: Phase, preview = false) {
  switch (phase) {
    case "idle":
      return "MoviBox shows a 6-digit code. You approve it on the TorBox website, and MoviBox connects by itself.";
    case "starting":
      return "Getting a sign-in code from TorBox…";
    case "waiting":
      return preview
        ? "Preview only. This sample code connects by itself in a few seconds."
        : "Waiting for you to approve in the browser…";
    case "connected":
      return preview ? "Preview only. Nothing was connected or stored." : "TorBox connected.";
    case "expired":
      return "This code has expired. Get a new code to try again.";
    case "used":
      return "This code was already used. Get a new code to try again.";
    case "failed":
      return "MoviBox could not get a sign-in code. Try again.";
  }
}

/** The one thing to do next in each phase. */
export function nextStep(phase: Phase): { label: string; does: "start" | "open" | "wait" } {
  if (phase === "idle") return { label: "Get a sign-in code", does: "start" };
  if (phase === "starting") return { label: "Get a sign-in code", does: "wait" };
  if (phase === "waiting") return { label: "Open TorBox", does: "open" };
  if (phase === "connected") return { label: "Open TorBox", does: "wait" };
  return { label: "Get a new code", does: "start" };
}

/** Milliseconds until the next check: TorBox's own pace, slower while checks keep failing. */
export function pollDelay(interval: number, failures = 0) {
  const pace = Math.max(3, interval);
  return Math.max(pace, Math.min(pace * 2 ** Math.max(0, failures), 30)) * 1000;
}

/**
 * Stands in for the native side in the browser preview: a sample code that "connects" on the
 * second check. Nothing is sent anywhere and nothing is stored.
 */
export function previewSignIn(now: () => number = Date.now) {
  let checks = 0;
  return async (action: string): Promise<unknown> => {
    if (action === "provider.code.start") {
      checks = 0;
      const code: SignInCode = {
        attempt: "preview",
        code: "428517",
        verificationUrl: "https://torbox.app/oauth/device?app=MoviBox&code=428517",
        prefilled: true,
        friendlyUrl: "https://tor.box/link",
        expiresAt: now() + 600_000,
        interval: 3,
      };
      return code;
    }
    if (action === "provider.code.poll") {
      checks += 1;
      const result: PollResult =
        checks < 2 ? { state: "waiting" } : { state: "connected", account: null };
      return result;
    }
    return null;
  };
}
