// Walkthrough: a multi-scene interior film laid out on the same canvas as the WhatIfStreet storyline.
// Each scene is a node of a StoryTree (lib/storyline.ts): its text is the scene's prompt, its position on
// the canvas orders it, and links say which scene leads into which, so a walkthrough can branch into
// alternative routes. Everything the canvas doesn't know about (drawing, references, render, clip) lives in
// a separate map keyed by node id. Consecutive scenes on a route are joined by a first-frame / last-frame
// video, and a "generated" scene (a next or prior scene) is made from the scene beside it. Pure logic only, so it runs under node --test.

import { addChild, childrenOf, insertOnEdge, newId, pathToRoot, type StoryNode, type StoryTree, type TimeAxis, NEW_BEAT_TEXT } from "./storyline.ts";

export type ComfyFile = { filename: string; subfolder: string; type: string };

/** An image the user uploaded to ComfyUI; `file` is the input-folder reference. */
export type Upload = { file: ComfyFile; label: string };

/** whitebox: render from a drawing. rendered: use the drawing as the frame. generated: made from the scene before or after it. */
export type SceneMode = "whitebox" | "rendered" | "generated";

/** Which side of its source a generated scene sits on: "next" comes after the source (its parent), "prior" before it (its first child). */
export type Side = "next" | "prior";

export type Direction = "forward" | "zoom-in" | "zoom-out" | "turn-left" | "turn-right" | "custom";

/** How a generated scene is made: where it sits, how the camera moves from the source, and whether the scene on its other side is also shown to the model. */
export type GeneratedSpec = { side: Side; direction: Direction; useNeighbour: boolean };

export const DIRECTIONS: { id: Direction; label: string }[] = [
  { id: "forward", label: "Forward" },
  { id: "zoom-in", label: "Zoom in" },
  { id: "zoom-out", label: "Zoom out" },
  { id: "turn-left", label: "Turn left" },
  { id: "turn-right", label: "Turn right" },
  { id: "custom", label: "Custom" },
];

export const defaultGenerated = (): GeneratedSpec => ({ side: "next", direction: "forward", useNeighbour: false });

export type SceneData = {
  mode: SceneMode;
  name: string;
  /** What the still image shows: the white-box render prompt, or the customization prompt of a generated scene. Not used by rendered scenes. */
  imagePrompt: string;
  /** The uploaded drawing. Not used by generated scenes. */
  drawing?: Upload;
  /** Extra images for a white-box or generated render: materials, mood, furniture. */
  references: Upload[];
  /** How a generated scene is made. Only set when `mode` is "generated". */
  generated?: GeneratedSpec;
  /** The generated frame (white-box and generated scenes). `from` is the signature of the source frames a generated scene was made from. */
  render?: { file: ComfyFile; prompt: string; generatedAt: number; from?: string };
  /** The clip that arrives at this scene from its parent. */
  video?: ComfyFile;
  /** The length picked for this scene's single-frame clip; unset means the model's standard length. */
  singleSeconds?: SingleSeconds;
  /**
   * What the clip was made from, so it can be flagged out of date. `mode` is "flf2v" (from the parent's frame to
   * this one's, the default) or "single" (this scene's frame alone, animated); `gap` is the timeline gap in
   * seconds between the two scenes when it was made; `seconds` is the length asked for (single-frame clips).
   */
  videoMeta?: { prompt: string; from: string; mode?: ClipMode; gap?: number; seconds?: number };
};

export type ClipMode = "flf2v" | "single";

/** The lengths offered for a single-frame clip, in seconds. */
export const SINGLE_CLIP_OPTIONS = [3, 5, 7] as const;
export type SingleSeconds = (typeof SINGLE_CLIP_OPTIONS)[number];

/** Scene data by node id. A node with no entry is a blank white-box scene. */
export type SceneMap = Record<string, SceneData>;

export const MAX_REFERENCES = 6;
export const MAX_SCENES = 24;
export const EMPTY_SCENE_TEXT = "Untitled scene — click to say how it animates.";

/** The longest a walkthrough can run: the timeline's end, in seconds. */
export const MAX_FILM_SECONDS = 300;

