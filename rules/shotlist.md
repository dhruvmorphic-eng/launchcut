# shotlist.json

One file drives the whole video. Launch videos add up to exactly 30.0 seconds; explainers (`"mode": "explainer"`, see `styles/explainer.md`) run 35–60 s.

```json
{
  "url": "https://example.com",
  "product": "Example",
  "cta": "example.com",
  "audience": "who it is for",
  "remember": "the one thing to remember",
  "platform": "where it will be posted",
  "style": "a style id from styles/launch.md",
  "mode": "launch",
  "fps": 60,
  "grade": "clean",
  "brand": { "bg": "#0C0C0C", "ink": "#FFFFFF", "muted": "#7E7E7E", "accent": "#0071E3",
             "font": "Instrument Sans", "headingFont": "Source Serif 4" },
  "shots": [ ... ]
}
```

`brand` comes from `site.json` (`colors`, `fonts`, `fontMatch`), never invented. `font` (captions, URL)
and `headingFont` (cards, end-card name) must be Google Fonts families. If the site uses a Google Font,
scout reports it as an exact match; if not, `fontMatch` names the closest Google Font by letter shape
(the site's own font files are never copied).

| Key | Default | What it does |
|---|---|---|
| `mode` | `launch` | `explainer` relaxes the 30 s limit and the "product in the first 3 s" check. |
| `fps` | 60 | 60 keeps scrolls smooth. 30 halves render time but scrolls strobe. |
| `grade` | `clean` | Colour grade: `none`, `clean`, `warm`, `cool`, `punchy`, `mono`, `cinematic` (soft contrast, teal/orange, vignette, grain). |
| `export4k` | false | Also write `out/launch-4k.mp4` (same as `render.mjs --4k`). |
| `frame` | `site.json` content column | `{ "x", "w" }` of the column the resting frame fits to. |
| `zoomScale` | 1 | Multiplies every zoom (also per shot). Still capped so targets never crop. |
| `captionScale` | 1 | Caption size. `captionAt`: `bottom` or `top` (also per shot). `captions: false` hides them. |
| `cursorScale` | 1 | Drawn cursor size. |
| `musicVolume`, `sfxVolume` | 0.7, 1 (music 0.3 under a voiceover) | Mix levels. |
| `maxLength` | 31 (launch), 60 (explainer) | Longest the checker allows. Raise it for a narrated launch film. |
| `markColor` | brand accent | Colour of underlines, circles, boxes and highlights. |
| `voice` | none | `{ "id", "name", "model", "source", "licence" }` of the voiceover voice, logged in `assets.json`. |

Per screen shot, besides the keys below: `clickZoom` (overrides every click's push-in), `drift: false`
(stops the slow drift that keeps an idle camera alive), `captionAt`, `zoomScale`, `base`, `frameY`.

## Screen shot

```json
{
  "id": "s01", "type": "screen", "duration": 3.6,
  "screen": "Home hero", "action": "what happens, in words", "text": "", "sound": "",
  "setup": { "path": "/", "scrollTo": "css or text= selector, or a number", "offset": 0.35, "cursor": { "x": 1500, "y": 820 } },
  "actions": [ ... ],
  "base": 1.6, "frameY": 400, "cut": "push"
}
```

- `setup` runs before recording starts: open `path`, scroll so `scrollTo` sits `offset` of the way down
  the viewport, park the cursor. Nothing in setup is filmed.
- `text` and `sound` are written for the user's review; version 1 does not render them yet.
- `base` (optional) overrides the resting zoom. By default the camera crops to the content column from
  `site.json`. `frameY` (optional) sets the resting vertical centre in viewport px. Use it when a
  shot opens on half of a huge heading.
- `setup.hide` (optional) is a list of extra selectors to hide, on top of the popups the recorder hides by
  itself (dialogs, cookie banners, newsletter and chat widgets). Hidden elements are logged as warnings.
- `cut` (optional, also allowed at the top level) is `push` (default) or `hard`. See `rules/motion.md`.
- `text` is shown on screen as a caption. Use the site's own words only, and leave it empty when the
  same words are already big on screen (a page title the camera is pushing onto). 0–3 captions a video.
- `sound` is a note for the user; sound effects are placed automatically (see Sound below).

## Actions

Each action starts at `at` seconds into the shot. Actions overlap freely; cursor actions queue.

| do | fields | effect |
|---|---|---|
| `move` / `hover` | `target`, `dx`, `dy`, `ms` | cursor glides there in an eased arc |
| `click` | `target`, `dx`, `dy`, `ms`, `zoom` | moves, clicks, camera punches in toward the click |
| `scroll` | `to` (px or target), `offset`, `ms` | smooth page scroll |
| `zoom` | `target`, `scale`, `ms` | camera frames the target |
| `unzoom` | `ms` | camera returns to the resting frame |
| `wait` | `ms` | nothing |
| `mark` | `target`, `phrase`, `style`, `ms`, `hold`, `color` | draws on the page: `underline`, `highlight`, `circle` or `box` |

**Marks.** `target` is the block that holds the words; `phrase` is the exact words to mark inside it
(curly quotes and case don't matter; a phrase that wraps gets one stroke per line, drawn in reading order).
Leave out `phrase` to mark the whole target. `ms` is how long the stroke takes to draw, `hold` how long it
stays (default: to the end of the shot). `zoom` and `move` also take `phrase`, to frame or point at just
those words. When a target's text appears more than once on the page, the copy nearest the middle of
the screen is used. Time a mark to the voiceover: `at` = the shot's `voAt` + the word's start time.

**Clicks go to real links only.** Take the selector from `site.json` → `links` (each has `text`, `dest`
and a ready `selector`), or write `"href": "/pricing"` instead of `target`. The recorder refuses clicks on
anything that is not a link or control, refuses boxes, and checks the click opened the page it points to
(warning if not). Elements smaller than 8 px (screen-reader-only copies) are refused as targets.

`target` is a Playwright selector (`h1`, `text=Pricing`, `a[href='/blog/'] >> nth=0`,
`summary:has-text('Which')`) or a box in page coordinates `{ "x", "y", "w", "h" }` for things with no
selector. Take boxes from `site.json` or the scout screenshots.

## Voiceover

Any shot can carry a line: `"vo": "the words"`. Put the audio at `vo/<shotId>.mp3` (or `.wav`, `.m4a`, or
name a file in `voFile`). It starts `voAt` seconds into the shot (default 0.3) at `voVolume` (default 1).
The cut after a shot never comes before its line has finished; the checker flags a line that runs past the
cut. Every claim in a line must be on the site, the same rule as captions.

Make the files with `node scripts/voice.mjs <projectDir>` (your own `ELEVENLABS_API_KEY`; `--dry` prints
the lines and the character count first), or with the ElevenLabs connector inside Claude, which also
returns word timings for marks.

## Sound

```json
"music": { "file": "track.mp3", "offset": 0, "volume": 0.6, "hit": 25.4,
           "source": "where it came from", "licence": "its licence", "redistribute": false }
```

- No `music` key: launchcut makes its own bed (`scripts/music.mjs`, MIT) in the style's mood, with the
  final chord timed to the end card. `"musicBed": false` makes the video silent.
- `hit` is where the track resolves or drops (seconds in the file). The cut into the end card goes there.
- Every other cut moves to the nearest beat (HyperFrames' beat tracker), within ±0.5 s, never past the
  end of a take and never before a click lands. `"snapToBeats": false` turns this off. The result is in
  `edit/timing.json`.
- Sound effects: a click on every click, a whoosh under every push cut, a tick when a caption appears,
  a riser into the end card and a soft hit when the logo lands. `"sfx": false` turns them off.

## Card

A full-screen text card in the brand colours and heading font; words rise in one by one.

```json
{ "id": "c01", "type": "card", "duration": 3, "kicker": "Explainer", "text": "What is X?", "align": "center", "tone": "light" }
```

`text` is the site's own words (or a question, which asserts nothing). `\n` breaks a line. `tone: "dark"`
swaps ink and background. Give it about 1.2 s plus 0.3 s per word.

## Image

A licensed still with a slow Ken Burns move (`move`: `in`, `out`, `left`) and an optional caption.

```json
{ "id": "i01", "type": "image", "duration": 3.5, "file": "images/x.jpg", "move": "in", "credit": "Photo: ESA (CC0)",
  "source": "https://commons.wikimedia.org/...", "licence": "CC0 1.0", "redistribute": true, "text": "" }
```

Find and fetch with `node scripts/images.mjs search "<query>"` then `get <projectDir> <id> --as name`: it
only accepts CC0, public domain and CC BY, refuses small, odd or company-credited files, writes
`images/credits.json` and prints a ready shot. Show `credit` on screen for CC BY. Internet Archive
licences are set by uploaders, so those come back with `check: true`: confirm them before publishing.

## End card

```json
{ "id": "s08", "type": "endcard", "duration": 4.5, "text": "Product / example.com" }
```

If the scout found the site's logo (`site.json` → `logo`), the card shows that image; otherwise the
product name in the brand font. Below it, the URL in a pill with an accent border. Behind both, the last
screen shot's final frame, blurred and faded, so the end belongs to the same video.
