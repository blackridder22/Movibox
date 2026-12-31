const root = document.documentElement;
const { gsap, ScrollTrigger } = window;

// Downloads. Change the version and the file names here and in index.html for a later release.
const release = "https://github.com/blackridder22/Movibox/releases/download/v1.0.0/MoviBox_1.0.0_";
const releasePage = "https://github.com/blackridder22/Movibox/releases/tag/v1.0.0";
const macNote =
  "The Mac build is not notarized by Apple, so macOS warns the first time. Open System Settings, then Privacy & Security, and choose “Open Anyway”.";
const linuxNote =
  "The AppImage runs on most distributions and updates itself. Debian and Ubuntu can use the deb package from the list instead.";
const systems = {
  "mac-arm": {
    label: "Download for macOS",
    chip: "Apple silicon",
    file: "darwin-aarch64.dmg",
    note: macNote,
  },
  "mac-intel": {
    label: "Download for macOS",
    chip: "Intel",
    file: "darwin-x86_64.dmg",
    note: macNote,
  },
  windows: {
    label: "Download for Windows",
    chip: "64-bit",
    file: "windows-x86_64-setup.exe",
    note: "The installer is not code-signed, so Windows SmartScreen may warn. Choose “More info”, then “Run anyway”.",
  },
  "linux-x64": {
    label: "Download for Linux",
    chip: "AppImage",
    file: "linux-x86_64.AppImage",
    note: linuxNote,
  },
  "linux-arm": {
    label: "Download for Linux",
    chip: "AppImage · ARM",
    file: "linux-aarch64.AppImage",
    note: linuxNote,
  },
  android: {
    label: "Download for Android",
    chip: "APK",
    file: "android-aarch64.apk",
    note: "Open the file and allow your browser or Files app to install it. Android 7 or later, arm64 phones.",
  },
};

function detectSystem() {
  const agent = navigator.userAgent;
  if (/Android/i.test(agent)) return "android";
  // An iPad asks for the desktop site and calls itself a Mac; only it has a touch screen.
  if (/iPhone|iPad|iPod/i.test(agent) || (/Macintosh/i.test(agent) && navigator.maxTouchPoints > 1))
    return "ios";
  if (/Windows/i.test(agent)) return "windows";
  if (/Linux|X11|CrOS/i.test(agent))
    return /aarch64|arm64|armv8/i.test(agent) ? "linux-arm" : "linux-x64";
  return "mac-arm";
}

function showSystem(key) {
  const system = systems[key];
  document.querySelectorAll("[data-download]").forEach((link) => {
    link.href = release + system.file;
  });
  document.querySelectorAll("[data-os-label]").forEach((label) => {
    label.textContent = system.label;
  });
  document.querySelector("[data-os-chip]").textContent = system.chip;
  document.getElementById("install-note").textContent = system.note;
  document.querySelectorAll(".os").forEach((row) => {
    row.classList.toggle("on", row.dataset.os === key);
  });
}

function showNoApp() {
  const [hero, main] = document.querySelectorAll("[data-download]");
  hero.href = "#download";
  hero.querySelector("[data-os-label]").textContent = "See all downloads";
  main.href = releasePage;
  main.querySelector("[data-os-label]").textContent = "See all files on GitHub";
  document.querySelector("[data-os-chip]").hidden = true;
  document.getElementById("install-note").textContent =
    "MoviBox runs on macOS, Windows, Linux and Android. There is no iPhone or iPad app.";
  document.querySelectorAll(".os").forEach((row) => row.classList.remove("on"));
}

const detected = detectSystem();
if (detected === "ios") showNoApp();
else showSystem(detected);
// Both kinds of Mac report the same browser name; only some browsers tell them apart when asked.
if (detected === "mac-arm" && navigator.userAgentData?.getHighEntropyValues) {
  navigator.userAgentData
    .getHighEntropyValues(["architecture"])
    .then((values) => {
      if (values.architecture === "x86") showSystem("mac-intel");
    })
    .catch(() => {});
}

