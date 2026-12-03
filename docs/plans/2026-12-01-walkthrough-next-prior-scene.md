# Walkthrough: Next scene / Prior scene (replaces the In-between mode)

Status: **implemented**. Tick the checklist at the bottom as each step lands, so work can resume after an interruption.

## Goal

Replace the `inbetween` scene mode with a flexible **Next scene / Prior scene** action. From any scene that has a finished frame, the user can generate the scene that comes *after* or *before* it (continue forward, zoom in, zoom out, turn left/right, or custom), with an optional prompt. The generated scene must be extremely consistent with the source, so a chain of them reads as one continuous movement through a space.

## Decisions (agreed with the user, one by one)

1. **Data model.** A new scene mode `generated` replaces `inbetween` (mode picker: White-box, Rendered, Generated). It has no drawing. It stores `side` (`next` | `prior`), `direction`, a customization prompt (reuses `imagePrompt`) and a `useNeighbour` toggle, plus its render.
2. **Always splice into the chain, never branch.**
   - *Next* on S: if S has a first child C, the new scene goes between S and C (S -> New -> C); otherwise it becomes S's child.
   - *Prior* on S: if S has a parent P, the new scene goes between P and S (P -> New -> S). If S is the root, the new scene becomes the new root.
   - Timeline: a spliced scene sits at the midpoint between its two neighbours (rounded to whole seconds when that leaves at least 1 s each side). A next scene with no child sits one default gap (4 s) after S. A new root sits 4 s before the old root; if the old root is earlier than 4 s, every scene is shifted later so the gap is 4 s and the new root is at 0:00. If there is no room (cap of 24 scenes, 5:00 end, or under 1 s between neighbours) an error is shown and nothing is created.
3. **Directions** (fixed list): Forward, Zoom in, Zoom out, Turn left, Turn right, Custom (no template, only the user's prompt). *Prior* mirrors each one: the new view is what the camera saw *before* making that move. Zoom-in targets are named in the prompt text (no region picking).
4. **UI.** Each scene card has "Prior scene" and "Next scene" buttons that open a small panel (direction, prompt, neighbour toggle) with a Create button. Create adds the node, selects it and **starts generating at once**. After that the new card shows the same fields (side, direction, prompt, neighbour toggle) and a Generate again button. Buttons are disabled until the scene has a finished frame. The new scene can be chained again. The old "In-between" mode and hint are gone.
5. **Model inputs.** Image 1 is the source frame (positional, see 7). Then the other-side neighbour as image 2 *only if the toggle is on*. Then the scene's reference images (copied from the source when the scene is created, editable on the card). Plus the design-intent text. The prompt demands identical architecture, materials, furniture, lighting and time of day; only the camera changes.
6. **Neighbour toggle.** Off by default. Shown only when the neighbour (next: first child; prior: parent) has a finished frame. When on, the prompt tells the model the new view bridges image 1 and image 2 in one continuous camera move. The frame it was made from is recorded, so a change flags the scene out of date.
7. **Source is positional.** A *next* scene uses its parent's frame; a *prior* scene uses its first child's frame. Re-linking changes the source and the scene is flagged out of date (`render.from` signature). A missing or unfinished source shows a blocker ("A next scene needs a finished scene before it").
8. **Migration.** On import, an old `inbetween` scene becomes `generated` with side `next`, direction `custom`, neighbour toggle on; its render is kept and treated as current (the signature is recorded at import time).
9. **Entry points / limits.** Buttons on the scene card (the shared canvas node has no per-node extra controls, so the canvas is unchanged). The 24-scene cap and 5:00 timeline end apply. A new generated scene starts with a blank animation prompt (each clip is its own move).

## Design (files)

| File | Change |
| --- | --- |
| `lib/walkthrough.ts` | `SceneMode` = whitebox / rendered / generated. `GeneratedSpec` (`side`, `direction`, `useNeighbour`), `SceneData.generated`, `render.from`. `DIRECTIONS`, `sourceOf`, `neighbourOf`, `generatedKey`, `generatedStale`, `sceneBlocker` for generated, `setMode`, `generatedPrompt` (replaces `inbetweenPrompt`), `addGenerated` (pure splice + scene data, returns tree, scenes, id or an error). |
| `lib/storyline.ts` | `insertOnEdge` takes an optional explicit year. |
| `lib/walkthrough-file.ts` | Accept `generated` (validated spec) and migrate `inbetween`. |
| `components/walkthrough/scene-card.tsx` | Mode list, Prior/Next buttons + create panel, generated-scene fields (side, direction, prompt, neighbour toggle, references), stale note. |
| `components/walkthrough/walkthrough-app.tsx` | `renderScene` for generated scenes (explicit tree/scenes so a fresh scene can render in the same tick), `createGenerated`, labels, spawn chain tweak, copy text. |
| `test/walkthrough.test.ts` | Replace in-between tests; cover splicing, blockers, key/stale, prompt, file migration. |
| `docs/walkthrough.md`, `README.md` | Replace the In-between wording. |

## Checklist

- [x] Spec written (this file)
- [x] `lib/storyline.ts` + `lib/walkthrough.ts` logic
- [x] `lib/walkthrough-file.ts` import/migration
- [x] Tests updated and passing (node tests; tsc after UI)
- [x] `scene-card.tsx`
- [x] `walkthrough-app.tsx`
- [x] Docs (`docs/walkthrough.md`, `README.md`)
- [x] Final `npm test` (node tests + `tsc --noEmit`)
