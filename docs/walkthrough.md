# Walkthrough: multi-scene interior film

The **Walkthrough** tab (`components/walkthrough/`) is the storyline idea applied to interiors. It uses the same canvas as WhatIfStreet (`components/storyline/storyline-canvas.tsx`), but each node is a **scene** with its own drawing instead of a story beat on a Street View photo.

## The canvas

- Every node is a scene. Its text is the scene's **animation prompt**: how its still image is brought to life (click to edit, same as a beat).
- **+** on a scene adds the next one. **+** on a link inserts a scene between two. Drag a scene to reorder it, drag the link handle onto a later scene to rewire, drag to a lower row and add a second child to **branch** into an alternative route.
- The horizontal axis is **time in the film, in seconds, 0:00 to 5:00**. Nodes can't be dragged or added past 5:00 (`MAX_FILM_SECONDS`, `SECONDS_AXIS` in `lib/walkthrough.ts`; the canvas takes the axis through `labels.axis`). The gap between two linked scenes is the length of the clip joining them, so spacing scenes further apart makes a longer clip.
- A readout under the canvas shows how far the timeline runs and the running time of the clips made on the selected route.
- A scene that has a frame (an uploaded rendered view, or a generated image) shows it on the node's header and in the frame strip under the canvas.
- The butterfly effect is off here (`labels.ripple = false`); the canvas takes a `labels` prop for wording and features that differ from the street storyline, so the street tab is unchanged.

## Flow

1. **Select a scene.** Its card appears under the canvas with a type:
   - **White-box view**: upload a drawing, write the **image prompt**, add up to 6 reference images, then **Generate image**.
   - **Rendered view**: the upload is the frame, no generation.
   - **Generated**: made from the scene beside it, see *Next scene / Prior scene* below.
