// Load only the chosen client; the preview never mounts legacy automation. A phone package does
// not carry the legacy client at all: its native half is not part of that build.
if (!__PHONE_BUILD__ && new URLSearchParams(window.location.search).get("legacy") === "1") {
  void import("./legacy-main");
} else {
  void import("./moviebox/bootstrap");
}
