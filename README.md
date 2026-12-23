<p align="center">
  <img src="docs/assets/og-card-1200x630.png" alt="Clipper for Rumble — 30s Clips for Shorts & Reels" width="760">
</p>

<h1 align="center">Clipper for Rumble — 30s Clips for Shorts &amp; Reels</h1>

<p align="center">
  <strong>Instant-replay 30-second vertical &amp; horizontal clips with audio from any Rumble video or live stream — 100% local in Chrome.</strong>
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/clipper-for-rumble-%E2%80%94-30s/djjlglionakjglaomeghnnkohdblnaee"><img src="https://img.shields.io/badge/Chrome_Web_Store-Install_Extension-8dc63f?style=for-the-badge&logo=googlechrome&logoColor=091205" alt="Install from Chrome Web Store"></a>
  <a href="https://www.vettvstudios.com/rumble-clipper"><img src="https://img.shields.io/badge/Website-vettvstudios.com-162117?style=for-the-badge&labelColor=0e1510" alt="Official Product Page"></a>
  <a href="https://github.com/VetTV-Studios/rumble-clipper/releases/latest"><img src="https://img.shields.io/badge/Release-v1.2.3-162117?style=for-the-badge&labelColor=0e1510" alt="Release v1.2.3"></a>
  <a href="PRIVACY.md"><img src="https://img.shields.io/badge/Privacy-Zero_Tracking-162117?style=for-the-badge&labelColor=0e1510" alt="Zero Tracking"></a>
  <br>
  <a href="https://dev.azure.com/vet0298/VetTV-Studios/_build?definitionId=5"><img src="https://dev.azure.com/vet0298/VetTV-Studios/_apis/build/status%2FVetTV-Studios.rumble-clipper?branchName=main" alt="Azure Pipelines Build Status"></a>
</p>

