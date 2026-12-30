import { useId, useState, type ReactNode } from "react";
import { native, openExternal } from "./backend";
import { Check, CheckCircle2, CircleHelp, Eye, EyeOff, Lock } from "./icons";
import { ConnectWays, SignInCodeView, SignInStep, useSignInCode, type Way } from "./provider-code";
import { providers } from "./provider-connection";
import { EnterAction } from "./setup-action";
import { notify, preference, runBackend, updateDemo, useSlice } from "./store";
import { Button, IconButton, Input } from "./ui";
import type { Preferences } from "./types";

type Copy = { about: string; secret: string; keyPage: string; uses: string[] };
const copy: Record<string, Copy> = {
  torbox: {
    about: "Marks torrents that are ready now",
    secret: "API key",
    keyPage: "https://torbox.app/settings",
    uses: [
      "Checks which releases are already cached",
      "Adds downloads to your account and fetches the files",
    ],
  },
  realdebrid: {
    about: "Checks a torrent once you submit it",
    secret: "API token",
    keyPage: "https://real-debrid.com/apitoken",
    uses: [
      "Checks whether a release is ready after you submit it",
      "Adds downloads to your account and fetches the files",
    ],
  },
};

// TorBox reports its plan as a number; Real-Debrid sends a word.
const torboxPlans = ["Free", "Essential", "Pro", "Standard"];
function planName(plan: unknown) {
  if (typeof plan === "number") return torboxPlans[plan] ? `${torboxPlans[plan]} plan` : "";
  if (typeof plan !== "string" || !plan) return "";
  return `${plan[0]!.toUpperCase()}${plan.slice(1)} plan`;
}

export const providerConnected = (p: Preferences, id: string) =>
  p.providerAccounts?.[id]?.connected ?? (id === "torbox" && p.provider);

function connectDemoProvider(id: string) {
  if (id === "torbox") {
    preference("provider", true);
    return;
  }
  updateDemo((s) => ({
    ...s,
    preferences: {
      ...s.preferences,
      provider: true,
      defaultProvider: "realdebrid",
      providerAccounts: {
        ...s.preferences.providerAccounts,
        torbox: { connected: providerConnected(s.preferences, "torbox") },
        realdebrid: { connected: true },
      },
    },
  }));
}

/** Providers whose key was accepted while setup is open, with the plan they reported. */
export type VerifiedKeys = Record<string, { plan: string }>;

