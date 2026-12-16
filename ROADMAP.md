# Clipper for Rumble — Project Roadmap & Release Plan

**Repository:** [VetTV-Studios/rumble-clipper](https://github.com/VetTV-Studios/rumble-clipper)  
**Official Product Page (Vercel):** [vettvstudios.com/rumble-clipper](https://www.vettvstudios.com/rumble-clipper)  
**Projects Catalog:** [vettvstudios.com/projects#clipper-for-rumble](https://www.vettvstudios.com/projects#clipper-for-rumble)  
**CI/CD:** Azure Pipelines ([`azure-pipelines.yml`](azure-pipelines.yml)) on [dev.azure.com/vet0298/VetTV-Studios](https://dev.azure.com/vet0298/VetTV-Studios) — no GitHub Actions  
**Chrome Web Store ID:** `djjlglionakjglaomeghnnkohdblnaee` ([Store Listing](https://chromewebstore.google.com/detail/clipper-for-rumble-%E2%80%94-30s/djjlglionakjglaomeghnnkohdblnaee))

```mermaid
flowchart LR
  P0["Phase 0: v1.1.0 Launch\n(Days 1–3)"] --> P1["Phase 1: Azure Pipelines & Repo\n(Done / Connect ADO)"]
  P1 --> P2["Phase 2: v1.2.0 Creator Pack\n(Weeks 2–3)"]
  P2 --> P3["Phase 3: v2.0.0 Turbo Export\n(Weeks 5–7)"]
  P3 --> P4["Phase 4: Growth & Cadence\n(Ongoing)"]
```

---

## Phase 0 — Complete the `v1.1.0` Launch (Days 1–3)

> **Important:** Do not upload another `.zip` while `v1.1.0` is **Pending Review** in the Chrome Web Store, or it will cancel and restart the review queue.

- [x] Hosted official product page at [`vettvstudios.com/rumble-clipper`](https://www.vettvstudios.com/rumble-clipper) + updated [`vettvstudios.com/projects`](https://www.vettvstudios.com/projects#clipper-for-rumble) (deployed via Vercel).
- [x] Built and released `rumble-clipper-v1.1.0.zip` on GitHub Releases (`v1.1.0`).
- [ ] **Submit `v1.1.0` in Chrome Web Store Developer Console**
  - Upload `dist/rumble-clipper-v1.1.0.zip`.
  - Paste updated description and `v1.1.0` release notes from [`STORE.md`](STORE.md).
  - Upload the small promo tile (`docs/assets/promo-tile-440x280.png`).
- [ ] **Refresh Store Screenshots (5 × `1280×800`)**
  1. Rumble video playing with the floating glassmorphic studio bar.
  2. Clip Studio in `9:16` with blurred backdrop, safe-zone guides, and styled caption.
  3. Clip Studio in `16:9` showing the visual trim highlight timeline.
  4. *"Your clip is ready"* panel with Download + one-click Post buttons.
  5. Modernized popup showing live buffer bar and 4-format picker.
- [ ] **Post-Publish Verification:** Once `v1.1.0` publishes on CWS (typically 24–72h), test upgrading an existing `v1.0.1` install to verify saved clips, settings, and context menus migrate cleanly.

---

## Phase 1 — Azure Pipelines CI/CD & Repo Hygiene (Complete in Repo)

Builds and validates without GitHub Actions using Azure Pipelines (`azure-pipelines.yml`) and a zero-dependency cross-platform Node packager (`scripts/package.js`).

- [x] Added cross-platform zero-dependency packager ([`scripts/package.js`](scripts/package.js)) for Linux, macOS, and Windows.
- [x] Added [`azure-pipelines.yml`](azure-pipelines.yml):
  - **BuildAndValidate stage** (on `main` pushes, PRs, and `v*` tags): runs `npm test`, `npm run validate`, `npm run package`, verifies zip root integrity, and publishes `rumble-clipper-package` pipeline artifacts.
  - **Release stage** (on `v*` tags): verifies tag matches `manifest.json` version and uploads to Chrome Web Store when `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, and `CWS_REFRESH_TOKEN` secret variables are set in Azure DevOps (`CWS_AUTO_PUBLISH` defaults to `false` for safe draft upload).
- [x] Added MIT [`LICENSE`](LICENSE).
- [x] Added structured GitHub Issue templates (`.github/ISSUE_TEMPLATE/bug_report.yml`, `feature_request.yml`, `config.yml`).
- [ ] **One-time Azure DevOps setup (in your Azure DevOps org):**
  1. Create a new pipeline pointing to `VetTV-Studios/rumble-clipper` → existing YAML `/azure-pipelines.yml`.
  2. *(Optional, for automated CWS uploads on tag push)* Add secret variables `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, and `CWS_REFRESH_TOKEN` in Azure Pipelines Library.

---

## Phase 2 — `v1.2.0`: Creator Studio Pack (Weeks 2–3)

High-value creator features with **zero new permissions** and **zero external runtime dependencies**.

| Feature | Scope & Files | Why It Matters |
| --- | --- | --- |
| **Audio Boost & Smooth Fades** | `src/lib/exporter.js`, `src/editor/*` | Optional WebAudio gain (`0.5×–2.0×`), gentle dynamics compressor for quiet Rumble streams, and `0.25s` fade-in/out to eliminate boundary clicks. |
| **Split-Screen / Facecam `9:16` Layout** | `src/lib/exporter.js`, `src/editor/*`, `test/logic.test.js` | Dual-crop preset placing a streamer's facecam in the top ~35% and main gameplay/screen in the bottom ~65%. |
| **Auto-Cleanup Storage Cap & Clip Pinning** | `src/lib/clipdb.js`, `src/lib/settings.js`, `src/options/*`, `src/editor/*` | Configurable max saved clips (`10 / 25 / 50 / Unlimited`) with oldest-clip pruning, plus a **Pin/Star** toggle so favorite clips are protected. |
| **Rumble Selector Hardening** | `src/content.js` | Expanded fallback selectors for video title, channel author, and live-stream badge so Rumble UI changes don't break attribution or live detection. |
| **UI Polish** | `src/options/options.css`, `src/editor/*` | Clean custom single-line `<select>` styling on Settings and a keyboard-shortcuts reference modal in Clip Studio. |

**Milestone Exit Gate:** 100% pass on expanded unit tests, `npm run validate`, `test/harness.html` audio+video E2E, and manual VOD + live Rumble QA before tagging `v1.2.0`.

---

## Phase 3 — `v2.0.0`: Turbo Export Engine (Weeks 5–7)

> Keep the WebCodecs rewrite isolated in `v2.0.0` so codec edge cases never delay the creator features in `v1.2.0`.

- [ ] **Faster-Than-Realtime Export via WebCodecs**
  - Vendor a local, zero-network MP4 muxer (e.g., `mp4-muxer` in `src/lib/`) paired with `VideoEncoder` / `AudioEncoder` + `OffscreenCanvas`.
  - Target: render a 30-second 1080p clip in **3–6 seconds** instead of 30 seconds real time.
- [ ] **Automatic Safe Fallback**
  - Feature-detect WebCodecs H.264/AAC availability at runtime and fall back seamlessly to the proven `MediaRecorder` pipeline on unsupported hardware/builds.
- [ ] **Audio/Video Sync & Codec Benchmark Suite**
  - Extend [`test/harness.html`](test/harness.html) to verify A/V drift (`< 50ms`), decoded audio signal, and valid MP4 playback across Chrome, VLC, TikTok, YouTube Shorts, and Instagram Reels.

---

## Phase 4 — Growth & Maintenance Cadence (Ongoing)

- **Monthly Rumble Compatibility Check (15 min):** Open one VOD and one live stream on `rumble.com` and verify instant-replay capture, metadata parsing, `9:16` MP4 export with audio, and tab-capture fallback.
- **Cross-Promotion:** Record a 30-second demo clip *using* Clipper for Rumble and share on YouTube Shorts, X, and Rumble linking to `vettvstudios.com/rumble-clipper`.
- **Privacy Guarantee Enforcement:** Keep `scripts/validate.js` (enforced by Azure Pipelines on every commit) asserting zero remote scripts, zero `eval`, zero network `fetch`/`XHR`, and `rumble.com`-only host permissions.

---

## Standard Release Checklist (Every Version)

1. Bump `version` in `manifest.json` and `package.json`.
2. Update `README.md`, `STORE.md` (*What's new*), `ROADMAP.md`, and `vettvstudios.com/rumble-clipper`.
3. Run `npm test`, `npm run validate`, and `npm run package`.
4. Run `test/harness.html` in Chrome (verify 9:16 & 16:9 exports decode with audio).
5. Manual smoke test on 1 Rumble VOD + 1 Rumble live stream.
6. Push `main` + tag `vX.Y.Z` → Azure Pipelines builds, validates, packages, and uploads to Chrome Web Store.
