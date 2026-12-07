import { MODULE_ID, t, gp, daysText } from "../util.js";
import { GROUPS, SIZE_LABELS, ENLARGE } from "../data/catalog.js";
import { ROADS, SETTLEMENT_SIZES } from "../data/location.js";
import { MERCHANT_TIERS, DISPATCH_METHODS } from "../data/tables.js";
import { SECTIONS, sectionOfExpansion, sectionOfFacility, specialSlots, canTakeFacility } from "../core/sections.js";
import { planProject, quote } from "../core/projects.js";
import { featureEffects } from "../core/catalog.js";
import { footprintOf } from "../core/grounds.js";
import { codexUuid, codexArt } from "../core/codex.js";
import { routesOf, settlementRoom } from "../core/trade.js";
import { mergeSameKind } from "../core/sections.js";
import { hiddenApproachWarning } from "./bastion-sheet.js";
import { averageFormula } from "../core/stats.js";
import { methodAvailable } from "../core/dispatch.js";
import { ownerActors } from "../store.js";
import { questsOf, boardLevel, bastionScale, questOdds, DIFFICULTIES } from "../core/quests.js";
import { placeText, typeLabel, typeIcon, difficultyLabel, oddsSummary } from "../quests.js";

const SIZE_NAMES = Object.fromEntries(Object.entries(SETTLEMENT_SIZES).map(([k, v]) => [k, v.label]));

/** A settlement's icon by its size (placeholder art in assets/settlements); a map note without a size gets a signpost. */
export function settlementIcon(size) {
  return `modules/${MODULE_ID}/assets/settlements/${SIZE_NAMES[size] ? size : "unknown"}.svg`;
}

/**
 * The Facilities page (Bastion window and character sheet alike): the defenders by kind, then one section per kind of
 * building with a summary of what the Bastion has, its current limit and the buildings as cards: this module's
 * buildings and the dnd5e facilities on every owner's sheet. A card shows a double arrow when the building can be
 * upgraded (a wall tier, a bigger room, the next road step, a revenue tier, a facility that can be enlarged).
 */

export const SECTION_ICONS = { rooms: "fa-bed", fortifications: "fa-chess-rook", supplies: "fa-wheat-awn", access: "fa-road",
  trade: "fa-coins", staff: "fa-crown", arcane: "fa-wand-sparkles" };
const roadRank = e => ROADS[e?.effects?.roadTier]?.rank ?? 0;
const miles = record => Math.ceil(record.location?.settlement?.distance || 1);
const shortLabel = label => String(label ?? "").replace(/\s*\(.*\)\s*$/, "");


/**
 * The stat columns of each section: what a building adds to (or takes from) the Bastion. `get(fx, exp, f, ctx)` reads
 * the building's effects at its size, tier and count (featureEffects); `kind` says how a value and the total show:
 * "num" (summed), "pct" (summed, %), "gp" (summed, gold), "mult" (multiplied, ×), "text" (no total).
 */
const num = v => (typeof v === "number" && v !== 0 ? v : null);

/**
 * A building's income a turn as the Bastion earns it (core/stats.js): its share of the workers still there, a market's
 * Accessibility factor, tolls, the Quarry's and Lumber Camp's surplus, gems in a Mine, and the average of rolled income.
 */
