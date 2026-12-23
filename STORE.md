# Chrome Web Store submission kit — Clipper for Rumble

Everything to paste into the [Developer Dashboard](https://chrome.google.com/webstore/devconsole).

- **Live listing:** https://chromewebstore.google.com/detail/clipper-for-rumble-%E2%80%94-30s/djjlglionakjglaomeghnnkohdblnaee
- **Upload package:** `dist/rumble-clipper-v1.2.3.zip` (generated via `npm run package`)
- **Promo tile (440×280):** `docs/assets/promo-tile-440x280.png`
- **Homepage / Showcase:** https://www.vettvstudios.com/rumble-clipper (GitHub Pages mirror: https://vettv-studios.github.io/rumble-clipper/)

> **Policy note (Yellow Argon compliance):** The detailed description below avoids lists of third-party social brand names and repetitive keywords so it complies cleanly with Chrome Web Store metadata / keyword-spam policies.

## What's new in v1.2.3 (paste into "What's new" / release notes)

```
v1.2.3 — Bulletproof MP4 Export, Live Progress Stages & UI Polish
• Fixed exports stalling at 0% on 30s clips starting near 0.1s (eliminated redundant unprobed seeks, unlocked WebAudio synchronously inside the Export click gesture, added live export stage indicators, real playback error handling, and a 5-second stall watchdog).
• Fixed Clip Studio layout bug where hidden Framing controls stayed visible and clipped text on narrower viewports.
• Includes all v1.2.x upgrades: working native Windows Chrome MP4 exports, zero-stutter 30fps GPU H.264 live capture, zero-seam continuous replay buffer, Split-screen Facecam 9:16 layout, audio boost/normalization/fades, auto-cleanup retention cap + clip pinning (★), clean Rumble channel names, and Keyboard Shortcuts (?) modal.
```

## What's new in v1.2.2 (previous build)

```
v1.2.2 — Fixed MP4 0 B Export Bug, Zero-Skip Live Capture & Creator Studio Pack
• Fixed MP4 exports producing 0 B files on Windows Chrome (switched default MP4 mimeType to Chrome's native 'video/mp4' instead of failing 'mp4a.40.2' AAC strings, added MediaRecorder error detection & 0 B rejection).
• Fixed live-stream playback stuttering when clicking Record 30s (30fps capture cap, GPU-accelerated H.264 WebM capture, single-encoder lock, zero-seam continuous replay buffer, and always-available Zero-Stutter Tab Capture in the popup).
• Upgraded Clip Studio export engine with a 50× faster offscreen blur backdrop, 30fps frame pacing, reliable video-frame thumbnails, and cleaner Rumble channel-name extraction (removes "Verified" and follower counts from captions).
• Fixed transient Chrome "Tabs cannot be edited right now" service worker errors with automatic retry.
• Includes the full Creator Studio Pack: Split-screen Facecam 9:16 layout, audio boost/normalization/0.25s edge fades, auto-cleanup retention cap + clip pinning (★), and Keyboard Shortcuts (?) modal.
```

## What's new in v1.2.1 (previous build)

```
v1.2.1 — Smooth Zero-Skip Live Capture & Fast Export Engine
• Fixed live stream playback stuttering/skipping when clicking Record 30s (capped capture at 30fps, prioritized GPU-accelerated H.264 WebM at balanced 4–4.5 Mbps, and paused the background buffer during manual recording so two encoders never compete).
• Replaced the 5-second segmented replay buffer with a continuous zero-seam ping-pong buffer — eliminating the ~0.3s skips between 5-second chunks.
• Upgraded the export engine with a 50× faster offscreen blur backdrop, fixed stacked animation-frame loops, 30fps frame pacing, and eliminated mid-export duration seeks for buttery-smooth exported clips.
• Made Zero-Stutter Tab Capture always accessible in the popup as a one-click option for live streams.
• Includes the full Creator Studio Pack: Split-screen Facecam 9:16 layout, audio boost/normalization/0.25s edge fades, auto-cleanup retention cap + clip pinning (★), hardened Rumble metadata selectors, and Keyboard Shortcuts (?) modal.
```

## What's new in v1.2.0 (previous build)

```
v1.2.0 — Live Stream Reliability Fixes & Creator Studio Pack
• Fixed live-stream clipping failing silently or closing the recording bar immediately (switched intermediate capture to resilient WebM with automatic codec error recovery, auto-retrying instant-replay buffer after pre-roll ads/slow loads, and live forward-capture fallback when buffer is under 1s).
• Fixed Tab Capture permission prompt closing the popup before recording started (recording now resumes automatically after granting permission and shows a live countdown banner on the page).
• Added one-click "Reload Rumble tab" prompt in the popup when freshly installed on an already-open tab.
• Split-screen Facecam 9:16 layout: crop any corner facecam into the top panel while framing the main video below, with adjustable cam crop and split height.
• Audio boost, loudness normalization, and smooth 0.25s edge fades: lift quiet stream audio (50%–200%), smooth out dynamic range, and eliminate clicks at clip boundaries.
• Auto-cleanup retention cap & clip pinning: optionally cap local storage to the last 10, 25, or 50 unpinned clips while starring favorite clips (★) to keep them permanently.
• Hardened Rumble metadata detection (expanded DOM + JSON-LD fallbacks) and added a Keyboard Shortcuts (?) modal in Clip Studio.
```

## What's new in v1.1.0 (previous release)

```
v1.1.0 — Clip Studio Overhaul & Reliability Fixes
• Fixed replay buffer overwriting moments when playback is paused (the buffer now pauses cleanly with the video).
• Redesigned Clip Studio editor, toolbar popup, settings page, and collapsible in-page clipper bar (auto-hides on homepage and fullscreen).
• Added visual trim highlight bar, I/O and arrow-key trimming, preview-only vertical safe-zone guides, 3 caption styles (Dark Pill, Bold Outline, Studio Bar), inline clip rename, and clip library search.
• Fixed zoom aspect-ratio distortion on fit layouts, improved tab-capture crop accuracy, kept tab audio audible during tab recording, and fixed memory leaks.
• Improved quick-share caption formatting and added automatic #Shorts tagging for 9:16 vertical exports.
```

## Listing

- **Name (from manifest):** Clipper for Rumble — 30s Clips for Shorts & Reels
- **Summary (from manifest, ≤132 chars):** Make 30s clips from Rumble videos & live streams. Export vertical 9:16 or horizontal 16:9 with audio, download & post anywhere.
- **Category:** Entertainment (secondary fit: Social & Communication)
- **Language:** English

### Detailed description (Yellow Argon–compliant — paste into Store Listing)

```
Turn any Rumble moment into a ready-to-share clip — in about 30 seconds.

✂ CLIP THE LAST 30 SECONDS
Something great just happened? Click "Clip last 30s" (or press Alt+C).
A rolling instant-replay buffer keeps recent playback ready in memory —
on regular videos and live streams alike — and pauses automatically
when you pause playback. Prefer to capture ahead? Record the next 30
seconds with a single click.

📐 VERTICAL OR HORIZONTAL — WITH AUDIO
• 9:16 vertical (1080×1920) for portrait short-form feeds
• 16:9 horizontal (1920×1080) for widescreen video
• 1:1 square and 4:5 portrait formats
Frame your clip with fill/crop (plus focus and zoom controls),
blurred-background fit, or solid bars. Toggle preview-only vertical
safe-zone guides, add styled burned-in captions (Dark Pill, Bold
Outline, or Studio Bar), and include an optional creator credit line.

⬇ DOWNLOAD & SHARE IN SECONDS
Export locally as MP4 (where Chrome supports it) or WebM — audio is
always included. Download your finished clip, then use the built-in
quick-share buttons to open your chosen upload page with your post
caption already copied to your clipboard.

🔒 PRIVATE BY DESIGN
No account. No servers. No tracking. Capturing, editing, rendering, and
storage all happen locally on your device. The extension makes zero
network requests and only runs on rumble.com.

ALSO INCLUDED
• Visual trim timeline with I/O and arrow-key shortcuts plus 15s / 30s / 60s presets
• Searchable local clip library with inline renaming and thumbnails
• Collapsible in-page studio bar that hides automatically on non-video pages and fullscreen
• Optional tab-capture fallback with audio passthrough if a player blocks direct capture

Unofficial tool by VetTV Studios — not affiliated with Rumble Inc.
Please respect creators' rights and Rumble's Terms of Service when sharing clips.
```

### Screenshots to capture (1280×800 or 640×400, up to 5)

1. Rumble video playing with the modernized floating "Clip last 30s / Record 30s" studio pill bar.
2. Clip Studio in 9:16 vertical with blurred background, safe-zone guide toggle, and styled caption.
3. Clip Studio in 16:9 horizontal with visual range-highlight trim timeline.
4. "Your clip is ready" panel with Download and quick-share buttons.
5. Modernized popup showing live buffer bar, 4-format selector, and recent clips.

Promotional tile (440×280): ready to upload at `docs/assets/promo-tile-440x280.png`.

## Privacy practices tab

- **Privacy policy URL:** https://www.vettvstudios.com/rumble-clipper/privacy
  (GitHub Pages mirror: https://vettv-studios.github.io/rumble-clipper/privacy/ ).
- **Single purpose:** "Create short clips from Rumble videos the user is watching and export them locally for sharing."
- **Data usage:** the extension does **not** collect or transmit any user data. Check every "does not collect" affirmation; disclose no data types.

### Permission justifications (unchanged in v1.1.0)

| Permission | Justification |
|---|---|
| `storage` | Save the user's clips library and settings locally on their device. |
| `downloads` | Save the exported clip file when the user clicks Download. |
| `contextMenus` | Right-click "Clip last 30 seconds" / "Record next 30 seconds" on Rumble pages. |
| `activeTab` | Let the popup talk to the clipper already running in the active Rumble tab when the user clicks a clip action. |
| `offscreen` | Hosts the fallback recorder used only when the player blocks direct media capture, so the user can still save their clip. |
| `tabCapture` *(optional, requested at runtime)* | Records the active tab's video+audio as a fallback clip source; requested only when the user clicks "Record tab" in the popup. |
| Host: `*://rumble.com/*`, `*://*.rumble.com/*` | The extension's single purpose is clipping Rumble videos; it runs nowhere else. |

- **Remote code:** None. All JavaScript ships in the package; zero external scripts, zero `eval`, and zero network calls (`npm run validate` asserts this).

## Reviewer test instructions

```
No account or login is needed.
1. Install the extension. Open any public video on rumble.com and play
   it for ~40 seconds.
2. Click "Clip last 30s" in the studio bar under the player (or press Alt+C).
   Clip Studio opens with the captured clip.
3. In Clip Studio, pick 9:16 or 16:9, optionally toggle Safe Zones or add a
   styled caption, click "Export clip with audio" (renders in real time —
   trim to ~5s for a faster test), then click Download. The file plays with audio.
4. Optional fallback: if a video blocks direct capture, the popup offers
   "Record tab", which requests the optional tabCapture permission at that moment.
All processing is local; the extension makes no network requests.
```

## Pre-submit checklist

- [x] `npm test` and `npm run validate` pass.
- [x] Version bumped to `1.1.0` in `manifest.json` and `package.json`.
- [x] Fresh `dist/rumble-clipper-v1.1.0.zip` packaged via `npm run package`.
- [x] Detailed description cleaned of brand-name lists (Yellow Argon policy compliant).
- [x] Privacy policy hosted at `https://www.vettvstudios.com/rumble-clipper/privacy` and `https://vettv-studios.github.io/rumble-clipper/privacy/`.
- [x] Promo tile ready at `docs/assets/promo-tile-440x280.png`.
- [ ] Paste the updated Yellow Argon–compliant description above into Store Listing and resubmit `v1.1.0`.
