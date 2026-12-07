/**
 * Quests: an Adventurers' Guild posts the countryside's troubles on a board, and the GM rolls to see what is there.
 * Pure (no Foundry globals).
 *
 * How many: a roll fills up to rules.questSlots places (less the quests the party already took), each with the chance
 * questOdds(): from rules.questOddsSmall for a Bastion just founded to rules.questOddsFull for one with everything its
 * site allows (bastionScale), plus rules.questOddsPerLevel for every guild level above the first.
 * How hard: a d100 on rules.questDifficulty, nudged one step by the kind of quest; never the Bastion's size.
 * What for: gold by difficulty times the party's level tier (rules.questGold × questGoldTier), and a chance of an item
 * (rules.questItemChance) whose rarity rises with difficulty and level tier (itemRarity).
 *
 * A quest lives in record.quests.<id>:
 *   { id, type, difficulty, title, brief, giver, target, place: { kind: "settlement" | "wild", key?, name, distance,
 *     direction?, source? }, reward: { gold, itemChance, rarity, consumable }, state: "offered" | "accepted",
 *     offeredTurn, deadline, acceptedTurn, questId, pin: { sceneUuid, noteId, journalId } }
 * offered → accepted (owners) → completed or failed (GM); offered → declined (owners) or lapsed (past its deadline).
 * Ended quests leave the record.
 */
import { QUEST_TYPES, QUEST_GIVERS, QUEST_PLACES, COMPASS } from "../data/tables.js";
import { rollFormula, averageFormula } from "./stats.js";
import { fullBuild } from "./fullbuild.js";

export const DIFFICULTIES = ["trivial", "easy", "moderate", "hard", "deadly"];
export const RARITIES = ["common", "uncommon", "rare", "veryRare", "legendary"];
export const QUEST_STATES = ["offered", "accepted"];

const clamp01 = n => Math.min(1, Math.max(0, Number(n) || 0));

/** The guild's level (0 without one): fx.questBoard, summed over its tiers. */
export const boardLevel = stats => Math.max(0, Number(stats?.fx?.questBoard) || 0);

/** The quests of a record (as an array), optionally only some states. */
export function questsOf(record, states = QUEST_STATES) {
  return Object.values(record?.quests ?? {}).filter(q => q && states.includes(q.state));
}

/** How far a feature is built, in steps: its tier, its room size (1–3), its count (an "each"), else 1. */
function steps(feature, exp) {
  if (!exp) return 0;
  if (exp.tiers?.length) return Math.min(exp.tiers.length, Math.max(1, Number(feature.tier) || 1));
  if (exp.unit === "sized") return ({ cramped: 1, roomy: 2, vast: 3 })[feature.size] ?? 1;
  if (exp.unit === "each") return Math.max(1, Number(feature.count) || 1);
  return 1;
}

function stepsById(record, catalog) {
  const out = new Map();
  for (const f of Object.values(record?.features ?? {})) {
    if (!f || f.damaged) continue;
    const exp = catalog.get(f.id);
    if (!exp || exp.legacy) continue;
    out.set(f.id, (out.get(f.id) ?? 0) + steps(f, exp));
  }
  return out;
}

const fullCache = new Map();
const stamps = new WeakMap();

/** A catalog's contents as a string, once per catalog object. */
function catalogStamp(catalog) {
  if (!catalog || typeof catalog !== "object") return "";
  let s = stamps.get(catalog);
  if (s === undefined) {
    s = JSON.stringify([...(catalog.values?.() ?? [])]);
    stamps.set(catalog, s);
  }
  return s;
}

/** Everything the site allows (fullBuild), kept per site and structure: the steps of each building there. */
function fullSteps(record, { rules, catalog }) {
  // The catalog's contents (house-rule overrides change a building's tiers, max or needs) and the rules are part of
  // the key: the same record, catalog and rules always give the same answer.
  const key = JSON.stringify([record?.location ?? {}, record?.structure?.type ?? "keep", catalogStamp(catalog), rules ?? null]);
  let hit = fullCache.get(key);
  if (!hit) {
    hit = stepsById(fullBuild(record?.location ?? {}, { rules, catalog, structure: record?.structure?.type ?? "keep" }).record, catalog);
    if (fullCache.size > 50) fullCache.clear();
    fullCache.set(key, hit);
  }
  return hit;
}