function incomeOf(fx, exp, c) {
  const s = c?.stats;
  const needed = s?.people?.workersNeeded ?? 0;
  const share = fx.workers && needed ? (s.people.workers ?? needed) / needed : 1;
  let flat = (fx.income ?? 0) * share;
  if (fx.incomeAccess) flat *= s?.economy?.accessFactor ?? 1;
  const material = fx.stoneDiscount ? "stone" : fx.timberDiscount ? "timber" : null;
  if (material && s?.surplus?.[material]) flat *= c?.R?.surplusSaleMult ?? 1;
  flat += fx.tollPerAccess ? fx.tollPerAccess * (s?.accessibility ?? 0) : 0;
  let dice = fx.incomeDice ? String(fx.incomeDice).split("+").reduce((n, d) => n + averageFormula(d), 0) * share : 0;
  if (exp?.id === "mine" && (c?.record?.location?.resources ?? []).includes("gems")) dice *= c?.R?.gemsMult ?? 1;
  return Math.round(flat + dice);
}
export const SECTION_COLUMNS = {
  rooms: [
    { key: "beds", kind: "num", get: fx => num(fx.housing) },
    { key: "comfort", kind: "num", get: fx => num(fx.comfort) },
    { key: "feeds", kind: "num", get: fx => num(fx.kitchen) },
    { key: "squares", kind: "num", get: (fx, exp, f) => num(footprintOf(exp, f)) }
  ],
  fortifications: [
    { key: "defense", kind: "mult", get: (fx, exp, f, c) => fx.wall ? (c.R.walls?.[fx.wall]?.mult ?? null)
      : fx.defenseMult ?? (fx.defensePct ? 1 + fx.defensePct / 100 : null) },
    { key: "garrison", kind: "num", get: fx => num(fx.garrison) },
    { key: "integrity", kind: "num", get: (fx, exp, f, c) => num((fx.wall ? c.R.walls?.[fx.wall]?.integrity ?? 0 : 0) + (fx.integrity ?? 0)) },
    { key: "security", kind: "num", get: fx => num(fx.security) }
  ],
  supplies: [
    // Farm food as the stats count it: times the land, climate and Mill (stats.food.farmMult).
    { key: "food", kind: "num", get: (fx, exp, f, c) => num(Math.round((fx.foodPerDay ?? 0) + (fx.foodOutside ?? 0)
      + (fx.foodFarm ?? 0) * (c?.stats?.food?.farmMult ?? 1))) },
    { key: "stores", kind: "num", get: fx => num(fx.foodStock) },
    { key: "water", kind: "text", get: fx => fx.waterUnlimited ? "∞" : num(fx.cistern) },
    { key: "income", kind: "gp", get: (fx, exp, f, c) => num(incomeOf(fx, exp, c)) }
  ],
  access: [
    { key: "access", kind: "num", get: fx => num(fx.accessibility) },
    { key: "concealment", kind: "num", get: fx => num(fx.concealment) },
    { key: "merchants", kind: "pct", get: fx => num(fx.merchant) },
    { key: "income", kind: "gp", get: (fx, exp, f, c) => num(incomeOf(fx, exp, c)) }
  ],
  trade: [
    { key: "income", kind: "gp", get: (fx, exp, f, c) => num(incomeOf(fx, exp, c)) },
    { key: "merchants", kind: "pct", get: fx => num(fx.merchant) },
    { key: "workers", kind: "num", get: fx => num(fx.workers) },
    { key: "renown", kind: "num", get: fx => num(fx.renown) }
  ],
  staff: [
    { key: "renown", kind: "num", get: fx => num(fx.renown) },
    { key: "comfort", kind: "num", get: fx => num(fx.comfort) },
    { key: "beds", kind: "num", get: fx => num(fx.housing) },
    { key: "crews", kind: "num", get: fx => num(fx.crews) }
  ],
  arcane: [
    { key: "security", kind: "num", get: fx => num(fx.security) },
    { key: "wards", kind: "pct", get: fx => num(fx.wards) },
    { key: "concealment", kind: "num", get: fx => num(fx.concealment) }
  ]
};
/** Every section ends with the upkeep: the building's own and its workers' wages. */
const UPKEEP_COLUMN = { key: "upkeep", kind: "gp", get: (fx, exp, f, c) => num((fx.upkeep ?? 0) + (fx.workers ?? 0) * (c?.R?.workerWage ?? 0)) };
const DEFENDER_COLUMNS = ["count", "garrison", "upkeep", "food"];

/** A value as the column shows it. */
function fmtValue(kind, v) {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v !== "number") return String(v);
  if (kind === "mult") return `×${Math.round(v * 100) / 100}`;
  if (kind === "pct") return `${v > 0 ? "+" : ""}${v}%`;
  if (kind === "gp") return gp(Math.round(v));
  return `${v > 0 && kind === "num" ? "" : ""}${Math.round(v * 10) / 10}`;
}

/** The total of a column over its rows. */
function totalOf(kind, values) {
  const nums = values.filter(v => typeof v === "number");
  if (!nums.length || kind === "text") return "";
  if (kind === "mult") return fmtValue(kind, nums.reduce((a, b) => a * b, 1));
  return fmtValue(kind, nums.reduce((a, b) => a + b, 0));
}

/** The system's advancement table for special facilities. */
function slotTable() {
  return CONFIG.DND5E?.facilities?.advancement?.special ?? {};
}

/** A plain description of a character for canTakeFacility. */
function who(actor) {
  return { level: actor.system?.details?.level ?? 0, facilities: (actor.itemTypes?.facility ?? []).map(i => ({
    type: i.system.type?.value, subtype: i.system.type?.subtype, name: i.name, free: !!i.system.free })) };
}

/** Why a character can't take a special facility, in words. */
export function takeReason(check, level) {
  if (check.ok) return "";
  if (check.reason === "level") return t("Fac.Need.Level", { level });
  if (check.reason === "have") return t("Fac.Need.Have");
  return t("Fac.Need.Slots", { used: check.used, max: check.max });
}

/** What a portrait list of defender actors looks like (world actors; unknown ones are skipped). */
function portraits(uuids) {
  const out = [];
  for (const uuid of uuids) {
    let doc = null;
    try { doc = fromUuidSync(uuid); } catch { doc = null; }
    if (doc) out.push({ uuid, name: doc.name, img: doc.img ?? doc.prototypeToken?.texture?.src });
  }
  return out;
}