// Sample results for the Deadeye demo, best first. `arrive` is the order the sources answered in.
const samples = {
  interstellar: {
    asked: "4K · English · up to 40 GB",
    arrive: [3, 1, 4, 0, 2],
    rows: [
      {
        name: "4K · WEB-DL · Dolby Vision",
        from: "English · Atmos · from your add-on",
        size: "18.4 GB",
        ready: true,
      },
      {
        name: "1080p · Blu-ray",
        from: "From your indexer",
        why: "Lower quality than you asked for",
        size: "9.8 GB",
        ready: true,
      },
      {
        name: "4K · Remux",
        from: "From your indexer",
        why: "Larger than your 40 GB limit",
        size: "54.2 GB",
      },
      {
        name: "4K · WEB-DL",
        from: "From your add-on",
        why: "Audio in another language",
        size: "14.6 GB",
      },
      {
        name: "Cinema recording",
        from: "From your add-on",
        why: "Never picked automatically",
        size: "2.1 GB",
      },
    ],
  },
  severance: {
    asked: "Season 2 · 1080p · English",
    arrive: [2, 4, 0, 3, 1],
    rows: [
      {
        name: "1080p · WEB-DL · S2 E5",
        from: "English · 5.1 · from your indexer",
        size: "2.9 GB",
        ready: true,
      },
      { name: "1080p · WEB-DL · S2 E5", from: "From your add-on", size: "3.4 GB" },
      {
        name: "720p · WEB-DL · S2 E5",
        from: "From your add-on",
        why: "Lower quality than you asked for",
        size: "1.1 GB",
        ready: true,
      },
      {
        name: "1080p · WEB-DL · Season 1",
        from: "From your indexer",
        why: "A different season",
        size: "21.4 GB",
        ready: true,
      },
      {
        name: "1080p · WEB-DL · S2 E5",
        from: "From your indexer",
        why: "Audio in another language",
        size: "2.7 GB",
      },
    ],
  },
  dune: {
    asked: "4K · English · up to 40 GB",
    arrive: [4, 2, 0, 3, 1],
    rows: [
      {
        name: "4K · Blu-ray · HDR10",
        from: "English · Atmos · from your indexer",
        size: "23.7 GB",
        ready: true,
      },
      { name: "4K · WEB-DL · Dolby Vision", from: "From your add-on", size: "19.2 GB" },
      {
        name: "1080p · Blu-ray",
        from: "From your add-on",
        why: "Lower quality than you asked for",
        size: "11.3 GB",
        ready: true,
      },
      {
        name: "4K · Remux",
        from: "From your indexer",
        why: "Larger than your 40 GB limit",
        size: "71.5 GB",
        ready: true,
      },
      {
        name: "4K · WEB-DL",
        from: "From your indexer",
        why: "Audio in another language",
        size: "17.0 GB",
      },
    ],
  },
};

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function sampleRow(row, best) {
  const item = element("li", `row${best ? " best" : ""}${row.why ? " out" : ""}`);
  const radio = element("span", "radio");
  radio.setAttribute("aria-hidden", "true");
  const title = element("div", "rtitle");
  title.append(element("span", "", row.name));
  if (best) title.append(element("span", "tag pickt", "Deadeye pick"));
  const sub = element("div", "rsub");
  sub.append(element("span", "rfrom", row.from));
  if (row.why) sub.append(element("span", "rwhy", row.why));
  const main = element("div", "rmain");
  main.append(title, sub);
  const state = element("span", `state${row.ready ? " ready" : ""}`);
  if (row.ready) state.append(element("i", "dot"));
  state.append(row.ready ? "Ready" : "To prepare");
  const end = element("div", "rend");
  end.append(element("span", "size", row.size), state);
  item.append(radio, main, end);
  return item;
}