/**
 * How big the Bastion is, 0–1: for every building its site allows, the share of it built (tiers, room sizes, counts),
 * averaged. A Bastion with only its founding building is near 0; one with everything at the top is 1.
 */
export function bastionScale(record, { rules, catalog }) {
  const full = fullSteps(record, { rules, catalog });
  if (!full.size) return 0;
  const built = stepsById(record, catalog);
  let sum = 0;
  for (const [id, max] of full) sum += Math.min(1, (built.get(id) ?? 0) / Math.max(1, max));
  return clamp01(sum / full.size);
}

/** The chance (0–1) that one place on the board holds a quest. 0 without a guild. */
export function questOdds(scale, level, rules) {
  if (!(level > 0)) return 0;
  const lo = rules?.questOddsSmall ?? 0.07;
  const hi = rules?.questOddsFull ?? 0.68;
  return clamp01(lo + (hi - lo) * clamp01(scale) + (rules?.questOddsPerLevel ?? 0.02) * (level - 1));
}

/** Rolls how many quests fill `slots` places, each with chance p. */
export function rollQuestCount(slots, p, rng = Math.random) {
  let n = 0;
  for (let i = 0; i < slots; i++) if (rng() < p) n++;
  return n;
}

/** The odds of each count (0..slots) for chance p: for the GM's tooltip and the tests. */
export function countOdds(slots, p) {
  const out = [];
  let c = 1;
  for (let k = 0; k <= slots; k++) {
    out.push(c * p ** k * (1 - p) ** (slots - k));
    c = c * (slots - k) / (k + 1);
  }
  return out;
}

/** A difficulty from a d100 roll (1–100) on rules.questDifficulty, moved `nudge` steps (stays within the scale). */
export function difficultyFor(roll, nudge = 0, rules) {
  const table = rules?.questDifficulty ?? { trivial: 30, easy: 60, moderate: 82, hard: 95, deadly: 100 };
  let i = DIFFICULTIES.findIndex(d => roll <= (table[d] ?? 100));
  if (i < 0) i = DIFFICULTIES.length - 1;
  return DIFFICULTIES[Math.min(DIFFICULTIES.length - 1, Math.max(0, i + (Number(nudge) || 0)))];
}

/** The party's level tier: 0 for levels 1–4, 1 for 5–10, 2 for 11–16, 3 for 17–20. */
export function levelTier(level) {
  const l = Number(level) || 1;
  return l >= 17 ? 3 : l >= 11 ? 2 : l >= 5 ? 1 : 0;
}

/** The gold formula of a difficulty at a level tier: { formula, mult, average }. */
export function goldFor(difficulty, tier, rules) {
  const formula = rules?.questGold?.[difficulty] ?? "2d10";
  const mult = (rules?.questGoldTier ?? [1, 5, 20, 60])[Math.min(3, Math.max(0, tier))] ?? 1;
  return { formula, mult, average: Math.round(averageFormula(formula) * mult) };
}

/**
 * The rarity odds of a quest's item: rules.questItemRarity for its difficulty, each moved up one step per level tier.
 * Only a deadly quest reaches legendary; the rest stop at very rare. Returns [[rarity, weight], …].
 */
export function rarityOdds(difficulty, tier, rules) {
  const base = rules?.questItemRarity?.[difficulty] ?? rules?.questItemRarity?.easy ?? { common: 100 };
  const top = difficulty === "deadly" ? RARITIES.length - 1 : RARITIES.indexOf("veryRare");
  const out = new Map();
  for (const [r, w] of Object.entries(base)) {
    const i = RARITIES.indexOf(r);
    if (i < 0 || !(w > 0)) continue;
    const k = RARITIES[Math.min(top, i + Math.max(0, tier))];
    out.set(k, (out.get(k) ?? 0) + w);
  }
  return [...out];
}

function pickWeighted(list, rng) {
  const total = list.reduce((n, [, w]) => n + w, 0);
  let roll = rng() * total;
  for (const [k, w] of list) { if ((roll -= w) < 0) return k; }
  return list.at(-1)[0];
}

const pick = (list, rng) => list[Math.floor(rng() * list.length)];

/**
 * A quest's reward: gold rolled now (shown on the board); the item is only a chance and a rarity until the quest is
 * done (rollItem). An easy quest's item is a consumable (a potion or a scroll).
 */