/** The context for the Facilities tab. */
export function facilitiesPage({ record, stats, ctx, C, R, mine, actorId = null }) {
  const page = {};
  const owners = ownerActors(record).filter(a => a.type === "character");

  /* ----- Top line: room on the grounds, special facility slots per owner ----- */
  const g = stats.grounds;
  page.grounds = t("Fac.Grounds", { used: g.used + (g.reserved ?? 0), usable: g.usable, free: Math.max(0, g.free) });
  page.slots = owners.map(a => {
    const w = who(a);
    const used = w.facilities.filter(f => f.type === "special" && !f.free).length;
    return { text: t("Fac.Slots", { name: a.name, used, max: specialSlots(w.level, slotTable()) }), mine: a.id === actorId };
  });

  /* ----- Defenders ----- */
  const fx = stats.fx ?? {};
  const guards = record.garrison?.guards ?? 0;
  const mercs = record.garrison?.mercenaries ?? 0;
  const guardsCap = Math.max(fx.guardsCap ?? 0, guards);
  const live = ctx.facilities.filter(f => f.type === "special" && !f.disabled);
  const defenderUuids = live.flatMap(f => f.defenders ?? []);
  const defendersMax = live.reduce((n, f) => n + (f.defendersMax ?? 0), 0);
  const warRooms = live.filter(f => f.subtype === "warRoom");
  const codex = (kind, ref) => codexUuid(MODULE_ID, kind, ref, kind === "facility" ? C.get(ref)?.group ?? null : null);
  const defenderMult = (fx.defenderMult ?? 1) * (ctx.armoryStocked ? (R.armoryMult ?? 1) : 1);
  const foodOf = n => (n ? n * (R.foodPerPerson ?? 1) : null);
  const rows = [
    { key: "guards", codex: "guards", label: t("Fac.Def.guards"), count: guards,
      cap: guardsCap ? String(guardsCap) : "", note: guardsCap ? t("Fac.Def.guardsNote", { upkeep: gp(R.guardUpkeep ?? 0) }) : t("Fac.Def.guardsNone"),
      tab: "defense", always: true, stats: { count: guards, garrison: guards || null, upkeep: guards ? guards * (R.guardUpkeep ?? 0) : null, food: foodOf(guards) } },
    { key: "mercenaries", codex: "mercenaries", icon: "fa-sack-dollar", label: t("Fac.Def.mercenaries"), count: mercs, note: t("Fac.Def.mercenariesNote"), always: true,
      stats: { count: mercs, garrison: mercs || null, upkeep: null, food: foodOf(mercs) } },
    { key: "system", codex: "facility-defenders", icon: "fa-shield", label: t("Fac.Def.system"), count: ctx.dmgDefenders ?? 0, cap: defendersMax ? String(defendersMax) : "",
      note: ctx.armoryStocked ? t("Fac.Def.systemArmory") : t("Fac.Def.systemNote"), portraits: portraits(defenderUuids),
      stats: { count: ctx.dmgDefenders ?? 0, garrison: ctx.dmgDefenders ? Math.round(ctx.dmgDefenders * defenderMult * 100) / 100 : null, upkeep: null, food: foodOf(ctx.dmgDefenders) } },
    { key: "lieutenants", codex: "lieutenants", icon: "fa-chess-knight", label: t("Fac.Def.lieutenants"), count: ctx.lieutenants ?? 0,
      cap: warRooms.length ? String(warRooms.reduce((n, f) => n + (f.hirelingsMax ?? 0), 0)) : "", note: t("Fac.Def.lieutenantsNote"),
      portraits: portraits(warRooms.flatMap(f => f.hirelings ?? [])), show: warRooms.length > 0,
      stats: { count: ctx.lieutenants ?? 0, garrison: null, upkeep: null, food: null } },
    { key: "engines", codex: "engine-crews", icon: "fa-crosshairs", label: t("Fac.Def.engines"), count: fx.garrison ?? 0, note: t("Fac.Def.enginesNote"),
      stats: { count: fx.garrison ?? 0, garrison: fx.garrison || null, upkeep: null, food: null } }
  ].filter(r => r.always || r.show || r.count > 0 || r.cap);
  const defColumns = DEFENDER_COLUMNS.map(key => ({ key, label: t(`Fac.Col.${key}`),
    kind: key === "upkeep" ? "gp" : "num" }));
  for (const r of rows) {
    r.img = codexArt(MODULE_ID, r.codex, true);
    r.codex = codex("inhabitant", r.codex);
    r.cells = defColumns.map(c => ({ value: c.key === "count" ? `${r.count}${r.cap ? ` / ${r.cap}` : ""}` : fmtValue(c.kind, r.stats[c.key]) }));
  }
  page.defenders = {
    summary: t("Fac.Def.Summary", { garrison: stats.garrison, walled: stats.defense.walled, breached: stats.defense.breached }),
    columns: defColumns, cols: defColumns.length, rows,
    totals: defColumns.map(c => ({ value: c.key === "count" ? String(rows.reduce((n, r) => n + (Number(r.count) || 0), 0))
      : totalOf(c.kind, rows.map(r => r.stats[c.key])) }))
  };

  /* ----- Cards ----- */
  const cards = Object.fromEntries(SECTIONS.map(s => [s, []]));
  const openOn = fid => Object.values(record.projects ?? {}).find(p => p.featureId === fid && !["complete", "cancelled"].includes(p.state));
  // One road card: the best step that covers the whole way to the settlement (the road as it is); with none, the
  // furthest-along partial step, shown as unfinished.
  const routeMiles = Math.ceil(Number(record.location?.settlement?.distance) || 0);
  const covers = f => (Number(f?.count) || 0) >= routeMiles;
  let road = null;
  for (const [fid, f] of Object.entries(record.features ?? {})) {
    const rank = roadRank(C.get(f?.id));
    if (!rank) continue;
    const better = !road || (covers(f) && !covers(road[1])) || (covers(f) === covers(road[1]) && rank > roadRank(C.get(road[1].id)));
    if (better) road = [fid, f];
  }
  const roadDone = road ? covers(road[1]) : false;
  const shownItems = new Set();
  for (const [fid, f] of Object.entries(record.features ?? {})) {
    const e = C.get(f?.id);
    if (!e || e.legacy) continue;
    if (e.effects?.roadTier && fid !== road?.[0]) continue;
    const open = openOn(fid);
    // The dnd5e basic facility this room made on an owner's sheet is this card: don't show it twice.
    const item = ctx.facilities.find(x => x.featureId === fid);
    if (item) shownItems.add(item.uuid);
    const parts = [];
    if (f.size) parts.push(SIZE_LABELS[f.size] ?? f.size);
    if (e.tiers) parts.push(e.tiers[(f.tier ?? 1) - 1]?.label ?? "");
    else if (e.effects?.roadTier && !roadDone) parts.push(t("Fac.RoadPartial", { n: f.count ?? 0, of: routeMiles }));
    else if (f.count > 1 && e.unit === "mile") parts.push(t("SheetTab.Miles", { n: f.count }));
    else if (f.count > 1 && e.unit === "square") parts.push(t("Fac.Squares", { n: f.count }));
    else if (f.count > 1 && e.unit === "each") parts.push(`× ${f.count}`);
    if (item && owners.length > 1) parts.push(item.actorName);
    if (f.damaged) parts.push(t("Damaged"));
    if (open) parts.push(t(`Busy.${open.kind}`, { state: t(`State.${open.state}`) }));
    // The double arrow plans the upgrade (it lands in the constructions list on the Projects page).
    let upgrade = null;
    if (!open && !f.damaged) {
      const next = e.tiers?.[f.tier ?? 1];
      if (next) {
        const q = quote(record, e, { kind: "upgrade", featureId: fid }, stats, R);
        upgrade = { tip: t("Fac.Up.Tier", { to: next.label, cost: gp(q.cost ?? next.cost) }), kind: "upgrade" };
      } else if (e.unit === "sized" && ENLARGE[f.size]) {
        const q = quote(record, e, { kind: "enlarge", featureId: fid }, stats, R);
        upgrade = { tip: t("Fac.Up.Enlarge", { to: SIZE_LABELS[ENLARGE[f.size].to], cost: gp(q.cost ?? 0) }), kind: "enlarge" };
      } else if (e.effects?.roadTier) {
        // An unfinished road is finished first; a finished one goes up a step.
        const step = roadDone ? [...C.values()].find(x => !x.legacy && roadRank(x) === roadRank(e) + 1) : e;
        if (step && planProject(record, C, stats, R, { expansionId: step.id, count: miles(record) }, { id: "probe", now: 0 }).ok) {
          const q = quote(record, step, { count: miles(record) }, stats, R);
          const warn = hiddenApproachWarning(record, step.id);
          upgrade = { tip: [t("Fac.Up.Road", { name: step.name, cost: gp(q.cost ?? 0) }), warn].filter(Boolean).join(" "), id: step.id,
            kind: "road", count: miles(record) };
        }
      }
    }
    if (upgrade && mine) upgrade.action = "upgradeAt";
    const fxv = featureEffects(e, f);
    // The road reads as what it is now (a trail, a road, a highway), not as the last step built.
    const title = e.effects?.roadTier && roadDone ? ROADS[e.effects.roadTier]?.label ?? e.name : e.name;
    cards[sectionOfExpansion(e)].push({ name: title, subtitle: parts.filter(Boolean).join(" · "), icon: SECTION_ICONS[sectionOfExpansion(e)],
      img: codexArt(MODULE_ID, e.id, true), fid, damaged: !!f.damaged, upgrade,
      repair: mine && f.damaged && !open, count: e.unit === "each" && f.count > 1 ? f.count : 0,
      codex: codex("facility", e.id), fx: fxv, exp: e, feature: f, group: `exp:${e.id}`,
      open: { action: "openCodex", tip: t("Codex.Open") }, sort: title });
  }
  // New buildings under way: greyed, with their progress.
  for (const p of Object.values(record.projects ?? {})) {
    if (p?.kind !== "build" || !["building", "paused"].includes(p.state)) continue;
    const e = C.get(p.expansionId);
    if (!e) continue;
    const pct = p.days ? Math.round(100 * Math.min(1, (p.progress ?? 0) / p.days)) : 0;
    cards[sectionOfExpansion(e)].push({ name: e.name, building: true, icon: "fa-person-digging", img: codexArt(MODULE_ID, e.id, true),
      subtitle: `${t(`State.${p.state}`)} · ${Math.floor(p.progress ?? 0)} / ${p.days ?? 0}`, progress: { pct },
      codex: codex("facility", e.id), open: { action: "openCodex", tip: t("Codex.Open") }, sort: `~${e.name}` });
  }
  // The dnd5e facilities on the owners' sheets.
  const orders = CONFIG.DND5E?.facilities?.orders ?? {};
  for (const f of ctx.facilities) {
    if (shownItems.has(f.uuid)) continue;
    const section = sectionOfFacility(f);
    const doc = fromUuidSync(f.uuid);
    const canUse = !!doc?.isOwner;
    const order = f.progress?.order || "";
    const running = order && (f.progress?.max ?? 0) > 0;
    const parts = [f.type === "special" ? t("Facility.Special") : t("Facility.Basic")];
    if (f.size) parts.push(CONFIG.DND5E?.facilities?.sizes?.[f.size]?.label ?? SIZE_LABELS[f.size] ?? f.size);
    if (!actorId || f.actorId !== actorId) parts.push(f.actorName);
    if (f.disabled) parts.push(t("Disabled"));
    if (running) parts.push(`${game.i18n.localize(orders[order]?.label ?? order)} ${f.progress.value ?? 0} / ${f.progress.max}`);
    const upgrade = f.enlargeable && f.size !== "vast" && !running
      ? { action: canUse ? "useFacility" : "", tip: t("Fac.Up.Order") } : null;
    cards[section].push({ name: f.name, subtitle: parts.join(" · "), img: f.img, uuid: f.uuid, damaged: !!f.disabled, system: true,
      icon: f.type === "special" ? "fa-building-columns" : "fa-chess-rook", orderIcon: running ? orders[order]?.icon ?? "" : "",
      orderLabel: running ? game.i18n.localize(orders[order]?.label ?? order) : "",
      progress: running ? { pct: Math.round(100 * Math.min(1, (f.progress.value ?? 0) / f.progress.max)) } : null,
      use: canUse && f.type === "special" && !f.disabled ? t("Fac.Use") : "", upgrade, group: `sys:${f.type}:${f.name}`,
      open: { action: "openFacility", tip: t("Fac.OpenFacility") }, sort: f.name });
  }

  /* ----- Sections: summary and limit ----- */
  const wallFeature = Object.entries(record.features ?? {}).find(([, x]) => x?.id === "wall");
  const wallExp = wallFeature ? C.get(wallFeature[1].id) : null;
  const wallNext = wallExp?.tiers?.[wallFeature[1].tier ?? 1];
  const towerMax = (R.towerPctMax ?? 4) * 5;
  const tier = stats.travel.roadTier;
  const nextRoad = [...C.values()].find(x => !x.legacy && roadRank(x) === (ROADS[tier]?.rank ?? 0) + 1);
  const maxTier = stats.merchant.exotic ? MERCHANT_TIERS.length - 1 : MERCHANT_TIERS.length - 2;
  const ways = Object.keys(DISPATCH_METHODS).filter(k => methodAvailable(k, stats).ok).map(k => shortLabel(DISPATCH_METHODS[k].label));
  const servantsCap = Math.max(fx.servantsCap ?? 0, record.garrison?.servants ?? 0);
  const food = stats.food;
  const net = food.peaceNet;
  const summaries = {
    rooms: {
      summary: [t("Fac.Sum.rooms", { pop: stats.population, housing: stats.housing, comfort: stats.comfort }),
        servantsCap ? t("Fac.Sum.servants", { n: record.garrison?.servants ?? 0, cap: servantsCap }) : ""],
      limit: stats.population > stats.housing ? t("Fac.Lim.crowded", { n: stats.population - stats.housing })
        : t("Fac.Lim.beds", { n: stats.housing - stats.population })
    },
    fortifications: {
      summary: [t("Fac.Sum.wall", { wall: t(`Wall.${stats.wall.type}`), integrity: stats.wall.integrity }),
        t("Fac.Sum.towers", { n: stats.defense.towers, wards: stats.wards })],
      limit: [wallFeature ? (wallNext ? t("Fac.Lim.wallNext", { to: wallNext.label }) : t("Fac.Lim.wallTop")) : t("Fac.Lim.noWall"),
        t("Fac.Lim.towers", { pct: Math.min(stats.defense.towers, R.towerPctMax ?? 4) * 5, max: towerMax })].join(" · ")
    },
    supplies: {
      summary: [t("Fac.Sum.food", { stock: Math.round(food.stock), cap: food.cap, net: net >= 0 ? `+${net}` : `${net}` }),
        t("Fac.Sum.lasts", { peace: Number.isFinite(food.peaceDays) ? daysText(food.peaceDays) : t("Unlimited"),
          siege: Number.isFinite(food.siegeDays) ? daysText(food.siegeDays) : t("Unlimited") }),
        t("Fac.Sum.water", { water: stats.water.unlimited ? t("Unlimited") : daysText(stats.water.days) }),
        net < 0 ? t("Fac.Sum.buy", { gp: gp(Math.ceil(-net * (R.turnDays ?? 7) * (food.buyPrice ?? 0) / Math.max(0.01, Number(R.foodPerPerson ?? 1) || 1))) }) : ""],
      limit: t("Fac.Lim.stores", { cap: food.cap })
    },
    access: {
      summary: [t("Fac.Sum.road", { road: ROADS[tier]?.label ?? tier, miles: stats.travel.distance, days: daysText(stats.travel.days),
        place: record.location?.settlement?.name || t("Settlement") }), t("Fac.Sum.access", { n: stats.accessibility })],
      limit: nextRoad ? t("Fac.Lim.roadNext", { name: nextRoad.name }) : t("Fac.Lim.roadTop")
    },
    trade: {
      summary: [t("Fac.Sum.money", { income: gp(stats.economy.incomeAverage), upkeep: gp(stats.economy.upkeep), net: gp(stats.economy.net) }),
        t("Fac.Sum.merchants", { chance: stats.merchant.chance, tier: stats.merchant.tier.label }),
        stats.merchant.visitGold ? t("Fac.Sum.merchantGold", { gold: gp(stats.merchant.visitGold), avg: gp(stats.merchant.visitGoldAverage ?? 0) })
          : t("Fac.Sum.merchantNoMarket"),
        stats.people.workersNeeded ? t(stats.people.workersAway ? "Fac.Sum.workersAway" : "Fac.Sum.workers",
          { n: stats.people.workers, needed: stats.people.workersNeeded, away: stats.people.workersAway, wage: gp(R.workerWage ?? 0) }) : "",
        ...["stone", "timber"].filter(m => m in (stats.surplus ?? {})).map(m => t(`Fac.Sum.surplus.${m}.${stats.surplus[m] ? "selling" : "busy"}`,
          { mult: R.surplusSaleMult ?? 2 }))],
      limit: t("Fac.Lim.merchants", { tier: MERCHANT_TIERS[maxTier]?.label ?? "" })
    },
    staff: {
      summary: [t("Fac.Sum.staff", { renown: stats.renown, comfort: stats.comfort, crews: stats.crews })],
      limit: t("Fac.Lim.crews", { hired: record.garrison?.crews ?? 0, max: R.maxHiredCrews ?? 0 })
    },
    arcane: {
      summary: [t("Fac.Sum.arcane", { wards: stats.wards }), t("Fac.Sum.ways", { ways: ways.join(", ") || "—" })],
      limit: t("Fac.Lim.ways", { n: ways.length, max: Object.keys(DISPATCH_METHODS).length })
    }
  };
  const colCtx = { R, stats, record };
  page.sections = SECTIONS.map(key => {
    const columns = [...(SECTION_COLUMNS[key] ?? []), UPKEEP_COLUMN];
    const list = cards[key].sort((a, b) => String(a.sort).localeCompare(String(b.sort)));
    for (const card of list) {
      const raw = columns.map(c => (card.fx ? c.get(card.fx, card.exp, card.feature, colCtx) : null));
      card.raw = raw;
      card.cells = raw.map((v, i) => ({ value: fmtValue(columns[i].kind, v) }));
      delete card.fx; delete card.exp; delete card.feature;
    }
    const built = list.filter(c => !c.building);
    const rowsOf = mergeSameKind(list, columns, fmtValue);
    return {
      key, label: t(`Fac.Section.${key}`), icon: SECTION_ICONS[key], group: GROUPS[key],
      summary: summaries[key].summary.filter(Boolean), limit: summaries[key].limit,
      count: built.length, cards: rowsOf,
      columns: columns.map(c => ({ key: c.key, label: t(`Fac.Col.${c.key}`) })), cols: columns.length,
      totals: columns.map((c, i) => ({ value: totalOf(c.kind, built.map(card => card.raw?.[i])) }))
    };
  });
  return page;
}