/**
 * The canvas axis for a walkthrough: seconds into the film, 0:00 to 5:00. A scene's position is when its
 * frame is on screen, so the gap between two linked scenes is the length of the clip joining them.
 */
export const SECONDS_AXIS: TimeAxis = {
  max: MAX_FILM_SECONDS,
  steps: [
    [1, null],
    [2, 1],
    [5, 1],
    [10, 1],
    [15, 5],
    [30, 5],
    [60, 10],
    [120, 30],
    [300, 60],
  ],
  gap: 4,
};

/** "0:00" to "5:00". */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** What each video model can make. Longer clips grow very slowly to generate, so the ceiling is modest. */
export const CLIP_LIMITS = { local: { min: 1, max: 20, standard: 3 }, api: { min: 4, max: 15, standard: 5 } } as const;
const limitsFor = (apiModels: boolean) => (apiModels ? CLIP_LIMITS.api : CLIP_LIMITS.local);

/** Seconds a scene sits after its parent on the timeline; 0 for the first scene. */
export const gapSeconds = (tree: StoryTree, id: string): number => {
  const node = tree[id];
  const parent = node?.parentId ? tree[node.parentId] : undefined;
  return parent ? Math.max(0, node.year - parent.year) : 0;
};

/** The clip length to ask the video model for: the timeline gap, kept inside what the model can do. */
export const clipSeconds = (gap: number, apiModels: boolean): number => {
  const l = limitsFor(apiModels);
  return Math.min(l.max, Math.max(l.min, Math.round(gap)));
};

/** The single-frame lengths the video model can make (the API model has no 3 s clip). */
export const singleOptions = (apiModels: boolean): SingleSeconds[] =>
  SINGLE_CLIP_OPTIONS.filter((n) => n >= limitsFor(apiModels).min && n <= limitsFor(apiModels).max);

/** Length of a single-frame clip: the one picked for the scene, or the model's standard length when none (or one it can't make) is picked. */
export const singleClipSeconds = (s: SceneData, apiModels: boolean): number =>
  s.singleSeconds && singleOptions(apiModels).includes(s.singleSeconds) ? s.singleSeconds : limitsFor(apiModels).standard;

/** Length of the clip a scene holds, as it was made. Single-frame clips from before lengths could be picked followed the timeline gap. */
function madeSeconds(tree: StoryTree, s: SceneData, id: string, apiModels: boolean): number {
  const fromGap = clipSeconds(gapSeconds(tree, id), apiModels);
  if (s.videoMeta?.mode !== "single") return fromGap;
  return s.videoMeta.seconds ?? (tree[id]?.parentId ? fromGap : limitsFor(apiModels).standard);
}

/** Total running time of the clips along a route, in seconds, as they will be made. */
export const routeSeconds = (tree: StoryTree, map: SceneMap, nodes: StoryNode[], apiModels: boolean): number =>
  nodes.reduce((sum, n) => {
    const s = map[n.id];
    if (!s?.video) return sum;
    return sum + madeSeconds(tree, s, n.id, apiModels);
  }, 0);

export const blankScene = (mode: SceneMode = "whitebox"): SceneData => ({ mode, name: "", imagePrompt: "", references: [] });
export const sceneOf = (map: SceneMap, id: string): SceneData => map[id] ?? blankScene();

/** A fresh walkthrough: one empty scene. */
export function newWalkthrough(): StoryTree {
  return { start: { id: "start", parentId: null, text: "", year: 0, y: 0 } };
}

/** The scene's animation prompt: how its still image moves (camera motion, what to animate, and how). It is the node text, minus the placeholders the canvas puts in new or emptied nodes. */
export function promptOf(node: StoryNode | undefined): string {
  return promptDraft(node).trim();
}

/** Same as promptOf but untrimmed, for the text box: trimming while typing would swallow every space the user types. */
export function promptDraft(node: StoryNode | undefined): string {
  const text = node?.text ?? "";
  const t = text.trim();
  return t === NEW_BEAT_TEXT || t === EMPTY_SCENE_TEXT || t.startsWith("Untitled beat") ? "" : text;
}

/** Name shown for a scene: its own, or "Scene 3" by depth along its route. */
export function sceneLabel(tree: StoryTree, map: SceneMap, id: string): string {
  if (!tree[id]) return "";
  return sceneOf(map, id).name.trim() || `Scene ${pathToRoot(tree, id).length}`;
}

