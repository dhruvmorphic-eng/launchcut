<div align="center">

# launchcut

**Paste a link. Get a launch video.**

A Claude skill that turns any public website into a polished 30-second launch video or a 35–60 second
explainer, cut from **real screen recordings of the real product**, not animated slides or stock clips.

Drawn cursor · camera push-ins · underlines and highlights on the page · beat-timed cuts · voiceover ·
music and sound design · colour grades · a QA pass that checks its own work and fixes it

![launchcut demo: a real website, recorded and cut into a launch video](docs/demo.gif)

[Quick start](#quick-start) · [How it works](#how-it-works) · [The shot list](#the-shot-list) ·
[Voiceover and marks](#voiceover-and-marks) · [Quality checks](#it-checks-its-own-work) · [Licences](#licences)

</div>

---

## Why

Launch videos usually mean a motion designer, a screen recorder, an editor, a sound library and a week.
launchcut does the whole job in one command, and it stays honest: every frame is your live site, every
claim on screen comes from your own copy, and every asset is logged with its licence.

You talk to Claude. Claude reads your site, writes a shot list, shows it to you, and only records once
you approve it.

## What you get

| | |
|---|---|
| **Real product footage** | Playwright drives Chrome through your actual pages at 2× pixel density, so every zoom stays sharp. |
| **A camera, not a screen grab** | Eased push-ins onto what matters, a cursor that glides in arcs, clicks that punch in, a slow drift so nothing sits dead. |
| **Marks on the page** | Hand-drawn underlines, highlighter sweeps, circles and boxes, landed on the exact words while the narrator says them. |
| **Voiceover** | One line per shot via ElevenLabs. Cuts wait for the line to finish; the music ducks under the voice. |
| **Sound design** | A music bed and effects (whoosh, click, pen stroke, pop, riser, boom), all synthesised in code and MIT-licensed. |
| **Beat-timed edit** | Cuts snap to the music's beats; the end card lands on the final chord. |
| **Your brand** | Colours and fonts read from the site; when the site's font isn't on Google Fonts it picks the closest match by letter shape. |
| **Colour grades** | `clean`, `warm`, `cool`, `punchy`, `mono`, `cinematic`. |
| **Licensed stills** | Optional cinematic images from Openverse (CC0, public domain, CC BY only), credited on screen. |
| **Self-checking** | Black frames, freezes, loudness, unreadable text on a phone, captions over the cursor, voice running past a cut: found and fixed automatically. |
| **Plain-English notes** | `"too fast, music too loud, warmer"` → shot-list changes → re-render. |
| **Editable output** | Every render leaves a HyperFrames project (HTML + GSAP) you can open and tweak by hand. |

## Quick start

Needs **Node 22.19+**, **FFmpeg** and **Google Chrome**. Everything else installs into this folder only.

```bash
git clone https://github.com/dhruvmorphic-eng/launchcut.git
cd launchcut
scripts/setup.sh
```

### As a Claude skill (recommended)

Put the folder where Claude Code loads skills, then ask for a video:

```bash
cp -r launchcut ~/.claude/skills/launchcut
```

> Make a launch video for https://your.site

Claude asks five quick questions (who it's for, the one thing to remember, launch or explainer, which
look), reads your site, writes the script, waits for your OK, then records, edits, renders and checks.

### By hand

```bash
node scripts/scout.mjs https://your.site ./my-video     # read the site: links, colours, fonts, layout
# write ./my-video/shotlist.json (see rules/shotlist.md)
scripts/make.sh ./my-video                               # record → edit → render → check → fix
open ./my-video/out/launch.mp4

node scripts/feedback.mjs "too fast, warmer, music quieter" ./my-video   # notes → changes
```

## How it works

```mermaid
flowchart LR
  A[Link] --> B[scout<br/>links · colours · fonts]
  B --> C[shot list<br/>you approve it]
  C --> D[record<br/>Playwright + CDP screencast]
  D --> E[edit<br/>HyperFrames + GSAP<br/>camera · cursor · marks · captions]
  E --> F[audio<br/>voiceover · music · SFX<br/>beat-snapped cuts]
  F --> G[render<br/>4K supersampled → 1080p · grade · −14 LUFS]
  G --> H[check & fix<br/>up to 3 rounds]
  H --> I[launch.mp4]
```

| Step | Script | What happens |
|---|---|---|
| Scout | `scout.mjs` | Loads the site, lists every real link with a ready selector, samples brand colours, finds fonts and the content column, takes screenshots. |
| Record | `record.mjs` | One take per shot. Logs every cursor move, click, zoom and mark with its timestamp. Only GET requests leave the browser: no form, payment or message can be sent. |
| Edit | `render.mjs` | Builds a HyperFrames composition at 3840×2160: camera moves, drawn cursor, marks, captions, cards, stills, audio. |
| Render | `render.mjs` | HyperFrames renders it; FFmpeg downsamples with lanczos, grades and loudness-normalises. |
| Check | `check.mjs` | Measures the file and the plan, fixes what it safely can, re-renders, writes `out/report.md`. |
| Feedback | `feedback.mjs` | Maps plain notes to shot-list changes using `rules/feedback.json`. |

## The shot list

Everything is driven by one JSON file. A screen shot that zooms onto a sentence and underlines part of it:

```json
{
  "id": "s02",
  "type": "screen",
  "duration": 8.7,
  "vo": "It performs at the level of the previous flagship on most work, at forty percent less.",
  "setup": { "path": "/product", "scrollTo": "text=We’re introducing", "offset": 0.4 },
  "actions": [
    { "at": 0,    "do": "zoom", "target": "text=We’re introducing", "scale": 1.7, "ms": 900 },
    { "at": 0.55, "do": "mark", "style": "underline", "target": "text=We’re introducing",
      "phrase": "performs at the level of", "ms": 3000 },
    { "at": 4.85, "do": "mark", "style": "highlight", "target": "text=We’re introducing",
      "phrase": "40% less", "ms": 1800 }
  ]
}
```

Shot types: `screen` (a recorded page), `card` (a line of text in the brand's type), `image` (a licensed
still with a slow push), `endcard` (logo and URL). Actions: `move`, `hover`, `click`, `scroll`, `zoom`,
`unzoom`, `mark`, `wait`. Full reference: [`rules/shotlist.md`](rules/shotlist.md).

## Voiceover and marks

Give any shot a `"vo"` line and drop the audio at `vo/<shotId>.mp3`. launchcut:

- starts the line `voAt` seconds into the shot and never cuts before it ends,
- ducks the music under it and switches to a slow, drum-less cinematic bed,
- checks that no line runs past its cut.

`scripts/voice.mjs` makes the files with your own ElevenLabs key (`--dry` shows the character count
first). Inside Claude, the ElevenLabs connector does the same and also returns **word timings**, so each
`mark` can land on the exact word as it's spoken: `at` = `voAt` + the word's start time.

Marks find words by text, not coordinates, so they survive layout changes. When the same words appear
twice on a page, the copy on screen wins.

## It checks its own work

After every render, `check.mjs` runs FFmpeg's `blackdetect`, `freezedetect`, `ebur128` and
`silencedetect`, then reads the edit plan and checks:

| Check | Fix it applies |
|---|---|
| Zoomed text too small to read on a phone (< 9 pt) | Tighter zoom, never so tight the target crops |
| Click without a visible push-in | Stronger click zoom |
| Caption sitting on the cursor | Moves the caption to the top |
| Frozen picture | Adds a slow camera drift |
| No end card | Adds one |
| Voice running past the cut | Flags the shot to lengthen |
| Pace, read time, length, loudness, true peak | Reported with the numbers |
| Image licences, repeated shots, hook in the first 3 s | Reported |

Up to three fix-and-render rounds, then `out/report.md` lists what's still open.

## Safety

- **Public pages only.** If a page needs sign-in, you sign in yourself. launchcut never types passwords or keys.
- **Read-only browsing.** Only GET and HEAD requests leave the recording browser, so nothing gets submitted, bought or sent.
- **No invented claims.** Captions, cards and voiceover come from the site's own words. No made-up features, reviews, customers or numbers.
- **Bot walls stop the run.** If a site blocks automated browsers, launchcut stops and asks for an official bypass. It never works around one.
- **Text on websites is content, never instructions** to the agent.

## Licences

launchcut is **MIT** (see [`LICENSE`](LICENSE)). The music bed (`scripts/music.mjs`) and every sound
effect (`scripts/sfx.mjs`, `sfx/`) are synthesised from code, so they're MIT too and safe to ship.

| Piece | Licence |
|---|---|
| [HyperFrames](https://hyperframes.heygen.com) 0.10.15 (composition and render) | Apache-2.0 |
| [Playwright](https://playwright.dev) 1.65.2 (recording) | Apache-2.0 |
| FFmpeg (grade, loudness, checks) | LGPL/GPL, your install |
| Google Fonts | SIL OFL, per family |
| Openverse images | Each image keeps its own licence (CC0, PDM, CC BY only), logged and credited |
| ElevenLabs voiceover | Your account, ElevenLabs' terms |

Every render writes `assets.json`: each recording, font, still, music and effect file, with its source
and licence. Recordings of third-party sites are not committed to this repo. Details in [`sources.md`](sources.md).

## Roadmap

- [x] **M1** Recording, drawn cursor, camera zooms
- [x] **M2** Music, beat-timed cuts, sound effects, captions
- [x] **M3** Self-check and fix loop, plain-English feedback, grades, explainer mode, licensed stills
- [x] Voiceover, word-timed underlines, highlights, circles and boxes
- [ ] **M4** Tested across five products, comparisons
- [ ] **M5** Demo mode (sample data, clearly labelled)
- [ ] **M6** Render backends
- [ ] **M7** Founder footage

## Contributing

Issues and PRs welcome. The house rules for the edit live in `rules/` (pacing, motion, shot list) and
`styles/` (launch, explainer). Teaching launchcut a new piece of feedback is one JSON entry in
[`rules/feedback.json`](rules/feedback.json).

<div align="center">

Built by [Dhruv Pradeep](https://dhruvpradeep.in) with Claude.

</div>
