/**
 * The place list (Faerûn's, data/faerun.js) on the maps. A place is "marked" when a map note stands for it: a note
 * this module made for it (flag `place`), or any note whose text (or journal entry's name) is the place's name, on any
 * scene. Marks are remembered in the world setting `placeMarks` ({ <placeId>: { sceneId, noteId } }); notes are
 * matched again whenever they change, so a map that already has the names marks itself.
 *
 * Every place joins each Bastion's settlement list (core trade settlementList, through trade.js tradeSettlements); its
 * distance is known only when it is marked on the Bastion's own map (the marker's scene). A random roll (a trade
 * request, a quest) only goes to places whose distance is known; when the GM picks a place that isn't marked there
 * (founding wizard, Add settlement, New request), ensurePlaceMarked asks the GM to mark it (apps/quest-pin.js).
 */
import { MODULE_ID, t, setting, isResponsibleGM, escapeHTML } from "./util.js";
import { FAERUN_PLACES } from "./data/faerun.js";
import { sceneDistance } from "./marker.js";
import { SETTLEMENT_SIZES } from "./data/location.js";
import { normName } from "./core/trade.js";

export { normName };

export const PLACES = new Map(FAERUN_PLACES.map(p => [p.id, p]));

const BY_NAME = new Map(FAERUN_PLACES.map(p => [normName(p.name), p]));

/** The place with this name, or null. */
export function placeByName(name) {
  return BY_NAME.get(normName(name)) ?? null;
}

/** Whether the place list is in use (setting "places": "faerun" or "off"). */
export function placesOn() {
  return setting("places") !== "off";
}

const storedMarks = () => setting("placeMarks") ?? {};

let cache = null;

/** Forget the notes found so far (a note or scene changed). */
export function invalidatePlaces() {
  cache = null;
}

/** Every note that stands for a place: Map placeId → [{ scene, note }], the remembered mark first. */
function noteIndex() {
  if (cache) return cache;
  const out = new Map();
  const add = (id, scene, note) => {
    const list = out.get(id) ?? [];
    if (!list.some(h => h.note === note)) list.push({ scene, note });
    out.set(id, list);
  };
  // A remembered mark counts only while its note still stands for that place (its flag, else its name).
  for (const [id, m] of Object.entries(storedMarks())) {
    const scene = game.scenes?.get(m?.sceneId);
    const note = scene?.notes.get(m?.noteId);
    if (note && PLACES.has(id) && placeOfNote(note)?.id === id) add(id, scene, note);
  }
  for (const scene of game.scenes ?? []) {
    for (const note of scene.notes) {
      if (note.getFlag(MODULE_ID, "bastion") || note.getFlag(MODULE_ID, "questPin")) continue;
      const p = placeOfNote(note);
      if (p) add(p.id, scene, note);
    }
  }
  cache = out;
  return out;
}

/** The place a note stands for: its `place` flag, else its text (or its journal entry's name). Null for none. */
export function placeOfNote(note) {
  if (!note || note.getFlag(MODULE_ID, "bastion") || note.getFlag(MODULE_ID, "questPin")) return null;
  const flagged = note.getFlag(MODULE_ID, "place");
  if (flagged && PLACES.has(flagged)) return PLACES.get(flagged);
  return placeByName(note.text || note.entry?.name);
}

/** Where a place is marked: [{ scene, note }] (empty when it isn't), optionally only on one scene. */
export function placeMarks(id, sceneId = null) {
  const list = noteIndex().get(id) ?? [];
  return sceneId ? list.filter(h => h.scene.id === sceneId) : list;
}

const markerScene = record => (record?.marker?.sceneUuid ? fromUuidSync(record.marker.sceneUuid) : null);

/**
 * The places for a Bastion's settlement list: each with its size and region, `marked` (on any map), and its distance
 * from the Bastion's marker when it is marked on the marker's scene (else null).
 */
export function placeSettlements(record) {
  if (!placesOn()) return [];
  const scene = markerScene(record);
  return FAERUN_PLACES.map(p => {
    const all = placeMarks(p.id);
    const here = scene && record.marker ? all.find(h => h.scene.id === scene.id) : null;
    const d = here ? sceneDistance(scene, record.marker, here.note) : null;
    return { ...p, marked: all.length > 0, distance: d === null || d === undefined ? null : Math.round(d) };
  });
}

/** The miles from a Bastion (its marker) to a place marked on the same scene, or null. */
export function placeDistance(record, id) {
  const scene = markerScene(record);
  if (!scene || !record?.marker) return null;
  const here = placeMarks(id, scene.id)[0];
  const d = here ? sceneDistance(scene, record.marker, here.note) : null;
  return d === null || d === undefined ? null : Math.round(d);
}