function deadeye(motion) {
  const list = document.getElementById("deadeye-rows");
  const asked = document.getElementById("deadeye-asked");
  const status = document.getElementById("deadeye-status");
  const picks = Array.from(document.querySelectorAll(".pick"));
  let running = [];
  const halt = () => {
    running.forEach((animation) => animation.kill());
    running = [];
  };

  function show(key, animate) {
    const sample = samples[key];
    picks.forEach((pick) => {
      const chosen = pick.dataset.title === key;
      pick.classList.toggle("on", chosen);
      pick.setAttribute("aria-pressed", String(chosen));
    });
    asked.textContent = `You asked for ${sample.asked}`;
    halt();
    const rows = sample.rows.map((row, index) => sampleRow(row, index === 0));
    if (!animate) {
      rows.forEach((row) => row.classList.add("judged"));
      list.replaceChildren(...rows);
      status.textContent = "Best one first";
      return;
    }
    // The releases come in as the sources answer, then move to where Deadeye ranks them.
    const arrived = sample.arrive.map((index) => rows[index]);
    const sort = () => {
      const before = rows.map((row) => row.getBoundingClientRect().top);
      list.replaceChildren(...rows);
      rows.forEach((row) => row.classList.add("judged"));
      status.textContent = "Sorted. Best one first";
      rows.forEach((row, index) => {
        const moved = before[index] - row.getBoundingClientRect().top;
        running.push(gsap.fromTo(row, { y: moved }, { y: 0, duration: 0.7, ease: "power3.inOut" }));
      });
      running.push(
        gsap.from(rows[0].querySelector(".pickt"), {
          scale: 0.5,
          autoAlpha: 0,
          duration: 0.45,
          delay: 0.5,
          ease: "back.out(2.2)",
        }),
      );
    };
    list.replaceChildren(...arrived);
    status.textContent = "Asking your sources";
    running.push(
      gsap
        .timeline()
        .from(arrived, { autoAlpha: 0, y: 14, duration: 0.35, ease: "power2.out", stagger: 0.08 })
        .call(() => {
          status.textContent = "Checking what is ready";
        })
        .from(
          arrived.map((row) => row.querySelector(".state")),
          { autoAlpha: 0, duration: 0.3, stagger: 0.06 },
          "+=0.15",
        )
        .call(sort, undefined, "+=0.4"),
    );
  }

  const onPick = (event) => show(event.currentTarget.dataset.title, motion);
  picks.forEach((pick) => pick.addEventListener("click", onPick));
  if (motion) {
    // Hidden until the pane is in view, so the first thing seen is the releases coming in.
    gsap.set(list.children, { autoAlpha: 0 });
    ScrollTrigger.create({
      trigger: list,
      start: "top 78%",
      once: true,
      onEnter: () => show("interstellar", true),
    });
  }
  return () => {
    picks.forEach((pick) => pick.removeEventListener("click", onPick));
    halt();
    show("interstellar", false);
  };
}

// The hero comes in once. It is not replayed when the window changes size.
function intro() {
  gsap
    .timeline({ defaults: { ease: "power3.out" }, onComplete: () => root.classList.add("ready") })
    .from("[data-intro-line]", { yPercent: 105, autoAlpha: 0, duration: 1, stagger: 0.1 }, 0.1)
    .from(".herotext [data-intro]", { y: 20, autoAlpha: 0, duration: 0.8, stagger: 0.07 }, 0.3)
    .from(".panes-tilt", { y: 70, autoAlpha: 0, duration: 1.1 }, 0.5);
}

// The three panes of the app start apart and close into one window as the page scrolls.
function heroMotion(wide, fine) {
  const hero = document.querySelector(".hero");
  const panes = hero.querySelector(".panes");
  const timeline = gsap.timeline({
    defaults: { ease: "none" },
    scrollTrigger: { trigger: panes, start: "top 82%", end: "top 14%", scrub: 0.6 },
  });
  if (wide) {
    timeline
      .from(".pw-side", { xPercent: -14, y: 60, rotation: -3 }, 0)
      .from(".pw-drawer", { xPercent: 10, y: 84, rotation: 3 }, 0)
      .from(".pw-stage", { scale: 0.96 }, 0);
  } else {
    timeline.from(".pw-drawer", { xPercent: 22, y: 36 }, 0);
  }
  if (!fine) return undefined;

  const light = hero.querySelector(".glow i");
  const tilt = panes.querySelector(".panes-tilt");
  const follow = { duration: 0.8, ease: "power3.out" };
  gsap.set(light, { xPercent: -50, yPercent: -50 });
  const lightX = gsap.quickTo(light, "x", follow);
  const lightY = gsap.quickTo(light, "y", follow);
  const lightOn = gsap.quickTo(light, "opacity", follow);
  const tiltX = gsap.quickTo(tilt, "rotationX", follow);
  const tiltY = gsap.quickTo(tilt, "rotationY", follow);
  const onMove = (event) => {
    const box = hero.getBoundingClientRect();
    const glowTop = hero.querySelector(".glow").getBoundingClientRect().top;
    lightX(event.clientX - box.left);
    lightY(event.clientY - glowTop);
    lightOn(1);
    const frame = panes.getBoundingClientRect();
    const across = gsap.utils.clamp(-1, 1, ((event.clientX - frame.left) / frame.width - 0.5) * 2);
    const down = gsap.utils.clamp(-1, 1, ((event.clientY - frame.top) / frame.height - 0.5) * 2);
    tiltY(across * 2.5);
    tiltX(down * -2);
  };
  const onLeave = () => {
    lightOn(0);
    tiltX(0);
    tiltY(0);
  };
  hero.addEventListener("pointermove", onMove);
  hero.addEventListener("pointerleave", onLeave);
  return () => {
    hero.removeEventListener("pointermove", onMove);
    hero.removeEventListener("pointerleave", onLeave);
  };
}

