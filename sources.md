# Sources and licences

Every tool and asset launchcut uses, where it comes from, and its licence. Checked 2026-12-05.

## Tools

| Tool | Version | Licence | Source | Notes |
|---|---|---|---|---|
| Playwright | 1.65.2 (pinned) | Apache-2.0 | https://github.com/microsoft/playwright | Drives the user's installed Google Chrome; no browser download by default. |
| HyperFrames | 0.10.15 (pinned) | Apache-2.0 | https://github.com/heygen-com/hyperframes | Sends PostHog telemetry and self-updates by default. launchcut always sets `HYPERFRAMES_NO_TELEMETRY=1`, `DO_NOT_TRACK=1`, `HYPERFRAMES_NO_UPDATE_CHECK=1`, `HYPERFRAMES_SKIP_SKILLS=1`, `HYPERFRAMES_NO_OPTIONAL_INSTALL=1`. |
| GSAP | 3.15.0 (CDN, loaded by the HyperFrames page) | GSAP Standard "no charge" licence | https://gsap.com/licensing/ | Not bundled in this repo. |
| FFmpeg / ffprobe | user's install (7.0 tested) | LGPL/GPL depending on build | https://ffmpeg.org | Called as a program, not shipped. |
| Google Fonts | per video | SIL Open Font License (most families) | https://fonts.google.com | Loaded at render time; check the family's licence page. |

## Sound (Milestone 2)

| Job | What | Licence | Note |
|---|---|---|---|
| Beat detection | HyperFrames `beats` (`hyperframes beats <file> --json`) | Apache-2.0 | Runs locally inside the pinned HyperFrames. No upload, no extra install. |
| Mixing, fades | HyperFrames `<audio>` clips (`data-volume`, `data-fade-in/out`) | Apache-2.0 | Same audio graph in preview and render. |
| Loudness | FFmpeg `loudnorm`, -14 LUFS, -1 dBTP | (FFmpeg) | Applied in the final encode. |
| Music (default) | `scripts/music.mjs`, synthesised from code | MIT (this repo) | No samples. Its final chord is timed to the end card. |
| Sound effects | `scripts/sfx.mjs`, synthesised from code: click, whoosh, riser, hit, tick | MIT (this repo) | No samples. |
| Music (your own) | any file in `shotlist.music` | yours to check | Record `source` and `licence`. It is never committed unless `redistribute` is true. |

Not used: madmom models (CC BY-NC-SA, non-commercial). Beat This! and librosa stay as fallbacks if
HyperFrames' tracker fails on a track; neither is installed.

## Images and fonts (Milestone 3)

| Job | What | Licence | Note |
|---|---|---|---|
| Image search | Openverse API (`api.openverse.org/v1/images`) | API terms; each image keeps its own licence | Indexes Wikimedia Commons, Flickr, museums, NASA. Filtered to CC0, PDM and CC BY. |
| Image search | Internet Archive advanced search and `/metadata` | uploader-declared | Flagged `check: true` every time: archive licences are often wrong. |
| Fonts | Google Fonts (css2 API) | SIL OFL (per family) | Exact match if the site uses one; otherwise closest by letter shape (`scripts/fontmatch.mjs`). |
| Colour grade | FFmpeg `eq`, `curves`, `colorbalance`, `vignette`, `unsharp`, `noise` | (FFmpeg) | Applied after the lanczos downscale. |
| Checks | FFmpeg `blackdetect`, `freezedetect`, `ebur128`, `silencedetect` | (FFmpeg) | `scripts/check.mjs`. |

Pinterest, Google Images and YouTube are for ideas only: launchcut never downloads from them.

## Voiceover

| Job | What | Licence | Note |
|---|---|---|---|
| Voice | ElevenLabs text-to-speech (`POST /v1/text-to-speech/{voice_id}`, or the ElevenLabs connector) | Output usable commercially on a paid plan, per ElevenLabs' terms | Paid by the user's own account. VO files are not committed. |

## Assets

Every frame is the product's own site, recorded live. Each render writes `assets.json` in the project
folder: every recording, the logo, the music, the sound effects and the font, with source and licence.