2. **Animation prompt** (the node's text): say how the still should move. Give the camera motion, what to animate, and how ("slow dolly toward the window, the sheer curtain stirs, dust drifts through the sunbeam"). Gemini turns it into the video prompt and is told to follow it; empty means the model chooses. The image prompt (what to render) and the animation prompt (how it moves) are separate boxes on the card.
3. **Make video** on any scene that has a parent: a first-frame / last-frame clip from the parent's frame to this one's, **as long as the timeline gap** between them (kept within what the model can make: 1 to 20 s on LTX, 4 to 15 s on Seedance).
4. **Animate this frame** on any scene that has a frame: a single-frame video that starts on that frame and animates it, guided by the animation prompt. Its length is picked on the card: **3, 5 or 7 s** (default 3 s; with **Use API models** on, 3 s is unavailable and the default is 5 s). It does not follow the timeline gap. It fills the same clip slot as Make video, so the latest one made is the one the film uses.
5. **Combine all videos** joins the clips of the **route**: from the first scene down to the selected scene, then on along the first branch to the end. Select a different scene to switch routes. The route is listed under the film.

A clip is flagged *out of date* when either of its frames is regenerated or replaced, the scene is re-linked under a different parent, or the timeline gap a two-frame clip was sized to changes (`videoStale`, from `transitionKey`, `singleKey` and the stored `gap`). A single-frame clip only depends on its own frame. The optional **Design intent** text at the top is added to every image and video prompt.

## Next scene / Prior scene

Replaces the old In-between mode (spec and decisions: `docs/plans/2026-12-01-walkthrough-next-prior-scene.md`).

- **Prior scene** and **Next scene** buttons sit on every scene card that has a finished frame. They open a small form: the camera move (**Forward, Zoom in, Zoom out, Turn left, Turn right, Custom**), an optional prompt (say *what* to zoom in on), and an optional **use the scene after / before it** checkbox. **Create** adds the scene to the canvas, selects it and starts generating it.
- The new scene is always spliced into the chain, never branched. Next: between the scene and its first child, or after it at the end of the route. Prior: between the scene and its parent, or above the first scene (it becomes the new first scene; if the old first scene is closer than 4 s to 0:00 everything moves later to make room). A spliced scene sits halfway between its neighbours on the timeline (at least 1 s from each); with no room, the 24-scene cap or the 5:00 end, nothing is created and a message says why.
- The new scene has mode **Generated**. It keeps `side` (next / prior), `direction`, the prompt (`imagePrompt`) and `useNeighbour`, and all of them stay editable on its card, with **Generate again**. It copies the source's reference images.
- **Source is positional**: a next scene is made from its parent's frame, a prior scene from its first child's frame. Image 1 is that frame; image 2 is the scene on the other side only when **use the scene after / before it** is on and that scene has a frame (the checkbox is hidden otherwise); then the references. The prompt (`generatedPrompt`) says the space must stay identical (architecture, materials, furniture, lighting, time of day, lens) and only the camera changes. A prior scene is worded as what the camera saw *before* the move.
- A generated frame records the frames it was made from (`render.from`, from `generatedKey`). If the source or neighbour is replaced, re-linked or the checkbox changes, the card says **Out of date** (`generatedStale`). A missing source gives a blocker message.
- Files saved with the old `inbetween` mode load as Generated, next, Custom, neighbour on, with the existing frame treated as current.

## Data model

`lib/walkthrough.ts` keeps a `StoryTree` (structure, order, text, canvas position, handled entirely by the canvas and `lib/storyline.ts`) and a separate `SceneMap` keyed by node id for everything the canvas doesn't know about: mode, name, image prompt, drawing, references, render, clip. The node's own text is the animation prompt, and `year` on a node is its position on the timeline in seconds. A node with no entry is a blank white-box scene. `displayTree` overlays each scene's frame as the node's `keyframe` for drawing, and `pruneScenes` drops data for deleted nodes. Canvas placeholder text ("New story beat…", "Untitled scene…") is not treated as a prompt (`promptOf`).

## Export and import

**Export JSON** in the bar under the canvas saves the whole walkthrough (design intent, every scene's structure, timeline position and prompts, and references to the drawing, render, clip and film files on the ComfyUI server) as `walkthrough-<date>.json`. **Import JSON** loads one back, asking first if there is work on screen. Pictures and clips are *referenced*, not embedded, so the file is small but only shows its media while those files are still on the same ComfyUI server. The format is `lib/walkthrough-file.ts` (`app: "whatifstreet-walkthrough"`, version 1); a file with more than 24 scenes, a scene past 5:00, a loop or a missing parent is rejected with a message.

## How the models are used

| Step | Workflow | Notes |
| --- | --- | --- |
| White-box render, next / prior frame | `workflows/api_nano_banana_pro.json` through `buildWalkthroughImageWorkflow` | Always Nano Banana Pro (an API node), because it takes several input images. Image 1 is the one being edited, the rest are references. At most 14 images. Needs the API key set in Settings. |
| Video prompt | `workflows/walkthrough.videoprompt.text.api.json` | Same graph and node ids as the street video-prompt writer, with an interior-film system prompt. If it fails, the clip still runs with `fallbackWalkthroughPrompt`. |
| Video | `ltx-2-5-flf2v.json` (two frames) or `whatifstreet.video.api.json`'s LTX image-to-video (one frame); `api_seedance2_5_flf2v.json` for either when **Use API models** is on | Same as WhatIfStreet. The clip length is passed in as the duration. |
| Final film | `lib/merge-video.ts`, prefix `walkthrough/film` | Clips must share a resolution. |

Uploaded images go to ComfyUI as soon as they are picked, and every later stage loads them by name.

## Files

| File | Role |
| --- | --- |
| `lib/walkthrough.ts` | Scene data, routes, readiness and staleness, prompt text (pure, tested) |
| `lib/walkthrough-file.ts` | Export / import of a walkthrough as JSON (pure, tested) |
| `lib/walkthrough-workflow.ts` | Multi-image Nano Banana Pro injector |
| `components/walkthrough/walkthrough-app.tsx` | State, one-job-at-a-time runner, generation calls, canvas wiring |
| `components/walkthrough/scene-card.tsx` | The selected scene's inputs, frame and clip |
| `components/storyline/storyline-canvas.tsx` | Shared canvas (`labels` prop) |
| `test/walkthrough.test.ts` | Unit tests |

## Known limitations

- Not click-tested in a browser yet; the logic and workflow builders are unit-tested, the components are only type-checked.
- Nothing is saved automatically: reloading loses the scenes (the files stay on the ComfyUI server). Use Export JSON to keep one.
- Making a clip from a lone scene needs **Animate this frame**; Make video always joins two frames.
- Single-frame clips have their own picked length rather than the timeline gap, so the film can run longer or shorter than the timeline, including slightly past 5:00.
- A prior scene (and the "use the scene after it" option of a next scene) uses the *first* child; with branches, that is the upper branch.
- One ComfyUI job at a time.
- The Nano Banana Pro render path has not been run against a live server; the reference-image batch follows the `images.imageN` pattern already in `workflows/api_nano_banana_pro.json`.