/** The frame a scene contributes to the film, or null while it is not ready. */
export function finalFrame(s: SceneData): ComfyFile | null {
  return s.mode === "rendered" ? (s.drawing?.file ?? null) : (s.render?.file ?? null);
}

const frameOf = (map: SceneMap, id: string | null | undefined) => (id ? finalFrame(sceneOf(map, id)) : null);

export const fileKey = (f: ComfyFile) => `${f.type}/${f.subfolder}/${f.filename}`;

/** The scene after this one on its route: its first child on the canvas. */
export const nextScene = (tree: StoryTree, id: string): StoryNode | undefined => childrenOf(tree, id)[0];

export const specOf = (s: SceneData): GeneratedSpec => s.generated ?? defaultGenerated();

/** The scene a generated scene is made from: its parent for a next scene, its first child for a prior one. */
export function sourceOf(tree: StoryTree, id: string, side: Side): StoryNode | undefined {
  const node = tree[id];
  return side === "next" ? (node?.parentId ? tree[node.parentId] : undefined) : nextScene(tree, id);
}

/** The scene on the generated scene's other side: the one it can optionally be steered towards. */
export const neighbourOf = (tree: StoryTree, id: string, side: Side): StoryNode | undefined => sourceOf(tree, id, side === "next" ? "prior" : "next");

/** The frames a generated scene is made from: the source, and the neighbour when the toggle is on and the neighbour has one. Null when the source has none. */
export function generatedInputs(tree: StoryTree, map: SceneMap, id: string): { source: ComfyFile; neighbour: ComfyFile | null } | null {
  const spec = specOf(sceneOf(map, id));
  const source = frameOf(map, sourceOf(tree, id, spec.side)?.id);
  if (!source) return null;
  return { source, neighbour: spec.useNeighbour ? frameOf(map, neighbourOf(tree, id, spec.side)?.id) : null };
}

/** Signature of what a generated frame is made from; changes when the source, the neighbour or the toggle does. Null when the source is not ready. */
export function generatedKey(tree: StoryTree, map: SceneMap, id: string): string | null {
  const g = generatedInputs(tree, map, id);
  return g ? `${fileKey(g.source)}${g.neighbour ? `+${fileKey(g.neighbour)}` : ""}` : null;
}

/** A generated frame exists but the scenes it was made from have since changed (or been re-linked). */
export function generatedStale(tree: StoryTree, map: SceneMap, id: string): boolean {
  const s = map[id];
  if (!s || s.mode !== "generated" || !s.render?.from) return false;
  return s.render.from !== generatedKey(tree, map, id);
}

/** Why a scene's image can't be generated yet (or its drawing is missing); null when it is ready. */
export function sceneBlocker(tree: StoryTree, map: SceneMap, id: string): string | null {
  const node = tree[id];
  if (!node) return "Scene not found.";
  const s = sceneOf(map, id);
  if (s.mode === "generated") {
    if (generatedInputs(tree, map, id)) return null;
    return specOf(s).side === "next"
      ? "A next scene needs a finished scene before it (link one in, or finish its image)."
      : "A prior scene needs a finished scene after it (link one in, or finish its image).";
  }
  if (!s.drawing) return s.mode === "whitebox" ? "Upload a white-box view first." : "Upload the rendered view first.";
  if (s.mode === "whitebox" && !s.imagePrompt.trim()) return "Describe what to render first.";
  return null;
}

/** Can the image be generated for this scene? Rendered scenes never need generating. */
export const canGenerate = (tree: StoryTree, map: SceneMap, id: string) =>
  sceneOf(map, id).mode !== "rendered" && sceneBlocker(tree, map, id) === null;

/** Signature of the two frames a clip joins; changes whenever either frame or the link does. Null when not both ready. */
export function transitionKey(tree: StoryTree, map: SceneMap, id: string): string | null {
  const a = frameOf(map, tree[id]?.parentId);
  const b = frameOf(map, id);
  return a && b ? `${fileKey(a)}>${fileKey(b)}` : null;
}

