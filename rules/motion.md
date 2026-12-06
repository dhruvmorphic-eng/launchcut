# Motion

The camera does the editing. Every move should point at something.

## Camera

- Resting frame crops the empty margins: the content column fills the width (scale up to 2.0x).
  Wide sites rest near 1.0x; narrow blogs rest around 1.6x.
- **Push** (slow zoom, 2.5–3 s, `sine.inOut`) to open a shot or to let text land.
- **Punch** (fast zoom, 0.5–0.9 s, `power3.inOut`) to point at one line, number or button.
  1.6–2.1x for a line of text, 1.4–1.8x for a button.
- Clicks punch in automatically 0.5 s before the press. Set `"zoom": 1` on a click to skip it.
- `unzoom` back to the resting frame before a scroll of more than half a screen, or the viewer gets lost.
- A shot with no move gets a 5% push so nothing sits dead still, and a camera with nothing left to do
  for the last second or more keeps drifting in 3.5% (`"drift": false` to stop it).
- **Follow**: when the camera is still and a moving cursor leaves the middle 76% of the frame, the camera
  pans (0.7 s) just far enough to keep it in. A parked cursor is never followed, and a pan that another
  move would cut short is skipped.
- No deliberate blur anywhere: clarity first. (`"zoomBlur": true` brings back a 2.2 px blur on fast zooms.)
- A zoom never crops its own target: the scale is capped so the target fits with a margin.
- Keep zooms at 2x or below where you can: the recording is 2x, so deeper zooms start to upscale.
- The camera never shows past the edge of the recording.

## Cursor

- The cursor is drawn after recording from the logged path, so it is always sharp and never jumps.
- It moves in a slight arc with ease-in-out, 0.8–1.5 s per move. Faster looks robotic, slower looks lost.
- Park it where it is going next, not in the middle of the text you want read.
- Clicks: cursor dips to 82% and springs back; a ring in the accent colour expands from the point.
- Arrow or hand: the drawn cursor turns into a hand over links and buttons, exactly when the real
  browser's cursor did.

## Cuts

- **Push cuts** (default): the outgoing shot pushes to 1.03x over its last 0.24 s; the incoming one
  settles from 1.045x over 0.32 s, with a soft whoosh. It reads as one camera, not a slideshow.
  Set `"cut": "hard"` on a shot (or the whole list) for plain cuts.
- Cut on the end of a movement, not in the middle of one.
- No spins, glitches, light leaks or 3D flips. If an effect has no reason, leave it out.
