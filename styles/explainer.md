# Explainer mode

For "how it works" and "what is this" content: 35–60 s, slower than a launch video, built to be
understood rather than to hype. Set `"mode": "explainer"` in the shot list.

## Shape

| Part | Time | Shots |
|---|---|---|
| Question | 0–4 s | One `card`: the question the video answers ("What is X?", "How does X work?"). A question is framing, not a claim. |
| What it is | 4–15 s | 1–2 `screen` shots on the page that says it, pushing onto the line that defines it. |
| Section card | 2–3 s | A `card` that names the next part, in the site's own words ("Claude's core values"). |
| The steps / parts | 15–35 s | One `screen` shot per step or a single long shot where the cursor walks a list in order. One idea per shot. |
| Breather | 3–4 s | Optional `image`: a licensed still with a slow push and a line from the site. Only if it fits the subject. |
| Result | 5 s | The payoff, on screen: what the user gets, where to try it. |
| End card | 4–5 s | Name and where to read more. |

## Rules

- Every caption and card line is the site's own words (trimmed is fine, reworded is not). The only
  exception is the opening question, which must not assert anything.
- One idea per shot. If a caption needs two lines, the shot is doing too much: split it.
- Screen shots run 2–8 s. Give the viewer time: about 0.3 s per word of caption, plus 1.5 s.
- Push in further than in a launch video: the words on the page are the point. The checker wants zoomed
  text at 9 pt or more on a phone.
- The cursor walks things in reading order and rests on each for at least a second.
- Grade: `clean` for product UIs, `cinematic` for big-picture topics with stills.
- Images: `scripts/images.mjs search` (Openverse and the Internet Archive, CC0 / public domain / CC BY
  only). Show the credit on screen for anything that is not CC0. Pinterest and Google Images are for
  ideas only.

## Example

`examples/anthropic-explainer/shotlist.json`: "What is Claude's Constitution?" in 41 s, from
anthropic.com/constitution, with one CC0 ESA photo.