/** Remembers which note marks which place (responsible GM): notes found by name, and marks whose note is gone forgotten. */
export async function autoMarkPlaces() {
  if (!isResponsibleGM() || !placesOn()) return;
  invalidatePlaces();
  const stored = storedMarks();
  const next = {};
  for (const [id, list] of noteIndex()) {
    const first = list[0];
    next[id] = { sceneId: first.scene.id, noteId: first.note.id };
  }
  const same = Object.keys(next).length === Object.keys(stored).length
    && Object.entries(next).every(([id, m]) => stored[id]?.sceneId === m.sceneId && stored[id]?.noteId === m.noteId);
  if (!same) await game.settings.set(MODULE_ID, "placeMarks", next);
}

let autoTimer = null;
/** After notes change: match them again a moment later (several changes at once count once). */
export function queueAutoMark() {
  invalidatePlaces();
  clearTimeout(autoTimer);
  autoTimer = setTimeout(() => autoMarkPlaces().catch(err => console.warn(`${MODULE_ID} | place marks`, err)), 1000);
}

/** Puts a place on a scene (GM): a map note with its name and its size's icon, and remembers it. Returns the mark. */
export async function markPlace(id, { sceneUuid, x, y }) {
  const place = PLACES.get(id);
  const scene = await fromUuid(sceneUuid);
  if (!place || !scene) throw new Error("Unknown place or scene");
  const [note] = await scene.createEmbeddedDocuments("Note", [{
    x: Math.round(x), y: Math.round(y), text: place.name,
    texture: { src: `modules/${MODULE_ID}/assets/settlements/${place.size}.svg` },
    iconSize: Math.max(32, Math.round((scene.grid?.size ?? 100) * 0.8)), fontSize: 24,
    textAnchor: CONST.TEXT_ANCHOR_POINTS.BOTTOM, flags: { [MODULE_ID]: { place: id } }
  }]);
  const mark = { sceneId: scene.id, noteId: note.id };
  await game.settings.set(MODULE_ID, "placeMarks", { ...storedMarks(), [id]: mark });
  invalidatePlaces();
  Hooks.callAll(`${MODULE_ID}.placeMarked`, { placeId: id, sceneId: scene.id, noteId: note.id });
  return mark;
}

/**
 * Makes sure a place is marked (GM): on `sceneUuid` when one is given (the Bastion's map, so its distance can be
 * measured), else on any scene. When it isn't, the GM is asked to mark it by hand. Resolves to true once it is marked
 * there (with `sceneUuid`: on that scene), false otherwise: the GM closed the dialog, or marked it on another scene
 * (that mark is kept, but the distance from the Bastion still isn't known).
 */
export async function ensurePlaceMarked(id, { sceneUuid = null } = {}) {
  const place = PLACES.get(id);
  if (!place) return false;
  const scene = sceneUuid ? fromUuidSync(sceneUuid) : null;
  // The Bastion's map is gone: a mark elsewhere doesn't give its distance, and there is nowhere to ask for one.
  if (sceneUuid && !scene) return false;
  if (placeMarks(id, scene?.id ?? null).length) return true;
  if (!game.user.isGM) return false;
  const { PlacePinApp } = await import("./apps/quest-pin.js");
  const picked = await PlacePinApp.ask({
    key: `place.${id}`, title: place.name, name: place.name,
    subtitle: [SETTLEMENT_SIZES[place.size]?.label ?? place.size, place.region].filter(Boolean).join(" · "),
    hint: scene ? t("Places.MarkHintScene", { scene: scene.navName || scene.name }) : t("Places.MarkHint"),
    // On the Bastion's map only: that is where its distance is measured.
    sceneId: scene?.id ?? undefined, lockScene: !!scene,
    onPick: async point => {
      try { await markPlace(id, point); return { ok: true }; } catch (err) { return { ok: false, reason: err.message }; }
    }
  });
  if (!picked) return false;
  return scene ? placeMarks(id, scene.id).length > 0 : true;
}

/** The place list as <optgroup>s of <option>s (value "faerun:<id>"), for the GM's dialogs. `label(place)` names each. */
export function placeOptions(label = p => p.name, { selected = "" } = {}) {
  const groups = new Map();
  for (const p of FAERUN_PLACES) {
    const list = groups.get(p.region) ?? [];
    list.push(p);
    groups.set(p.region, list);
  }
  return [...groups].map(([region, list]) => `<optgroup label="${escapeHTML(region)}">${list.map(p => {
    const key = `faerun:${p.id}`;
    return `<option value="${key}" ${key === selected ? "selected" : ""}>${escapeHTML(label(p))}</option>`;
  }).join("")}</optgroup>`).join("");
}
