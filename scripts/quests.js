/**
 * Quests, Foundry side: rolling the Adventurers' Guild's board, the GM-only map pins, the quest in Dxcufgb's Quest Log
 * (optional) and the chat cards. The rules are in core/quests.js.
 *
 * A pin is a Note on a scene linked to a journal entry only the GM can see (folder "Bastion Quests"), so players never
 * see it on the map. findQuestPoint looks for the place on the Bastion's map: a wild place lies its miles and direction
 * from the Bastion's marker; a settlement is its map note (or a note of the same name on any scene). When the place
 * can't be found the GM places the pin by hand (apps/quest-pin.js).
 */
import { MODULE_ID, t, gp, escapeHTML, rules, catalog, randomId } from "./util.js";
import { getRecord, patchRecord, ownerActors } from "./store.js";
import { statsFor } from "./context.js";
import { tradeSettlements, questLog } from "./trade.js";
import { rollBoard, wildPoint, countOdds } from "./core/quests.js";
import { QUEST_TYPES } from "./data/tables.js";
import { placeMarks, normName } from "./gazetteer.js";

export const QUEST_PIN_ICON = `modules/${MODULE_ID}/assets/icons/quest-pin.svg`;

export const difficultyLabel = d => t(`Quests.Difficulty.${d}`);
export const typeLabel = type => t(`Quests.Type.${type}`);
export const typeIcon = type => QUEST_TYPES[type]?.icon ?? "fa-scroll";

/** "Daggerford, 12 miles" / "a ruined shrine, 14 miles NE". */
export function placeText(quest) {
  const p = quest?.place ?? {};
  return p.kind === "wild" ? t("Quests.PlaceWild", { name: p.name, n: p.distance, dir: t(`Quests.Dir.${p.direction}`) })
    : t("Quests.PlaceTown", { name: p.name, n: p.distance });
}

/** "120 GP" or "120 GP · 35% chance of an item". */
export function rewardText(quest) {
  const r = quest?.reward ?? {};
  return [gp(r.gold ?? 0), r.itemChance ? t("Quests.ItemChance", { pct: r.itemChance }) : ""].filter(Boolean).join(" · ");
}

/** The users who own the Bastion's characters, and the GMs: the board is their business. */
function recipients(record) {
  const users = ownerActors(record, { includeGroup: true })
    .flatMap(a => game.users.filter(u => !u.isGM && a.testUserPermission(u, "OWNER")).map(u => u.id));
  return [...new Set([...users, ...ChatMessage.getWhisperRecipients("GM").map(u => u.id)])];
}

/* ---------------- Map pins ---------------- */

/**
 * Where a quest's place is on a map: { sceneUuid, x, y } or null. A wild place: from the Bastion's marker, its miles
 * toward its direction on the marker's scene, in that scene's units (null when that falls off the scene or the units
 * aren't known). A settlement: its map note; a place of the place list: the note that marks it (the Bastion's scene
 * first); else a note of the same name on the marker's scene, then on any scene. The pin goes just beside that note.
 */
export function findQuestPoint(record, quest) {
  const scene = record?.marker?.sceneUuid ? fromUuidSync(record.marker.sceneUuid) : null;
  const p = quest?.place ?? {};
  if (p.kind === "wild") {
    if (!scene || !record.marker) return null;
    const d = scene.dimensions ?? {};
    const pt = wildPoint(record.marker, p, { gridSize: scene.grid?.size, gridDistance: scene.grid?.distance, units: scene.grid?.units ?? "",
      width: d.sceneWidth ?? scene.width, height: d.sceneHeight ?? scene.height, offsetX: d.sceneX ?? 0, offsetY: d.sceneY ?? 0 });
    return pt ? { sceneUuid: scene.uuid, ...pt } : null;
  }
  const beside = (sc, n) => ({ sceneUuid: sc.uuid, x: Math.round(n.x + (sc.grid?.size ?? 100) * 0.6), y: Math.round(n.y + (sc.grid?.size ?? 100) * 0.6) });
  if (scene && p.source === "map") {
    const n = scene.notes.get(p.noteId ?? p.key);
    if (n) return beside(scene, n);
  }
  // A place of the place list: only the note that marks it on the Bastion's scene, where its distance was measured.
  // Not marked there: the GM places the pin by hand.
  if (String(p.key ?? "").startsWith("faerun:")) {
    const hit = scene ? placeMarks(p.key.slice("faerun:".length), scene.id)[0] : null;
    return hit ? beside(hit.scene, hit.note) : null;
  }
  const norm = normName;
  const want = norm(p.name);
  if (!want) return null;
  const scenes = [scene, ...(game.scenes?.contents ?? []).filter(s => s !== scene)].filter(Boolean);
  for (const sc of scenes) {
    const n = sc.notes.find(n => !n.getFlag(MODULE_ID, "bastion") && !n.getFlag(MODULE_ID, "questPin") && norm(n.text || n.entry?.name) === want);
    if (n) return beside(sc, n);
  }
  return null;
}