// "How it works": the page holds still while the three steps play on the screenshot.
function storyMotion(pin) {
  const steps = gsap.utils.toArray(".step");
  const mark = (current) => {
    steps.forEach((step, index) => step.classList.toggle("on", index === current));
  };
  if (pin) {
    gsap
      .timeline({
        defaults: { ease: "power2.inOut" },
        scrollTrigger: {
          trigger: ".split",
          start: "center 54%",
          end: "+=1500",
          pin: true,
          scrub: 0.5,
          anticipatePin: 1,
          snap: {
            snapTo: "labels",
            duration: { min: 0.25, max: 0.7 },
            delay: 0.12,
            ease: "power2.inOut",
          },
          onUpdate: (self) => mark(self.progress < 0.25 ? 0 : self.progress < 0.75 ? 1 : 2),
        },
      })
      .addLabel("search", 0)
      // Step two looks closer at the list of sources on the right of the screenshot.
      .to(".screen-a", { scale: 3.5, transformOrigin: "100% 52%", duration: 1 }, 0)
      .addLabel("ready", 1)
      .to(".screen-b", { autoAlpha: 1, duration: 0.5 }, 1.2)
      .fromTo(".screen-b", { scale: 1.08 }, { scale: 1, duration: 0.8 }, 1.2)
      .addLabel("library", 2);
  } else {
    steps.forEach((step, index) => {
      ScrollTrigger.create({
        trigger: step,
        start: "top 62%",
        end: "bottom 38%",
        onToggle: (self) => {
          if (self.isActive) mark(index);
        },
      });
    });
  }
  return () => mark(0);
}

function reveal() {
  const pieces = gsap.utils.toArray("[data-reveal]");
  gsap.set(pieces, { autoAlpha: 0, y: 28 });
  ScrollTrigger.batch(pieces, {
    start: "top 86%",
    once: true,
    onEnter: (batch) => {
      gsap.to(batch, { autoAlpha: 1, y: 0, duration: 0.9, ease: "power3.out", stagger: 0.1 });
    },
  });
}

function bentoMotion(wide, fine) {
  const cards = gsap.utils.toArray(".card");
  gsap.set(cards, { autoAlpha: 0, y: 30 });
  ScrollTrigger.batch(cards, {
    start: "top 88%",
    once: true,
    onEnter: (batch) => {
      gsap.to(batch, { autoAlpha: 1, y: 0, duration: 0.8, ease: "power3.out", stagger: 0.09 });
    },
  });
  if (wide) {
    gsap.fromTo(
      ".peek",
      { yPercent: 9 },
      {
        yPercent: -7,
        ease: "none",
        scrollTrigger: {
          trigger: ".card.wide",
          start: "top bottom",
          end: "bottom top",
          scrub: 0.4,
        },
      },
    );
  }
  if (!fine) return undefined;

  // Each card leans toward the pointer, and a light follows it across the card.
  const lean = { duration: 0.5, ease: "power3.out" };
  const stop = cards.map((card) => {
    gsap.set(card, { transformPerspective: 900 });
    const leanX = gsap.quickTo(card, "rotationX", lean);
    const leanY = gsap.quickTo(card, "rotationY", lean);
    const onMove = (event) => {
      const box = card.getBoundingClientRect();
      const across = (event.clientX - box.left) / box.width;
      const down = (event.clientY - box.top) / box.height;
      card.style.setProperty("--mx", `${across * 100}%`);
      card.style.setProperty("--my", `${down * 100}%`);
      card.classList.add("lit");
      leanY((across - 0.5) * 5);
      leanX((0.5 - down) * 5);
    };
    const onLeave = () => {
      card.classList.remove("lit");
      leanX(0);
      leanY(0);
    };
    card.addEventListener("pointermove", onMove);
    card.addEventListener("pointerleave", onLeave);
    return () => {
      card.removeEventListener("pointermove", onMove);
      card.removeEventListener("pointerleave", onLeave);
      card.classList.remove("lit");
    };
  });
  return () => stop.forEach((undo) => undo());
}

