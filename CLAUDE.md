# Dxcufgb's Player Bastions

FoundryVTT v13 module (id `dxcufgbs-player-bastions`), dnd5e 5.2.5+. Builds on the system's Bastion (`facility` items,
`dnd5e.bastion`); never changes the system's data shapes. No build step, no npm dependencies.

Repo `dxcufgb/FoundryVTT-player-bastions`. `main` is protected: work on `feature/<name>` branches and pull requests.
CI (`.github/workflows/ci.yml`, job "Check module") calls `dxcufgb/foundry-module-ci`; `.github/foundry-module.json`
runs `node tests/run-node.mjs` as the lint step and lists what goes into `module.zip` (`tests/`, `CLAUDE.md` and
`.push/` stay out). Release: Actions → "Release module" with the version; `CHANGELOG.md` needs a section for it.
The module id was `dxcufgbs-player-bastion` before the first release (development worlds only).
The README stays short (intro, installation, links); the user guide, settings, API, hooks and the Debug Recorder
fields live in the GitHub wiki (`FoundryVTT-player-bastions.wiki`): update the wiki page when a feature changes.

## Layout
- `scripts/data/` – pure data: `location.js` (wizard questions and effects), `structures.js`, `catalog.js` (94 expansions plus legacy wall entries,
  tiers, `levels()` / `MAX_LEVELS` for industries, `ENLARGE`), `tables.js` (dispatch methods, forces, merchant tiers, visitors, fallback events, guests, treasure),
  `rules.js` (every number, `mergeRules`), `faerun.js` (`FAERUN_PLACES`: { id, name, size, region }), `grounds.js` (grounds sizes, footprint per expansion, wall layers),
  `map-style.js` (textures by terrain, floors and furnishings by building, wall-band crops).
- `scripts/core/` – the pure engine (no Foundry globals; Node-testable): `catalog.js` (overrides, prerequisites,
  `featureEffects`, road tier), `stats.js` (`computeStats` with breakdowns), `siege.js` (holdout model, live siege day),
  `projects.js` (quote, plan, fund, transitions, refunds, progress, completion), `dispatch.js`, `visitors.js`,
  `turn.js` (`advanceTurn`), `record.js` (`createRecord`), `grounds.js` (room used, held and free; `extendGroundsBase`),
  `coins.js` (`payFromPurse`), `layout.js` (`syncLayout`: where each building stands, `record.layout`),
  `mapplan.js` (`mapPlan`: the battle map as geometry: rings, roads, furnished buildings, Foundry wall segments),
  `fullbuild.js` (`fullBuild`: everything a site allows at top tier, max guards, beds for all; `RIVER_KEEP`), `index.js` (api.core).
- `scripts/store.js` – one JournalEntry per Bastion, record in `flags.dxcufgbs-player-bastions.record`; owners' players
  get Observer; every write is a dot-path update by the responsible GM (`patchRecord`, `writeRecordKeys`).
- `scripts/context.js` – reads DMG defenders/hirelings/Armory/War Room/Teleportation Circle from the owners' facilities.
- `scripts/actions.js` – every state change, run on the GM (players relayed by `socket.js`), each re-checking rights.
- `scripts/turn-runner.js` – a turn: pure `advanceTurn`, rooms → dnd5e basic facility items, merchant stock,
  `dnd5e.bastion.advanceAllFacilities`, neglect, DMG event, restore idled facilities, summary card, `postTurn` hook.
- `scripts/events.js` – the 11 DMG events (DMG roll table if found, else module table) with decision buttons.
- `scripts/map-render.js` – paints a map plan on any 2D canvas (browser or Node); `scripts/map.js` – Foundry side:
  paint, upload to `worlds/<world>/bastions/`, create/update the scene (in the Scene folder "Bastions", `mapFolder`, flag `mapFolder`;
  `fileMaps` on ready files loose ones), replace our flagged walls, redraw hooks.