/** Why the clip into this scene can't be made yet; null when it can. */
export function videoBlocker(tree: StoryTree, map: SceneMap, id: string): string | null {
  const parent = tree[id]?.parentId;
  if (!parent) return "The first scene has no clip: it is where the walk starts.";
  return transitionKey(tree, map, id) ? null : `${sceneLabel(tree, map, parent)} and this scene both need a finished frame first.`;
}

/** Why a single-frame clip of this scene can't be made yet; null when it can. */
export function singleBlocker(map: SceneMap, id: string): string | null {
  return frameOf(map, id) ? null : "This scene needs a finished frame first.";
}

/** Signature of what a single-frame clip is made from: the scene's own frame. */
export function singleKey(map: SceneMap, id: string): string | null {
  const f = frameOf(map, id);
  return f ? `single:${fileKey(f)}` : null;
}

/** A clip exists but what it was made from has since changed (frames regenerated or replaced, a scene re-linked, or the timeline gap moved). */
export function videoStale(tree: StoryTree, map: SceneMap, id: string): boolean {
  const s = map[id];
  if (!s?.video || !s.videoMeta) return false;
  const m = s.videoMeta;
  // Only a two-frame clip is sized to the timeline gap; a single-frame clip has the length that was picked.
  const gapMoved = m.mode !== "single" && m.gap !== undefined && !!tree[id]?.parentId && m.gap !== Math.round(gapSeconds(tree, id));
  return gapMoved || m.from !== (m.mode === "single" ? singleKey(map, id) : transitionKey(tree, map, id));
}

/**
 * The route the film follows: from the first scene down to `selectedId`, then on along the first branch to
 * the end. With nothing selected it is the first branch all the way.
 */
export function route(tree: StoryTree, selectedId: string | null): StoryNode[] {
  const root = Object.values(tree).find((n) => n.parentId === null);
  if (!root) return [];
  const head = selectedId && tree[selectedId] ? pathToRoot(tree, selectedId) : [root];
  const out = [...head];
  for (let next = nextScene(tree, out[out.length - 1].id); next; next = nextScene(tree, next.id)) out.push(next);
  return out;
}

/** Clips along a route, in order. Stale clips are included: the film flags them rather than dropping them. */
export function routeClips(map: SceneMap, nodes: StoryNode[]): { id: string; file: ComfyFile }[] {
  return nodes.flatMap((n) => (map[n.id]?.video ? [{ id: n.id, file: map[n.id].video! }] : []));
}

/** Drops scene data for nodes that no longer exist (after a delete). Returns the same map when nothing is dropped. */
export function pruneScenes(tree: StoryTree, map: SceneMap): SceneMap {
  const keep = Object.entries(map).filter(([id]) => tree[id]);
  return keep.length === Object.keys(map).length ? map : Object.fromEntries(keep);
}

/** Switching mode keeps the drawing but drops what only made sense for the old mode. */
export function setMode(s: SceneData, mode: SceneMode): SceneData {
  if (mode === s.mode) return s;
  const { generated: _dropped, ...rest } = s;
  return { ...rest, mode, render: undefined, references: mode === "rendered" ? [] : s.references, ...(mode === "generated" ? { generated: defaultGenerated() } : {}) };
}

/** Seconds between a new first scene and the old one. */
const NEW_ROOT_GAP = SECONDS_AXIS.gap;

export type AddGenerated = { ok: true; tree: StoryTree; scenes: SceneMap; id: string } | { ok: false; error: string };

/**
 * Adds a next or prior scene beside `id`, spliced into the chain (never as a branch): a next scene goes
 * between `id` and its first child, a prior scene between `id` and its parent, or above the first scene.
 * The new scene starts from `id`'s references and holds the direction and prompt it will be generated with.
 */
