/**
 * The expansion catalog. Pure data, editable by the GM through world-setting overrides (see core/catalog.js).
 *
 * unit:  "flat"   one-off building, cost/days as given
 *        "sized"  Cramped / Roomy / Vast, cost and days are arrays of three
 *        "square" per 5-ft square of wall (count chosen when planned)
 *        "mile"   per mile of road (count chosen when planned)
 *        "each"   several of the same (count chosen, up to max)
 * tiers: buildings that can be upgraded; tier 1 is the first build, later tiers are upgrade projects.
 *        Each tier's effects ADD to the earlier tiers' effects. For "square" entries (the wall) a tier's cost and
 *        days are per square, times the wall's length; a tier's `material` replaces the expansion's.
 * legacy: kept only so old Bastions still read; can't be planned (folded into another expansion's tiers).
 * once:   a ring round the grounds that is built only once (the wall, the spike barricade).
 * requires: { features: [ids, all needed], anyFeature: [ids, one needed], check: [named checks, see core/catalog.js] }
 * effects: stat deltas (see core/stats.js for every key). For "sized" entries a value can be an array of three.
 * room:  the dnd5e basic facility subtype created on the owners' sheet when the room is finished.
 * material: "stone" | "timber" | "magic" for resource discounts.
 * dmg: true when the price is the DMG's own (rooms, enlarging, stone walls); the rest is this module's design.
 */

const SIZED_COST = [500, 1000, 3000];
const SIZED_DAYS = [20, 45, 125];

export const GROUPS = {
  rooms: "Rooms",
  fortifications: "Fortifications",
  supplies: "Supplies and infrastructure",
  access: "Access and travel",
  trade: "Trade and income",
  staff: "Staff and prestige",
  arcane: "Communication and arcane"
};

const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
/** The most levels an industry (brewery, charter, mine, quarry) can reach. */
export const MAX_LEVELS = 10;

/**
 * An industry's levels: the named tiers first, then the last name with a number up to MAX_LEVELS. Each further level
 * costs x1.6 and takes x1.1 the one before, and adds `more` (a bit more yield, and more workers to house and feed).
 */
export function levels(named, more, max = MAX_LEVELS) {
  const out = named.map(x => ({ ...x }));
  const last = named.at(-1);
  for (let i = out.length; i < max; i++) {
    const prev = out[i - 1];
    out.push({ label: `${last.label} ${ROMAN[i + 1]}`, cost: Math.round(prev.cost * 1.6 / 25) * 25,
      days: Math.round(prev.days * 1.1), effects: { ...more } });
  }
  return out;
}