/** The Trade routes tab: requests, routes waiting to be signed, active routes, and the settlements to trade with. */
export function tradeRoutesPage({ record, stats, R, mine, settlements = [] }) {
  const trade = stats.trade ?? { capacity: 0, active: 0, income: 0, food: 0 };
  const isGM = !!game.user?.isGM;
  const turn = record.turn?.number ?? 0;
  const order = { requested: 0, accepted: 1, active: 2 };
  const routes = routesOf(record).sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));
  // Gold both ways: + paid for the Bastion's goods, − paid for the food it gets.
  const columns = [{ key: "gold", kind: "gp" }, { key: "food", kind: "num" }, { key: "miles", kind: "num" }, { key: "setup", kind: "gp" }];
  const free = Math.max(0, trade.capacity - routes.filter(r => r.state !== "requested").length);
  const rows = routes.map(r => {
    const goods = t(`Trade.Goods.${r.goods}`);
    const parts = [r.kind === "food" ? t("Trade.FlowFood", { goods }) : t("Trade.FlowCoin", { goods }), SIZE_NAMES[r.size] ?? r.size];
    if (r.state === "requested") parts.push(t("Trade.State.requested", { turn: r.deadline }));
    else if (r.state === "accepted") parts.push(t("Trade.State.accepted", { turn: r.deadline }));
    else parts.push(r.raidedTurn === turn ? t("Trade.State.raided") : t("Trade.State.active"));
    const buttons = [];
    const b = (action, op, icon, tip, cls = "") => buttons.push({ action, op, icon, tip: t(tip), cls });
    if (r.state === "requested" && mine) {
      if (free > 0) b("tradeRoute", "accept", "fa-handshake", "Trade.Accept", "dxpb-ok");
      b("tradeRoute", "decline", "fa-xmark", "Trade.Decline");
    }
    if (r.state === "accepted") {
      if (isGM) b("tradeSign", null, "fa-file-signature", "Trade.Sign", "dxpb-ok");
      if (mine) b("tradeRoute", "withdraw", "fa-xmark", "Trade.Withdraw");
    }
    if (r.state === "active" && mine) b("tradeRoute", "cancel", "fa-ban", "Trade.Cancel");
    const raw = [r.kind === "coin" ? r.income : -(Number(r.cost) || 0), r.kind === "food" ? r.food : null, r.distance, r.setup];
    return { id: r.id, state: r.state, name: r.name, subtitle: parts.filter(Boolean).join(" · "), buttons, raw,
      icon: settlementIcon(r.size), sizeLabel: SIZE_NAMES[r.size] ?? "",
      cells: raw.map((v, i) => ({ value: fmtValue(columns[i].kind, v) })) };
  });
  const active = rows.filter(r => r.state === "active");
  // The settlements the party can trade with: the GM keeps the list; owners seek a route with one themselves.
  // One settlement holds several routes (by its size); a map note keeps the size its first route rolled.
  // Places of the place list show once they stand on the Bastion's map within reach (the rest are only in the GM's dialogs).
  const reach = R?.tradeMaxMiles ?? 150;
  const listed = settlements.filter(s => s.source !== "faerun" || (s.distance !== null && s.distance !== undefined && s.distance <= reach));
  const places = listed.map(s => {
    const room = settlementRoom(record, s, R);
    const size = room.size ?? s.size;
    return { key: s.key, id: s.id ?? "", name: s.name, distance: s.distance, gm: s.source === "gm" && isGM,
      icon: settlementIcon(size), sizeLabel: SIZE_NAMES[size] ?? t("Trade.SizeUnknown"),
      detail: [SIZE_NAMES[size] ?? "", t("Trade.Miles", { n: s.distance }), t(`Trade.Source.${s.source}`)].filter(Boolean).join(" · "),
      status: room.used ? t("Trade.PlaceRoutes", { n: room.used, max: room.max }) : "",
      seek: mine && room.free > 0 && free > 0 };
  });
  return {
    places, canEdit: isGM, sizes: Object.entries(SIZE_NAMES).map(([key, label]) => ({ key, label })),
    count: active.length, rows, cols: columns.length, img: codexArt(MODULE_ID, "caravans", true),
    codex: codexUuid(MODULE_ID, "inhabitant", "caravans"),
    columns: columns.map(c => ({ key: c.key, label: t(`Trade.Col.${c.key}`) })),
    totals: columns.map((c, i) => ({ value: c.key === "miles" || c.key === "setup" ? "" : totalOf(c.kind, active.map(r => r.raw[i])) })),
    summary: [t("Trade.Sum", { active: trade.active, capacity: trade.capacity, income: gp(trade.income), cost: gp(trade.cost ?? 0), food: trade.food }),
      trade.waiting ? t("Trade.SumWaiting", { n: trade.waiting }) : ""].filter(Boolean),
    limit: t("Trade.Limit", { free }),
    needPost: trade.capacity <= 0
  };
}