export function addGenerated(
  tree: StoryTree,
  map: SceneMap,
  id: string,
  side: Side,
  opts: { direction: Direction; prompt: string; useNeighbour: boolean },
): AddGenerated {
  const at = tree[id];
  if (!at) return { ok: false, error: "Scene not found." };
  if (Object.keys(tree).length >= MAX_SCENES) return { ok: false, error: `A walkthrough can have at most ${MAX_SCENES} scenes.` };
  if (!frameOf(map, id)) return { ok: false, error: "Finish this scene's image first: the new scene is made from it." };

  const before = side === "prior" ? (at.parentId ? tree[at.parentId] : undefined) : at; // the scene the new one comes after
  const after = side === "prior" ? at : nextScene(tree, id); // the scene it leads into
  let nextTree: StoryTree;
  let created: string;

  if (before && after) {
    // Splice between two linked scenes: halfway, at least one second from each.
    const lo = before.year;
    const hi = after.year;
    const mid = (lo + hi) / 2;
    const year = [Math.round(mid), mid].find((y) => y - lo >= 1 && hi - y >= 1);
    if (year === undefined) return { ok: false, error: "There is no room on the timeline between those two scenes: move one of them to leave a gap of at least 2 seconds." };
    const made = insertOnEdge(tree, after.id, undefined, SECONDS_AXIS, year);
    if (!made) return { ok: false, error: "Could not place the new scene." };
    nextTree = { ...made.tree, [made.id]: { ...made.tree[made.id], text: "" } };
    created = made.id;
  } else if (before) {
    // A next scene at the end of the route.
    const made = addChild(tree, before.id, undefined, SECONDS_AXIS);
    if (made.tree[made.id].year <= before.year) return { ok: false, error: `The timeline ends at ${formatClock(MAX_FILM_SECONDS)}: move this scene earlier to add another after it.` };
    nextTree = { ...made.tree, [made.id]: { ...made.tree[made.id], text: "" } };
    created = made.id;
  } else {
    // A prior scene above the first scene: it becomes the new root, a gap before the old one.
    const lead = Math.max(0, at.year - NEW_ROOT_GAP);
    const shift = NEW_ROOT_GAP - (at.year - lead); // 0 unless the first scene is closer than a gap to 0:00
    const last = Math.max(...Object.values(tree).map((n) => n.year));
    if (last + shift > MAX_FILM_SECONDS) return { ok: false, error: `Adding a scene before this one would push the film past ${formatClock(MAX_FILM_SECONDS)}: move the last scenes earlier first.` };
    const moved: StoryTree = Object.fromEntries(Object.entries(tree).map(([k, n]) => [k, shift ? { ...n, year: n.year + shift } : n]));
    created = newId();
    moved[at.id] = { ...moved[at.id], parentId: created };
    moved[created] = { id: created, parentId: null, text: "", year: lead, y: at.y };
    nextTree = moved;
  }

  const useNeighbour = opts.useNeighbour && !!frameOf(map, neighbourOf(nextTree, created, side)?.id);
  const fresh: SceneData = {
    ...blankScene("generated"),
    imagePrompt: opts.prompt.trim(),
    references: [...sceneOf(map, id).references],
    generated: { side, direction: opts.direction, useNeighbour },
  };
  return { ok: true, tree: nextTree, scenes: { ...map, [created]: fresh }, id: created };
}

/**
 * The tree as the canvas draws it: each scene with a frame shows it as its keyframe thumbnail, and scenes
 * without one show none. `imageUrl` turns a ComfyUI file into something an <img> can load.
 */
export function displayTree(tree: StoryTree, map: SceneMap, imageUrl: (f: ComfyFile) => string): StoryTree {
  return Object.fromEntries(
    Object.entries(tree).map(([id, n]) => {
      const f = frameOf(map, id);
      const keyframe = f ? { prompt: promptOf(n), image: imageUrl(f), file: f, generatedAt: map[id]?.render?.generatedAt ?? 0 } : undefined;
      return [id, { ...n, keyframe }];
    }),
  );
}

/** "/upload/image" result name ("sub/name.png" or "name.png") -> the input-folder file reference. */
export function uploadedFile(name: string): ComfyFile {
  const slash = name.lastIndexOf("/");
  return { filename: name.slice(slash + 1), subfolder: slash < 0 ? "" : name.slice(0, slash), type: "input" };
}

// --- prompts ---