export function rollReward(difficulty, partyLevel, rules, rng = Math.random) {
  const tier = levelTier(partyLevel);
  const g = goldFor(difficulty, tier, rules);
  const gold = Math.max(1, Math.round(rollFormula(g.formula, rng) * g.mult));
  const itemChance = Math.max(0, Math.min(100, Number(rules?.questItemChance?.[difficulty]) || 0));
  return { gold, itemChance, tier, consumable: difficulty === "easy" };
}

/** At the end of a quest: whether it gives an item, and of what rarity. Returns { rarity, consumable } or null. */
export function rollItem(quest, rules, rng = Math.random) {
  const chance = Number(quest?.reward?.itemChance) || 0;
  if (!(chance > 0) || rng() * 100 >= chance) return null;
  const odds = rarityOdds(quest.difficulty, quest.reward?.tier ?? 0, rules);
  if (!odds.length) return null;
  return { rarity: pickWeighted(odds, rng), consumable: !!quest.reward?.consumable };
}

const fill = (text, vars) => String(text ?? "").replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);

/**
 * Where a quest goes. "settlement": one of `settlements` (core trade settlementList) within the difficulty's reach
 * (rules.questMaxMiles; the nearest when none is), else the wild. "wild": a place by the Bastion's terrain, a rolled
 * number of miles (rules.questMiles) in a compass direction.
 */
export function rollPlace(where, difficulty, { settlements = [], terrain, rules, rng = Math.random } = {}) {
  const wantTown = where === "settlement" || (where === "either" && rng() < 0.5);
  // Only places whose distance is known: one that isn't on the Bastion's map yet can't be reached by a roll.
  const list = (settlements ?? []).filter(s => s?.name && s.distance !== null && s.distance !== undefined && Number.isFinite(Number(s.distance)));
  if (wantTown && list.length) {
    const reach = rules?.questMaxMiles?.[difficulty] ?? 60;
    const near = list.filter(s => (Number(s.distance) || 0) <= reach);
    const s = near.length ? pick(near, rng) : [...list].sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0))[0];
    return { kind: "settlement", key: s.key, name: s.name, distance: Math.max(0, Math.round(Number(s.distance) || 0)), source: s.source ?? "",
      ...(s.noteId ? { noteId: s.noteId } : {}) };
  }
  const pool = [...(QUEST_PLACES[terrain] ?? []), ...QUEST_PLACES.any];
  const distance = Math.max(1, Math.round(rollFormula(rules?.questMiles?.[difficulty] ?? "2d6", rng)));
  return { kind: "wild", name: pick(pool, rng), distance, direction: pick(COMPASS, rng) };
}

/** One quest, all of it rolled: kind, difficulty (d100 and the kind's nudge), place, giver, target and reward. */
export function rollQuest({ id, turn = 0, partyLevel = 1, level = 1, settlements = [], terrain, rules, rng = Math.random, type } = {}) {
  const key = QUEST_TYPES[type] ? type : pickWeighted(Object.entries(QUEST_TYPES).map(([k, v]) => [k, v.weight ?? 1]), rng);
  const kind = QUEST_TYPES[key];
  const difficulty = difficultyFor(1 + Math.floor(rng() * 100), kind.nudge, rules);
  const place = rollPlace(kind.where, difficulty, { settlements, terrain, rules, rng });
  const targets = kind.targets[difficulty] ?? kind.targets.any ?? Object.values(kind.targets).flat();
  const target = pick(targets, rng);
  const giver = pick(QUEST_GIVERS, rng);
  const vars = { target, place: place.name, giver };
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  // A Hiring Hall or better keeps an offer on the board a turn longer.
  const deadline = turn + (rules?.questOfferTurns ?? 2) + (level >= 2 ? 1 : 0);
  return { id, type: key, difficulty, title: cap(fill(kind.title, vars)), brief: cap(fill(kind.brief, vars)), giver, target, place,
    reward: rollReward(difficulty, partyLevel, rules, rng), state: "offered", offeredTurn: turn, deadline };
}

/**
 * A roll of the board: offers not yet taken are replaced; quests the party took stay and fill their places.
 * Returns { odds, scale, slots, count, quests: [new quests], removed: [offers taken off] }.
 */
