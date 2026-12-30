import "./setup.css";
import { useEffect, useRef, useState } from "react";
import { native } from "./backend";
import { handheld, worded } from "./device";
import { BrandMark } from "./brand";
import { Keyboard, Monitor, Zap } from "./icons";
import { Presence } from "./motion";
import { usePhone } from "./phone";
import { placeLabel } from "./phone-labels";
import { useVideoPlace } from "./phone-place";
import { PhoneStorage } from "./phone-storage";
import { providers } from "./provider-connection";
import { navigate } from "./routing";
import { EnterAction } from "./setup-action";
import { providerConnected, ProviderStep, type VerifiedKeys } from "./setup-provider";
import { SourceStep, useDownloadSources } from "./setup-sources";
import { PosterWall } from "./setup-wall";
import { preference, useSlice } from "./store";
import { Banner, Button, Confirm, Field, FolderChoice } from "./ui";

const steps = [
  {
    name: "Provider",
    title: "Connect your debrid provider",
    about: "MoviBox uses it to prepare sources and to fetch the files.",
  },
  {
    name: "Sources",
    title: "Add a source to search",
    about:
      "Your debrid account downloads, but it does not search. Deadeye, the search engine built into MoviBox, finds releases through the sources you add: a stream add-on, or Prowlarr or Jackett.",
  },
  {
    name: "Storage",
    title: worded("Choose your download folder", "Your videos stay on this phone"),
    about: worded(
      "Choose where MoviBox should save your files.",
      "MoviBox saves what you download on this phone. Android decides where an app may keep its files.",
    ),
  },
  {
    name: "Ready",
    title: "You're ready",
    about: "Find a title, download it, or let a monitoring rule watch for it.",
  },
];

export function Brand() {
  return (
    <div className="brand">
      <span className="brand-tile">
        <BrandMark />
      </span>
      <span>MoviBox</span>
    </div>
  );
}

function Pitch() {
  return (
    <aside className="launch-pitch enter">
      <Brand />
      <h1>
        Pick a title.
        <br />
        It's already downloading.
      </h1>
      <p>
        {worded(
          "Deadeye is the search engine built into MoviBox. It asks the sources you add for a title, checks which releases are ready on your debrid account and tags the best one “Deadeye pick”. MoviBox then saves the files to your own folder.",
          "Deadeye is the search engine built into MoviBox. It asks the sources you add for a title, checks which releases are ready on your debrid account and tags the best one “Deadeye pick”. MoviBox then saves the files on this phone.",
        )}
      </p>
      <ul>
        <li>
          <Zap size={17} />
          Deadeye searches all your sources at once, ready releases first
        </li>
        <li>
          <Monitor size={17} />
          Monitors that grab new episodes
        </li>
        {!handheld && (
          <li>
            <Keyboard size={17} />
            Keyboard shortcuts you can change
          </li>
        )}
      </ul>
    </aside>
  );
}

function StepBar({ step }: { step: number }) {
  return (
    <ol className="launch-steps">
      {steps.map(({ name }, i) => (
        <li
          key={name}
          className={i === step ? "current" : i < step ? "done" : ""}
          aria-current={i === step ? "step" : undefined}
        >
          {name}
        </li>
      ))}
    </ol>
  );
}