export const EXPANSIONS = [
  /* ---------------- Rooms (DMG basic facilities) ---------------- */
  { id: "bedroom", group: "rooms", name: "Bedroom", unit: "sized", dmg: true, cost: SIZED_COST, days: SIZED_DAYS, room: "bedroom",
    effects: { housing: [4, 12, 30] }, summary: "Beds for the household and staff." },
  { id: "dining-room", group: "rooms", name: "Dining Room", unit: "sized", dmg: true, cost: SIZED_COST, days: SIZED_DAYS, room: "diningRoom",
    effects: { comfort: [0, 1, 2] }, summary: "Shared meals lift spirits." },
  { id: "parlor", group: "rooms", name: "Parlor", unit: "sized", once: true, dmg: true, cost: SIZED_COST, days: SIZED_DAYS, room: "parlor",
    effects: { renown: [0, 1, 2] }, summary: "A place to receive guests of standing." },
  { id: "courtyard", group: "rooms", name: "Courtyard", unit: "sized", once: true, dmg: true, cost: SIZED_COST, days: SIZED_DAYS, room: "courtyard",
    effects: { courtyard: [1, 2, 3] }, summary: "Open ground inside the walls; Roomy or larger fits a Training Yard." },
  { id: "kitchen", group: "rooms", name: "Kitchen", unit: "sized", dmg: true, cost: SIZED_COST, days: SIZED_DAYS, room: "kitchen",
    effects: { kitchen: [30, 80, 200] }, summary: "Feeds the people living here; needed for an Inn or Great Hall." },
  { id: "storage", group: "rooms", name: "Storage", unit: "sized", dmg: true, cost: SIZED_COST, days: SIZED_DAYS, room: "storage",
    effects: { foodStock: [1000, 4000, 9000] }, summary: "Room for food and goods." },

  /* ---------------- Fortifications ---------------- */
  { id: "wall", group: "fortifications", name: "Wall", unit: "square", once: true, cost: 50, days: 2, material: "timber",
    effects: { wall: "palisade" },
    tiers: [
      { label: "Palisade", cost: 50, days: 2, material: "timber", effects: { wall: "palisade" } },
      { label: "Stone wall", cost: 250, days: 10, material: "stone", effects: { wall: "stone" } },
      { label: "Reinforced stone wall", cost: 125, days: 4, material: "stone", effects: { wall: "reinforced" } },
      { label: "Wall walk and crenellations", cost: 25, days: 1, material: "stone", effects: { defenseMult: 1.05, wallWalk: true } }
    ],
    summary: "A wall all round the grounds, built as a timber palisade (closed all round: garrison x2, Integrity 40) and upgraded in place: a 20 ft stone wall (x4, Integrity 120, DMG attacks roll 2 fewer dice), reinforced (x5, Integrity 200), then a wall walk with crenellations (defense x1.05). Each step is priced per square along the whole wall." },
  { id: "spike-barricade", group: "fortifications", name: "Spike Barricade", unit: "square", once: true, cost: 15, days: 1,
    material: "timber", requires: { features: ["wall"] }, effects: { defenseMult: 1.05, lightCut: 10 },
    summary: "Sharpened stakes along the foot of the wall, outside it and inside any ditch or moat: defense x1.05, light engines -10 %. Lengthened with the wall when the grounds grow." },
  // Old separate wall projects: existing Bastions fold them into the Wall's tiers (see foldLegacyWalls).
  { id: "palisade", group: "fortifications", name: "Palisade", unit: "square", cost: 50, days: 2, material: "timber",
    legacy: true, effects: { wall: "palisade" }, summary: "Now the Wall's first step." },
  { id: "stone-wall", group: "fortifications", name: "Stone Wall", unit: "square", dmg: true, cost: 250, days: 10, material: "stone",
    legacy: true, effects: { wall: "stone" }, summary: "Now a Wall upgrade." },
  { id: "reinforce-wall", group: "fortifications", name: "Reinforce Stone Wall", unit: "square", cost: 125, days: 4, material: "stone",
    legacy: true, effects: { wall: "reinforced" }, summary: "Now a Wall upgrade." },
  { id: "wall-walk", group: "fortifications", name: "Wall Walk and Crenellations", unit: "square", cost: 25, days: 1,
    legacy: true, effects: { defenseMult: 1.05, wallWalk: true }, summary: "Now a Wall upgrade." },
  { id: "gatehouse", group: "fortifications", name: "Gatehouse", unit: "flat", cost: 2500, days: 60, material: "stone",
    requires: { check: ["anyWall"] }, effects: { defenseMult: 1.15, integrity: 30, security: 1 }, summary: "A fortified gate." },
  { id: "barbican", group: "fortifications", name: "Barbican", unit: "flat", cost: 4400, days: 90, material: "stone",
    requires: { features: ["gatehouse"] }, effects: { defenseMult: 1.1, integrity: 20 }, summary: "An outer gate in front of the gatehouse." },
  { id: "portcullis", group: "fortifications", name: "Portcullis and Murder Holes", unit: "flat", cost: 750, days: 20,
    requires: { features: ["gatehouse"] }, effects: { defenseMult: 1.1 }, summary: "Iron gates and holes to drop things through." },
  { id: "drawbridge", group: "fortifications", name: "Drawbridge", unit: "flat", cost: 1000, days: 20,
    requires: { features: ["gatehouse"], anyFeature: ["dry-ditch", "wet-moat"] }, effects: { lightCut: 25 },
    summary: "Rams can't reach the gate: light engine damage -25 %." },
  { id: "arrow-slits", group: "fortifications", name: "Arrow Slits and Hoardings", unit: "flat", cost: 500, days: 14,
    requires: { check: ["anyWall"] }, effects: { defenseMult: 1.1 }, summary: "Defenders shoot from cover." },
  { id: "watchtower", group: "fortifications", name: "Watchtower", unit: "each", max: 4, cost: 1250, days: 45, material: "stone",
    effects: { defensePct: 5, integrity: 5, security: 1, concealment: -1 }, summary: "Sees trouble coming; defense +5 % each." },
  { id: "dry-ditch", group: "fortifications", name: "Dry Ditch", unit: "flat", cost: 1900, days: 60,
    effects: { defenseMult: 1.1, noSapping: true }, summary: "A deep ditch around the walls." },
  { id: "wet-moat", group: "fortifications", name: "Wet Moat", unit: "flat", cost: 5000, days: 120,
    requires: { check: ["moatWater"] }, effects: { defenseMult: 1.2, lightHalve: true, noSapping: true },
    summary: "Water all round: defense x1.2, light engines do half damage." },
  { id: "ballista", group: "fortifications", name: "Ballista Emplacement", unit: "each", max: 4, cost: 950, days: 14, upkeep: 1,
    requires: { check: ["anyWall"] }, effects: { engineCut: 10, garrison: 2 }, summary: "Engine damage -10 % each, Garrison +2 each." },
  { id: "postern", group: "fortifications", name: "Postern Tunnel", unit: "flat", cost: 1500, days: 40,
    effects: { siegeFood: 1.5, postern: true }, summary: "A secret way in and out: siege food x1.5, envoys get through a siege." },
  { id: "lesser-wards", group: "fortifications", name: "Lesser Wards", unit: "flat", cost: 3100, days: 21, material: "magic",
    effects: { wards: 25, security: 1 }, summary: "Glyphs and alarms: magical siege damage -25 %." },
  { id: "greater-wards", group: "fortifications", name: "Greater Wards", unit: "flat", cost: 18750, days: 60, material: "magic",
    requires: { features: ["lesser-wards"] }, effects: { wards: 25, security: 1, noScrying: true },
    summary: "Magical damage -50 % in total; no scrying or teleporting in or out." },

  /* ---------------- Supplies and infrastructure ---------------- */
  { id: "granary", group: "supplies", name: "Granary", unit: "sized", cost: [625, 1250, 3750], days: SIZED_DAYS, room: "storage",
    effects: { foodStock: [2000, 6000, 15000] }, summary: "Stores grain for lean times and sieges." },
  { id: "well", group: "supplies", name: "Well", unit: "flat", cost: 500, days: 15,
    requires: { check: ["wellSite"] }, effects: { waterUnlimited: true }, summary: "Unlimited water inside the walls." },
  { id: "deep-well", group: "supplies", name: "Deep Well", unit: "flat", cost: 1900, days: 45,
    requires: { check: ["rockSite"] }, effects: { waterUnlimited: true }, summary: "Bored through rock: unlimited water." },
  { id: "cistern", group: "supplies", name: "Cistern", unit: "flat", cost: 1000, days: 30,
    effects: { cistern: 3000 }, summary: "3,000 person-days of water for a siege." },
  { id: "smokehouse", group: "supplies", name: "Smokehouse and Salt Store", unit: "flat", cost: 375, days: 10,
    effects: { foodStockPct: 25 }, summary: "Food keeps longer: food stock capacity +25 %." },
  { id: "kitchen-garden", group: "supplies", name: "Kitchen Garden", unit: "flat", cost: 500, days: 30,
    requires: { check: ["notUnderground"] }, effects: { foodPerDay: 23 },
    tiers: [
      { label: "Kitchen garden", cost: 500, days: 30, effects: { foodPerDay: 23 } },
      { label: "Walled garden", cost: 875, days: 30, effects: { foodPerDay: 15 } },
      { label: "Terraced gardens", cost: 1500, days: 45, effects: { foodPerDay: 23 } }
    ],
    summary: "Vegetables inside the walls: +23 food a day, more with each upgrade." },
  { id: "greenhouse", group: "supplies", name: "Greenhouse", unit: "flat", cost: 2500, days: 60,
    requires: { check: ["notUnderground"] }, effects: { foodPerDay: 30 },
    tiers: [
      { label: "Greenhouse", cost: 2500, days: 60, effects: { foodPerDay: 30 } },
      { label: "Glass gardens", cost: 4000, days: 60, effects: { foodPerDay: 30 } },
      { label: "Orangery", cost: 6500, days: 90, effects: { foodPerDay: 38, comfort: 1 } }
    ],
    summary: "Glass and braziers: food grown inside the walls all year, and through a siege." },
  { id: "orchard", group: "supplies", name: "Orchard", unit: "flat", cost: 1250, days: 180,
    requires: { check: ["farmland"] }, effects: { foodFarm: 38, comfort: 1, income: 5 },
    tiers: [
      { label: "Orchard", cost: 1250, days: 180, effects: { foodFarm: 38, comfort: 1, income: 5 } },
      { label: "Fruit groves", cost: 2000, days: 120, effects: { foodFarm: 38, income: 5 } },
      { label: "Cider estate", cost: 3500, days: 180, effects: { foodFarm: 45, income: 10 } }
    ],
    summary: "Fruit trees: +38 food a day, +5 GP a turn; upgrades plant more." },
  { id: "fields", group: "supplies", name: "Fields and Tenant Farms", unit: "flat", cost: 2500, days: 90,
    requires: { check: ["farmland"] }, effects: { foodFarm: 150, income: 15 },
    tiers: [
      { label: "Tenant farms", cost: 2500, days: 90, effects: { foodFarm: 150, income: 15 } },
      { label: "Estate farms", cost: 3750, days: 60, effects: { foodFarm: 75, income: 15 } },
      { label: "Great estate", cost: 6250, days: 90, effects: { foodFarm: 150, income: 25 } }
    ],
    summary: "Farmland worked by tenants. Upgrades grow food and rent." },
  { id: "livestock", group: "supplies", name: "Livestock Pens", unit: "flat", cost: 750, days: 20,
    effects: { foodFarm: 30, income: 8 },
    tiers: [
      { label: "Livestock pens", cost: 750, days: 20, effects: { foodFarm: 30, income: 8 } },
      { label: "Dairy and piggery", cost: 1500, days: 30, effects: { foodFarm: 38, income: 8 } },
      { label: "Cattle ranch", cost: 3000, days: 45, effects: { foodFarm: 60, income: 15 } }
    ],
    summary: "+30 food a day and animals to sell; upgrades raise bigger herds." },
  { id: "fishery", group: "supplies", name: "Fishery", unit: "flat", cost: 1000, days: 30,
    requires: { check: ["fishing"] }, effects: { foodOutside: 45, income: 5 },
    tiers: [
      { label: "Fishery", cost: 1000, days: 30, effects: { foodOutside: 45, income: 5 } },
      { label: "Fish weirs", cost: 1750, days: 30, effects: { foodOutside: 38 } },
      { label: "Fishing fleet", cost: 3500, days: 60, effects: { foodOutside: 60, income: 15 } }
    ],
    summary: "Boats, nets and weirs on the river, lake or sea: +45 food a day." },
  { id: "mill", group: "supplies", name: "Mill", unit: "flat", cost: 1900, days: 60,
    requires: { features: ["fields"], check: ["millSite"] }, effects: { farmMult: 1.5, income: 15 }, summary: "Field output x1.5, +15 GP a turn." },
  { id: "hunting-lodge", group: "supplies", name: "Hunting Lodge", unit: "flat", cost: 875, days: 25,
    requires: { check: ["game"] }, effects: { foodOutside: 30, income: 5, renown: 1 }, summary: "+30 food a day, +5 GP a turn from hides and furs, Renown +1." },
  { id: "hunters-guild", group: "supplies", name: "Hunters' Guild", unit: "flat", cost: 1500, days: 30,
    requires: { check: ["notUnderground"] }, effects: { foodOutside: 38, income: 8, workers: 4 },
    tiers: [
      { label: "Hunters' guild", cost: 1500, days: 30, effects: { foodOutside: 38, income: 8, workers: 4 } },
      { label: "Trappers' and rangers' lodge", cost: 2500, days: 45, effects: { foodOutside: 38, income: 12, workers: 3 } },
      { label: "Great hunt", cost: 4500, days: 60, effects: { foodOutside: 60, income: 25, renown: 1, workers: 4 } }
    ],
    summary: "Hunters and trappers who range far into the wilds, game or not: +38 food a day and +8 GP a turn in pelts, much more upgraded." },
  { id: "highland-herds", group: "supplies", name: "Highland Herds", unit: "flat", cost: 1250, days: 30,
    requires: { check: ["highland"] }, effects: { foodOutside: 30, income: 6 },
    tiers: [
      { label: "Goat and sheep herds", cost: 1250, days: 30, effects: { foodOutside: 30, income: 6 } },
      { label: "Summer pastures", cost: 2000, days: 30, effects: { foodOutside: 30, income: 6 } },
      { label: "Drovers' station", cost: 3500, days: 45, effects: { foodOutside: 45, income: 10 } }
    ],
    summary: "Goats and hardy sheep on the slopes: milk, cheese and meat where nothing grows. Hills, mountains or barren land." },
  { id: "mushroom-cellars", group: "supplies", name: "Mushroom Cellars", unit: "flat", cost: 1000, days: 30,
    effects: { foodPerDay: 18 },
    tiers: [
      { label: "Mushroom cellars", cost: 1000, days: 30, effects: { foodPerDay: 18 } },
      { label: "Deep cellars", cost: 1750, days: 30, effects: { foodPerDay: 18 } },
      { label: "Fungus caverns", cost: 3000, days: 45, effects: { foodPerDay: 27 } }
    ],
    summary: "Mushrooms on straw and logs under the keep: food inside the walls anywhere, even underground or in a siege." },
  /* Food where farms fail: each needs the site that it makes up for. */
  { id: "fungus-farms", group: "supplies", name: "Fungus Farms", unit: "flat", cost: 1500, days: 30,
    requires: { check: ["underground"] }, effects: { foodPerDay: 60, income: 10, workers: 4 },
    tiers: [
      { label: "Fungus farms", cost: 1500, days: 30, effects: { foodPerDay: 60, income: 10, workers: 4 } },
      { label: "Spore galleries", cost: 2500, days: 45, effects: { foodPerDay: 60, income: 15, workers: 3 } },
      { label: "Deep fungus forest", cost: 4500, days: 60, effects: { foodPerDay: 90, income: 25, workers: 4 } }
    ],
    summary: "Great beds of edible fungus in the dark caverns: food inside the walls, even in a siege. Underground only." },
  { id: "cavern-fish-pools", group: "supplies", name: "Cavern Fish Pools", unit: "flat", cost: 1250, days: 30,
    requires: { check: ["underground"] }, effects: { foodPerDay: 30, income: 5 },
    tiers: [
      { label: "Cavern fish pools", cost: 1250, days: 30, effects: { foodPerDay: 30, income: 5 } },
      { label: "Underground lake fishery", cost: 2500, days: 45, effects: { foodPerDay: 40, income: 10 } }
    ],
    summary: "Blind white fish bred in still underground pools: food inside the walls. Underground only." },
  { id: "oasis-gardens", group: "supplies", name: "Oasis Gardens", unit: "flat", cost: 1500, days: 30,
    requires: { check: ["dryLand", "anyWater"] }, effects: { foodPerDay: 45, income: 10, comfort: 1 },
    tiers: [
      { label: "Oasis gardens", cost: 1500, days: 30, effects: { foodPerDay: 45, income: 10, comfort: 1 } },
      { label: "Date palm groves", cost: 2500, days: 45, effects: { foodPerDay: 45, income: 15 } },
      { label: "Garden of the oasis", cost: 4500, days: 60, effects: { foodPerDay: 60, income: 25, renown: 1 } }
    ],
    summary: "Shade, channels and date palms round the Bastion's water: food inside the walls in desert or arid land." },
  { id: "sealing-camp", group: "supplies", name: "Ice Fishers' and Sealers' Camp", unit: "flat", cost: 1250, days: 30,
    requires: { check: ["frozen"] }, effects: { foodOutside: 45, income: 10, workers: 4 },
    tiers: [
      { label: "Ice fishers' camp", cost: 1250, days: 30, effects: { foodOutside: 45, income: 10, workers: 4 } },
      { label: "Sealers' station", cost: 2250, days: 45, effects: { foodOutside: 45, income: 15, workers: 3 } },
      { label: "Whalers' and sealers' haven", cost: 4000, days: 60, effects: { foodOutside: 60, income: 30, workers: 4 } }
    ],
    summary: "Holes in the ice, seal hunts and drying racks: food and oil in cold and arctic lands." },
  { id: "eel-weirs", group: "supplies", name: "Eel Weirs and Rice Paddies", unit: "flat", cost: 1250, days: 30,
    requires: { check: ["swampland"] }, effects: { foodOutside: 45, income: 10, workers: 4 },
    tiers: [
      { label: "Eel weirs", cost: 1250, days: 30, effects: { foodOutside: 45, income: 10, workers: 4 } },
      { label: "Rice paddies", cost: 2250, days: 45, effects: { foodOutside: 45, income: 15, workers: 3 } },
      { label: "Fen farms", cost: 4000, days: 60, effects: { foodOutside: 60, income: 30, workers: 4 } }
    ],
    summary: "Eel traps in the channels and rice in flooded paddies: food from the swamp where fields drown." },
  { id: "foragers-lodge", group: "supplies", name: "Foragers' Lodge", unit: "flat", cost: 1000, days: 20,
    requires: { check: ["hardLand", "notUnderground"] }, effects: { foodOutside: 40, income: 5, workers: 3 },
    tiers: [
      { label: "Foragers' lodge", cost: 1000, days: 20, effects: { foodOutside: 40, income: 5, workers: 3 } },
      { label: "Gatherers' guild", cost: 2000, days: 30, effects: { foodOutside: 40, income: 10, workers: 2 } },
      { label: "Wildlands provisioners", cost: 3500, days: 45, effects: { foodOutside: 50, income: 20, workers: 3 } }
    ],
    summary: "Foragers who know every root, nut, snail and bird's nest of poor land: food where fields give little." },
  { id: "workers-lodge", group: "supplies", name: "Workers' Lodge", unit: "flat", cost: 1500, days: 45,
    effects: { crews: 1, housing: 10 }, summary: "Houses a permanent building crew: +1 building crew, no upkeep." },

  /* ---------------- Access and travel ---------------- */
  { id: "clear-trail", group: "access", name: "Clear a Trail", unit: "mile", cost: 60, days: 1,
    requires: { check: ["roadBelowTrail"] }, effects: { roadTier: "trail" }, summary: "A trail to the nearest settlement (whole route)." },
  { id: "build-road", group: "access", name: "Build a Road", unit: "mile", cost: 250, days: 3,
    requires: { check: ["roadTrail"] }, effects: { roadTier: "road" }, summary: "A proper road to the nearest settlement." },
  { id: "pave-road", group: "access", name: "Pave the Road", unit: "mile", cost: 750, days: 6, material: "stone",
    requires: { check: ["roadUnpaved"] }, effects: { roadTier: "highway" }, summary: "A paved highway." },
  { id: "timber-bridge", group: "access", name: "Timber Bridge", unit: "flat", cost: 1900, days: 30, material: "timber",
    requires: { check: ["riverRoute"] }, effects: { accessibility: 1 }, summary: "Accessibility +1." },
  { id: "stone-bridge", group: "access", name: "Stone Bridge", unit: "flat", cost: 6250, days: 90, material: "stone",
    requires: { features: ["timber-bridge"] }, effects: { accessibility: 1 }, summary: "Accessibility +1 more." },
  { id: "pier", group: "access", name: "Pier", unit: "flat", cost: 1900, days: 45,
    requires: { check: ["pierWater"] }, effects: { accessibility: 2, merchant: 5 }, summary: "Boats can land: Accessibility +2." },
  { id: "harbor", group: "access", name: "Harbor", unit: "flat", cost: 10000, days: 180, upkeep: 5,
    requires: { features: ["pier"], check: ["harborWater"] }, effects: { accessibility: 2, exotic: true, income: 20, incomeAccess: true },
    tiers: [
      { label: "Harbor", cost: 10000, days: 180, effects: { accessibility: 2, exotic: true, income: 20, incomeAccess: true } },
      { label: "Trading port", cost: 15000, days: 180, effects: { income: 60, merchantTier: 1 } }
    ],
    summary: "Sea or river trade. Exotic traders, income that grows with Accessibility." },
  { id: "waystation", group: "access", name: "Waystation", unit: "flat", cost: 1250, days: 40, upkeep: 2,
    requires: { check: ["roadRoad"] }, effects: { accessibility: 1, renown: 1, relay: true, income: 5 }, summary: "Relay riders, Accessibility +1." },
  { id: "caravan-depot", group: "access", name: "Caravan Depot", unit: "flat", cost: 2000, days: 30,
    requires: { check: ["landlocked"] }, effects: { accessibility: 2, merchant: 5, income: 40 },
    tiers: [
      { label: "Caravan depot", cost: 2000, days: 30, effects: { accessibility: 2, merchant: 5, income: 40 } },
      { label: "Caravan town", cost: 4000, days: 45, effects: { accessibility: 1, merchant: 5, income: 80, exotic: true } }
    ],
    summary: "Stables, wagon sheds and a drovers' inn: overland trade for a Bastion with no river or coast. Accessibility +2; as a caravan town, exotic traders come." },
  { id: "deep-road-gate", group: "access", name: "Deep Road Gate", unit: "flat", cost: 2500, days: 45,
    requires: { check: ["underground"] }, effects: { accessibility: 2, merchant: 10, income: 20 },
    tiers: [
      { label: "Deep road gate", cost: 2500, days: 45, effects: { accessibility: 2, merchant: 10, income: 20 } },
      { label: "Deep road market", cost: 5000, days: 60, effects: { accessibility: 1, merchant: 10, income: 40, exotic: true } }
    ],
    summary: "A guarded gate onto the old tunnels under the world: traders come by the deep roads. Accessibility +2. Underground only." },
  { id: "mountain-pass-toll", group: "access", name: "Mountain Pass Toll", unit: "flat", cost: 2000, days: 40,
    requires: { check: ["mountainPass"] }, effects: { accessibility: 1, income: 40 },
    tiers: [
      { label: "Pass toll", cost: 2000, days: 40, effects: { accessibility: 1, income: 40 } },
      { label: "Pass fort and hostel", cost: 4000, days: 60, effects: { accessibility: 1, income: 60, renown: 1 } }
    ],
    summary: "The only good way through the hills or mountains, and the Bastion keeps it: tolls and a hostel. Accessibility +1." },
  { id: "coach-house", group: "access", name: "Coach House and Remounts", unit: "flat", cost: 1000, days: 20, upkeep: 1,
    effects: { mountedEnvoys: true }, summary: "Envoys ride at 40 miles a day (60 with a Waystation)." },
  { id: "hidden-approach", group: "access", name: "Hidden Approach", unit: "flat", cost: 1900, days: 30,
    requires: { check: ["roadBelowRoad"] }, effects: { concealment: 3, accessibility: -1 },
    summary: "Harder to find: Concealment +3, Accessibility -1. A road to the Bastion ends it (a trail doesn't)." },

  /* ---------------- Trade and income ---------------- */
  { id: "market-square", group: "trade", name: "Market Square", unit: "flat", cost: 3100, days: 60,
    requires: { check: ["access3"] }, effects: { merchant: 15, income: 20, incomeAccess: true },
    tiers: [
      { label: "Market square", cost: 3100, days: 60, effects: { merchant: 15, income: 20, incomeAccess: true } },
      { label: "Market hall", cost: 4400, days: 60, effects: { merchant: 5, income: 25 } },
      { label: "Market town", cost: 7500, days: 90, effects: { merchant: 5, income: 40, merchantTier: 1 } }
    ],
    summary: "Stalls and fees: every merchant who visits pays into the treasury, more with each upgrade. Each upgrade brings more traders and rent." },
  { id: "inn", group: "trade", name: "Inn", unit: "flat", cost: 3750, days: 90,
    requires: { features: ["kitchen"], check: ["access3"] }, effects: { incomeDice: "2d6*5", visitors: 10, renown: 1, rumors: true },
    tiers: [
      { label: "Inn", cost: 3750, days: 90, effects: { incomeDice: "2d6*5", visitors: 10, renown: 1, rumors: true } },
      { label: "Coaching inn", cost: 5000, days: 90, effects: { income: 25 } },
      { label: "Grand hostelry", cost: 8750, days: 120, effects: { income: 50, renown: 1 } }
    ],
    summary: "Travellers pay for beds and ale, and bring a rumor every turn." },
  { id: "brewery", group: "trade", name: "Brewery", unit: "flat", cost: 1500, days: 40,
    effects: { income: 10, innMult: 1.5, comfort: 1, workers: 4 },
    tiers: levels([{ label: "Brewery", cost: 1500, days: 40, effects: { income: 10, innMult: 1.5, comfort: 1, workers: 4 } }],
      { income: 14, workers: 3 }),
    summary: "+10 GP a turn, Inn income x1.5. Expands to 10 levels: more ale, more brewers; pays for its brewers from level 2." },
  { id: "craftsmens-row", group: "trade", name: "Craftsmen's Row", unit: "flat", cost: 2500, days: 60,
    requires: { features: ["market-square"] }, effects: { income: 25, craftedSale: 10 },
    tiers: [
      { label: "Craftsmen's row", cost: 2500, days: 60, effects: { income: 25, craftedSale: 10 } },
      { label: "Guild street", cost: 4400, days: 60, effects: { income: 35 } },
      { label: "Artisans' quarter", cost: 7500, days: 90, effects: { income: 60, craftedSale: 10 } }
    ],
    summary: "Workshops for rent; crafted goods sell for more." },
  { id: "warehouse", group: "trade", name: "Warehouse", unit: "flat", cost: 1250, days: 45,
    effects: { merchantStock: 1.5 }, summary: "Merchant stock x1.5." },
  { id: "merchant-charter", group: "trade", name: "Merchant Charter", unit: "flat", cost: 1250, days: 14,
    requires: { features: ["market-square"] }, effects: { merchantTier: 1, workers: 2 },
    tiers: levels([{ label: "Merchant charter", cost: 1250, days: 14, effects: { merchantTier: 1, workers: 2 } }],
      { merchant: 3, income: 12, workers: 2 }),
    summary: "Better traders come: merchant tier +1. Expands to 10 levels: more traders and fees, more clerks." },
  { id: "tollgate", group: "trade", name: "Tollgate", unit: "flat", cost: 625, days: 10,
    requires: { check: ["roadRoad", "access4"] }, effects: { tollPerAccess: 5, renown: -1 }, summary: "+5 GP a turn per Accessibility point." },
  { id: "lumber-camp", group: "trade", name: "Lumber Camp", unit: "flat", cost: 1000, days: 30,
    requires: { check: ["timber"] }, effects: { income: 5, timberDiscount: 0.8, palisadeTime: 0.5 },
    tiers: [
      { label: "Lumber camp", cost: 1000, days: 30, effects: { income: 5, timberDiscount: 0.8, palisadeTime: 0.5 } },
      { label: "Sawmill", cost: 2500, days: 45, effects: { income: 15 } }
    ],
    summary: "Timber projects cost x0.8; the sawmill sells planks. Income x2 while no timber project is under way." },
  { id: "quarry", group: "trade", name: "Quarry", unit: "flat", cost: 3750, days: 90,
    requires: { check: ["stone"] }, effects: { income: 15, stoneDiscount: 0.8, workers: 6 },
    tiers: levels([
      { label: "Quarry", cost: 3750, days: 90, effects: { income: 15, stoneDiscount: 0.8, workers: 6 } },
      { label: "Stoneworks", cost: 6250, days: 90, effects: { income: 35, workers: 6 } }
    ], { income: 20, workers: 5 }),
    summary: "Stone projects cost x0.8; cut stone sells, x2 while no stone project is under way. Expands to 10 levels: more stone, more quarrymen." },
  { id: "mine", group: "trade", name: "Mine", unit: "flat", cost: 7500, days: 150, upkeep: 5,
    requires: { check: ["ore"] }, effects: { incomeDice: "3d6*10", concealment: -1, workers: 12 },
    tiers: levels([
      { label: "Mine", cost: 7500, days: 150, effects: { incomeDice: "3d6*10", concealment: -1, workers: 12 } },
      { label: "Deep mine", cost: 12500, days: 150, effects: { incomeDice: "3d6*10", workers: 8 } },
      { label: "Mining company", cost: 20000, days: 200, effects: { incomeDice: "4d6*10", upkeep: 5, workers: 10 } }
    ], { incomeDice: "1d6*10", workers: 8 }),
    summary: "Ore or gems (gems pay a quarter more). Big income, some risk. Expands to 10 levels: deeper shafts, more miners." },
  { id: "caravanserai", group: "trade", name: "Caravanserai", unit: "flat", cost: 3000, days: 60,
    requires: { check: ["dryLand"] }, effects: { accessibility: 1, merchant: 10, income: 40, visitors: 5 },
    tiers: [
      { label: "Caravanserai", cost: 3000, days: 60, effects: { accessibility: 1, merchant: 10, income: 40, visitors: 5 } },
      { label: "Grand caravanserai", cost: 6000, days: 90, effects: { income: 60, renown: 1, exotic: true } }
    ],
    summary: "A walled inn for desert caravans, with wells, stalls and storerooms: tolls, trade and travellers. Desert or arid land." },
  { id: "fur-trading-lodge", group: "trade", name: "Fur Trading Lodge", unit: "flat", cost: 2000, days: 40,
    requires: { check: ["frozen"] }, effects: { income: 50, merchant: 5, workers: 3 },
    tiers: [
      { label: "Fur trading lodge", cost: 2000, days: 40, effects: { income: 50, merchant: 5, workers: 3 } },
      { label: "Fur company", cost: 4500, days: 60, effects: { income: 70, workers: 3 } }
    ],
    summary: "Trappers bring their furs to be graded, baled and sold south: a cold land's trade. Cold or arctic." },
  { id: "peat-cutters", group: "trade", name: "Peat Cutters", unit: "flat", cost: 1500, days: 30,
    requires: { check: ["swampland"] }, effects: { income: 50, workers: 4 },
    tiers: [
      { label: "Peat cutters", cost: 1500, days: 30, effects: { income: 50, workers: 4 } },
      { label: "Peat and reed works", cost: 3500, days: 45, effects: { income: 70, workers: 3 } }
    ],
    summary: "Peat cut and dried for fuel, reeds for thatch and baskets: the swamp's trade." },
  { id: "crystal-galleries", group: "trade", name: "Crystal Galleries", unit: "flat", cost: 3000, days: 60,
    requires: { check: ["underground"] }, effects: { income: 40, renown: 1, visitors: 5 },
    tiers: [
      { label: "Crystal galleries", cost: 3000, days: 60, effects: { income: 40, renown: 1, visitors: 5 } },
      { label: "Hall of glowing stone", cost: 6000, days: 90, effects: { income: 60, comfort: 1 } }
    ],
    summary: "Caverns of crystal and glowing stone that visitors pay to see, and artists to work in. Underground only." },
  { id: "horse-breeders", group: "trade", name: "Horse Breeders' Ranch", unit: "flat", cost: 2000, days: 40,
    requires: { check: ["plainsLand"] }, effects: { income: 40, mountedEnvoys: true, workers: 3 },
    tiers: [
      { label: "Horse breeders' ranch", cost: 2000, days: 40, effects: { income: 40, mountedEnvoys: true, workers: 3 } },
      { label: "Stud farm", cost: 4500, days: 60, effects: { income: 60, renown: 1, workers: 3 } }
    ],
    summary: "Horses bred and broken on the open plains, sold to riders, carters and knights. Plains only." },
  { id: "townhouses", group: "trade", name: "Townhouses to Let", unit: "flat", cost: 2500, days: 45,
    requires: { check: ["urbanSite"] }, effects: { income: 50 },
    tiers: [
      { label: "Townhouses to let", cost: 2500, days: 45, effects: { income: 50 } },
      { label: "Rows of shops and houses", cost: 5000, days: 60, effects: { income: 70, accessibility: 1 } }
    ],
    summary: "Houses and shopfronts on the Bastion's street, let to townsfolk: rent every turn. In a town or city." },
  { id: "saltworks", group: "trade", name: "Saltworks", unit: "flat", cost: 2000, days: 40,
    requires: { check: ["seaside"] }, effects: { income: 40, foodStockPct: 10, workers: 3 },
    tiers: [
      { label: "Salt pans", cost: 2000, days: 40, effects: { income: 40, foodStockPct: 10, workers: 3 } },
      { label: "Saltworks", cost: 4500, days: 60, effects: { income: 60, workers: 3 } }
    ],
    summary: "Sea water dried in shallow pans: salt to sell and to keep food longer. On the coast." },
  { id: "charcoal-burners", group: "trade", name: "Charcoal Burners", unit: "flat", cost: 2000, days: 40,
    requires: { check: ["forestLand"] }, effects: { income: 40, workers: 3 },
    tiers: [
      { label: "Charcoal burners", cost: 2000, days: 40, effects: { income: 40, workers: 3 } },
      { label: "Woodcrafters' clearing", cost: 4500, days: 60, effects: { income: 60, workers: 3 } }
    ],
    summary: "Smoking clamps in the clearings, bark for tanners, bowls and staves for the market: the forest's trade. Forest only." },
  { id: "brickworks", group: "trade", name: "Brickworks", unit: "flat", cost: 2000, days: 40, material: "stone",
    requires: { check: ["noStone"] }, effects: { income: 40, stoneDiscount: 0.9, workers: 3 },
    tiers: [
      { label: "Clay pits and kilns", cost: 2000, days: 40, effects: { income: 40, stoneDiscount: 0.9, workers: 3 } },
      { label: "Brickworks", cost: 3500, days: 45, effects: { income: 50, workers: 3 } },
      { label: "Brick and tile works", cost: 6000, days: 60, effects: { income: 70, workers: 4 } }
    ],
    summary: "Where there is no stone to cut, clay is dug and fired: bricks and tiles to sell, and stone projects cost x0.9. Sells its surplus like a Quarry." },
  { id: "trading-post", group: "trade", name: "Trading Post", unit: "each", max: 5, cost: 2000, days: 45,
    effects: { tradeRoutes: 3, tradePosts: 1, income: 10, workers: 3 },
    summary: "A counting house and loading yard: trade routes need one; each handles a few routes and earns a little in fees. Build several for more." },
  { id: "trading-company", group: "trade", name: "Trading Company", unit: "flat", cost: 10000, days: 120,
    requires: { features: ["market-square"], check: ["marketTier2", "access5"] }, effects: { income: 60, incomeAccess: true, merchantTier: 1, tradeRoutes: 2 },
    tiers: [
      { label: "Trading company", cost: 10000, days: 120, effects: { income: 60, incomeAccess: true, merchantTier: 1, tradeRoutes: 2 } },
      { label: "Regional trading house", cost: 20000, days: 180, effects: { income: 120 } },
      { label: "Merchant princedom", cost: 40000, days: 240, effects: { income: 250, renown: 2 } }
    ],
    summary: "Caravans of your own. The late-game income that pays the party." },
  { id: "adventurers-guild", group: "trade", name: "Adventurers' Guild", unit: "flat", cost: 1250, days: 25,
    effects: { questBoard: 1, income: 10, workers: 2 },
    tiers: [
      { label: "Notice board and hiring desk", cost: 1250, days: 25, effects: { questBoard: 1, income: 10, workers: 2 } },
      { label: "Hiring hall", cost: 3000, days: 45, effects: { questBoard: 1, income: 14, workers: 3, renown: 1 } },
      { label: "Adventurers' guildhall", cost: 7000, days: 75, effects: { questBoard: 1, income: 16, workers: 4, renown: 1 } }
    ],
    summary: "A board where the countryside posts its troubles: the GM rolls for quests (more the larger the Bastion), and the guild's clerks take a cut of every contract." },
  { id: "strongroom", group: "trade", name: "Strongroom", unit: "flat", cost: 2500, days: 45,
    effects: { security: 2, strongroom: true }, summary: "Treasury safe from theft; letters of credit for remote payments." },

  /* ---------------- Staff and prestige ---------------- */
  { id: "servants-quarters", group: "staff", name: "Servants' Quarters", unit: "flat", cost: 1250, days: 45, room: "bedroom",
    effects: { housing: 12, comfort: 1, servantsCap: 12 }, summary: "Housing +12; hire servants (1 GP a turn each)." },
  { id: "bathhouse", group: "staff", name: "Bathhouse", unit: "flat", cost: 1500, days: 40,
    requires: { check: ["anyWater"] }, effects: { comfort: 2, bathhouse: true }, summary: "Comfort +2; a Long Rest here removes 1 extra Exhaustion level." },
  { id: "chapel", group: "staff", name: "Chapel", unit: "flat", cost: 1000, days: 30,
    effects: { comfort: 1, renown: 1, defenseMult: 1.05 }, summary: "Comfort +1, Renown +1, defense x1.05." },
  { id: "infirmary", group: "staff", name: "Infirmary", unit: "flat", cost: 1100, days: 30,
    effects: { comfort: 1, infirmary: true }, summary: "Half the defenders killed in an attack survive wounded." },
  { id: "training-yard", group: "staff", name: "Training Yard", unit: "flat", cost: 1500, days: 30,
    requires: { check: ["courtyardRoomy"] }, effects: { defenderMult: 1.25 }, summary: "Defenders count x1.25." },
  { id: "garrison-hall", group: "staff", name: "Garrison Hall", unit: "flat", cost: 2500, days: 60,
    effects: { guardsCap: 20, housing: 20 },
    tiers: [
      { label: "Garrison hall", cost: 2500, days: 60, effects: { guardsCap: 20, housing: 20 } },
      { label: "Barracks", cost: 3750, days: 60, effects: { guardsCap: 20, housing: 20 } },
      { label: "Barracks ward", cost: 5000, days: 75, effects: { guardsCap: 20, housing: 20 } },
      { label: "Citadel garrison", cost: 8000, days: 90, effects: { guardsCap: 40, housing: 40 } }
    ],
    summary: "Hire up to 20 guards (7 GP a turn each); upgrades house up to 100." },
  { id: "great-hall", group: "staff", name: "Great Hall", unit: "flat", cost: 3750, days: 125,
    requires: { features: ["kitchen"] }, effects: { renown: 2, feasts: true }, summary: "Renown +2; hold feasts." },
  { id: "guest-wing", group: "staff", name: "Guest Wing", unit: "flat", cost: 1900, days: 45,
    effects: { renown: 1, housing: 8, visitorPay: 1.5 }, summary: "Guests and refugees housed; visitors pay x1.5." },
  { id: "stewards-office", group: "staff", name: "Steward's Office", unit: "flat", cost: 1250, days: 30,
    effects: { standingOrders: true }, summary: "Standing orders run while you are away; weekly reports." },
  { id: "pleasure-gardens", group: "staff", name: "Pleasure Gardens and Statuary", unit: "flat", cost: 1900, days: 60,
    effects: { comfort: 1, renown: 1, concealment: -1 }, summary: "Comfort +1, Renown +1." },

  /* ---------------- Communication and arcane ---------------- */
  { id: "rookery", group: "arcane", name: "Rookery", unit: "flat", cost: 500, days: 15,
    effects: { rookery: true }, summary: "Messenger birds (5 GP each) fly orders home." },
  { id: "beacon-tower", group: "arcane", name: "Beacon Tower", unit: "flat", cost: 375, days: 7, upkeep: 1,
    effects: { beacon: true }, summary: "Instant preset signals, Security +1." },
  { id: "sending-station", group: "arcane", name: "Sending Stone Station", unit: "flat", cost: 625, days: 7,
    effects: { sendingStation: true }, summary: "Daily instant dispatch and reply (needs a pair of Sending Stones)." },
  { id: "scrying-pool", group: "arcane", name: "Scrying Pool", unit: "flat", cost: 7500, days: 60, material: "magic",
    effects: { scrying: true }, summary: "See the Bastion as it is, once a day." },
  { id: "arcane-lanterns", group: "arcane", name: "Arcane Lanterns", unit: "flat", cost: 1000, days: 14,
    effects: { security: 1 }, summary: "Security +1; night attacks lose surprise." }
];

/** Upgrading a room one size up (DMG). */
export const ENLARGE = {
  cramped: { to: "roomy", cost: 500, days: 25 },
  roomy: { to: "vast", cost: 2000, days: 80 }
};

export const SIZES = ["cramped", "roomy", "vast"];
export const SIZE_LABELS = { cramped: "Cramped", roomy: "Roomy", vast: "Vast" };