export function rollBoard(record, stats, { rules, catalog, partyLevel = 1, settlements = [], rng = Math.random, turn = 0, newId } = {}) {
  const level = boardLevel(stats);
  const scale = bastionScale(record, { rules, catalog });
  const odds = questOdds(scale, level, rules);
  const taken = questsOf(record, ["accepted"]).length;
  const slots = Math.max(0, (rules?.questSlots ?? 9) - taken);
  // No guild, or a siege: nobody comes to post anything, and the board stays as it is.
  if (!level || record?.siege) return { odds, scale, slots, count: 0, quests: [], removed: [], level };
  const removed = questsOf(record, ["offered"]);
  const count = rollQuestCount(slots, odds, rng);
  const quests = [];
  for (let i = 0; i < count; i++) {
    quests.push(rollQuest({ id: newId ? newId() : `q${i}`, turn, partyLevel, level, settlements, terrain: record?.location?.terrain, rules, rng }));
  }
  return { odds, scale, slots, count, quests, removed, level };
}

/** Offers past their deadline at `turn` (they leave the board). */
export function lapsedOffers(record, turn) {
  return questsOf(record, ["offered"]).filter(q => (Number(q.deadline) || 0) < turn);
}

/**
 * A quest's next state. ops: accept (offered → accepted), decline (offered → gone), abandon (accepted → failed),
 * complete (accepted → done), fail (accepted → failed), remove (any → gone, the GM). Returns { ok, quest, ended }.
 */
export function transitionQuest(quest, op, { turn = 0 } = {}) {
  const q = { ...quest };
  const end = outcome => ({ ok: true, quest: { ...q, state: "ended", outcome }, ended: true });
  switch (op) {
    case "accept": return q.state === "offered" ? { ok: true, quest: { ...q, state: "accepted", acceptedTurn: turn } } : { ok: false };
    case "decline": return q.state === "offered" ? end("declined") : { ok: false };
    case "abandon": return q.state === "accepted" ? end("failed") : { ok: false };
    case "complete": return q.state === "accepted" ? end("completed") : { ok: false };
    case "fail": return q.state === "accepted" ? end("failed") : { ok: false };
    case "lapse": return q.state === "offered" ? end("lapsed") : { ok: false };
    case "remove": return QUEST_STATES.includes(q.state) ? end("removed") : { ok: false };
    default: return { ok: false };
  }
}

const PER_MILE = { mi: 1, mile: 1, miles: 1, ft: 5280, feet: 5280, foot: 5280, yd: 1760, yard: 1760, yards: 1760,
  km: 1.609344, kilometer: 1.609344, kilometers: 1.609344, kilometre: 1.609344, kilometres: 1.609344,
  m: 1609.344, meter: 1609.344, meters: 1609.344, metre: 1609.344, metres: 1609.344 };

/** How many of a scene's grid units make a mile (null for units this module doesn't know). */
export function unitsPerMile(units) {
  return PER_MILE[String(units ?? "").trim().toLowerCase().replace(/\.$/, "")] ?? null;
}

/** Splits gold among n people: whole GP, the odd ones to the first. */
export function splitGold(gold, n) {
  const total = Math.max(0, Math.floor(Number(gold) || 0));
  const k = Math.max(1, Math.floor(Number(n) || 1));
  const each = Math.floor(total / k);
  return Array.from({ length: k }, (_, i) => each + (i < total - each * k ? 1 : 0));
}

/**
 * Where a quest in the wild lies on the map, from the Bastion's marker: `distance` miles toward `direction`, turned
 * into the scene's units (`units`: mi, ft, km, m, yd; grid.distance of them a square). Returns { x, y }, or null when
 * it falls off the scene or the scene's units aren't known (the GM then places the pin by hand).
 */
export function wildPoint(marker, place, { gridSize = 100, gridDistance = 1, units = "mi", width = Infinity, height = Infinity, offsetX = 0, offsetY = 0 } = {}) {
  if (!marker || place?.kind !== "wild") return null;
  const i = COMPASS.indexOf(place.direction);
  if (i < 0) return null;
  const perMile = unitsPerMile(units);
  if (!perMile) return null;
  const angle = (i * Math.PI) / 4; // N = 0, clockwise
  const px = (((Number(place.distance) || 0) * perMile) / (Number(gridDistance) || 1)) * (Number(gridSize) || 100);
  const x = Math.round((Number(marker.x) || 0) + Math.sin(angle) * px) || 0;
  const y = Math.round((Number(marker.y) || 0) - Math.cos(angle) * px) || 0;
  if (x < offsetX || y < offsetY || x > offsetX + width || y > offsetY + height) return null;
  return { x, y };
}
