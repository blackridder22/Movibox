import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MovieBox } from "./app";
import { followBackButton } from "./back";
import { backend } from "./backend";
import { handheld } from "./device";
import { keepFieldInView } from "./phone";
import { canStepBack } from "./routing";
import "@fontsource-variable/geist/wght.css";
import "@fontsource-variable/geist-mono/wght.css";
import "./styles.css";
import "./features.css";
import "./phone.css";
import "./phone-discover.css";
import "./phone-title.css";
import "./phone-controls.css";
import "./phone-pages.css";
import "./phone-settings.css";
import "./phone-setup.css";
const root = document.getElementById("root");
if (root) {
  root.removeAttribute("data-startup-hidden");
  root.inert = false;
  document.getElementById("movibox-boot")?.remove();
  createRoot(root).render(
    <StrictMode>
      <MovieBox />
    </StrictMode>,
  );
}

if (handheld) {
  followBackButton(canStepBack, () => backend("leave"));
  keepFieldInView();
}

// Preserve the native window's existing reveal handshake without mounting legacy providers.
if ("__TAURI_INTERNALS__" in window) {
  requestAnimationFrame(() => {
    void import("@tauri-apps/api/core").then(({ invoke }) =>
      invoke("movibox_startup_ready").catch(() => {
        console.error("MoviBox could not complete the native window reveal handshake.");
      }),
    );
  });
}
