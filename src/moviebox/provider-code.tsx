// Connect TorBox with a sign-in code. The wording and timing rules are in provider-code-flow.ts.
import "./provider-code.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { backend, native, openExternal } from "./backend";
import { Check, CheckCircle2, Copy, ExternalLink, LoaderCircle, Warning } from "./icons";
import {
  groupCode,
  nextStep,
  phaseAfter,
  pollDelay,
  previewSignIn,
  secondsLeft,
  shortAddress,
  spellCode,
  statusText,
  timeLeft,
  type Account,
  type Phase,
  type PollResult,
  type SignInCode,
} from "./provider-code-flow";
import { notify, refreshBackend } from "./store";
import { Button, Tabs } from "./ui";

export type { Account } from "./provider-code-flow";
export type Way = "code" | "key";

const ways = [
  { value: "code", label: "Sign in with a code" },
  { value: "key", label: "Paste an API key instead" },
];

/** The two ways to connect TorBox, the sign-in code first. */
export function ConnectWays({ way, onChange }: { way: Way; onChange: (way: Way) => void }) {
  return (
    <div className="sign-in-ways">
      <Tabs
        segmented
        value={way}
        items={ways}
        onChange={(value) => onChange(value === "key" ? "key" : "code")}
      />
    </div>
  );
}

/**
 * One sign-in with a code, from asking for the code to the account being connected. While
 * `active` is false nothing is asked or kept; turning it off forgets a code that is waiting.
 */
export function useSignInCode({
  active,
  autoStart = false,
  onConnected,
}: {
  active: boolean;
  /** Ask for a code as soon as this becomes active, without waiting for a button. */
  autoStart?: boolean;
  onConnected: (account: Account) => void;
}) {
  const request = useMemo<(action: string, input?: unknown) => Promise<unknown>>(
    () => (native ? backend : previewSignIn()),
    [],
  );
  const [reached, setPhase] = useState<Phase>("idle");
  // With autoStart nothing rests at idle: an open view is already on its way to a code.
  const phase: Phase = active && autoStart && reached === "idle" ? "starting" : reached;
  const [code, setCode] = useState<SignInCode | null>(null);
  const [problem, setProblem] = useState("");
  const [now, setNow] = useState(0);
  const [copied, setCopied] = useState(false);
  // Every new code or closed view starts a new run; an answer for an older run is ignored.
  const run = useRef(0);
  const attempt = useRef("");
  const connected = useRef(onConnected);
  useEffect(() => {
    connected.current = onConnected;
  });

  const drop = useCallback(
    (id: string) => {
      if (id) void request("provider.code.cancel", { attempt: id }).catch(() => {});
    },
    [request],
  );
  const forget = useCallback(() => {
    run.current += 1;
    drop(attempt.current);
    attempt.current = "";
  }, [drop]);

  const start = useCallback(async () => {
    forget();
    const mine = run.current;
    setCode(null);
    setProblem("");
    setCopied(false);
    setPhase("starting");
    try {
      const next = (await request("provider.code.start", { provider: "torbox" })) as SignInCode;
      if (run.current !== mine) {
        drop(next.attempt);
        return;
      }
      attempt.current = next.attempt;
      setNow(Date.now());
      setCode(next);
      setPhase("waiting");
    } catch (error) {
      if (run.current !== mine) return;
      setProblem((error as Error).message);
      setPhase("failed");
    }
  }, [drop, forget, request]);

  useEffect(() => {
    if (!active) return;
    // Deferred, so a view that opens and closes at once never asks TorBox for a code.
    const opening = autoStart ? setTimeout(() => void start(), 0) : undefined;
    return () => {
      clearTimeout(opening);
      forget();
      setCode(null);
      setProblem("");
      setPhase("idle");
    };
  }, [active, autoStart, forget, start]);

  useEffect(() => {
    if (!code) return;
    let disposed = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => void check(), pollDelay(code.interval, failures));
    };
    const check = async () => {
      let result: PollResult;
      try {
        result = (await request("provider.code.poll", { attempt: code.attempt })) as PollResult;
      } catch (error) {
        if (disposed) return;
        // The code is still good, so keep it on screen and ask again, more slowly.
        failures += 1;
        setProblem((error as Error).message);
        schedule();
        return;
      }
      if (disposed) return;
      failures = 0;
      setProblem("");
      const next = phaseAfter(result);
      if (next === "waiting") {
        schedule();
        return;
      }
      // Native has already forgotten an attempt that ended.
      if (attempt.current === code.attempt) attempt.current = "";
      setCode(null);
      setPhase(next);
      if (result.state !== "connected") return;
      const mine = run.current;
      await refreshBackend(true).catch(() => {});
      if (run.current === mine) connected.current(result.account ?? null);
    };
    schedule();
    const clock = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at < code.expiresAt) return;
      forget();
      setCode(null);
      setPhase("expired");
    }, 1000);
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearInterval(clock);
    };
  }, [code, forget, request]);

  const step = nextStep(phase);
  return {
    phase,
    code,
    problem,
    copied,
    preview: !native,
    left: code ? secondsLeft(code.expiresAt, now) : 0,
    step,
    start: () => void start(),
    /** Does the phase's next step: get a code, or open TorBox to type it. */
    act: () => {
      if (step.does === "start") void start();
      else if (step.does === "open" && code)
        void openExternal(code.verificationUrl).catch(() => notify("The link could not open."));
    },
    copy: async () => {
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code.code);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        notify("The code could not be copied. Select it and copy it yourself.");
      }
    },
  };
}
export type SignInFlow = ReturnType<typeof useSignInCode>;