/** The instruction handed to the image model. Image 1 is always the one being edited. */
export function renderPrompt(p: { style: string; prompt: string; referenceCount: number }): string {
  return [
    "Image 1 is a white-box (massing / clay) view of an interior. Render it as a photorealistic interior photograph.",
    "Keep the room's geometry exactly as drawn: the walls, openings, ceiling, furniture placement, camera position, lens and framing do not change. Only materials, finishes, furniture detail, lighting and atmosphere are added.",
    p.referenceCount > 0
      ? `Images 2 to ${p.referenceCount + 1} are references for materials, colour, mood and furnishing. Borrow their look, not their layout.`
      : null,
    p.style.trim() ? `Overall design intent for the whole walkthrough: ${p.style.trim()}` : null,
    `This scene: ${p.prompt.trim()}`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The camera move from the source view to the new one for a next scene; from the new view to the source for a prior scene. */
const MOVES: Record<Direction, string> = {
  forward: "moves forward through the space, further along the same path",
  "zoom-in": "zooms in, moving closer to a part of the view",
  "zoom-out": "zooms out, pulling back to show more of the space",
  "turn-left": "turns to the left",
  "turn-right": "turns to the right",
  custom: "",
};

/**
 * The instruction for a next or prior frame. Image 1 is the source view, image 2 (when `useNeighbour`) the scene
 * on the other side, and any references follow. The space must stay identical: only the camera moves.
 */
export function generatedPrompt(p: { style: string; prompt: string; spec: GeneratedSpec; referenceCount: number }): string {
  const { side, direction, useNeighbour } = p.spec;
  const move = MOVES[direction];
  const firstRef = useNeighbour ? 3 : 2;
  const user = p.prompt.trim();
  return [
    "Image 1 is a frame of a continuous interior walkthrough, taken from one camera position in the building.",
    side === "next"
      ? `Create the very next frame of the same continuous shot${move ? `: the camera ${move}` : ""}.`
      : `Create the frame that came immediately before image 1 in the same continuous shot${move ? `: from this earlier view the camera then ${move} to arrive at image 1` : ""}.`,
    useNeighbour
      ? side === "next"
        ? "Image 2 is the frame that comes after the new one: the new view sits between image 1 and image 2, as one continuous camera move."
        : "Image 2 is the frame that comes before the new one: the new view sits between image 2 and image 1, as one continuous camera move."
      : null,
    "It must look like the same moment in the same place: keep the architecture, materials, finishes, furniture, objects, colours, lighting, time of day and lens identical. Only the camera position and framing change, and anything newly revealed must follow the same design. Output one photorealistic interior photograph.",
    p.referenceCount > 0 ? `Images ${firstRef} to ${firstRef + p.referenceCount - 1} are references for materials, colour and furnishing. Borrow their look, not their layout.` : null,
    p.style.trim() ? `Overall design intent: ${p.style.trim()}` : null,
    user ? `What this view shows, or how the camera moves: ${user}` : move ? null : "Pick a natural camera position.",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The per-run message for the video-prompt Gemini node (interior flavour). `motion` is the user's animation
 * prompt for the scene: camera motion, what to animate, and how. It leads, and the model is told to follow it.
 */
export function walkthroughVideoRequest(p: { motion: string; style: string; mode: ClipMode; seconds?: number }): string {
  return [
    p.mode === "single"
      ? "One frame of an interior is attached. The clip starts on this frame and animates it."
      : "Two frames of the same interior are attached, first then last. The clip is a continuous camera move through the space from the first frame to the last.",
    p.seconds ? `The clip is about ${p.seconds} seconds long.` : null,
    p.motion.trim()
      ? `The director's direction for this clip (camera motion, what moves, and how): ${p.motion.trim()} Follow it closely; add only what it leaves open.`
      : "No direction was given: choose a graceful camera move and subtle ambient motion that suit the space.",
    p.style.trim() ? `Overall design intent: ${p.style.trim()}` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/** What to animate with when the prompt-writing step is unavailable: the user's own direction, plus gentle defaults. */
export function fallbackWalkthroughPrompt(p: { motion: string; mode: ClipMode }): string {
  return [
    p.motion.trim(),
    p.mode === "single"
      ? "A slow, steady camera move through the interior, starting on the given view, no scene cuts."
      : "A smooth continuous camera move through the interior, travelling from the first view to the second, no scene cuts.",
    "Soft natural light and gentle ambient motion, quiet room tone.",
  ]
    .filter(Boolean)
    .join(" ");
}