// The gallery moves sideways. Pinned, the page scroll drives it; otherwise it is swiped.
function reel(pinned) {
  const section = document.querySelector(".reelwrap");
  const port = section.querySelector(".reelport");
  const track = section.querySelector(".reel");
  const bar = document.getElementById("reel-bar");
  const now = document.getElementById("reel-now");
  const figures = gsap.utils.toArray(".fig");
  const show = (progress) => {
    bar.style.transform = `scaleX(${0.25 + 0.75 * progress})`;
    now.textContent = String(Math.round(progress * (figures.length - 1)) + 1).padStart(2, "0");
  };
  if (!pinned) {
    const onScroll = () => {
      show(
        gsap.utils.clamp(0, 1, port.scrollLeft / Math.max(1, port.scrollWidth - port.clientWidth)),
      );
    };
    port.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      port.removeEventListener("scroll", onScroll);
      show(0);
    };
  }

  section.classList.add("pinned");
  port.scrollLeft = 0;
  const distance = () => {
    const edge = parseFloat(getComputedStyle(port).paddingLeft);
    return Math.max(0, track.scrollWidth - (port.clientWidth - edge * 2));
  };
  const slide = gsap.to(track, {
    x: () => -distance(),
    ease: "none",
    scrollTrigger: {
      trigger: section,
      start: "top top",
      end: () => `+=${distance()}`,
      pin: true,
      scrub: 0.5,
      anticipatePin: 1,
      invalidateOnRefresh: true,
      onUpdate: (self) => show(self.progress),
    },
  });
  // A screen comes forward as it reaches the middle of the window.
  figures.forEach((figure) => {
    gsap.fromTo(
      figure,
      { autoAlpha: 0.4, scale: 0.94 },
      {
        autoAlpha: 1,
        scale: 1,
        ease: "none",
        scrollTrigger: {
          trigger: figure,
          containerAnimation: slide,
          start: "left 92%",
          end: "left 52%",
          scrub: true,
        },
      },
    );
  });
  return () => {
    section.classList.remove("pinned");
    show(0);
  };
}

function androidMotion() {
  gsap
    .timeline({
      defaults: { ease: "none" },
      scrollTrigger: { trigger: ".phones", start: "top 88%", end: "center 52%", scrub: 0.6 },
    })
    .from(".phone-l", { xPercent: 56, rotation: 7 }, 0)
    .from(".phone-r", { xPercent: -56, rotation: -7 }, 0)
    .from(".phone-c", { y: 56 }, 0);
}

// Answers open and close with their height; without motion the browser's own toggle is used.
function accordion(motion) {
  if (!motion) return undefined;
  const stop = gsap.utils.toArray(".q").map((item) => {
    const summary = item.querySelector("summary");
    const answer = item.querySelector(".qa");
    const settle = () => {
      gsap.set(answer, { clearProps: "height" });
      ScrollTrigger.refresh();
    };
    const onClick = (event) => {
      event.preventDefault();
      if (item.open && !item.classList.contains("closing")) {
        item.classList.add("closing");
        gsap.to(answer, {
          height: 0,
          duration: 0.35,
          ease: "power2.inOut",
          overwrite: true,
          onComplete: () => {
            item.open = false;
            item.classList.remove("closing");
            settle();
          },
        });
      } else {
        const from = item.open ? answer.offsetHeight : 0;
        item.classList.remove("closing");
        item.open = true;
        gsap.fromTo(
          answer,
          { height: from },
          {
            height: "auto",
            duration: 0.4,
            ease: "power2.out",
            overwrite: true,
            onComplete: settle,
          },
        );
      }
    };
    summary.addEventListener("click", onClick);
    return () => {
      summary.removeEventListener("click", onClick);
      item.classList.remove("closing");
    };
  });
  return () => stop.forEach((undo) => undo());
}

