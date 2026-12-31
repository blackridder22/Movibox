# MoviBox landing page

Plain HTML, CSS, and JavaScript. All fonts, icons, screenshots, and the animation library are local. No framework, analytics, form service, or build step is required to serve the page.

## Preview

From the MoviBox repository:

```sh
python3 -m http.server 4174 --bind 127.0.0.1 --directory landing-page
```

Open <http://127.0.0.1:4174>.

For a single HTML file that also opens directly from disk:

```sh
node landing-page/export.mjs
```

Output: `release-output/movibox-landing/MoviBox.html`. It embeds styles, scripts, fonts, icons, and images. Edit the source files here, then export again.

## Content and design

- Product: MoviBox 1.0 for macOS, Windows, Linux, and Android. It searches the sources a person adds, prepares the release on their debrid account, and saves the file. No playback and no included-content promise.
- Look: the page uses the app's own Studio design, so the website and the app read as one product: the same near-black background, panes, keycap buttons, pills, floating dock, lime accent (`#d2f34c`), and the Geist and Geist Mono typefaces. The page is dark only, like the app.
- Design source: the Sheet design “MoviBox · Website”, with one desktop frame (1440) and one phone frame (390).
- Sections, in order: hero with the three app panes, “How it works” in three steps, the Deadeye sorting demo, features, a sideways tour of the screens, Android, downloads, questions, footer.
- Conversion: free download, the right file offered for the visitor's system, every other file one click away, and the first-install warning explained beside the button. No invented prices, testimonials, counters, or scarcity.
- The claims are grounded in this repository's source. The text does not name or link any add-on or indexer: sources stay the visitor's own choice.

## Motion

Animation uses [GSAP](https://gsap.com) 3.15.1 with its ScrollTrigger plugin, both served from `assets/`.

- Hero: the headline rises in, the three panes follow the pointer slightly and slide together into one window while scrolling.
- How it works: on a window at least 960 by 700 the section pins and the screenshot moves through the three steps; smaller windows show the steps and the screenshot in the normal flow.
- Deadeye demo: choosing a title replays sample results arriving, being checked, and being sorted. The rows are sample text written for this page, not live results.
- Tour: pinned and moved sideways by scrolling on a large window; an ordinary swipeable row elsewhere.
- Dock: tracks the section in view; its links glide to the section.
- `prefers-reduced-motion: reduce` turns all of this off: nothing is pinned, nothing is hidden, and the demo swaps its rows at once.
- If the scripts fail to load, the page stays as written with every part visible.

Layout breakpoints: below 1180 the dock moves from the top bar to the bottom of the window; below 960 the two-column sections stack; below 700 the phone layout applies.

## Assets and links

- Download URLs are the actual public assets for [MoviBox 1.0.0](https://github.com/blackridder22/Movibox/releases/tag/v1.0.0). No installer is bundled with the page.
- Update the version and installer filenames in both `index.html` and `script.js` for a later release.
- Screenshots (`app-*.webp`, `pane-*.webp`, `phone-*.webp`) are captures of MoviBox 1.0.0 running on its built-in sample data. They show no account, library, or provider session of a real person, and the page says so.
- Film and series artwork inside the screenshots belongs to its rights holders. Titles are illustrative, not an included catalog or content offer.
- The MoviBox mark (`movibox-mask.png`, `favicon.png`) is drawn from the app's vector mark, `public/brand/movibox.svg` on the app branch.
- `og.png` is the 1200 by 630 picture shown when the address is shared.
- Icons are exported from the project's existing Lucide React dependency, under ISC; see `assets/lucide-LICENSE.txt`.
- Geist and Geist Mono are self-hosted under the SIL Open Font License; see `assets/geist-OFL.txt` and `assets/geist-mono-OFL.txt`.
- `gsap.min.js` and `ScrollTrigger.min.js` are unmodified copies from the npm package `gsap@3.15.1`, used under GreenSock's standard license; see `assets/gsap-LICENSE.txt`.
  The repository formats every staged `.js` file on commit and checks the formatting again on GitHub, which would rewrite these two. The `.prettierignore` file at the top of the repository leaves them out, so they stay byte-for-byte the published files. A commit that holds nothing but these two files is stopped with "Expected at least one target file", because the formatter is left with nothing to do: replace them in the same commit as the version number in this file.

## Publishing

The website is served at <https://blackridder22.github.io/Movibox/>.

`.github/workflows/pages.yml` deploys changes to this directory from `main`. It can also be run manually through GitHub Actions. The workflow publishes only `index.html`, `styles.css`, `script.js`, and `assets/`; application source, exporter scripts, and local QA output are not part of the website. GitHub Pages manages HTTPS and delivery caching.

The canonical and Open Graph URLs in `index.html` point to this Pages address. Update them if the site moves to another domain.

## Verification

Checked in headless Chrome at 390, 700, 820, 960, 1100, 1180, and 1440 wide: no console errors, no failed requests, and no sideways overflow; the pinned sections, the demo, the dock, the questions, and in-page links behave as described above, with reduced motion on and off and with the animation library blocked. The download button was checked against Windows, Linux (Intel and ARM), macOS, Android, and iPhone browser identities, and every download link answers. Browser verification covers this landing page only; it does not test media acquisition or installer execution.

Local QA output belongs in the gitignored `qa/` directory.
