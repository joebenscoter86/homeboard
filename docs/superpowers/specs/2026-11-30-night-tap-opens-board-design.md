# A night tap opens the board

**Date:** 2026-11-30. **Size:** a small change. **Approved:** by the owner, in conversation.

## Why

After 22:30 a tap on the dim night clock opened Home (commit `5787a49`). Home reads as "just the
calendar": its left column shows at most 2 small notes, and only when there is one, and tomorrow is
one of three narrow columns. The owner taps the fridge at night mostly to **read notes someone texted
and check tomorrow**. The board already shows exactly that: up to 3 large notes, newest first, and a
column with the rest of today and then tomorrow.

## Goals, non-goals

- Goal: a tap on the night clock shows the notes and tomorrow, readable from across the kitchen.
- Non-goal: changing the daytime screens. A daytime touch still opens Home, and the board is still
  the idle screen after 5 min.
- Non-goal (set aside): an always-visible notes area on Home. Revisit if an empty daytime Home
  bothers anyone.
- Anti-goal: anything that keeps the panel lit longer at night, or glows at 2 a.m.

## Approaches

- **A. The night tap opens the board (chosen).** Notes and tomorrow are on screen with one tap. A
  touch on the board opens Home, as by day, so Add, Week and dismissing a note are one tap further.
  Daytime is unchanged. Trade-off: photos crossfade at the evening level in a dark kitchen, as they
  already do before 22:30.
- **B. Keep Home, give it a notes area even when empty.** Fixes the look, but changes daytime Home
  too, and tomorrow stays small.
- **C. Both.** More surface than the need calls for.

## Behaviour

1. At night, the first touch wakes the dim clock (unchanged).
2. A tap on the dim clock opens the **board**, at the evening level. The tap presses nothing.
3. A touch on the board opens **Home**, and that touch presses nothing (as by day).
4. Whichever is open goes dark `homeAfterMs` (2 min) after the last touch. Someone walking up does
   not hold it open. After that, one touch only wakes the clock again.
5. Home's Photos button shows the board again, until the same 2 min.
6. In the morning the night's board is no longer pinned: the usual day rules hold, so someone walking
   up ends it.

## How

`screenMachine.ts`: a touch while the mode is `night-wake` sets both `nightOpen` and the existing
`photosPinned` (which already shows the board over a night-opened Home). Any other touch clears the
pin, as before. When the night opening closes, for the time or the morning, the pin is cleared too.
`modes.ts` is unchanged apart from its comments. Tests in `test/web/screen-machine.test.ts`.