// The dock marks the part of the page in view, and its highlight slides to it.
function dock(motion) {
  const nav = document.querySelector(".dock");
  const thumb = nav.querySelector(".dock-thumb");
  const links = Array.from(nav.querySelectorAll("a"));
  let current = links.find((link) => link.hasAttribute("aria-current")).dataset.key;
  const place = (animate) => {
    const link = links.find((item) => item.dataset.key === current);
    const spot = { x: link.offsetLeft, width: link.offsetWidth };
    if (animate) gsap.to(thumb, { ...spot, duration: 0.5, ease: "power3.out", overwrite: true });
    else gsap.set(thumb, spot);
  };
  const choose = (key) => {
    if (key === current) return;
    current = key;
    links.forEach((link) => {
      if (link.dataset.key === key) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    });
    place(motion);
  };
  nav.classList.add("has-thumb");
  place(false);
  // The section in view is the last one whose mark the page has passed. Reading that from the
  // scroll position, not from the order the marks fire in, also holds after a jump over several
  // sections and all the way through a pinned one.
  const marks = [];
  const follow = () => {
    const passed = marks.filter((mark) => mark.start <= window.scrollY).pop() ?? marks[0];
    // A mark already passed reports it while it is being made, before it is in the list.
    if (passed) choose(passed.trigger.dataset.dock);
  };
  gsap.utils.toArray("[data-dock]").forEach((section) => {
    marks.push(
      ScrollTrigger.create({ trigger: section, start: "top 55%", end: "max", onToggle: follow }),
    );
  });
  const onRefresh = () => {
    follow();
    place(false);
  };
  ScrollTrigger.addEventListener("refresh", onRefresh);
  return () => {
    ScrollTrigger.removeEventListener("refresh", onRefresh);
    nav.classList.remove("has-thumb");
  };
}

// Links inside the page glide to their section. Any input from the visitor stops the glide.
function anchors(animated) {
  let glide;
  const stop = () => {
    glide?.kill();
    glide = undefined;
  };
  const go = (target, animate) => {
    const margin = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
    const limit = root.scrollHeight - window.innerHeight;
    const top = gsap.utils.clamp(
      0,
      limit,
      target.getBoundingClientRect().top + window.scrollY - margin,
    );
    stop();
    if (!animate) {
      window.scrollTo(0, top);
      return;
    }
    const at = { y: window.scrollY };
    glide = gsap.to(at, {
      y: top,
      duration: gsap.utils.clamp(0.5, 1.4, Math.abs(top - at.y) / 2200),
      ease: "power3.inOut",
      onUpdate: () => window.scrollTo(0, at.y),
      onComplete: stop,
    });
  };
  document.addEventListener("click", (event) => {
    const link = event.target.closest?.('a[href^="#"]');
    const target = link && document.getElementById(link.getAttribute("href").slice(1));
    if (!target || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey)
      return;
    event.preventDefault();
    history.pushState(null, "", link.getAttribute("href"));
    go(target, animated());
    target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  });
  ["wheel", "touchstart", "keydown"].forEach((type) => {
    window.addEventListener(type, stop, { passive: true });
  });
  return go;
}

function start() {
  gsap.registerPlugin(ScrollTrigger);
  let moving = false;
  const go = anchors(() => moving);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) root.classList.add("ready");
  else intro();

  gsap.matchMedia().add(
    {
      all: "all",
      motion: "(prefers-reduced-motion: no-preference)",
      wide: "(min-width: 700px)",
      pin: "(min-width: 960px) and (min-height: 700px)",
      fine: "(hover: hover) and (pointer: fine)",
    },
    (context) => {
      const { motion, wide, pin, fine } = context.conditions;
      moving = motion;
      // Created from the top of the page down, which is the order ScrollTrigger measures in.
      const undo = [
        motion && heroMotion(wide, fine),
        motion && storyMotion(pin),
        deadeye(motion),
        motion && reveal(),
        motion && bentoMotion(wide, fine),
        reel(motion && pin),
        motion && androidMotion(),
        accordion(motion),
        dock(motion),
      ];
      ScrollTrigger.sort();
      ScrollTrigger.refresh();
      return () => {
        undo.forEach((step) => {
          if (typeof step === "function") step();
        });
      };
    },
  );

  // A link that opens the page at a section was followed before the pinned parts took their room.
  const opened = location.hash && document.getElementById(location.hash.slice(1));
  if (opened) go(opened, false);
  document.fonts?.ready.then(() => ScrollTrigger.refresh());
}

// Without the animation library the page stays as written: every part visible, nothing pinned.
if (gsap && ScrollTrigger) start();
else root.classList.remove("js");
