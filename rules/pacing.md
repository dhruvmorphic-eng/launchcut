# Pacing

Starting values. Tune them after testing on more products.

## Shape of a 30-second launch video

| Part | Time | Job |
|---|---|---|
| Open | 0–4 s | The product itself, already moving. Never a logo sting or a blank page. |
| Show | 4–25 s | 4–6 screen shots, one idea each, following one path through the product. |
| End | last 4–5.5 s | Product name and one action (the URL). |

## Rules

- The first 3 seconds show the product or the problem.
- One idea per shot. If you need "and" to describe it, split it.
- Shots last about 1.8 to 4.5 seconds; longer only if the viewer must read something.
- When a click navigates to another page, **end the shot about 0.5 s after the click**. Start the next
  shot on the loaded page. Never film a page loading.
- Do not repeat the same screen twice in a row from the same framing.
- Durations add up to exactly 30.0 s.

## Checklist (look at out/sheet.png)

`scripts/check.mjs` already measures the items marked (auto) and fixes some; read `out/report.md` first,
then check the rest by eye.

- [ ] First frames show the product, not empty space (auto)
- [ ] One idea per shot
- [ ] Shots about 1.8–4.5 s
- [ ] Text in frame is big enough to read on a phone (zoom in if not) (auto)
- [ ] Clicks are zoomed in on (auto)
- [ ] Colours and font come from the product's site
- [ ] No effect without a reason
- [ ] No blank, loading or broken frames (auto)
- [ ] Ends with the product name and one clear action