/**
 * The Quest Board tab (the Adventurers' Guild): quests the party took first, then the offers, hardest first. Owners
 * take, turn down or give up quests; the GM rolls the board, ends taken quests, pins places on the map and removes
 * quests. The GM also sees the odds of the next roll.
 */
export function questsPage({ record, stats, R, C, mine }) {
  const isGM = !!game.user?.isGM;
  const level = boardLevel(stats);
  const order = { accepted: 0, offered: 1 };
  const quests = questsOf(record).sort((a, b) => order[a.state] - order[b.state]
    || DIFFICULTIES.indexOf(b.difficulty) - DIFFICULTIES.indexOf(a.difficulty) || a.title.localeCompare(b.title));
  const columns = [{ key: "difficulty", kind: "text" }, { key: "miles", kind: "num" }, { key: "reward", kind: "gp" }, { key: "item", kind: "text" }];
  const rows = quests.map(q => {
    const parts = [typeLabel(q.type), t("Quests.From", { giver: q.giver }), placeText(q),
      q.state === "offered" ? t("Quests.State.offered", { turn: q.deadline }) : t("Quests.State.accepted", { turn: q.acceptedTurn ?? 0 })];
    if (isGM && q.state === "accepted" && !q.pin) parts.push(t("Quests.NotPinned"));
    const buttons = [];
    const b = (action, op, icon, tip, cls = "") => buttons.push({ action, op, icon, tip: t(tip), cls });
    if (q.state === "offered" && mine) {
      b("questOp", "accept", "fa-check", "Quests.Accept", "dxpb-ok");
      b("questOp", "decline", "fa-xmark", "Quests.Decline");
    }
    if (q.state === "accepted") {
      if (isGM) {
        b("questEnd", "completed", "fa-trophy", "Quests.Complete", "dxpb-ok");
        b("questEnd", "failed", "fa-skull", "Quests.Fail");
      }
      if (mine) b("questOp", "abandon", "fa-flag", "Quests.Abandon");
    }
    if (isGM) {
      b("questPin", null, q.pin ? "fa-location-dot" : "fa-location-crosshairs", q.pin ? "Quests.ShowPin" : "Quests.PinIt");
      b("questEnd", "removed", "fa-trash", "Quests.Remove");
    }
    const raw = [difficultyLabel(q.difficulty), q.place?.distance ?? 0, q.reward?.gold ?? 0, q.reward?.itemChance ? `${q.reward.itemChance}%` : "—"];
    return { id: q.id, state: q.state, name: q.title, brief: q.brief, subtitle: parts.filter(Boolean).join(" · "), buttons,
      icon: typeIcon(q.type), difficulty: q.difficulty, raw, cells: raw.map((v, i) => ({ value: fmtValue(columns[i].kind, v) })) };
  });
  const taken = rows.filter(r => r.state === "accepted");
  const offered = rows.length - taken.length;
  const slots = Math.max(0, (R.questSlots ?? 9) - taken.length);
  const out = {
    rows, cols: columns.length, count: rows.length, needGuild: level <= 0, isGM,
    columns: columns.map(c => ({ key: c.key, label: t(`Quests.Col.${c.key}`) })),
    totals: columns.map(c => ({ value: c.key === "reward" ? gp(taken.reduce((n, r) => n + (r.raw[2] || 0), 0)) : "" })),
    summary: [t("Quests.Sum", { level, offered, taken: taken.length })],
    lastRoll: record.questRoll ? t("Quests.LastRoll", { turn: record.questRoll.turn ?? 0, n: record.questRoll.count ?? 0 }) : ""
  };
  if (isGM && level > 0) {
    const scale = bastionScale(record, { rules: R, catalog: C });
    const p = questOdds(scale, level, R);
    const o = oddsSummary(slots, p);
    out.odds = t("Quests.Odds", { size: Math.round(scale * 100), slots, pct: Math.round(p * 100), ...o });
  }
  return out;
}