export function ProviderStep({
  verified,
  onVerified,
  onNext,
  paused,
  actions,
}: {
  verified: VerifiedKeys;
  onVerified: (id: string, plan: string) => void;
  onNext: () => void;
  paused: boolean;
  actions: ReactNode;
}) {
  const p = useSlice("preferences");
  const id = useId();
  const [chosen, setChosen] = useState<string>(
    p.defaultProvider === "realdebrid" ? "realdebrid" : "torbox",
  );
  const [key, setKey] = useState("");
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const provider = providers.find((item) => item.id === chosen) ?? providers[0]!;
  const text = copy[provider.id]!;
  const fresh = verified[provider.id];
  // The preview is always "connected", so there only a key checked in this visit counts.
  const ready = !!fresh || (native && providerConnected(p, provider.id));

  const settled = ready && !key && !error;

  const makeDefault = () => {
    const other = provider.id === "torbox" ? "realdebrid" : "torbox";
    if (p.defaultProvider === other && !providerConnected(p, other))
      preference("defaultProvider", provider.id === "torbox" ? "torbox" : "realdebrid");
  };
  const done = (plan: string, message: string) => {
    setKey("");
    onVerified(provider.id, plan);
    onNext();
    notify(message);
  };
  const [way, setWay] = useState<Way>("code");
  const byCode = provider.id === "torbox" && way === "code";
  const signIn = useSignInCode({
    active: byCode,
    onConnected: (account) => {
      if (!native) {
        done("", "Preview only. Nothing was connected or stored.");
        return;
      }
      makeDefault();
      done(planName(account?.plan), `${provider.name} connected.`);
    },
  });
  // An account that is already connected only needs a code to switch to another one.
  const stepping = byCode && !(ready && signIn.phase === "idle");
  const submit = async () => {
    if (busy) return;
    if (ready && !key) {
      onNext();
      return;
    }
    if (!native) {
      if (key !== "demo-key") {
        setError("Use demo-key to verify the preview. Other values simulate an invalid key.");
        return;
      }
      setBusy(true);
      window.setTimeout(() => {
        connectDemoProvider(provider.id);
        setBusy(false);
        done("", "Demo provider verified. No live connection was made.");
      }, 450);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const account = (await runBackend("provider.connect", { provider: provider.id, key })) as {
        plan?: unknown;
      } | null;
      makeDefault();
      done(planName(account?.plan), `${provider.name} connected.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const paste = async () => {
    try {
      const value = (await navigator.clipboard.readText()).trim();
      if (!value) {
        setError("The clipboard is empty. Copy your key first.");
        return;
      }
      setKey(value);
      setError("");
    } catch {
      setError("The clipboard could not be read. Select the field and paste the key there.");
    }
  };

  return (
    <>
      <div className="launch-providers" role="radiogroup" aria-label="Debrid provider">
        {providers.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={item.id === provider.id}
            disabled={busy}
            onClick={() => {
              if (item.id === provider.id) return;
              setChosen(item.id);
              setKey("");
              setError("");
              setVisible(false);
            }}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
              event.preventDefault();
              const cards = event.currentTarget.parentElement!.querySelectorAll("button");
              cards[(Array.from(cards).indexOf(event.currentTarget) + 1) % cards.length]?.focus();
            }}
          >
            <b>{item.name}</b>
            <span>{copy[item.id]?.about}</span>
            {item.id === provider.id && (
              <i>
                <Check size={12} />
              </i>
            )}
          </button>
        ))}
      </div>
      {provider.id === "torbox" && (
        <ConnectWays
          way={way}
          onChange={(next) => {
            if (busy) return;
            setWay(next);
            setKey("");
            setError("");
            setVisible(false);
          }}
        />
      )}
      {byCode ? (
        <SignInCodeView flow={signIn} connected={ready} />
      ) : (
        <>
          <label className="launch-label" htmlFor={`${id}-key`}>
            {provider.name} {text.secret}
          </label>
          <div className={`launch-field ${error ? "invalid" : ""}`}>
            <Input
              id={`${id}-key`}
              type={visible ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              aria-label={`${native ? "" : "Demo "}${provider.name} ${text.secret}`}
              aria-invalid={!!error}
              aria-describedby={error || !native ? `${id}-note` : undefined}
              placeholder={
                !native
                  ? "Enter demo-key"
                  : ready
                    ? `Enter a new ${text.secret} to replace the saved one`
                    : `Enter your ${provider.name} ${text.secret}`
              }
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setError("");
              }}
            />
            <IconButton
              label={visible ? "Hide key" : "Show key"}
              onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeOff size={16} /> : <Eye size={16} />}
            </IconButton>
            <Button disabled={busy} onClick={() => void paste()}>
              Paste
            </Button>
          </div>
          {error ? (
            <small id={`${id}-note`} className="launch-note error" role="alert">
              {error}
            </small>
          ) : (
            !native &&
            !settled && (
              <small id={`${id}-note`} className="launch-note">
                Preview only. Use demo-key; do not enter a real {text.secret}.
              </small>
            )
          )}
        </>
      )}
      {settled && (
        <div className="launch-ok">
          <CheckCircle2 size={16} />
          {!native ? "Demo key verified" : fresh ? "Key verified" : `${provider.name} connected`}
          {fresh?.plan && <span>{fresh.plan}</span>}
        </div>
      )}
      <ul className="launch-uses">
        {text.uses.map((use) => (
          <li key={use}>
            <Check size={15} />
            {use}
          </li>
        ))}
        <li>
          <Lock size={15} />
          {native
            ? "Kept in your OS credential store, out of logs and exports"
            : "This preview never sends or stores the key"}
        </li>
      </ul>
      <div className="launch-foot">
        {!byCode && (
          <button
            type="button"
            className="launch-help"
            onClick={() =>
              void openExternal(text.keyPage).catch(() => notify("The link could not open."))
            }
          >
            <CircleHelp size={15} />
            Where do I find my key?
          </button>
        )}
        <span className="spacer" />
        {actions}
        <EnterAction
          busy={busy}
          paused={paused}
          onAction={() => (stepping ? signIn.act() : void submit())}
        >
          {stepping ? <SignInStep flow={signIn} /> : "Continue"}
        </EnterAction>
      </div>
    </>
  );
}
