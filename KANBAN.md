# QRed Mobile Optimization — Kanban

> **Historical planning snapshot, not the current roadmap.** Verify every item against current code, the latest PRs, and [architecture](docs/ARCHITECTURE.md) before implementing it. The app now includes offline service-worker support; do not treat unchecked items below as evidence a feature is missing.

## Done ✅
- ~~[ ] ROI cropping (center 50%)~~ — committed e767c51
- ~~[ ] Adaptive frame rate throttle~~ — committed 05ab942
- ~~[ ] Canvas dimension caching~~ — committed e767c51
- ~~[ ] Lower camera resolution (1280px ideal)~~ — committed e767c51
- ~~[ ] Updated scanner tests (20/20 passing)~~ — committed e767c51
- ~~[ ] PR #72 opened~~ — https://github.com/greyphilosophy/QRed/pull/72

## In Progress 🔄

## Upcoming 🔜
- [ ] Phase 2: PWA manifest (`frontend/public/manifest.json` + `<link rel="manifest">` in `index.html`)
- [ ] Phase 2: Service worker (cache-first strategy for index.html + main bundle + jsQR + Ed25519)
- [ ] Phase 2: Vite SW registration (`vite.config.js`)
- [ ] Phase 3: Haptic feedback (`navigator.vibrate(80)` on decode)
- [ ] Phase 3: Scan reticle pulse animation (CSS keyframe on `.ar-reticle-live`)

## Blocked 🧱
- None