/**
 * The dnd5e special facilities defined in this world (world items and Item compendiums), for the Projects catalog:
 * each with the owners that can take it now. Basic facilities aren't listed: the Bastion's rooms are those.
 */
export async function systemFacilityCatalog({ record, isGM, actorId = null, filter = "" }) {
  const found = new Map();
  const add = (uuid, name, img, sys) => {
    if (sys?.type?.value !== "special") return;
    // One entry per facility and level: a level-5 and a level-17 variant of one name both stay, so each owner finds the one they can take.
    const key = `${sys.type.subtype ?? ""}|${name}|${Number(sys.level) || 0}`;
    if (!found.has(key)) found.set(key, { uuid, name, img, level: Number(sys.level) || 0, subtype: sys.type.subtype ?? "", free: !!sys.free });
  };
  // Only the world facilities this user may see (a GM-private one keeps its name to itself).
  for (const i of game.items ?? []) if (i.type === "facility" && i.testUserPermission(game.user, "LIMITED")) add(i.uuid, i.name, i.img, i.system);
  for (const pack of game.packs ?? []) {
    if (pack.documentName !== "Item" || pack.visible === false) continue;
    // The index Foundry loaded at start has every entry's type: only packs with facilities are asked for more fields.
    if (!pack.index?.some?.(e => e.type === "facility")) continue;
    try {
      const index = await pack.getIndex({ fields: ["system.type", "system.level", "system.free"] });
      for (const e of index) if (e.type === "facility") add(e.uuid ?? `Compendium.${pack.collection}.Item.${e._id}`, e.name, e.img, e.system);
    } catch (err) {
      console.warn(`${MODULE_ID} | facility index of ${pack.collection}`, err);
    }
  }
  const owners = ownerActors(record).filter(a => a.type === "character" && (isGM || a.isOwner))
    .sort((a, b) => (b.id === actorId) - (a.id === actorId));
  const text = filter.toLowerCase();
  return [...found.values()].filter(x => !text || x.name.toLowerCase().includes(text)).map(x => {
    const checks = owners.map(a => ({ a, check: canTakeFacility(who(a), x, slotTable()) }));
    const able = checks.filter(c => c.check.ok).map(c => ({ id: c.a.id, name: c.a.name }));
    const why = checks.length ? takeReason(checks[0].check, x.level) : t("Fac.Need.Owner");
    return { ...x, system: true, section: sectionOfFacility({ type: "special", subtype: x.subtype }), owners: able,
      ok: able.length > 0, missing: able.length ? "" : why, summary: t("Fac.SysSummary", { level: x.level }) };
  }).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
}