/**
 * The label of the flow's next step, for the main button of whatever holds the view. The button
 * stays enabled while the flow is busy, so keyboard focus is still on it for the step after.
 */
export function SignInStep({ flow }: { flow: SignInFlow }) {
  return (
    <>
      {flow.step.does === "wait" ? (
        <LoaderCircle className="spin" size={15} />
      ) : (
        flow.step.does === "open" && <ExternalLink size={15} />
      )}
      {flow.step.label}
    </>
  );
}

/** The code to type, where to type it, how long it lasts and what MoviBox is doing meanwhile. */
export function SignInCodeView({
  flow,
  connected = false,
}: {
  flow: SignInFlow;
  /** TorBox is already connected, so a new code would replace the account. */
  connected?: boolean;
}) {
  const { phase, code } = flow;
  // A code that ran out or was used is a notice; a request that failed is an error.
  const tone =
    phase === "failed" || flow.problem
      ? "error"
      : phase === "expired" || phase === "used"
        ? "notice"
        : undefined;
  const status =
    flow.problem ||
    (phase === "idle" && connected
      ? "To switch accounts, get a new code."
      : statusText(phase, flow.preview));
  return (
    <section className="sign-in-code" data-phase={phase} aria-label="Sign in with a code">
      {phase === "waiting" && code && (
        <>
          <div className="sign-in-code-top">
            <span>Sign-in code</span>
            {flow.preview && <span className="tag tag-warning">PREVIEW ONLY</span>}
            <span className="sign-in-code-left mono">Valid for {timeLeft(flow.left)}</span>
          </div>
          <div className="sign-in-code-row">
            <span className="sign-in-code-digits mono">
              <span aria-hidden="true">
                {groupCode(code.code)
                  .split(" ")
                  .map((group, index) => (
                    <b key={index}>{group}</b>
                  ))}
              </span>
              <span className="sr-only">{spellCode(code.code)}</span>
            </span>
            <Button onClick={() => void flow.copy()}>
              {flow.copied ? <Check size={15} /> : <Copy size={15} />}
              {flow.copied ? "Copied" : "Copy code"}
            </Button>
          </div>
          <p className="sign-in-code-where">
            {code.prefilled
              ? "Open TorBox and approve. The code is already filled in. To type it on another device, go to "
              : "Open TorBox and type this code. On another device, go to "}
            <b className="mono">{shortAddress(code.friendlyUrl)}</b>
          </p>
        </>
      )}
      <div className="sign-in-code-foot">
        <p className="sign-in-code-status" data-tone={tone} role="status">
          {phase === "starting" ? (
            <LoaderCircle className="spin" size={15} />
          ) : phase === "connected" ? (
            <CheckCircle2 size={15} />
          ) : tone ? (
            <Warning size={15} />
          ) : (
            phase === "waiting" && <i className="dot" />
          )}
          <span>{status}</span>
        </p>
        {phase === "idle" && connected && <Button onClick={flow.start}>Get a sign-in code</Button>}
      </div>
    </section>
  );
}