> **Unofficial tool by [VetTV Studios](https://www.vettvstudios.com/).** Not affiliated with or endorsed by Rumble Inc. Please respect creators' rights and Rumble's Terms of Service when clipping and sharing content.

---

## Install

- **Chrome Web Store (recommended):** [Install Clipper for Rumble](https://chromewebstore.google.com/detail/clipper-for-rumble-%E2%80%94-30s/djjlglionakjglaomeghnnkohdblnaee)
- **Official product page & interactive preview:** [vettvstudios.com/rumble-clipper](https://www.vettvstudios.com/rumble-clipper) ([Projects catalog](https://www.vettvstudios.com/projects#clipper-for-rumble))
- **Roadmap:** See [ROADMAP.md](ROADMAP.md)
- **Unpacked / developer install:** Clone this repo → open `chrome://extensions` → enable **Developer mode** → click **Load unpacked** → select the `rumble-clipper` folder. No build step required.

---

## Features

| Feature | What it does |
| --- | --- |
| **Instant-Replay Buffer** | Rolling in-memory ring buffer captures the last 30s on VODs and live streams — pauses automatically when you pause the video so frozen frames never overwrite your clip. |
| **Record Next 30s** | Forward recording with a live on-page countdown pill and instant Stop & Save / Cancel controls. |
| **Clip Studio Editor** | Visual trim range bar, `I`/`O` in/out keys, `←`/`→` frame/second nudging, 15s / 30s / 60s / Full presets, inline clip renaming, and searchable local clip library. |
| **4 Social Aspect Ratios** | Export **9:16** (1080×1920), **16:9** (1920×1080), **1:1** (1080×1080), or **4:5** (1080×1350) with Fit Blur, Fill Crop + Focus/Zoom, or Solid Bars — never upscaled or aspect-distorted. |
| **Safe-Zone Guides & Captions** | Preview-only TikTok / Shorts / Reels UI safe-zone overlay (never exported) + 3 burned-in caption styles (**Dark Pill**, **Bold Outline**, **Studio Bar**) and automatic creator credit. |
| **Local MP4 / WebM + Audio** | Renders entirely on your device with audio always included (MP4 where Chrome supports it, WebM otherwise). |
| **One-Click Social Handoff** | Download and jump to **TikTok, YouTube Shorts** (auto `#Shorts`), **Instagram Reels, Facebook Reels, X, Threads, Bluesky, or Rumble** with your caption auto-copied. |
| **Tab-Capture Fallback** | Optional `tabCapture` recorder (requested only on demand) keeps tab audio audible while recording and crops automatically to the player. |
| **Zero Tracking** | No accounts, no servers, no uploads, no analytics, zero network requests. See [PRIVACY.md](PRIVACY.md). |

---

## Keyboard Shortcuts

| Shortcut | Where | Action |
| --- | --- | --- |
| `Alt+C` | Rumble video tab | Clip the last 30 seconds |
| `Alt+Shift+R` | Rumble video tab | Record the next 30 seconds |
| `Space` | Clip Studio | Play / pause preview |
| `I` / `O` | Clip Studio | Set trim start / end at playhead |
| `←` / `→` | Clip Studio | Seek ±1s (hold `Shift` for ±0.1s) |
| `S` | Clip Studio | Toggle Shorts / Reels / TikTok safe-zone guides |

---

## What's New in v1.2.3

- **Fixed `0%` export stalls:** Unlocked `AudioContext` synchronously inside the Export click gesture, skipped unnecessary tiny seeks (`<= 0.15s`) and duplicate seeks, added live export stage readouts (`Loading clip…` → `Preparing audio…` → `Rendering…` → `Finalizing…`), surfaced real `video.play()` errors instead of swallowing them, and added a 5-second stall watchdog.
- **Fixed Clip Studio `[hidden]` CSS & Framing card layout:** Added `[hidden] { display: none !important }` and `min-width: 0` on controls so `Bar colour` hides cleanly in `Fit Blur` mode and slider labels / `Reset framing` never clip.

## What's New in v1.2.2

- **Fixed `0 B` MP4 export bug on Windows Chrome:** Switched `pickMimeType(true)` to prefer Chrome's native `'video/mp4'` (`avc1,opus`) instead of `mp4a.40.2` (which Windows Chrome marks as supported even when the AAC encoder fails with `0 B`), added `recorder.onerror` + empty-blob guards in `exporter.js`, and added live MP4 E2E tests in `test/harness.html`.
- **Cleaner Rumble channel attribution & reliable thumbnails:** Stripped Rumble's nested `Verified` / follower-count text from channel names and ensured `captureThumbnail` waits for a decoded frame (`readyState >= 2`).
- **Transient tab-drag resilience:** Added retry + error handling (`safeCreateTab`) in `background.js` so `chrome.tabs.create` never throws uncaught errors during tab drags.

## What's New in v1.2.1

- **Eliminated playback skipping & live-stream stuttering:**
  - Capped `video.captureStream(30)` to 30fps, prioritized GPU hardware-accelerated `video/webm;codecs=h264,opus` at 4–4.5 Mbps with 1000ms timeslices, and stopped the background buffer while `Record 30s` runs so two encoders never fight over the Rumble live player.
  - Replaced the 5-second stop/restart buffer with a **continuous zero-seam ping-pong buffer** (one seamless WebM blob per clip — zero 5s jump-cuts).
  - Upgraded `exporter.js` with a **50× faster offscreen blur canvas**, fixed stacked `requestAnimationFrame` loops, added 30fps draw pacing, and removed mid-export `1e7` duration seeks.
  - Exposed **Zero-stutter Tab Capture** directly in the popup for live streams (captures via Chrome's GPU compositor without hooking `HTMLMediaElement.captureStream()`).

## What's New in v1.2.0

- **Live stream capture & Tab Capture reliability fixes:**
  - Switched intermediate replay buffer, forward recording, and tab-capture recording to resilient WebM (`video/webm;codecs=vp8,opus` with automatic browser-default fallback + `onerror` recovery) so 60fps/MSE or muted live streams no longer fail silently or flash-close the recording bar.
  - Replay buffer now auto-retries on `playing`/`loadeddata`/`canplay` and every 1s after slow HLS starts or pre-roll ads, and clicking **Clip last 30s** on a live stream with `< 1s` buffered starts live recording immediately instead of aborting.
  - Fixed Chrome closing the popup during `tabCapture` permission requests: `background.js` now resumes the pending tab capture automatically via `chrome.permissions.onAdded` and displays a live countdown pill right on the Rumble page, plus a one-click **Reload Rumble tab** button in the popup for freshly installed extensions.
- **Split-Screen Facecam `9:16` layout:** Crop any corner facecam into the top panel above the main video with adjustable cam crop and split height.
- **Audio boost, loudness normalization & smooth `0.25s` edge fades:** Boost quiet streams (`50%–200%`), apply gentle dynamics compression, and fade clip boundaries cleanly.
- **Auto-cleanup retention cap & clip pinning:** Optionally cap local storage to the last 10 / 25 / 50 unpinned clips in Settings while starring favorite clips (`★`) in Clip Studio to protect them.
- **Hardened Rumble metadata detection & `?` Shortcuts modal:** Expanded DOM + JSON-LD `VideoObject` fallbacks and an in-studio shortcuts modal.

## What's New in v1.1.0

- **Fixed paused-video replay buffer overwrite:** Buffer now pauses cleanly when playback pauses and tracks actual segment durations, preserving your moment even if you pause before clipping.
- **Modernized Studio UI across all surfaces:** Redesigned Clip Studio, toolbar popup, settings dashboard, and collapsible glassmorphic in-page Rumble bar (auto-hides on homepage & fullscreen).
- **Pro editor controls:** Visual trim range highlight bar, `I`/`O` and arrow-key trimming, preview-only safe-zone guides, 3 caption styles (Dark Pill / Bold Outline / Studio Bar), preview mute toggle, inline clip rename, Reset Framing, and library search.
- **Aspect-ratio, audio & memory fixes:** Fixed aspect-ratio distortion when zooming in `fit-blur`/`fit-bars`, fixed tab-capture aspect crop math, routed tab-capture audio to speakers so tabs don't go silent while recording, fixed `contextMenus` duplicate ID warnings on update, fixed stale offscreen document caching, and revoked leaked thumbnail/probe blob URLs.
- **Expanded sharing:** Updated X share intent (`x.com/intent/post`), added Threads & Bluesky upload shortcuts, and auto-included `#Shorts` for 9:16 exports.

---

## Architecture

```text
manifest.json            MV3 manifest (zero remote code, rumble.com host scope only)
azure-pipelines.yml      Azure Pipelines CI/CD (test, validate, package, tag CWS upload)
ROADMAP.md               Phased release plan (v1.1.0 -> v1.2.0 -> v2.0.0)
LICENSE                  MIT License (VetTV Studios)
_locales/en/             Extension title & store summary strings
icons/                   16 / 32 / 48 / 128 PNG icons (scripts/make_icons.py)
src/
  content.js / .css      Rumble page studio bar, instant-replay ring buffer, forward recording
  background.js          Service worker (commands, context menus, downloads, offscreen bridge)
  bridge/                Hidden extension-origin iframe for Blob -> IndexedDB transfer
  editor/                Clip Studio (trim, reframe, safe zones, captions, export, library)
  popup/                 Toolbar popup (live status, buffer meter, quick format, recent clips)
  options/               Settings dashboard (chrome.storage.sync + local storage management)
  offscreen.*            On-demand tabCapture fallback recorder with audio passthrough
  lib/                   util, clipdb (IndexedDB), exporter (canvas + MediaRecorder), share, settings
docs/                    GitHub Pages mirror, privacy policy, and store/OG promo assets
scripts/                 validate.js (81 Web Store checks) · package.js · package.ps1 · make_icons.py
test/                    logic.test.js (unit tests) · harness.html (browser E2E audio+video probe)
```

---

## Development & Packaging

```powershell
npm test          # Unit assertions over crop, zoom, format, trim, and share helpers
npm run validate  # Chrome Web Store policy & manifest/asset pre-flight checks
npm run package   # Builds dist/rumble-clipper-v1.1.0.zip ready for Web Store upload
```

Browser E2E probe: open `test/harness.html` in Chrome to record a synthetic video+audio stream, probe it, export 9:16 and 16:9, and verify dimensions + decoded audio energy.

---

## Publishing to the Chrome Web Store

1. **Automated via Azure Pipelines (`azure-pipelines.yml`):** Managed in [dev.azure.com/vet0298/VetTV-Studios](https://dev.azure.com/vet0298/VetTV-Studios). Push a tag (`v1.x.x`) matching `manifest.json` — Azure Pipelines runs `npm test`, `npm run validate`, builds `dist/rumble-clipper-v<version>.zip` via `scripts/package.js`, publishes it as a pipeline artifact, and uploads to the Chrome Web Store when CWS API secrets are configured.
2. **Manual upload:** Run `npm test`, `npm run validate`, and `npm run package` → upload `dist/rumble-clipper-v1.1.0.zip` on the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).
3. Copy updated listing copy, release notes, permission justifications, and reviewer instructions from [STORE.md](STORE.md).
4. Official product page: `https://www.vettvstudios.com/rumble-clipper` · Privacy policy: `https://www.vettvstudios.com/rumble-clipper/privacy`.

---

## Known Limitations

- **Real-time rendering:** Export renders in real time (a 30s clip takes ~30s) because Chrome's `MediaRecorder` encodes at playback speed with no external server or ffmpeg binary.
- **Browser MP4 support:** Current Chrome exports MP4 natively; very old Chrome (<126) falls back to WebM.
- **Restricted players:** If Rumble ever serves a cross-origin/tainted video stream, use the popup's **Record tab** fallback.
