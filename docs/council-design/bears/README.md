# The council's bears

While a council runs, a bear for each model sits behind the message box as if
it were their table (Mike's pick, 25 Dec 2026, over a round table in a card
and a small table seen from above). This is how they look and move, the same
on every app. What the runner sends is docs/protocol/threads.md, "A council".

## Pictures

`shared/art/council/council_<bear>_<picture>.webp`, 240 by 236, clear behind,
made by `cut.py` here from `sheet.png` (drawn by OpenAI's image model through
Codex with `prompt.txt`, the fur recoloured per lab). `cut.py` also writes the
iPhone's and Android's copies; `shared-copies.test.ts` checks they match.

- **Bear**, from the model's `name` in lower case: has `claude`; `codex` or
  `gpt` is `codex`; `grok`; `gemini`; `opencode`; anything else is `plain`,
  Threadbear's green with an empty badge.
- **Picture**, from its `pose`: `writing`, `sitting`, `holding`, `measuring`,
  `judging` and `asleep` are pictures of that name. `arguing` is `sitting`,
  with `talking` when it's its turn. No pose, or one the app doesn't know: `out` is
  `asleep`, `active` is `writing`, else `sitting`.
- The feet are on the picture's bottom edge. The badge's middle is 50% across
  and 33% down (40% asleep).

## Layout

The bears stand on the message box's top edge, their pictures' feet on it,
nothing drawn round them. The box's own top strip holds the stage line, the
minutes, Finish now and Stop, with a hairline under it.

- **Wide** (180 or more of the box for each bear): each has an equal column,
  112 wide at its left (104 with four or more), its name and up to three
  lines of status beside it, the last 8 above the box so the bubble clears
  the name.
- **Narrow**: 76 wide (96 in a box 560 or wider), in the middle of its column, name and status in small
  type over its head, up to two lines of status.
- The strip is one row in a box 560 or wider, else two: the stages, then the
  minutes and buttons.
- Where they'd leave little of the thread in sight (a small phone with its
  keyboard up, one on its side), the bears go and the strip stays.
- With action chips on the box's edge (the Mac), the bears sit behind them and
  the bubble goes, as the names are where it would be.
- The status shown is `status` without the name it starts with. A screen
  reader gets `status` whole, and none of the pictures.
- The chair (`judging`) sits between the second and third seats; the rest
  are in the order sent.

## Motion

`t` is seconds on a clock that keeps running, `i` the bear's place. In points.

- **Breathing**: down by `1.1 sin(1.9t + 1.7i)`. A writing bear instead goes
  `0.7 sin(13t + 2i)` across and `0.9 sin(9t + i)` down.
- **Judging**: a 5 point hop of 0.2 s every 1.7 s.
- **A new pose**: the picture swaps and the bear hops 9 points in 0.34 s.
- **Arguing**, in beats of 1.5 s: beat `n` is `floor(t / 1.5)`, `s` how far
  into it. The speaker is arguing bear `n mod count`, and what they throw at
  is number `n mod count` of the other bears that aren't asleep. The speaker's
  picture swaps between `talking` and `sitting` every 0.15 s for the first
  1.05 s, with a speech bubble by its ear (wide only: cream `#F6EFDC`, three
  short lines `#8D8268`). From 0.42 s to 1.04 s a paper plane goes from beside
  the speaker's head to the other's, in an arc 37 high, turning from -18 to 32
  degrees, mirrored when it flies left. Whoever it hits hops 7 points in
  0.26 s. With nobody to throw at, no plane.
- **Asleep**: no breathing; two z's drift up from its ear and fade.
- **Reduce Motion**: none of it. Pictures swap in place; no plane, bubble or z.
- Nothing moves while the thread isn't on screen.