export function Setup() {
  const p = useSlice("preferences");
  const [step, setStep] = useState(0);
  const [skip, setSkip] = useState(false);
  const [verified, setVerified] = useState<VerifiedKeys>({});
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(step);
  const phone = usePhone();
  const place = useVideoPlace();
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    heading.current?.focus();
    // On the phone the steps scroll; each one starts at its top.
    if (phone) heading.current?.closest(".launch-scroll")?.scrollTo(0, 0);
  }, [step, phone]);
  const connected = providers.filter((item) => providerConnected(p, item.id));
  const sources = useDownloadSources();
  const actions = (
    <>
      {step > 0 && (
        <Button
          variant="ghost"
          className="button-lg launch-back"
          data-back-closes
          onClick={() => setStep((s) => s - 1)}
        >
          Back
        </Button>
      )}
      <Button variant="ghost" className="button-lg" onClick={() => setSkip(true)}>
        Skip for now
      </Button>
    </>
  );
  return (
    <div className="launch">
      <PosterWall />
      <div className="launch-scroll">
        <div className="launch-stage">
          <Pitch />
          <main className="launch-card">
            <div className="launch-top">
              <strong>Set up MoviBox</strong>
              {!native && <span className="tag tag-warning">DEMO SETUP</span>}
              <span className="launch-count">Step {step + 1} of 4</span>
            </div>
            <StepBar step={step} />
            <div className="launch-body swap" key={step}>
              <h2 ref={heading} tabIndex={-1}>
                {steps[step]!.title}
              </h2>
              <p className="launch-about">{steps[step]!.about}</p>
              {step === 0 ? (
                <ProviderStep
                  verified={verified}
                  onVerified={(id, plan) => setVerified((all) => ({ ...all, [id]: { plan } }))}
                  onNext={() => setStep(1)}
                  paused={skip}
                  actions={actions}
                />
              ) : step === 1 ? (
                <SourceStep onNext={() => setStep(2)} paused={skip} actions={actions} />
              ) : step === 2 ? (
                <>
                  {handheld ? (
                    <PhoneStorage folder={p.folder} place={place} />
                  ) : (
                    <>
                      <Field label="Download folder">
                        <FolderChoice value={p.folder} onChange={(v) => preference("folder", v)} />
                      </Field>
                      <Banner title="Choose a folder you control">
                        {native
                          ? "Downloads are saved in this folder. You can change it later in Storage settings."
                          : "This preview only saves the folder label."}
                      </Banner>
                    </>
                  )}
                  <div className="launch-foot">
                    {actions}
                    <EnterAction paused={skip} onAction={() => setStep(3)}>
                      Continue
                    </EnterAction>
                  </div>
                </>
              ) : (
                <>
                  <dl className="launch-summary">
                    <div>
                      <dt>Provider</dt>
                      <dd>
                        {connected.length
                          ? `${connected.map((item) => item.name).join(" and ")} connected`
                          : "Not connected"}
                      </dd>
                    </div>
                    <div>
                      <dt>Sources</dt>
                      <dd>
                        {sources.length
                          ? sources.join(", ")
                          : "None yet. Searches find nothing until you add one."}
                      </dd>
                    </div>
                    <div>
                      <dt>{worded("Download folder", "Videos are kept in")}</dt>
                      <dd>{worded(p.folder, placeLabel(place))}</dd>
                    </div>
                  </dl>
                  <Banner title={native ? "Your workspace is ready" : "Your preview is ready"}>
                    {native
                      ? sources.length
                        ? "Search for a title, choose a source, or create a monitoring rule."
                        : "You can browse now. To download, add a source in Settings → Sources & add-ons."
                      : "No live service was activated."}
                  </Banner>
                  <div className="launch-foot">
                    {actions}
                    <EnterAction
                      paused={skip}
                      onAction={() => {
                        preference("setupComplete", true);
                        navigate("discover");
                      }}
                    >
                      Start discovering
                    </EnterAction>
                  </div>
                </>
              )}
            </div>
          </main>
        </div>
      </div>
      <Presence>
        {skip && (
          <Confirm
            key="Confirm"
            title="Continue in browse-only mode?"
            description={worded(
              "You can browse titles now and finish setup later in Settings. To download, MoviBox needs your debrid account, at least one source to search, and a download folder.",
              "You can browse titles now and finish setup later in Settings. To download, MoviBox needs your debrid account and at least one source to search.",
            )}
            danger={false}
            confirm="Continue browsing"
            onClose={() => setSkip(false)}
            onConfirm={() => {
              preference("setupComplete", native);
              preference("provider", false);
              navigate("discover");
            }}
          />
        )}
      </Presence>
    </div>
  );
}