/** The journal folder for quest pins (created once, flagged). */
async function questFolder() {
  const found = game.folders.find(f => f.type === "JournalEntry" && f.getFlag(MODULE_ID, "questFolder"));
  if (found) return found;
  return Folder.create({ name: t("Quests.Folder"), type: "JournalEntry", color: "#7a1f1f", flags: { [MODULE_ID]: { questFolder: true } } });
}

/** What the GM reads on a pin's journal page. */
function questHTML(record, quest) {
  const rows = [[t("Quests.Col.difficulty"), difficultyLabel(quest.difficulty)], [t("Quests.Giver"), quest.giver],
    [t("Quests.Where"), placeText(quest)], [t("Quests.Col.reward"), rewardText(quest)], [t("Quests.Bastion"), record.name]];
  return `<p>${escapeHTML(quest.brief)}</p><table>${rows.map(([k, v]) => `<tr><th>${escapeHTML(k)}</th><td>${escapeHTML(v)}</td></tr>`).join("")}</table>`;
}

/**
 * Puts a GM-only pin for a quest on a scene: a hidden journal entry (no player can see it, so neither its note) and a
 * Note at (x, y). An older pin of the quest is removed first. Returns { sceneUuid, noteId, journalId }.
 */
export async function placeQuestPin(entry, record, quest, { sceneUuid, x, y }) {
  const scene = await fromUuid(sceneUuid);
  if (!scene) throw new Error("Scene not found");
  await removeQuestPin(quest.pin);
  const flags = { [MODULE_ID]: { questPin: { entryId: entry.id, questId: quest.id } } };
  const folder = await questFolder();
  const journal = await JournalEntry.create({
    name: t("Quests.PinName", { title: quest.title }), folder: folder?.id ?? null,
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE }, flags,
    pages: [{ name: quest.title, type: "text", text: { content: questHTML(record, quest) } }]
  });
  const [note] = await scene.createEmbeddedDocuments("Note", [{
    entryId: journal.id, x: Math.round(x), y: Math.round(y),
    texture: { src: QUEST_PIN_ICON }, iconSize: Math.max(32, Math.round((scene.grid?.size ?? 100) * 0.8)),
    text: quest.title, fontSize: 24, textAnchor: CONST.TEXT_ANCHOR_POINTS.BOTTOM, flags
  }]);
  return { sceneUuid: scene.uuid, noteId: note.id, journalId: journal.id };
}

/** Removes a quest's pin (its note and its journal entry), whatever is still there. */
export async function removeQuestPin(pin) {
  if (!pin) return;
  try {
    const note = pin.sceneUuid && pin.noteId ? await fromUuid(`${pin.sceneUuid}.Note.${pin.noteId}`) : null;
    if (note) await note.delete();
  } catch (err) { console.warn(`${MODULE_ID} | quest pin`, err); }
  try {
    const journal = pin.journalId ? game.journal.get(pin.journalId) : null;
    if (journal) await journal.delete();
  } catch (err) { console.warn(`${MODULE_ID} | quest pin journal`, err); }
}

/** Shows a quest's pin: views its scene and pans to it. False when it has none (or it is gone). */
export async function showQuestPin(quest) {
  const pin = quest?.pin;
  if (!pin?.sceneUuid) return false;
  const scene = await fromUuid(pin.sceneUuid);
  const note = scene?.notes.get(pin.noteId);
  if (!note) return false;
  if (canvas.scene?.id !== scene.id) await scene.view();
  await canvas.animatePan({ x: note.x, y: note.y, scale: Math.max(canvas.stage?.scale?.x ?? 1, 0.6) });
  return true;
}

/* ---------------- Quest Log (optional) ---------------- */

/** A quest in Dxcufgb's Quest Log for an accepted quest (GM side). Returns its id or null. */
export async function createQuestLogQuest(record, quest) {
  const api = questLog();
  if (!api) return null;
  try {
    return await api.createQuest({
      title: quest.title, giver: quest.giver, acquiredAt: record.name, reward: rewardText(quest), questType: "side",
      tags: [t("Quests.Tag"), difficultyLabel(quest.difficulty), record.name],
      description: `<p>${escapeHTML(quest.brief)}</p>`,
      objectives: [t("Quests.Travel", { place: placeText(quest) }), quest.title]
    });
  } catch (err) {
    console.warn(`${MODULE_ID} | Quest Log: the quest couldn't be made`, err);
    return null;
  }
}