- `scripts/marker.js` – Note marker, scene distances, nearby map notes, party position, map click picker.
- `scripts/apps/` – `BastionSheet` (9 tabs), `FoundingWizard` (6 steps, also edit), `BastionDashboard`, settings apps.
  `bastion-tab.js`: `BastionTabPanel`, a frameless BastionSheet inside the dnd5e character sheet's own Bastion tab
  (under the system's name field; the system's `.contents` (defenders, facility lists) is always hidden, the Facilities
  page replaces it; `.description` shows on sub-tab "facilities" only, through the tab's `dxpb-has-bastion` /
  `dxpb-sub-facilities` classes). Its element is moved back in on every `renderCharacterActorSheet`; it stops click (on `[data-action]`), change, input and submit from reaching the sheet,
  and its controls get `form="dxpb-none"`. `showTabForOwners` wraps `CharacterActorSheet#_prepareTabsContext` so an
  owner gets the tab at any level and with the system's Bastion setting off. The system name field shows the record's
  name (players read-only; the GM's edit renames the Bastion); `syncBastionNames` (responsible GM) writes
  `system.bastion.name` on the owners. Players have no scene-control group or journal button: the sheet is their way
  in; the group sheet keeps a header rook.
- `scripts/apps/facilities-page.js` – the Facilities page context (window and sheet alike): `facilitiesPage` (defenders by kind,
  SECTIONS with summary + limit, cards for features, building projects and the owners' dnd5e facilities; a dnd5e basic
  facility made from a room (flag `featureId`) is that room's card; upgrade arrow from tiers / ENLARGE / next road step /
  `system.enlargeable`) and `systemFacilityCatalog` (special facilities in world items and compendiums whose loaded index
  has a facility; added by the `addSystemFacility` action). Pure parts in `core/sections.js` (`SYSTEM_SECTION` by dnd5e
  subtype, `specialSlots`, `canTakeFacility`). Row partial `dxpbFacilityCard` (templates/facility-card.hbs): a building is a
  row like a defender's (`.dxpb-def`: picture, name and subtitle, action buttons, stat cells, chevron). Stat columns per
  section: `SECTION_COLUMNS` / `DEFENDER_COLUMNS` (head row, a `.dxpb-cell` per column, total row; the grid's `--cols`).
  A row's name and chevron open its Codex page (`openCodex`; a warning when the pack isn't loaded); the upgrade arrow
  (`upgradeAt`, owners only) plans the project at once (`kind` upgrade / enlarge, or `road` with the next step's id).
  The Projects page has no list of built buildings: the Facilities page is that list.
- The Codex: pack `packs/codex` (JournalEntry, compiled LevelDB, committed: `.gitignore` keeps `packs/**/*.log`).
  `core/codex.js` (pure: journals, INHABITANTS, stable FNV ids `journalId`/`pageId`/`folderId`, `codexUuid`, `codexArt`)
  is shared with the builder, so the module knows every page's uuid without loading the pack. Page types
  `facility` / `inhabitant` (module.json `documentTypes`; changing them needs a server restart): `apps/codex-page.js`
  (`CodexPageData`, `CodexPageSheet` with live rows from catalog + rules via `codexRows`, `openCodex`). Source in
  `codex/` (not shipped): `entries-facilities.json`, `entries-inhabitants.json` (HTML text, our own words),
  `art-prompts.json`, `art-nodes.json` (ElevenLabs flow `1HPLljyyT4e06qNUmflb`). Rebuild with
  `node codex/build-pack.mjs <path to @foundryvtt/foundryvtt-cli/index.mjs>` (writes `codex/_source`, compiles the pack).
  Art: `assets/codex/<ref>.webp` (540×960) and `assets/codex/icons/<ref>.webp` (256 px crop of the same picture). A new
  expansion needs an entry, a prompt, its art and a rebuild (the Quench Codex test checks every page and file).
- `scripts/system-rules.js` – the system's Bastion rules (`dnd5e.bastionConfiguration`): never switched on silently;
  `postSystemRulesNotice` (responsible GM, ready) whispers the GMs one card when they are off, hidden setting
  `systemRulesNotice` ("", posted, enabled, dismissed); its Turn on sets `enabled: true, button: false`.
- `scripts/debug-recorder.js` – optional integration with Dxcufgb's Debug Recorder (`dxcufgbs-debug-recorder`, not a
  dependency): `registerDebugRecorder` (init and ready; also listens for `dxcufgbs-debug-recorder.ready` from import
  time), `crumb`, `noteError`, `ownId`. `scripts/debug-snapshot.js` – the snapshot. Breadcrumbs: every action
  (`socket.js` `runAction`: own action name, ok, ms, relayed), the module hooks (`registerDebugCrumbs` in main.js), socket
  relay and timeouts, map errors.
- Bastion effects: `core/effects.js` (pure: `EFFECT_PRESETS`, `isInside`, `resolveChange`, `cleanEffect`, `planActorEffects`),
  `scripts/bastion-effects.js` (`syncBastionEffects` / `queueEffectsSync`, responsible GM: one Active Effect per switched-on
  `record.effects.<id>` on every owner character inside, flag `bastionEffect` { entryId, effectId, stamp }; run on ready and
  on Bastion / group-member changes), `apps/effects-app.js` (`BastionEffectsApp`, GM-only list + editor). Inside:
  `record.inside.<actorId>` (`setInside` action), else `record.presence`; `setPresence` clears the marks. GM actions
  `saveBastionEffect`, `toggleBastionEffect`, `removeBastionEffect`.
- Quest Board: `core/quests.js` (pure: `bastionScale` = average share built of every building `fullBuild` allows at the
  site (cached per site), `questOdds` (rules.questOddsSmall → questOddsFull by scale, + questOddsPerLevel per guild level
  above 1), `rollBoard` (rules.questSlots places less taken quests, each filled with that chance; untaken offers replaced),
  `rollQuest` (QUEST_TYPES / QUEST_GIVERS / QUEST_PLACES in data/tables.js; difficulty from its own d100, never the size;
  gold `questGold` × `questGoldTier[levelTier]`; item chance and rarity rolled at completion by `rollItem`),
  `transitionQuest`, `wildPoint`). `record.quests.<id>` (offered → accepted; ended quests leave the record), `record.questRoll`.
  Needs the `adventurers-guild` expansion (`fx.questBoard`; workers, income a little above their cost). `advanceTurn` drops
  offers past `deadline` (`report.questsLapsed`). `scripts/quests.js`: `rollQuestsFor`, GM-only pins (a Note linked to a
  journal entry with default ownership NONE, folder flag `questFolder`, note flag `questPin`), `findQuestPoint` (wild: miles
  and direction from the marker; settlement: its map note or a note of that name on any scene), Quest Log quest, chat cards.
  `apps/quest-pin.js` (`QuestPinApp`: scene dropdown → Go to scene → location + pick the point). Actions `rollQuests`,
  `endQuest`, `pinQuest` (GM), `questOp` (owners: accept, decline, abandon). Tab "quests" (`questsPage`, facilities-page.js).
  Setting `questsEachTurn`. `scripts/items.js`: `randomMagicItem(rarity, { consumable })` (treasure events and quests).
- Place list: `scripts/gazetteer.js` (setting `places` "faerun"/"off"; hidden `placeMarks` { <placeId>: { sceneId, noteId } }).
  A place is marked by a note flagged `place` or any note of its name (`normName`, core/trade.js; `placeOfNote`) on any scene; `autoMarkPlaces`
  (responsible GM, ready and debounced on note/scene changes) remembers them. `placeSettlements(record)` feeds
  `settlementList(record, notes, places)` (key `faerun:<id>`, `source: "faerun"`, distance null unless marked on the
  marker's scene). Rolls (`tradeCandidates`, `rollPlace`) skip unknown distances; the GM's dialogs pass `{ unknown: true }`.
  Whenever the GM uses an unmarked place (wizard settlement name, Add settlement, New request) `ensurePlaceMarked` asks
  through `PlacePinApp.ask` (apps/quest-pin.js; `QuestPinApp` extends it). `requestTradeRoute` takes `distance` for one
  off the Bastion's map (blank is refused, 0 is a distance). A map note that stands for a place keeps the key
  `faerun:<id>` (`placeId` from tradeSettlements, `noteId` kept), so routes and sizes stay with the place.
  `settlementsNear` (marker.js) skips Bastion markers and quest pins. `ensurePlaceMarked` with a scene locks the pin
  dialog to it and is true only once the place stands there.
- `scripts/tests/` – `core-tests.js` (shared engine tests), `quench.js` (Quench batches + built-in runner); `tests/run-node.mjs`.

## Invariants
- **Debug Recorder**: optional; snapshot and breadcrumb data never contain names, free text, image paths or URLs:
  only counts, booleans, numbers, document ids and the module's own ids (through `ownId`). A recorder error never
  reaches the module.
- Facilities stay native dnd5e items; module data only in its flags and its own journals.
- Players never write the record; the GM side checks `canAct` / GM-only on every action.
- Room and stone-wall prices are the DMG's; everything else is this module's design. Never copy DMG text.
- The worked example (hilltop keep) must keep giving 212 / 63 / 160 / 65 and the plan's holdout table (tests check it).
- Don't name an ApplicationV2 action `tab` (Foundry reserves it); free-text inputs without a `name` must not re-render on change.
- A turn's time is `turnDueTime(record)` (last turn + turn length), not the world clock.
- Two clocks (`clockMode()` in util.js, "Bastion clock" setting): "calendar" (projects move in the turn) and "rests"
  (auto when no calendar module is active). With "rests", `dnd5e.restCompleted` → `longRest` action → `runRest`
  (turn-runner.js): `countRest` (core/rests.js, members within 30 min count once) and `workDays(record, 1)`
  (core/turn.js); the turn runs with `skipProjects` and resets `rests.sinceTurn`. World-time turns are off then.
- Build queue: `queueProject` action (owners): add (planned → queued at the end), remove (`unqueue` transition),
  up/down/first/last. Started projects drop `queuePos`; requeued ones (over the crew count) go to the head.
  Partial `dxpbQueueButtons` (templates/queue-buttons.hbs, loaded in main.js onInit).
- Map redraws go through `queueMapRefresh(entry)` (map.js): one at a time per Bastion, a request while one runs
  makes one more after. `.projectFinished` always redraws; `.postTurn` / `.restCounted` when anything completed.
- Building crews (core/crews.js): `stats.crews` = 1 + `record.garrison.crews` (hired, `hireCrews` action) + `fx.crews`
  (Workers' Lodge). A project holds `projectTeams(p)` = 1 + extraCrews only while "building". `quote()` divides days
  by the project's own crews (not the Bastion's); new crews or a new pace re-time progress with `rescaleProgress`
  (core/projects.js: same share of work left, days left rounded down, at least 1 left if unfinished). `construction` checks `canAssign` on start/resume/crews; after any
  change `startWaiting` (actions.js) runs `assignCrews`, which starts queued projects (the party's order: `queuePos`, see `queueOrder` / `nextQueuePos` / `moveInQueue`; then queuedAt; funded unless
  pay-as-you-build) and requeues the latest-started when over the count. `workDays(record, days, { crews })` goes day
  by day and reassigns after completions; the turn passes `stats.crews`, `finishProject` passes none.
- Prices (core/price.js): `priceGp(base, rules.price)` on the per-unit base price in `quote()` (and per square in
  `extendGroundsBase`, so grounds aren't priced twice). The `buildPrice` setting (fair default) sets `rules.price`,
  `crewHireCost`, `crewUpkeep` in util `rules()` unless house rules set them. Projects store `price`;
  `repriceBastion` (main.js, run from `repaceAll`) re-quotes planned/queued ones and puts surplus funding in the treasury.
- Build pace: `paceDays` (core/projects.js) applies `rules.pace` to base days inside `quote()`; the "Build pace"
  setting sets `rules().pace` unless the house rules set `pace`. DEFAULT_RULES keeps the DMG pace so the engine tests
  check DMG numbers; the module's default setting is "adventure".
- One of a kind: `once: true` (parlor, courtyard, wall, spike-barricade) is built once; `unit: "flat"` and road steps can't be
  planned twice; `roadUnpaved` closes the road once it is a highway. Road steps aren't `once` (a partial-mile road must stay open).
- Walls: no structure brings a wall. One expansion `wall` with `tiers` (palisade → stone → reinforced → wall walk;
  each tier has its own `material`), upgrades priced per square × the wall's count in `quote()`; only one wall can be
  built. `palisade`, `stone-wall`, `reinforce-wall`, `wall-walk` are `legacy: true` (not plannable, hidden);
  `foldLegacyWalls` (core/projects.js, run on ready) folds old saves into one `wall` at the highest tier
  (LEGACY_WALL_TIER), `applyCompletion` raises the existing wall for a wall/legacy build. Stats read the wall type
  from `featureEffects` (tier-aware). `once: true` rings (wall, spike-barricade) are built once and listed in WALL_LAYERS so extensions lengthen them.
  Map: wall ring at 1 square out, spikes at 2, ditch or moat at `moatD` 4.
- `record.mapGround` (MAP_GROUNDS in data/map-style.js) overrides the map's ground, bailey and dressing terrain in
  `mapPlan`; `updateRecord` fires `.mapLookChanged` (map.js redraws) when it or the terrain changes.
- The first watchtower is a `where: "centre"` fixture (4 × 4 at -2,-2; CENTRE_TOWER_EXTRA squares in `spaceUsed`);
  `syncLayout` re-places stored buildings that sit on any fixture. `mapPlan` adds an octagon of Foundry walls
  (`tower: true`) with a door on the south side.
- Structures have no `features`: `firstBuilding(answers)` (data/structures.js) gives the ONE founding building
  (`answers.first`: a FIRST_BUILDINGS key or a feature; else the structure's `first`). Engine tests found the old keep
  with OLD_KEEP_FIRST + OLD_KEEP_REST.
- No wall (`isWalled`, core/layout.js): extra watchtowers become layout items of kind "tower" (key `fid#i`), drawn as
  `where: "free"` fixtures; no wall clutter.
- Quench tests set the clock to "calendar" in `before()` and restore the GM's settings in `after()`.
- Layout coordinates are squares from the centre of the grounds (every grounds side is even), so extending never moves
  a building. A stored placement is never moved; only a building that grew may relocate (`moved: true`).
- A Bastion's journal never draws its own sheet: main.js wraps `DocumentSheetV2#_canRender` (forced first render of a
  Bastion's JournalEntry → `BastionSheet.open`, return false); `renderJournalEntrySheet` closes one that draws anyway.
- `turn-runner.js` KEYS lists every top-level record key a turn may change; a key missing there is silently lost.
- One change at a time (`scripts/lock.js`): `request()` (socket.js) sends every action to the responsible GM (other GMs
  relay too); `runAction` takes `withBastionLock(entryId)` except for RUNS_ITSELF actions, whose turn-runner entry
  points (`runTurn`, `runRest`, `runFinish`, `runSiegeDay`) take it themselves. Not reentrant. Coins: `takeGold` /
  `giveGold` take `withActorLock`.
- A finished road cancels an open Hidden Approach (`cancelHiddenApproach`, core/projects.js): cancel refund; the
  characters' shares are owed in `record.refundsDue.<actorId>.<projectId>` and paid by `settleRefunds` (turn-runner.js) with a receipt flag on the character (`refundReceipts.<entryId>_<projectId>`, never paid twice), each cleared once paid;
  `settleAllRefunds` runs on ready.
- Map notes keep the size their first route rolled: `record.tradeSizes.<key>` (`rememberSize`, core/trade.js).
- Hidden Approach: `ROADS_END_HIDDEN` (core/projects.js) road steps remove it in `applyCompletion` (`removed`); its
  `roadBelowRoad` check (`ROAD_PASSED_CHECKS`) keeps it off the catalog once there's a road. `hiddenApproachWarning`
  (bastion-sheet.js) warns in the catalog and on the road arrow; `confirmHiddenApproach` asks before planning.
- Facilities rows: `mergeSameKind` (core/sections.js) folds cards of one kind (`group`: `exp:<id>` or `sys:<type>:<name>`)
  into one row (`many`, summed stats; acts on a damaged one, else an upgradable one). Sections fold
  (`toggleSection`, localStorage `<module>.collapsedSections`, `c.collapsed`).
- Catalog (Projects): an expansion is listed when it can be planned now, or locked when `possibleHere` (core/catalog.js:
  `SITE_CHECKS` — terrain, land, water, resources — and, recursively, the buildings it needs) says it can be built here
  later; one-ofs built or planned, maxed "each", road steps and walls aren't listed locked. `c.impossible` lists what the
  site rules out, with the reason; the "everything" estimate skips those.
- Workers: an expansion's `workers` effect (industries, per level) counts in `stats.population` (beds, food) and
  `rules.workerWage` each a turn in `economy.upkeep` (present workers only; the Upkeep column adds them per building).
  From level 3 every building with workers earns more than wages + their food at the dearest buy price + upkeep
  (engine test checks every level).
  `record.people.workersAway` (left for want of food) lowers `stats.people.workers` and scales the income and income
  dice of every building with workers by the share still there (`workforce` in stats.js).
- Balance band (engine test "every site, fully built…"): `fullBuild` of the poorest choices (no resources, far hamlet,
  grant, barren/arid, no river or coast, keep or cave, every terrain) earns ≥ RIVER_KEEP − 750 GP a turn (gold = net
  − food bought + average merchant fees) with food net ≥ 0. Site buildings (checks `underground`, `landlocked` (none,
  stream, lake), `dryLand`, `frozen`, `swampland`, `hardLand`, `mountainPass`, `plainsLand`, `urbanSite`, `seaside`,
  `forestLand`, `noStone`; all SITE_CHECKS) make up for what a site lacks. Farm food is `foodFarm` (× land, climate,
  Mill); `foodOutside` (hunting, fishing, herds, foraging) is not scaled. `timber`/`stone` checks also pass for forest /
  hills, mountains, underground. A new site building needs Codex art like any other. Tune with `node tools/balance-sweep.mjs [--all]`
  (not shipped).
- Merchant fees: `stats.merchant.visitGold` = `rules.merchantVisitGold[tier.key]` × `rules.merchantMarketMult[market tier − 1]`
  (0 without a Market Square); `advanceTurn` adds it to the treasury when a merchant arrives (`report.merchantGold`).
- Surplus: `stats.surplus` { stone, timber } (computeStats): a feature with `stoneDiscount` / `timberDiscount` (Quarry,
  Lumber Camp) earns income × `rules.surplusSaleMult` while no "building" project uses that material
  (`projectMaterial`, core/catalog.js: an upgrade's target tier material, else the first tier's / the expansion's).
- Food in a turn: `feedBastion` (core/turn.js) after upkeep and before the dividend: the shortfall is bought at
  `stats.food.buyPrice` (`rules.foodBuyGp` × the access's material factor); unfed people leave in `LEAVE_ORDER`
  (not in a siege); fed turns bring back `rules.workersReturn` of the workers away.
- Trade routes: pure rules in `core/trade.js` (`quoteRoute`, `rollTradeRequest`, `transitionRoute`, `advanceTrade`,
  `routeCapacity` = 0 without a Trading Post (`fx.tradePosts`), else `rules.tradeBaseRoutes` (0) + fx.tradeRoutes; no
  requests, seeking or accepting at 0, and players don't get the tab; `settlementRoom`: routes per settlement by size,
  `rules.tradeRoutesPerSettlement` 3/6/9/12/15, a map note keeps the size its first route rolled); `record.tradeRoutes.<id>` (requested → accepted → active;
  ended routes are deleted). `stats.trade` adds active routes' gold to `incomeFlat`, food to `food.outside` and food routes' `cost` (the Bastion pays for its food, `rules.tradeFoodPrice` × the buy price) to `economy.upkeep`; a turn
  lapses offers past `deadline`, rolls raids (lost gold / food that turn) and maybe a request from `opts.settlements`
  (`tradeSettlements`, scripts/trade.js → core `settlementList`: "home", the GM's `record.settlements.<id>` as key `gm:<id>`
  (any distance), then map notes near the marker; a name once). GM actions `saveSettlement` / `removeSettlement`; owners'
  `proposeTradeRoute` makes a route that starts accepted (`proposed: true`). Actions `tradeRoute` (owners: accept,
  decline, withdraw, cancel), `signTradeRoute` / `requestTradeRoute` (GM). Quest Log (`dxcufgbs-quest-log`, optional):
  `createRouteQuest` on accept, `closeRouteQuest` completed on sign, failed on lapse / withdraw. Tab "routes" (Trade
  Routes, after Trade): `c.routes` = `tradeRoutesPage` (facilities-page.js; `data-section="routes"`), icons by size from
  `settlementIcon` (`assets/settlements/<size>.svg`, placeholders; `unknown.svg` for a map note without a size).
- Map art lives in `assets/map/tex` (tileable, 512 px, one tile = 4 squares unless `TILE_OVERRIDE`) and
  `assets/map/props` (transparent, cropped, back of the object at the top of the picture).

## Testing in a running world
A module folder added while Foundry runs isn't registered until the server restarts. To test without a restart, as GM:
`await import("/modules/dxcufgbs-player-bastions/scripts/main.js?v=" + Date.now())` — the late-boot block in `main.js`
loads the language file, the CSS, the flag scope and the Quench batches. Then `quench.runBatches(["dxcufgbs-player-bastions.**"])`.