/** Closes a quest's Quest Log quest: "completed" or "failed". */
export async function closeQuestLogQuest(quest, status) {
  const api = questLog();
  if (!api || !quest?.questId) return;
  try {
    if (api.getQuest && !api.getQuest(quest.questId)) return;
    await api.setStatus(quest.questId, status);
  } catch (err) {
    console.warn(`${MODULE_ID} | Quest Log`, err);
  }
}

/* ---------------- Rolling the board ---------------- */

/**
 * The GM's "Roll for quests" (and the turn's, with the setting on): offers nobody took leave the board (their pins
 * too), new ones are rolled, and each is pinned on the map when its place can be found. Posts a card to the owners
 * and the GMs. Returns { ok, count, odds, pinned, unpinned } or { ok: false, reason }.
 */
export async function rollQuestsFor(entry, { announce = true } = {}) {
  const record = getRecord(entry);
  if (!record) return { ok: false, reason: "No such Bastion" };
  const { stats, ctx } = statsFor(record);
  if (record.siege) return { ok: false, reason: t("Quests.Siege") };
  const res = rollBoard(record, stats, { rules: rules(), catalog: catalog(), partyLevel: ctx.partyLevel,
    settlements: tradeSettlements(record), turn: record.turn?.number ?? 0, newId: randomId });
  if (!res.level) return { ok: false, reason: t("Quests.NeedGuild") };
  const changes = {};
  for (const q of res.removed) changes[`quests.${q.id}`] = undefined;
  // The new offers' pins are placed first; the old offers' pins go only once the board is saved. When saving fails,
  // only the new pins are taken away again, and the board stays as it was.
  let pinned = 0;
  const staged = [];
  for (const q of res.quests) {
    const point = findQuestPoint(record, q);
    if (point) {
      try { q.pin = await placeQuestPin(entry, record, q, point); staged.push(q.pin); pinned++; } catch (err) { console.warn(`${MODULE_ID} | quest pin`, err); }
    }
    changes[`quests.${q.id}`] = q;
  }
  changes.questRoll = { turn: record.turn?.number ?? 0, count: res.count, odds: Math.round(res.odds * 1000) / 1000 };
  try {
    await patchRecord(entry, changes);
  } catch (err) {
    for (const pin of staged) await removeQuestPin(pin);
    throw err;
  }
  for (const q of res.removed) await removeQuestPin(q.pin);
  if (announce) await postBoardCard(record, res);
  Hooks.callAll(`${MODULE_ID}.questsRolled`, entry, { count: res.count, removed: res.removed.length, odds: res.odds, scale: res.scale });
  return { ok: true, count: res.count, odds: res.odds, pinned, unpinned: res.quests.length - pinned };
}

/** The chat card of a roll: how many quests, and each one's title, difficulty, place and reward. */
async function postBoardCard(record, res) {
  const list = res.quests.map(q => `<li><i class="fa-solid ${typeIcon(q.type)}" inert></i> <strong>${escapeHTML(q.title)}</strong>
    <span class="dxpb-muted">${escapeHTML(difficultyLabel(q.difficulty))} · ${escapeHTML(placeText(q))} · ${escapeHTML(rewardText(q))}</span></li>`).join("");
  const content = `<div class="dxpb-chat dxpb-quest-card"><h3><i class="fa-solid fa-scroll" inert></i> ${escapeHTML(t("Quests.CardTitle", { name: record.name }))}</h3>
    <p>${escapeHTML(res.count ? t("Quests.CardSome", { n: res.count }) : t("Quests.CardNone"))}</p>${list ? `<ul>${list}</ul>` : ""}</div>`;
  await ChatMessage.create({ content, whisper: recipients(record), speaker: { alias: record.name } });
}

/** The chat card when a quest ends: completed (with its rewards) or failed. */
export async function postQuestEnded(record, quest, outcome, lines = []) {
  const content = `<div class="dxpb-chat dxpb-quest-card"><h3><i class="fa-solid ${outcome === "completed" ? "fa-trophy" : "fa-circle-xmark"}" inert></i>
    ${escapeHTML(t(`Quests.Ended.${outcome}`, { title: quest.title }))}</h3>${lines.length ? `<ul>${lines.map(l => `<li>${l}</li>`).join("")}</ul>` : ""}</div>`;
  await ChatMessage.create({ content, whisper: recipients(record), speaker: { alias: record.name } });
}

/** The odds of 0, 1–3, 4–5 and 6+ quests for a roll (%), for the board's tooltip. */
export function oddsSummary(slots, p) {
  const o = countOdds(slots, p);
  const sum = (a, b) => Math.round(o.slice(a, b + 1).reduce((n, v) => n + v, 0) * 100);
  return { none: sum(0, 0), few: sum(1, 3), some: sum(4, 5), many: sum(6, slots) };
}
