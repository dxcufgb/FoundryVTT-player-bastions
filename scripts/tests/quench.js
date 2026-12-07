import { MODULE_ID, t, rules, catalog, now, escapeHTML, formatGameTime, isResponsibleGM } from "../util.js";
import { registerCoreTests } from "./core-tests.js";
import { ACTIONS } from "../actions.js";
import { getEntry, getRecord, allBastions, ownerActors, ownershipFor, canAct } from "../store.js";
import { statsFor, systemContext } from "../context.js";
import { runTurn } from "../turn-runner.js";
import { applyEvent } from "../events.js";
import { fillStock } from "../merchant.js";
import { EVENTS, FORCES } from "../data/tables.js";
import { BastionSheet } from "../apps/bastion-sheet.js";
import { BastionEffectsApp } from "../apps/effects-app.js";
import { syncBastionEffects } from "../bastion-effects.js";
import { FoundingWizard, defaultMapScene } from "../apps/wizard.js";
import { BastionDashboard } from "../apps/dashboard.js";
import { sceneDistance, settlementsNear } from "../marker.js";
import { computeStats } from "../core/stats.js";
import { syncLayout } from "../core/layout.js";
import { buildMap, planFor, wallData, lightData, mapScene, fileMaps } from "../map.js";
import { EXPANSIONS } from "../data/catalog.js";
import { INHABITANTS, codexUuid, CODEX_PACK } from "../core/codex.js";
import { markPlace, placeMarks, placeSettlements, placeDistance, ensurePlaceMarked, invalidatePlaces, autoMarkPlaces } from "../gazetteer.js";

/**
 * Self-verification. Two Quench batches:
 *   dxcufgbs-player-bastions.core         the pure engine (same tests as `node tests/run-node.mjs`)
 *   dxcufgbs-player-bastions.integration  the module inside Foundry: founding with a map marker, stats from the dnd5e
 *                                         facilities, projects to completion, dispatches, every Bastion event, merchants,
 *                                         sieges, dividends, permissions and every window. GM only; cleans up after itself.
 * Without Quench, runSelfTests() runs the core batch with a small built-in runner and shows the result.
 */
export function registerQuench(quench) {
  quench.registerBatch(`${MODULE_ID}.core`, (context) => {
    registerCoreTests({ describe: context.describe, it: context.it, assert: context.assert });
  }, { displayName: "Player Bastions: engine" });

  quench.registerBatch(`${MODULE_ID}.integration`, (context) => {
    const { describe, it, assert, before, after } = context;
    const made = { actors: [], scenes: [], entries: [], users: [], messages: [] };
    let messageHook = null;
    let entryId;
    let group;
    let hero;
    let ally;
    let scene;
    const PREFIX = "DXPB Test";
    // The tests set the clock themselves (most run on the game clock) and put the GM's settings back afterwards.
    const saved = {};

    describe("Player Bastions inside Foundry", function () {
      this.timeout(120000);

      before(async () => {
        // The chat messages this client writes while the batch runs: only those are ever cleaned up.
        messageHook = Hooks.on("createChatMessage", m => { if (m.author?.id === game.user.id) made.messages.push(m.id); });
        if (!game.user.isGM) throw new Error("Run as GM");
        for (const k of ["clock", "timePrompt", "buildPrice"]) saved[k] = game.settings.get(MODULE_ID, k);
        await game.settings.set(MODULE_ID, "clock", "calendar");
        // The tests' gold sums are the DMG's; one test switches the prices itself.
        await game.settings.set(MODULE_ID, "buildPrice", "dmg");
        scene = defaultMapScene();
        if (!scene || !/fa[eê]r[uû]n/i.test(scene.name.normalize("NFD").replace(/[̀-ͯ]/g, ""))) {
          scene = await Scene.create({ name: `${PREFIX} Map`, width: 4000, height: 3000, grid: { type: 0, size: 54, distance: 25, units: "mi" } });
          made.scenes.push(scene.id);
        }
        hero = await Actor.create({ name: `${PREFIX} Hero`, type: "character" });
        ally = await Actor.create({ name: `${PREFIX} Ally`, type: "character" });
        const def1 = await Actor.create({ name: `${PREFIX} Defender 1`, type: "npc" });
        const def2 = await Actor.create({ name: `${PREFIX} Defender 2`, type: "npc" });
        const hire = await Actor.create({ name: `${PREFIX} Hireling`, type: "npc" });
        made.actors.push(hero.id, ally.id, def1.id, def2.id, hire.id);
        group = await Actor.create({ name: `${PREFIX} Party`, type: "group", system: { members: [{ actor: hero.id }, { actor: ally.id }] } });
        made.actors.push(group.id);
        await hero.createEmbeddedDocuments("Item", [{
          name: `${PREFIX} Barrack`, type: "facility",
          system: { type: { value: "special", subtype: "barrack" }, order: "recruit", size: "roomy",
            defenders: { value: [def1.uuid, def2.uuid], max: 12 }, hirelings: { value: [hire.uuid], max: 1 } }
        }]);
        await hero.update({ "system.currency.gp": 5000 });
        await ally.update({ "system.currency.gp": 5000 });
      });

      after(async () => {
        for (const [k, v] of Object.entries(saved)) await game.settings.set(MODULE_ID, k, v);
        for (const app of [...BastionSheet.instances.values()]) await app.close();
        for (const app of foundry.applications.instances.values()) {
          if (app instanceof FoundingWizard || app instanceof BastionDashboard) await app.close();
        }
        for (const id of made.entries) {
          const r = getRecord(getEntry(id));
          if (r) await ACTIONS.deleteBastion({ entryId: id, confirm: "DELETE" }, game.user);
        }
        for (const id of made.actors) await game.actors.get(id)?.delete();
        for (const id of made.scenes) await game.scenes.get(id)?.delete();
        // Turn and event cards of the test Bastions, and every other card the batch wrote about its test documents.
        const msgs = game.messages.filter(m => m.getFlag(MODULE_ID, "turn")?.entryId && made.entries.includes(m.getFlag(MODULE_ID, "turn").entryId)
          || m.getFlag(MODULE_ID, "event")?.entryId && made.entries.includes(m.getFlag(MODULE_ID, "event").entryId)
          || (made.messages.includes(m.id) && String(m.content ?? "").includes(PREFIX)));
        Hooks.off("createChatMessage", messageHook);
        if (msgs.length) await ChatMessage.deleteDocuments(msgs.map(m => m.id));
      });

      it("founds a Bastion with a map marker on the world map", async () => {
        const res = await ACTIONS.found({ answers: {
          name: `${PREFIX} Keep`, description: "Test", groupUuid: group.uuid, ownerUuids: [],
          location: { terrain: "hills", site: "hilltop", settlement: { name: "Town", size: "village", distance: 20 }, road: "trail",
            waterway: "river", waterOnSite: "table", climate: "temperate", land: "fertile", resources: ["stone", "timber"],
            danger: "frontier", visibility: "ordinary", political: "freehold" },
          // A keep founded with a Vast bedroom; its other rooms, a wall up to stone and a gatehouse came as the first build.
          structure: { type: "keep", acquisition: "reward" }, first: "large-house",
          included: [{ id: "kitchen", size: "roomy" }, { id: "storage", size: "roomy" }, { id: "dining-room", size: "roomy" }, { id: "well" },
            { id: "wall", tier: 2, count: 40 }, { id: "gatehouse" }, { id: "watchtower", count: 2 }],
          food: 3000, treasury: 20000, guards: 20, servants: 4,
          marker: { sceneUuid: scene.uuid, x: 1000, y: 1000 }
        } }, game.user);
        assert.isTrue(res.ok);
        entryId = res.entryId;
        made.entries.push(entryId);
        const record = getRecord(getEntry(entryId));
        assert.equal(record.name, `${PREFIX} Keep`);
        assert.ok(record.marker?.noteId, "has a note");
        const note = scene.notes.get(record.marker.noteId);
        assert.ok(note, "the note is on the scene");
        assert.include(note.texture.src, "bastion-marker.svg");
        assert.equal(note.getFlag(MODULE_ID, "bastion"), entryId);
        assert.ok(Object.values(record.features).some(f => f.id === "gatehouse"), "the keep came with a gatehouse");
      });

      it("owners are the party's members; their players get Observer", () => {
        const record = getRecord(getEntry(entryId));
        const owners = ownerActors(record).map(a => a.id).sort();
        assert.deepEqual(owners, [hero.id, ally.id].sort());
        const own = ownershipFor(record);
        assert.equal(own.default, CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE);
        assert.isTrue(canAct(record, game.user), "the GM can act");
      });

      it("a party member's character sheet shows the Bastion in the system's own Bastion tab, like official content", async () => {
        const { bastionForActor } = await import("../store.js");
        const { BastionTabPanel } = await import("../apps/bastion-tab.js");
        assert.equal(bastionForActor(hero)?.id, entryId, "a member of the group owns it");
        assert.equal(bastionForActor(group)?.id, entryId, "the group owns it");
        const sheet = hero.sheet;
        await sheet.render({ force: true });
        const el = () => sheet.element;
        const tab = () => el()?.querySelector(".tab[data-tab=bastion]");
        const panel = () => tab()?.querySelector(".dxpb-embedded");
        for (let i = 0; i < 60 && !panel()?.querySelector(".dxpb-tabs"); i++) await new Promise(r => setTimeout(r, 50));
        try {
          // The tab is there whatever the character's level or the system's Bastion setting.
          assert.ok(el().querySelector('[data-tab="bastion"][data-action="tab"], nav [data-tab="bastion"]'), "the Bastion tab in the sheet's tab list");
          assert.ok(tab(), "the system's Bastion tab");
          assert.ok(panel(), "the Bastion page inside it");
          assert.notOk(el().querySelector(".window-header .dxpb-open-bastion"), "no extra button in the window header");
          assert.equal(getComputedStyle(tab().querySelector(":scope > .contents")).display, "none", "the Facilities page replaces the system's lists");
          const record = getRecord(getEntry(entryId));
          const nameInput = tab().querySelector(":scope > .name input");
          const shown = nameInput ? nameInput.value : tab().querySelector(":scope > .name .document-name")?.textContent;
          assert.equal(shown, record.name, "the name field shows the Bastion's name");
          const subTabs = [...panel().querySelectorAll(".dxpb-tabs .dxpb-tab")].map(a => a.dataset.tab);
          assert.sameMembers(subTabs, ["overview", "stats", "defense", "facilities", "projects", "dispatches", "trade", "routes", "quests", "history"]);
          // Our clicks and changes stay ours: the character isn't updated and the sheet isn't submitted.
          let updates = 0;
          // The system Bastion name the GM keeps in step with the Bastion's (syncBastionNames) may land late, and other
          // modules write their own flags on a new character: neither is the page.
          const hook = Hooks.on("updateActor", (a, changes) => {
            const keys = Object.keys(foundry.utils.flattenObject(changes ?? {})).filter(k => !k.startsWith("_") && k !== "system.bastion.name"
              && !(k.startsWith("flags.") && !k.startsWith(`flags.${MODULE_ID}.`)));
            if (a.id === hero.id && keys.length) { updates++; console.warn("dxpb test: hero updated", keys); }
          });
          const go = async key => {
            panel().querySelector(`.dxpb-tabs [data-tab="${key}"]`).click();
            for (let i = 0; i < 40 && !panel()?.querySelector(`.dxpb-tab.active[data-tab="${key}"]`); i++) await new Promise(r => setTimeout(r, 50));
          };
          try {
            await go("projects");
            assert.ok(panel().querySelector(".dxpb-crews"), "the Projects page with its building crews");
            const select = panel().querySelector("select");
            if (select) {
              assert.equal(select.getAttribute("form"), "dxpb-none", "the page's inputs belong to no form");
              select.dispatchEvent(new Event("change", { bubbles: true }));
            }
            await new Promise(r => setTimeout(r, 400));
          } finally {
            Hooks.off("updateActor", hook);
          }
          assert.equal(updates, 0, "nothing on the page updates the character");
          await go("facilities");
          assert.notEqual(getComputedStyle(tab().querySelector(":scope > .description")).display, "none", "the system's description under the page");
          await checkFacilitiesPage(() => BastionTabPanel.panels.get(sheet.id), () => go("facilities"));
          // A re-render of the sheet keeps the page and its sub-tab.
          const before = BastionTabPanel.panels.get(sheet.id);
          await sheet.render();
          for (let i = 0; i < 40 && !panel(); i++) await new Promise(r => setTimeout(r, 50));
          assert.equal(BastionTabPanel.panels.get(sheet.id), before, "the same page");
          assert.ok(panel()?.querySelector('.dxpb-tab.active[data-tab="facilities"]'), "on the same sub-tab");
          // The pop-out opens the full window, on the same page (Facilities included).
          panel().querySelector("[data-action=popOut]").click();
          for (let i = 0; i < 40 && !BastionSheet.instances.get(entryId)?.rendered; i++) await new Promise(r => setTimeout(r, 50));
          assert.ok(BastionSheet.instances.get(entryId)?.rendered, "the Bastion window");
          assert.equal(BastionSheet.instances.get(entryId).tab, "facilities");
          await BastionSheet.instances.get(entryId).close();
        } finally {
          await sheet.close();
        }
        assert.notOk(BastionTabPanel.panels.get(sheet.id), "the page goes with the sheet");
        assert.equal(hero.system.bastion.name, getRecord(getEntry(entryId)).name, "the owners' system Bastion name follows the Bastion");
      });

      /**
       * The Facilities page, in the window or a character sheet: the defenders by kind, a section per kind of building
       * with a summary and a limit, the Bastion's buildings and the owners' dnd5e facilities as cards, upgrade arrows,
       * and a section's Plan button opening the catalog on that section only. `reopen` comes back to the page.
       */
      async function checkFacilitiesPage(app, reopen) {
        const { patchRecord } = await import("../store.js");
        const el = () => app().element;
        const wait = async test => { for (let i = 0; i < 60 && !test(); i++) await new Promise(r => setTimeout(r, 50)); };
        const guardsBefore = getRecord(getEntry(entryId)).garrison?.guards ?? 0;
        await patchRecord(getEntry(entryId), { "garrison.guards": 3 });
        await wait(() => el()?.querySelector('[data-defenders="guards"] [data-count]')?.dataset.count === "3");
        try {
          assert.ok(el().querySelector(".dxpb-facpage"), "the Facilities page");
          assert.equal(el().querySelector('[data-defenders="guards"] [data-count]').dataset.count, "3", "hired guards in the defenders list");
          assert.ok(el().querySelector('[data-defenders="mercenaries"]'), "mercenaries listed");
          assert.equal(el().querySelector('[data-defenders="system"] [data-count]').dataset.count, "2", "the Barrack's defenders");
          assert.equal(el().querySelectorAll('[data-defenders="system"] .dxpb-def-portrait').length, 2, "with their portraits");
          const sections = [...el().querySelectorAll(".dxpb-fac-section[data-section]")].map(x => x.dataset.section);
          assert.deepEqual(sections, ["defenders", "rooms", "fortifications", "supplies", "access", "trade", "staff", "arcane"]);
          for (const sec of el().querySelectorAll('.dxpb-fac-section:not([data-section="defenders"])')) {
            assert.ok(sec.querySelector(".dxpb-fac-summary span")?.textContent.trim(), `${sec.dataset.section}: a summary`);
            assert.ok(sec.querySelector(".dxpb-fac-limit")?.textContent.trim(), `${sec.dataset.section}: a limit`);
          }
          const titles = key => [...el().querySelectorAll(`[data-section="${key}"] .dxpb-fac .title`)].map(x => x.textContent.trim());
          assert.include(titles("fortifications"), "Gatehouse");
          assert.include(titles("fortifications"), `${PREFIX} Barrack`, "a system special facility in its section");
          assert.include(titles("rooms"), "Kitchen");
          assert.notInclude(titles("fortifications"), "Kitchen");
          const kitchen = [...el().querySelectorAll('[data-section="rooms"] .dxpb-fac')].find(x => x.querySelector(".title").textContent.trim() === "Kitchen");
          assert.ok(kitchen.querySelector(".dxpb-fac-up"), "a roomy kitchen can be enlarged: double arrow up");
          const wall = [...el().querySelectorAll('[data-section="fortifications"] .dxpb-fac')].find(x => x.querySelector(".title").textContent.trim() === "Wall");
          assert.ok(wall?.querySelector(".dxpb-fac-up"), "a stone wall can be raised");
          // Stat columns: a head row with the labels, every row as many cells, a total row.
          for (const list of el().querySelectorAll(".dxpb-facpage .dxpb-def-list")) {
            const cols = list.querySelectorAll(".dxpb-def-head .dxpb-cell").length;
            assert.isAtLeast(cols, 1, "column labels");
            for (const row of list.querySelectorAll(".dxpb-def:not(.dxpb-def-head)")) {
              assert.equal(row.querySelectorAll(":scope > .dxpb-cell").length, cols, "a cell per column");
            }
            assert.ok(list.querySelector(".dxpb-def-total"), "a total row");
          }
          // One row per kind of building in every table (three watchtowers are one row "× 3").
          for (const sec of el().querySelectorAll(".dxpb-facpage .dxpb-fac-section")) {
            const titles = [...sec.querySelectorAll(".dxpb-fac:not(.building) .title")].map(x => x.textContent.trim());
            assert.equal(new Set(titles).size, titles.length, `${sec.dataset.section}: one row per kind`);
          }
          // Sections fold away and stay folded across a redraw.
          {
            const sec = () => el().querySelector('.dxpb-fac-section[data-section="arcane"]');
            const before = localStorage.getItem(`${MODULE_ID}.collapsedSections`);
            try {
              // From an open section, whatever the GM had folded before.
              if (sec().classList.contains("dxpb-collapsed")) sec().querySelector('[data-action="toggleSection"]').click();
              assert.isFalse(sec().classList.contains("dxpb-collapsed"), "open to start with");
              sec().querySelector('[data-action="toggleSection"]').click();
              assert.isTrue(sec().classList.contains("dxpb-collapsed"), "folded");
              assert.equal(getComputedStyle(sec().querySelector(".dxpb-fac-summary")).display, "none", "its contents hidden");
              await reopen();
              await wait(() => el()?.querySelector(".dxpb-facpage"));
              assert.isTrue(sec().classList.contains("dxpb-collapsed"), "still folded after a redraw");
              sec().querySelector('[data-action="toggleSection"]').click();
              assert.isFalse(sec().classList.contains("dxpb-collapsed"), "open again");
            } finally {
              // The GM's own folded sections, whatever happened above.
              if (before === null) localStorage.removeItem(`${MODULE_ID}.collapsedSections`);
              else localStorage.setItem(`${MODULE_ID}.collapsedSections`, before);
            }
          }
          // Every row of this module's own has its Codex page and icon.
          for (const row of el().querySelectorAll(".dxpb-facpage [data-defenders], .dxpb-facpage .dxpb-fac:not(.dxpb-fac-system)")) {
            assert.ok(row.dataset.codex?.startsWith(`Compendium.${MODULE_ID}.codex.`), "a Codex page");
            assert.ok(row.querySelector("img.dxpb-def-img")?.getAttribute("src").includes("/assets/codex/icons/"), "the Codex icon");
          }
          // A building's name opens its Codex page.
          const gate = [...el().querySelectorAll('[data-section="fortifications"] .dxpb-fac')].find(x => x.querySelector(".title").textContent.trim() === "Gatehouse");
          const page = await fromUuid(gate.dataset.codex);
          assert.equal(page?.type, `${MODULE_ID}.facility`, "the gatehouse's Codex page");
          const openSheet = () => foundry.applications.instances.get(page.parent.sheet.id);
          gate.querySelector('.dxpb-fac-name[data-action="openCodex"]').click();
          await wait(() => openSheet()?.rendered && openSheet().element.querySelector(".dxpb-codex"));
          assert.ok(openSheet()?.element.querySelector(".dxpb-codex-hero img"), "the Codex page with its painting");
          assert.ok(openSheet().element.querySelector(".dxpb-codex-table tr"), "and its contributions");
          await openSheet().close();
          // The upgrade arrow plans the upgrade: a project in the constructions list, and the arrow gives way to it.
          const wallFid = wall.dataset.fid;
          const openUpgrade = () => Object.values(getRecord(getEntry(entryId)).projects ?? {})
            .find(p => p.featureId === wallFid && p.kind === "upgrade" && !["complete", "cancelled"].includes(p.state));
          wall.querySelector('.dxpb-fac-up[data-action="upgradeAt"]').click();
          await wait(() => openUpgrade() && !el()?.querySelector(`[data-fid="${wallFid}"] .dxpb-fac-up`));
          const planned = openUpgrade();
          assert.ok(planned, "the wall's upgrade is planned");
          assert.equal(planned.state, "planned");
          assert.notOk(el().querySelector(`[data-fid="${wallFid}"] .dxpb-fac-up`), "no arrow while the upgrade is planned");
          assert.ok(el().querySelector(".dxpb-facpage"), "still on the Facilities page");
          await ACTIONS.removeProject({ entryId, projectId: planned.id }, game.user);
          await wait(() => !openUpgrade());
          // A section's Plan button: the catalog on the Projects page, only that section.
          el().querySelector('[data-section="rooms"] [data-action="planSection"]').click();
          await wait(() => el()?.querySelector('.dxpb-tab.active[data-tab="projects"]') && el()?.querySelector(".dxpb-chip"));
          assert.ok(el().querySelector('.dxpb-tab.active[data-tab="projects"]'), "the Projects page");
          assert.ok(el().querySelector(".dxpb-chip"), "the catalog shows one section");
          assert.isAtMost(el().querySelectorAll(".dxpb-group").length, 1, "only that section's group");
          el().querySelector('[data-action="clearCatalogGroup"]').click();
          await wait(() => !el()?.querySelector(".dxpb-chip"));
          assert.notOk(el().querySelector(".dxpb-chip"), "every group again");
          await reopen();
        } finally {
          await patchRecord(getEntry(entryId), { "garrison.guards": guardsBefore });
        }
      }

      it("the Codex has a page with a painting and an icon for every building and inhabitant", async () => {
        const pack = game.packs.get(`${MODULE_ID}.${CODEX_PACK}`);
        assert.ok(pack, "the Codex pack");
        const journals = await pack.getDocuments();
        const pages = new Map(journals.flatMap(j => j.pages.contents.map(p => [p.uuid, p])));
        const wanted = [...EXPANSIONS.filter(e => !e.legacy).map(e => ["facility", e.id, e.group]),
          ...Object.keys(INHABITANTS).map(k => ["inhabitant", k, null])];
        const files = new Set();
        for (const [kind, ref, group] of wanted) {
          const page = pages.get(codexUuid(MODULE_ID, kind, ref, group));
          assert.ok(page, `${kind} ${ref}: a page`);
          assert.equal(page.type, `${MODULE_ID}.${kind}`);
          assert.equal(page.system.ref, ref);
          assert.ok(page.system.description?.length > 40, `${ref}: a description`);
          files.add(page.system.image);
          files.add(page.system.icon);
        }
        assert.equal(pages.size, wanted.length, "no stray pages");
        const missing = [];
        for (const f of files) if (!(await fetch(foundry.utils.getRoute(f), { method: "HEAD" })).ok) missing.push(f);
        assert.deepEqual(missing, [], "every painting and icon is in the module");
      });

      it("quests: no guild, no roll; the guild's board rolls; owners take a quest (pinned on a map or by hand), the GM completes it", async () => {
        const { patchRecord } = await import("../store.js");
        const { rollQuest } = await import("../core/quests.js");
        const { QuestPinApp } = await import("../apps/quest-pin.js");
        const entry = () => getEntry(entryId);
        const before = getRecord(entry());
        const guild = Object.entries(before.features ?? {}).find(([, f]) => f?.id === "adventurers-guild");
        const fid = guild ? null : `qag${Date.now().toString(36)}`;
        const treasury = before.treasury ?? 0;
        const qid = `qq${Date.now().toString(36)}`;
        try {
          if (fid) {
            const no = await ACTIONS.rollQuests({ entryId }, game.user);
            assert.isFalse(no.ok, "no Adventurers' Guild, no quests");
            assert.equal(no.reason, t("Quests.NeedGuild"));
            await patchRecord(entry(), { [`features.${fid}`]: { id: "adventurers-guild", tier: 1 } });
          }
          if (!getRecord(entry()).siege) {
            const res = await ACTIONS.rollQuests({ entryId }, game.user);
            assert.isTrue(res.ok, res.reason);
            assert.equal(Object.values(getRecord(entry()).quests ?? {}).filter(q => q.state === "offered").length >= res.count, true);
          }
          const quest = rollQuest({ id: qid, turn: getRecord(entry()).turn?.number ?? 0, rules: rules(), type: "bountyBeast", settlements: [] });
          quest.place = { kind: "wild", name: "a test ruin", distance: 1, direction: "N" };
          quest.reward = { ...quest.reward, gold: 77, itemChance: 0 };
          await patchRecord(entry(), { [`quests.${qid}`]: quest });
          const app = BastionSheet.open(entryId, { tab: "quests" });
          await app.render({ force: true });
          const row = app.element.querySelector(`[data-section="quests"] [data-quest="${qid}"]`);
          assert.ok(row, "the quest on the Quest Board tab");
          assert.ok(row.querySelector('[data-action="questOp"][data-op="accept"]'), "a Take button");
          await app.close();
          let res = await ACTIONS.questOp({ entryId, questId: qid, op: "accept" }, game.user);
          assert.isTrue(res.ok, res.reason);
          assert.equal(getRecord(entry()).quests[qid].state, "accepted");
          const pin = getRecord(entry()).quests[qid].pin;
          if (res.needsPin) {
            assert.notOk(pin, "not found on a map: no pin yet");
            await new Promise(r => setTimeout(r, 300));
            const dialog = QuestPinApp.instances.get(`${entryId}.${qid}`);
            assert.ok(dialog, "the GM is asked to place the pin");
            await dialog.close();
          } else {
            assert.ok(pin?.noteId && pin?.journalId, "pinned on the map");
            const journal = game.journal.get(pin.journalId);
            assert.equal(journal.ownership.default, CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE, "only the GM sees the pin");
          }
          res = await ACTIONS.endQuest({ entryId, questId: qid, outcome: "completed", goldTo: "treasury" }, game.user);
          assert.isTrue(res.ok, res.reason);
          assert.notOk(getRecord(entry()).quests?.[qid], "a completed quest leaves the board");
          assert.equal(getRecord(entry()).treasury, treasury + 77, "the gold goes into the treasury");
          if (pin?.journalId) assert.notOk(game.journal.get(pin.journalId), "its pin goes too");
        } finally {
          const rec = getRecord(entry());
          const changes = { treasury };
          for (const q of Object.values(rec.quests ?? {})) {
            if (before.quests?.[q.id]) continue;
            if (q.pin) await (await import("../quests.js")).removeQuestPin(q.pin);
            changes[`quests.${q.id}`] = undefined;
          }
          if (fid) changes[`features.${fid}`] = undefined;
          if (rec.questRoll && !before.questRoll) changes.questRoll = undefined;
          await patchRecord(entry(), changes);
        }
      });

      /** Gives the test Bastion a Trading Post (trade routes need one) unless it has one; remove() undoes it. */
      async function addTradingPost() {
        const { patchRecord } = await import("../store.js");
        const has = Object.values(getRecord(getEntry(entryId)).features ?? {}).some(f => f?.id === "trading-post");
        if (has) return { added: false, remove: async () => {} };
        const fid = `qtp${Date.now().toString(36)}`;
        const feature = { id: "trading-post", count: 1, label: "Trading Post" };
        await patchRecord(getEntry(entryId), { [`features.${fid}`]: feature });
        return { added: true, fid, feature, remove: async () => patchRecord(getEntry(entryId), { [`features.${fid}`]: undefined }) };
      }

      it("trade routes: a settlement asks, the owners accept (a Quest Log quest), the GM signs, the route pays, then is cancelled", async () => {
        const { patchRecord } = await import("../store.js");
        const { tradeSettlements, questLog } = await import("../trade.js");
        const entry = () => getEntry(entryId);
        const gold = getRecord(entry()).treasury ?? 0;
        const home = tradeSettlements(getRecord(entry())).find(s => s.key === "home");
        assert.ok(home, "the Bastion's own settlement can ask");
        const post = await addTradingPost();
        let id = null;
        const route = () => getRecord(entry()).tradeRoutes?.[id];
        let questId = null;
        try {
          if (post.added) {
            await patchRecord(entry(), { [`features.${post.fid}`]: undefined });
            const no = await ACTIONS.requestTradeRoute({ entryId, key: "home", goods: "cloth" }, game.user);
            assert.isFalse(no.ok, "no Trading Post, no trade routes");
            assert.equal(no.reason, t("Trade.NeedPost"));
            await patchRecord(entry(), { [`features.${post.fid}`]: post.feature });
          }
          let res = await ACTIONS.requestTradeRoute({ entryId, key: "home", goods: "cloth" }, game.user);
          assert.isTrue(res.ok, res.reason);
          id = res.routeId;
          assert.equal(route().state, "requested");
          assert.equal(route().kind, "coin");
          const app = BastionSheet.open(entryId, { tab: "routes" });
          await app.render({ force: true });
          const row = () => app.element.querySelector(`[data-section="routes"] [data-route="${id}"]`);
          assert.ok(row(), "the request on the Trade Routes tab");
          assert.include(row().querySelector(".dxpb-settle-icon")?.getAttribute("src") ?? "", "assets/settlements/", "a settlement icon");
          assert.ok(row().querySelector('[data-action="tradeRoute"][data-op="accept"]'), "an Accept button");
          await app.close();
          res = await ACTIONS.tradeRoute({ entryId, routeId: id, op: "accept" }, game.user);
          assert.isTrue(res.ok, res.reason);
          assert.equal(route().state, "accepted");
          questId = route().questId;
          if (questLog()) {
            assert.ok(questId, "a quest in Dxcufgb's Quest Log");
            assert.equal(questLog().getQuest(questId)?.status, "active");
          }
          res = await ACTIONS.signTradeRoute({ entryId, routeId: id, from: "treasury" }, game.user);
          if ((gold ?? 0) < route().setup) assert.isFalse(res.ok, "not enough gold in the treasury");
          await patchRecord(entry(), { treasury: Math.max(gold, route().setup) });
          res = await ACTIONS.signTradeRoute({ entryId, routeId: id, from: "treasury" }, game.user);
          assert.isTrue(res.ok, res.reason);
          assert.equal(route().state, "active");
          assert.equal(getRecord(entry()).treasury, Math.max(gold, route().setup ?? 0) - route().setup, "the setup is paid");
          if (questId) assert.equal(questLog().getQuest(questId)?.status, "completed");
          const { stats } = statsFor(getRecord(entry()));
          assert.equal(stats.trade.active, 1);
          assert.equal(stats.trade.income, route().income);
          res = await ACTIONS.tradeRoute({ entryId, routeId: id, op: "cancel" }, game.user);
          assert.isTrue(res.ok, res.reason);
          assert.notOk(route(), "a cancelled route is gone");
        } finally {
          if (id && route()) await patchRecord(entry(), { [`tradeRoutes.${id}`]: undefined });
          await patchRecord(entry(), { treasury: gold });
          await post.remove();
          // The quest this test made in the Quest Log's store.
          if (questId) {
            const store = game.journal.find(j => j.getFlag("dxcufgbs-quest-log", `quests.${questId}`));
            await store?.update({ [`flags.dxcufgbs-quest-log.quests.-=${questId}`]: null });
          }
        }
      });

      it("trade routes: the GM lists a settlement with its distance; the owners seek a route there", async () => {
        const { patchRecord } = await import("../store.js");
        const entry = () => getEntry(entryId);
        let res = await ACTIONS.saveSettlement({ entryId, settlement: { name: `${PREFIX} Port`, distance: 240, size: "city" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        const sid = res.id;
        let routeId = null, questId = null, routeId2 = null, questId2 = null;
        const post = await addTradingPost();
        try {
          assert.deepEqual(getRecord(entry()).settlements[sid], { id: sid, name: `${PREFIX} Port`, distance: 240, size: "city" });
          const app = BastionSheet.open(entryId, { tab: "routes" });
          await app.render({ force: true });
          const place = app.element.querySelector(`[data-section="routes"] .dxpb-place[data-key="gm:${sid}"]`);
          assert.ok(place, "the settlement in the list");
          assert.include(place.querySelector(".dxpb-place-icon")?.getAttribute("src") ?? "", "assets/settlements/city.svg", "the city icon");
          assert.include(place.textContent, "240");
          assert.ok(place.querySelector('[data-action="tradeSeek"]'), "owners can seek a route there");
          assert.ok(place.querySelector('[data-action="settlementEdit"]'), "the GM can edit it");
          await app.close();
          res = await ACTIONS.saveSettlement({ entryId, settlement: { id: sid, name: `${PREFIX} Port`, distance: 260, size: "city" } }, game.user);
          assert.equal(getRecord(entry()).settlements[sid].distance, 260, "edited");
          res = await ACTIONS.proposeTradeRoute({ entryId, key: `gm:${sid}`, goods: "spices" }, game.user);
          assert.isTrue(res.ok, res.reason);
          routeId = res.routeId;
          questId = res.questId;
          const route = getRecord(entry()).tradeRoutes[routeId];
          assert.equal(route.state, "accepted", "sought routes start as being negotiated");
          assert.equal(route.distance, 260);
          assert.equal(route.size, "city");
          assert.isTrue(route.proposed);
          res = await ACTIONS.proposeTradeRoute({ entryId, key: `gm:${sid}`, goods: "wine" }, game.user);
          assert.isTrue(res.ok, "a city holds several routes");
          routeId2 = res.routeId;
          questId2 = res.questId;
          const app2 = BastionSheet.open(entryId, { tab: "routes" });
          await app2.render({ force: true });
          assert.include(app2.element.querySelector(`.dxpb-place[data-key="gm:${sid}"]`)?.textContent ?? "", t("Trade.PlaceRoutes", { n: 2, max: 12 }));
          await app2.close();
          res = await ACTIONS.removeSettlement({ entryId, id: sid }, game.user);
          assert.isTrue(res.ok);
          assert.notOk(getRecord(entry()).settlements?.[sid]);
          assert.ok(getRecord(entry()).tradeRoutes[routeId], "the route goes on");
        } finally {
          if (getRecord(entry()).settlements?.[sid]) await patchRecord(entry(), { [`settlements.${sid}`]: undefined });
          for (const r of [routeId, routeId2]) if (r) await patchRecord(entry(), { [`tradeRoutes.${r}`]: undefined });
          for (const q of [questId, questId2]) {
            if (!q) continue;
            const store = game.journal.find(j => j.getFlag("dxcufgbs-quest-log", `quests.${q}`));
            await store?.update({ [`flags.dxcufgbs-quest-log.quests.-=${q}`]: null });
          }
          await post.remove();
        }
      });

      it("the Bastion window has the same Facilities page", async () => {
        const app = BastionSheet.open(entryId, { tab: "facilities" });
        await app.render({ force: true });
        try {
          await checkFacilitiesPage(() => app, async () => { app.tab = "facilities"; await app.render(); });
        } finally {
          await app.close();
        }
      });

      it("the world's dnd5e special facilities can be added from the Projects page, by level and free slots", async () => {
        let cls = null, smithy = null, vault = null, app = null;
        try {
          [cls] = await hero.createEmbeddedDocuments("Item", [{ name: `${PREFIX} Fighter`, type: "class", system: { identifier: "fighter", levels: 5 } }]);
          smithy = await Item.create({ name: `${PREFIX} Smithy`, type: "facility",
            system: { type: { value: "special", subtype: "smithy" }, level: 5, size: "roomy" } });
          vault = await Item.create({ name: `${PREFIX} Demiplane`, type: "facility",
            system: { type: { value: "special", subtype: "demiplane" }, level: 17, size: "roomy" } });
          app = BastionSheet.open(entryId, { tab: "projects" });
          await app.render({ force: true });
          const row = id => app.element.querySelector(`.dxpb-system-facility[data-uuid="${id}"]`);
          assert.ok(row(smithy.uuid), "listed in the catalog");
          assert.ok(row(smithy.uuid).closest(".dxpb-group"), "under a group");
          assert.ok(row(vault.uuid)?.classList.contains("dxpb-locked"), "a level 17 facility is locked");
          // Too high a level: refused by the GM side too.
          let res = await ACTIONS.addSystemFacility({ entryId, uuid: vault.uuid, actorId: hero.id }, game.user);
          assert.isFalse(res.ok);
          res = await ACTIONS.addSystemFacility({ entryId, uuid: smithy.uuid, actorId: hero.id }, game.user);
          assert.isTrue(res.ok, res.reason);
          const added = hero.itemTypes.facility.find(i => i.name === `${PREFIX} Smithy`);
          assert.ok(added, "on the character's sheet");
          assert.equal(added.getFlag(MODULE_ID, "entryId"), entryId);
          res = await ACTIONS.addSystemFacility({ entryId, uuid: smithy.uuid, actorId: hero.id }, game.user);
          assert.isFalse(res.ok, "not twice");
          app.tab = "facilities";
          await app.render();
          const titles = [...app.element.querySelectorAll('[data-section="trade"] .dxpb-fac .title')].map(x => x.textContent.trim());
          assert.include(titles, `${PREFIX} Smithy`, "a smithy is trade and crafting");
          // Never from another actor's sheet, even a special facility (only world and compendium items).
          res = await ACTIONS.addSystemFacility({ entryId, uuid: added.uuid, actorId: ally.id }, game.user);
          assert.isFalse(res.ok, "an item on an actor is no catalog source");
          await added.delete();
        } finally {
          await app?.close();
          await smithy?.delete();
          await vault?.delete();
          await cls?.delete();
        }
      });

      it("with the system's Bastion rules off, the GMs get one chat card that can turn them on (turn button off)", async () => {
        const { postSystemRulesNotice: post, resolveSystemRulesNotice } = await import("../system-rules.js");
        // As if this GM were the responsible one (another GM may be logged in too).
        const postSystemRulesNotice = () => post({ responsible: true });
        const savedCfg = game.settings.get("dnd5e", "bastionConfiguration");
        const plainCfg = typeof savedCfg?.toObject === "function" ? savedCfg.toObject() : { ...savedCfg };
        const savedState = game.settings.get(MODULE_ID, "systemRulesNotice");
        const messages = [];
        try {
          await game.settings.set("dnd5e", "bastionConfiguration", { ...plainCfg, enabled: false, button: true });
          await game.settings.set(MODULE_ID, "systemRulesNotice", "");
          const msg = await postSystemRulesNotice();
          assert.ok(msg, "a card");
          messages.push(msg);
          assert.isTrue(msg.getFlag(MODULE_ID, "systemRules"));
          assert.sameMembers(msg.whisper, game.users.filter(u => u.isGM).map(u => u.id), "whispered to the GMs only");
          assert.equal(game.settings.get(MODULE_ID, "systemRulesNotice"), "posted");
          assert.isNull(await postSystemRulesNotice(), "once per world");
          assert.isTrue(await resolveSystemRulesNotice("enable", msg));
          const cfg = game.settings.get("dnd5e", "bastionConfiguration");
          assert.isTrue(cfg.enabled, "the system's rules are on");
          assert.isFalse(cfg.button, "the system's turn button stays off");
          assert.equal(cfg.duration, plainCfg.duration ?? 7, "the turn length is kept");
          assert.equal(game.settings.get(MODULE_ID, "systemRulesNotice"), "enabled");
          assert.notInclude(game.messages.get(msg.id).content, "data-dxpb-system-rules", "the card's buttons are gone");
          // Kept off: remembered, and nothing changes in the system.
          await game.settings.set("dnd5e", "bastionConfiguration", { ...plainCfg, enabled: false });
          await game.settings.set(MODULE_ID, "systemRulesNotice", "");
          const again = await postSystemRulesNotice();
          messages.push(again);
          await resolveSystemRulesNotice("dismiss", again);
          assert.isFalse(game.settings.get("dnd5e", "bastionConfiguration").enabled);
          assert.equal(game.settings.get(MODULE_ID, "systemRulesNotice"), "dismissed");
          assert.isNull(await postSystemRulesNotice(), "not asked again");
        } finally {
          await game.settings.set("dnd5e", "bastionConfiguration", plainCfg);
          await game.settings.set(MODULE_ID, "systemRulesNotice", savedState);
          for (const m of messages) await m?.delete();
        }
      });

      it("opening the Bastion's journal opens the Bastion page without drawing the journal sheet first", async () => {
        const entry = getEntry(entryId);
        await BastionSheet.instances.get(entryId)?.close();
        let drawn = false;
        const hook = Hooks.on("renderJournalEntrySheet", app => { if (app.document?.id === entryId) drawn = true; });
        try {
          await entry.sheet.render(true);
          for (let i = 0; i < 40 && !BastionSheet.instances.get(entryId)?.rendered; i++) await new Promise(r => setTimeout(r, 50));
          assert.ok(BastionSheet.instances.get(entryId)?.rendered, "the Bastion page");
          assert.isFalse(drawn, "the journal sheet never drew");
          assert.isFalse(entry.sheet.rendered);
        } finally {
          Hooks.off("renderJournalEntrySheet", hook);
          await BastionSheet.instances.get(entryId)?.close();
        }
      });

      it("the party's group sheet keeps a rook button in its header", async () => {
        await group.sheet.render({ force: true });
        for (let i = 0; i < 20 && !group.sheet.element?.querySelector(".dxpb-open-bastion"); i++) await new Promise(r => setTimeout(r, 50));
        assert.ok(group.sheet.element.querySelector(".window-header .dxpb-open-bastion"));
        await group.sheet.close();
      });

      it("reads DMG defenders and hirelings from the dnd5e facilities", () => {
        const ctx = systemContext(getRecord(getEntry(entryId)));
        assert.equal(ctx.dmgDefenders, 2);
        assert.equal(ctx.dmgHirelings, 1);
        const { stats } = statsFor(getRecord(getEntry(entryId)));
        assert.equal(stats.garrison, 22, "2 defenders + 20 guards");
        assert.equal(stats.wall.integrity, 160);
      });

      it("hiring keeps the founding garrison; more guards need a Barracks", async () => {
        let res = await ACTIONS.hire({ entryId, guards: 20 }, game.user);
        assert.isTrue(res.ok);
        assert.equal(getRecord(getEntry(entryId)).garrison.guards, 20, "the founding 20 guards stay");
        await ACTIONS.hire({ entryId, guards: 35 }, game.user);
        assert.equal(getRecord(getEntry(entryId)).garrison.guards, 20, "no Barracks: no more than 20");
        await ACTIONS.hire({ entryId, guards: 15 }, game.user);
        assert.equal(getRecord(getEntry(entryId)).garrison.guards, 15, "dismissing works");
        await ACTIONS.hire({ entryId, guards: 20 }, game.user);
        assert.equal(getRecord(getEntry(entryId)).garrison.guards, 15, "dismissed guards can't be rehired without a Barracks");
        const { patchRecord } = await import("../store.js");
        await patchRecord(getEntry(entryId), { "garrison.guards": 20 });
      });

      it("the edit wizard previews the real Bastion's stats", async () => {
        const wiz = new FoundingWizard({ entryId });
        const { stats: real } = statsFor(getRecord(getEntry(entryId)));
        const preview = computeStats(wiz.previewRecord(), { rules: rules(), catalog: catalog(), ctx: {} });
        assert.equal(preview.wall.integrity, real.wall.integrity, "same wall integrity as the built Bastion");
        assert.equal(preview.housing, real.housing, "same housing");
      });

      it("the Structure step offers one first building, suggested by the structure; the GM's pick sticks", async () => {
        const wiz = new FoundingWizard();
        wiz.step = 3;
        await wiz.render({ force: true });
        const radios = () => [...wiz.element.querySelectorAll(".dxpb-first-buildings input[name=first]")];
        assert.isAtLeast(radios().length, 4, "a few options");
        assert.equal(radios().filter(r => r.checked).length, 1, "exactly one");
        assert.equal(radios().find(r => r.checked).value, "hall", "a keep suggests a hall");
        const pickRadio = async (sel, value) => {
          const r = wiz.element.querySelector(`${sel}[value="${value}"]`);
          r.checked = true;
          r.dispatchEvent(new Event("change", { bubbles: true }));
          await new Promise(res => setTimeout(res, 300));
        };
        await pickRadio("input[name=structureType]", "temple");
        assert.equal(radios().find(r => r.checked).value, "chapel", "a temple suggests a chapel");
        await pickRadio(".dxpb-first-buildings input[name=first]", "tower");
        assert.equal(wiz.answers.first, "tower");
        await pickRadio("input[name=structureType]", "manor");
        assert.equal(radios().find(r => r.checked).value, "tower", "the GM's pick stays");
        const preview = wiz.previewRecord();
        assert.deepEqual(Object.values(preview.features).map(f => f.id), ["watchtower"], "one building from this step");
        await wiz.close();
      });

      it("the wizard lets the GM pick the battle map's ground whatever the terrain; editing it redraws the map", async () => {
        const wiz = new FoundingWizard({ entryId });
        wiz.step = 3; // structure
        await wiz.render({ force: true });
        const tiles = wiz.element.querySelectorAll(".dxpb-map-ground input[name=mapGround]");
        assert.equal(tiles.length, 9, "Automatic and eight grounds");
        assert.isTrue(wiz.element.querySelector(".dxpb-map-ground input[value='']").checked, "Automatic at first");
        const sand = wiz.element.querySelector(".dxpb-map-ground input[value=sand]");
        sand.checked = true;
        sand.dispatchEvent(new Event("change", { bubbles: true }));
        for (let i = 0; i < 40 && wiz.answers.mapGround !== "sand"; i++) await new Promise(r => setTimeout(r, 50));
        assert.equal(wiz.answers.mapGround, "sand");
        assert.equal(planFor(wiz.previewRecord()).ground, "sand", "on hills, sand all the same");
        await wiz.close();
        // Saving it on a Bastion with a battle map redraws the map.
        let redrawn = false;
        const hook = Hooks.on(`${MODULE_ID}.mapLookChanged`, ({ entryId: id }) => { if (id === entryId) redrawn = true; });
        await ACTIONS.updateRecord({ entryId, changes: { mapGround: "snow" } }, game.user);
        Hooks.off(`${MODULE_ID}.mapLookChanged`, hook);
        assert.isTrue(redrawn);
        assert.equal(getRecord(getEntry(entryId)).mapGround, "snow");
        assert.equal(planFor(getRecord(getEntry(entryId))).ground, "snow");
        await ACTIONS.updateRecord({ entryId, changes: { mapGround: null } }, game.user);
      });

      it("the Bastion page shows the picture the GM chose", async () => {
        const pic = "modules/dxcufgbs-player-bastions/assets/sites/hilltop.webp";
        await ACTIONS.updateRecord({ entryId, changes: { image: pic } }, game.user);
        const app = BastionSheet.open(entryId);
        await app.render({ force: true });
        assert.include(app.element.querySelector(".dxpb-hero img").getAttribute("src"), "sites/hilltop.webp");
        await app.close();
        await ACTIONS.updateRecord({ entryId, changes: { image: null } }, game.user);
      });

      it("measures distances on the map scene", () => {
        const d = sceneDistance(scene, { x: 0, y: 0 }, { x: scene.grid.size * 2, y: 0 });
        assert.closeTo(d, scene.grid.distance * 2, 0.2);
        assert.isArray(settlementsNear(scene, { x: 1000, y: 1000 }));
      });

      it("full grounds block building until they are extended; the walls grow with them", async () => {
        const { patchRecord } = await import("../store.js");
        let rec = getRecord(getEntry(entryId));
        assert.equal(statsFor(rec).stats.grounds.key, "plot");
        let res = await ACTIONS.planProject({ entryId, opts: { expansionId: "great-hall" } }, game.user);
        assert.isFalse(res.ok, "a 64-square hall doesn't fit on a plot with 51 free");
        assert.include(res.reason, "Extend the grounds");
        res = await ACTIONS.planProject({ entryId, opts: { kind: "grounds" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        const pid = res.projectId;
        let p = getRecord(getEntry(entryId)).projects[pid];
        assert.equal(p.toGrounds, "compound");
        await patchRecord(getEntry(entryId), { treasury: (getRecord(getEntry(entryId)).treasury ?? 0) + p.cost });
        res = await ACTIONS.fundProject({ entryId, projectId: pid, amount: p.cost, from: "treasury" }, game.user);
        assert.isTrue(res.ok, res.reason);
        res = await ACTIONS.construction({ entryId, projectId: pid, action: "start" }, game.user);
        assert.isTrue(res.ok, res.reason);
        // Skip most of the long wall work, then let a turn finish it.
        await patchRecord(getEntry(entryId), { [`projects.${pid}.progress`]: p.days - 1 });
        await runTurn(getEntry(entryId), { systemAdvance: false });
        rec = getRecord(getEntry(entryId));
        assert.equal(rec.projects[pid].state, "complete");
        assert.equal(rec.grounds, "compound");
        assert.equal(Object.values(rec.features).find(f => f.id === "wall").count, 96);
        res = await ACTIONS.planProject({ entryId, opts: { expansionId: "great-hall" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        await ACTIONS.removeProject({ entryId, projectId: res.projectId }, game.user);
      });

      it("the Projects tab shows the grounds and the room each building takes", async () => {
        const app = BastionSheet.open(entryId);
        app.tab = "projects";
        await app.render({ force: true });
        assert.ok(app.element.querySelector(".dxpb-grounds"), "grounds panel");
        assert.include(app.element.querySelector(".dxpb-grounds").textContent, "Compound");
        assert.ok(app.element.querySelector("[data-action=extendGrounds]"), "extend button to a Holding");
        await app.close();
      });

      it("draws the battle map: a scene of the grounds with walls and doors; new buildings join, nothing moves", async () => {
        const { patchRecord } = await import("../store.js");
        let scene = await buildMap(getEntry(entryId), { notify: false });
        made.scenes.push(scene.id);
        let rec = getRecord(getEntry(entryId));
        const plan = planFor(rec);
        assert.equal(rec.map.sceneUuid, scene.uuid);
        assert.equal(scene.width, plan.total * 100);
        assert.equal(scene.grid.size, 100);
        assert.isTrue(scene.environment.globalLight.enabled, "a new map has global illumination on");
        assert.include(scene.background.src, "/bastions/");
        assert.equal(scene.folder?.name, t("FolderName"), "the map is in the Bastions scene folder");
        assert.equal(scene.folder?.type, "Scene");
        await scene.update({ folder: null });
        assert.equal(await fileMaps([scene]), 1, "a map outside any folder is filed (only the test's own scene)");
        assert.equal(scene.folder?.name, t("FolderName"));
        const ours = scene.walls.filter(w => w.getFlag(MODULE_ID, "generated"));
        assert.equal(ours.length, wallData(plan).length);
        assert.ok(ours.some(w => w.door === CONST.WALL_DOOR_TYPES.DOOR), "doors, the gate among them");
        assert.equal(scene.lights.filter(l => l.getFlag(MODULE_ID, "generated")).length, lightData(plan).length, "a light at every fire");
        const tex = await foundry.canvas.loadTexture(scene.background.src);
        assert.ok(tex?.width > 1000, "the picture loads");
        const before = structuredClone(rec.layout);
        await patchRecord(getEntry(entryId), { "features.dxpbMapTest": { id: "smokehouse", builtAt: now() } });
        scene = await buildMap(getEntry(entryId), { notify: false });
        rec = getRecord(getEntry(entryId));
        assert.equal(mapScene(rec).id, scene.id, "the same scene is redrawn");
        assert.equal(rec.map.version, 2);
        assert.ok(rec.layout.dxpbMapTest, "the smokehouse has its squares");
        for (const [fid, p] of Object.entries(before)) assert.deepEqual(rec.layout[fid], p);
        assert.equal(scene.walls.filter(w => w.getFlag(MODULE_ID, "generated")).length, wallData(planFor(rec)).length, "old walls replaced, not doubled");
        const app = BastionSheet.open(entryId);
        app.tab = "projects";
        await app.render({ force: true });
        assert.ok(app.element.querySelector("[data-action=buildMap]"));
        assert.ok(app.element.querySelector("[data-action=viewMap]"));
        await app.close();
        await patchRecord(getEntry(entryId), { "features.dxpbMapTest": undefined });
      });

      it("plans, funds, starts and finishes a Roomy Granary, adding a dnd5e basic facility", async () => {
        let res = await ACTIONS.planProject({ entryId, opts: { expansionId: "granary", size: "roomy" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        const pid = res.projectId;
        let p = getRecord(getEntry(entryId)).projects[pid];
        res = await ACTIONS.fundProject({ entryId, projectId: pid, amount: p.cost, from: "treasury" }, game.user);
        assert.isTrue(res.ok, res.reason);
        res = await ACTIONS.construction({ entryId, projectId: pid, action: "start" }, game.user);
        assert.isTrue(res.ok, res.reason);
        p = getRecord(getEntry(entryId)).projects[pid];
        assert.equal(p.state, "building");
        const before = statsFor(getRecord(getEntry(entryId))).stats.food.cap;
        const turns = Math.ceil(p.days / rules().turnDays);
        for (let i = 0; i < turns; i++) await runTurn(getEntry(entryId), { systemAdvance: false });
        const rec = getRecord(getEntry(entryId));
        assert.equal(rec.projects[pid].state, "complete");
        const after = statsFor(rec).stats.food.cap;
        assert.equal(after - before, 6000);
        const feature = Object.values(rec.features).find(f => f.id === "granary");
        assert.ok(feature?.systemItem, "a system facility item was made");
        const item = await fromUuid(feature.systemItem);
        assert.equal(item.system.type.value, "basic");
      });

      it("the Projects tab totals gold and work in the column headers and lists only what can be planned now", async () => {
        const res = await ACTIONS.planProject({ entryId, opts: { expansionId: "rookery" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        const app = BastionSheet.open(entryId);
        app.tab = "projects";
        await app.render({ force: true });
        const open = Object.values(getRecord(getEntry(entryId)).projects).filter(p => !["complete", "cancelled"].includes(p.state));
        const head = app.element.querySelector("table.dxpb-projects thead").textContent;
        const cost = open.reduce((n, p) => n + p.cost, 0), days = open.reduce((n, p) => n + p.days, 0);
        assert.include(head, cost.toLocaleString(), "the total gold in the Funding header");
        assert.include(head, `/ ${days}`, "the total work in the Build header");
        const listed = [...app.element.querySelectorAll(".dxpb-catalog [data-action=plan][data-id]")].map(el => el.dataset.id);
        assert.notInclude(listed, "wall", "the wall is built: upgraded, not planned again");
        assert.notInclude(listed, "drawbridge", "no drawbridge without a moat");
        assert.notInclude(listed, "rookery", "already planned");
        assert.include(listed, "spike-barricade", "available");
        await app.close();
        await ACTIONS.removeProject({ entryId, projectId: res.projectId }, game.user);
      });

      it("the project list: started projects first, then the least gold left, then the least work left", async () => {
        const { patchRecord } = await import("../store.js");
        const ids = [];
        for (const id of ["rookery", "chapel", "smokehouse"]) {
          const r = await ACTIONS.planProject({ entryId, opts: { expansionId: id } }, game.user);
          assert.isTrue(r.ok, `${id}: ${r.reason}`);
          ids.push(r.projectId);
        }
        const [a, b, c] = ids;
        // a: planned, nothing paid; b: building; c: planned, almost paid.
        const rec = getRecord(getEntry(entryId));
        await patchRecord(getEntry(entryId), {
          [`projects.${b}.state`]: "building", [`projects.${b}.funded`]: rec.projects[b].cost,
          [`projects.${c}.funded`]: rec.projects[c].cost - 1, [`projects.${a}.funded`]: 0
        });
        const app = BastionSheet.open(entryId);
        app.tab = "projects";
        await app.render({ force: true });
        const order = [...app.element.querySelectorAll("tbody.dxpb-project")].map(el => el.dataset.project).filter(id => ids.includes(id));
        assert.deepEqual(order, [b, c, a], "building, then 1 GP left, then all of it left");
        await app.close();
        await patchRecord(getEntry(entryId), Object.fromEntries(ids.flatMap(id => [[`projects.${id}.state`, "planned"], [`projects.${id}.funded`, 0]])));
        for (const id of ids) await ACTIONS.removeProject({ entryId, projectId: id }, game.user);
      });

      it("the Projects tab sums up what one of every missing building would take", async () => {
        const app = BastionSheet.open(entryId);
        app.tab = "projects";
        await app.render({ force: true });
        const box = app.element.querySelector("details.dxpb-everything");
        assert.ok(box, "the summary is there");
        const rows = [...box.querySelectorAll("tbody tr:not(.dxpb-total)")];
        const total = box.querySelector("tr.dxpb-total").children;
        const num = s => Number(String(s).replace(/[^0-9]/g, "")) || 0;
        assert.equal(rows.reduce((n, r) => n + num(r.children[1].textContent), 0), num(total[1].textContent), "buildings add up");
        assert.equal(rows.reduce((n, r) => n + num(r.children[2].textContent), 0), num(total[2].textContent), "gold adds up");
        assert.equal(rows.reduce((n, r) => n + num(r.children[3].textContent), 0), num(total[3].textContent), "work adds up");
        const built = new Set(Object.values(getRecord(getEntry(entryId)).features).map(f => f.id));
        const missing = [...catalog().values()].filter(e => !e.legacy && !built.has(e.id)).length;
        assert.isAtMost(num(total[1].textContent), missing);
        assert.isAbove(num(total[1].textContent), 0);
        await app.close();
      });

      it("the Set crews picker offers as many crews as the Bastion has; more crews on a project: same cost, less time", async () => {
        const { patchRecord } = await import("../store.js");
        const hiredBefore = getRecord(getEntry(entryId)).garrison?.crews ?? 0;
        let res = await ACTIONS.hireCrews({ entryId, crews: 2, from: "free" }, game.user);
        assert.isTrue(res.ok, res.reason);
        res = await ACTIONS.planProject({ entryId, opts: { expansionId: "chapel" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        const pid = res.projectId;
        const before = getRecord(getEntry(entryId)).projects[pid];
        const app = BastionSheet.open(entryId);
        app.tab = "projects";
        await app.render({ force: true });
        let row = app.element.querySelector(`[data-project="${pid}"]`);
        assert.ok(row, "the project row is on the Projects tab");
        const total = statsFor(getRecord(getEntry(entryId))).stats.crews;
        assert.equal(row.querySelectorAll("[name=crews] option").length, Math.min(total, 1 + rules().maxExtraCrews), "one option per crew");
        row.querySelector("[name=crews]").value = "2";
        row.querySelector("[data-action=construction][data-op=crews]").click();
        let p;
        for (let i = 0; i < 40 && !(p = getRecord(getEntry(entryId)).projects[pid])?.extraCrews; i++) await new Promise(r => setTimeout(r, 50));
        assert.equal(p.extraCrews, 2, "three crews in all were set");
        assert.equal(p.state, "planned", "setting crews doesn't change the project's state");
        assert.equal(p.cost, before.cost, "more crews cost nothing more");
        assert.isAtMost(p.days, Math.ceil(before.days / 3) + 1);
        await app.render({ force: true });
        row = app.element.querySelector(`[data-project="${pid}"]`);
        assert.include(row.textContent, t("Crews.OnProject", { n: 3 }));
        // More crews than the Bastion has are refused.
        res = await ACTIONS.construction({ entryId, projectId: pid, extraCrews: total }, game.user);
        assert.isFalse(res.ok);
        assert.equal(res.code, "tooMany");
        await app.close();
        await ACTIONS.removeProject({ entryId, projectId: pid }, game.user);
        await patchRecord(getEntry(entryId), { "garrison.crews": hiredBefore });
      });

      it("one building crew builds one project at a time; a queued one starts by itself when the crew is free", async () => {
        const { patchRecord } = await import("../store.js");
        const entry = () => getEntry(entryId);
        await patchRecord(entry(), { "garrison.crews": 0 });
        assert.equal(statsFor(getRecord(entry())).stats.crews, 1, "a Bastion starts with one crew");
        const plan = async id => {
          const res = await ACTIONS.planProject({ entryId, opts: { expansionId: id } }, game.user);
          assert.isTrue(res.ok, res.reason);
          const pp = getRecord(entry()).projects[res.projectId];
          await patchRecord(entry(), { [`projects.${res.projectId}.funded`]: pp.cost });
          return res.projectId;
        };
        const a = await plan("chapel");
        const b = await plan("rookery");
        let res = await ACTIONS.construction({ entryId, projectId: a, action: "start" }, game.user);
        assert.isTrue(res.ok, res.reason);
        res = await ACTIONS.construction({ entryId, projectId: b, action: "start" }, game.user);
        assert.isFalse(res.ok, "the only crew is busy");
        assert.equal(res.code, "busy");
        assert.equal(res.reason, t("Notify.Crews.busy"));
        // A second crew on the running project is refused too: none is free.
        res = await ACTIONS.construction({ entryId, projectId: a, extraCrews: 1 }, game.user);
        assert.isFalse(res.ok);
        res = await ACTIONS.construction({ entryId, projectId: b, action: "queue" }, game.user);
        assert.isTrue(res.ok, res.reason);
        assert.equal(getRecord(entry()).projects[b].state, "queued");

        // The counter on the Projects tab: 1 of 1 at work, 1 queued.
        const app = BastionSheet.open(entryId);
        app.tab = "projects";
        await app.render({ force: true });
        const count = app.element.querySelector(".dxpb-crew-count");
        assert.equal(count.dataset.crewsUsed, "1");
        assert.equal(count.dataset.crewsTotal, "1");
        assert.include(app.element.querySelector(`[data-project="${b}"]`).textContent, t("Crews.WaitCrew"));

        // Pausing the chapel frees the crew: the rookery starts by itself.
        res = await ACTIONS.construction({ entryId, projectId: a, action: "pause" }, game.user);
        assert.isTrue(res.ok, res.reason);
        assert.deepEqual(res.started, [b]);
        assert.equal(getRecord(entry()).projects[b].state, "building");
        res = await ACTIONS.construction({ entryId, projectId: a, action: "resume" }, game.user);
        assert.isFalse(res.ok, "the chapel can't resume while the rookery has the crew");

        // Hiring a crew from the treasury lets both run; it costs the hiring fee.
        await patchRecord(entry(), { treasury: (getRecord(entry()).treasury ?? 0) + rules().crewHireCost });
        const gold = getRecord(entry()).treasury;
        app.element.querySelector("[name=crewFrom]").value = "treasury";
        app.element.querySelector("[data-action=hireCrew][data-delta='1']").click();
        for (let i = 0; i < 40 && !getRecord(entry()).garrison?.crews; i++) await new Promise(r => setTimeout(r, 50));
        assert.equal(getRecord(entry()).garrison.crews, 1, "the Hire button hired a crew");
        assert.equal(getRecord(entry()).treasury, gold - rules().crewHireCost);
        res = await ACTIONS.construction({ entryId, projectId: a, action: "resume" }, game.user);
        assert.isTrue(res.ok, res.reason);
        // Both crews are at work: neither can be dismissed.
        res = await ACTIONS.hireCrews({ entryId, crews: 0 }, game.user);
        assert.isFalse(res.ok);

        // The rookery finishes on a turn; the chapel (made long here) goes on; nothing waits.
        await patchRecord(entry(), { [`projects.${b}.progress`]: getRecord(entry()).projects[b].days - 1, [`projects.${a}.days`]: 1000 });
        await runTurn(entry(), { systemAdvance: false });
        const rec = getRecord(entry());
        assert.equal(rec.projects[b].state, "complete");
        assert.equal(rec.projects[a].state, "building");
        await app.close();
        // Clean up: the test rookery and chapel go, and the hired crew.
        const fid = Object.entries(rec.features).find(([, f]) => f.id === "rookery")?.[0];
        await patchRecord(entry(), { [`projects.${a}.state`]: "planned", [`projects.${a}.funded`]: 0, "garrison.crews": 0,
          ...(fid ? { [`features.${fid}`]: undefined } : {}) });
        await ACTIONS.removeProject({ entryId, projectId: a }, game.user);
      });

      it("with the long-rest clock, each party long rest is a day of work; members resting together count once", async () => {
        const { patchRecord } = await import("../store.js");
        await game.settings.set(MODULE_ID, "clock", "rests");
        await game.settings.set(MODULE_ID, "timePrompt", "off");
        try {
          let res = await ACTIONS.planProject({ entryId, opts: { expansionId: "chapel" } }, game.user);
          assert.isTrue(res.ok, res.reason);
          const pid = res.projectId;
          await patchRecord(getEntry(entryId), { [`projects.${pid}.days`]: 4, [`projects.${pid}.funded`]: getRecord(getEntry(entryId)).projects[pid].cost,
            [`projects.${pid}.state`]: "building", [`projects.${pid}.progress`]: 0 });
          const progress = () => getRecord(getEntry(entryId)).projects[pid].progress;
          const count = () => getRecord(getEntry(entryId)).rests?.count ?? 0;
          const waitFor = async (fn) => { for (let i = 0; i < 60 && !fn(); i++) await new Promise(r => setTimeout(r, 50)); };
          const rest = actor => actor.longRest({ dialog: false, chat: false, newDay: false, advanceTime: false });
          const start = count();

          // The sheet counts in long rests now.
          const app = BastionSheet.open(entryId);
          app.tab = "projects";
          await app.render({ force: true });
          const row = app.element.querySelector(`[data-project="${pid}"]`);
          assert.include(row.textContent, t("FinishesRests", { n: 4 }));
          assert.include(row.textContent, `4 ${t("LongRests")}`);
          await app.close();

          await rest(hero);
          await waitFor(() => progress() === 1);
          assert.equal(progress(), 1, "the hero's long rest is a day of work");
          await rest(ally);
          await new Promise(r => setTimeout(r, 400));
          assert.equal(progress(), 1, "the ally resting with the hero is the same rest");
          await rest(hero);
          await waitFor(() => progress() === 2);
          assert.equal(progress(), 2, "the hero resting again is a new rest");
          assert.equal(count() - start, 2);

          // The GM's button counts one by hand; two more finish the chapel.
          res = await ACTIONS.countRest({ entryId }, game.user);
          assert.isTrue(res.counted);
          res = await ACTIONS.countRest({ entryId }, game.user);
          assert.equal(res.completed.map(c => c.projectId)[0], pid);
          assert.equal(getRecord(getEntry(entryId)).projects[pid].state, "complete");
          // Take the test chapel down again so the later tests have the same room.
          await patchRecord(getEntry(entryId), { [`features.${res.completed[0].featureId}`]: undefined });

          // A turn with this clock leaves the building work alone and starts the count of rests again.
          res = await ACTIONS.planProject({ entryId, opts: { expansionId: "rookery" } }, game.user);
          const pid2 = res.projectId;
          await patchRecord(getEntry(entryId), { [`projects.${pid2}.days`]: 3, [`projects.${pid2}.funded`]: getRecord(getEntry(entryId)).projects[pid2].cost,
            [`projects.${pid2}.state`]: "building" });
          await runTurn(getEntry(entryId), { systemAdvance: false });
          const rec = getRecord(getEntry(entryId));
          assert.equal(rec.projects[pid2].progress, 0);
          assert.equal(rec.rests.sinceTurn, 0);
          await patchRecord(getEntry(entryId), { [`projects.${pid2}.state`]: "planned", [`projects.${pid2}.funded`]: 0 });
          await ACTIONS.removeProject({ entryId, projectId: pid2 }, game.user);
        } finally {
          await game.settings.set(MODULE_ID, "clock", "calendar");
          await game.settings.set(MODULE_ID, "timePrompt", saved.timePrompt);
        }
      });

      it("with the long-rest clock the Bastion page shows no dates, only long rests", async () => {
        await game.settings.set(MODULE_ID, "clock", "rests");
        try {
          const rec = getRecord(getEntry(entryId));
          const { patchRecord } = await import("../store.js");
          // Something on every tab that would carry a date: history, a merchant leaving, a finished project.
          const turnTime = rec.turn?.lastTime ?? 0;
          await patchRecord(getEntry(entryId), { merchant: { id: "m", label: "Peddler", arrivedAt: turnTime, leavesAt: turnTime + 3 * 86400, stock: [] } });
          const app = BastionSheet.open(entryId);
          const dates = new Set([formatGameTime(turnTime), formatGameTime(turnTime + 3 * 86400), ...(rec.history ?? []).map(h => formatGameTime(h.time ?? 0))]);
          for (const tab of ["overview", "projects", "trade", "routes", "history", "dispatches"]) {
            app.tab = tab;
            await app.render({ force: true });
            for (const d of dates) assert.notInclude(app.element.textContent, d, `${tab}: no date`);
            if (tab === "trade") assert.include(app.element.textContent, t("DueRests", { n: 3 }));
          }
          await app.close();
          await patchRecord(getEntry(entryId), { merchant: null });
        } finally {
          await game.settings.set(MODULE_ID, "clock", "calendar");
        }
      });

      it("the GM's Finish now button finishes a planned project at once; players can't", async () => {
        const res = await ACTIONS.planProject({ entryId, opts: { expansionId: "rookery" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        const pid = res.projectId;
        const app = BastionSheet.open(entryId);
        app.tab = "projects";
        await app.render({ force: true });
        assert.ok(app.element.querySelector(`[data-project="${pid}"] [data-action=finishProject]`), "the GM sees the button");
        await app.close();
        let threw = false;
        try { await ACTIONS.finishProject({ entryId, projectId: pid }, { isGM: false, id: "x", name: "Player" }); } catch { threw = true; }
        assert.isTrue(threw, "players can't");
        const out = await ACTIONS.finishProject({ entryId, projectId: pid }, game.user);
        assert.isTrue(out.ok, out.reason);
        const rec = getRecord(getEntry(entryId));
        assert.equal(rec.projects[pid].state, "complete");
        const fid = out.completed[0].featureId;
        assert.equal(rec.features[fid].id, "rookery");
        const { patchRecord } = await import("../store.js");
        await patchRecord(getEntry(entryId), { [`features.${fid}`]: undefined });
      });

      it("the party queues planned projects and orders them; when one is done the next in the queue starts at once", async () => {
        const { patchRecord } = await import("../store.js");
        const entry = () => getEntry(entryId);
        await patchRecord(entry(), { "garrison.crews": 0 });
        const plan = async id => {
          const res = await ACTIONS.planProject({ entryId, opts: { expansionId: id } }, game.user);
          assert.isTrue(res.ok, `${id}: ${res.reason}`);
          await patchRecord(entry(), { [`projects.${res.projectId}.funded`]: getRecord(entry()).projects[res.projectId].cost });
          return res.projectId;
        };
        const [a, b, c] = [await plan("chapel"), await plan("rookery"), await plan("smokehouse")];
        let res = await ACTIONS.construction({ entryId, projectId: a, action: "start" }, game.user);
        assert.isTrue(res.ok, res.reason);

        const app = BastionSheet.open(entryId);
        app.tab = "projects";
        await app.render({ force: true });
        const click = async (pid, op) => {
          app.element.querySelector(`[data-project="${pid}"] [data-action=queueProject][data-op=${op}]`).click();
          await new Promise(r => setTimeout(r, 300));
          await app.render({ force: true });
        };
        assert.ok(app.element.querySelector(`[data-project="${b}"] [data-action=queueProject][data-op=add]`), "a planned project has a Queue button");
        await click(b, "add");
        await click(c, "add");
        const { queueOrder } = await import("../core/crews.js");
        assert.deepEqual(queueOrder(getRecord(entry()).projects).map(p => p.id), [b, c], "queued in the order they were added");
        assert.include(app.element.querySelector(`[data-project="${b}"]`).textContent, t("BuildQueue.Place", { n: 1 }));
        assert.ok(app.element.querySelector(`[data-project="${b}"] [data-op=up]`).disabled, "the first can't move up");
        await click(c, "up");
        assert.deepEqual(queueOrder(getRecord(entry()).projects).map(p => p.id), [c, b], "the smokehouse moved up");
        const rows = [...app.element.querySelectorAll("tbody.dxpb-project")].map(el => el.dataset.project).filter(id => [a, b, c].includes(id));
        assert.deepEqual(rows, [a, c, b], "the list shows the running project, then the queue in its order");

        // Someone who isn't an owner can't touch the queue.
        let refused = false;
        try { refused = (await ACTIONS.queueProject({ entryId, projectId: b, op: "up" }, { isGM: false, id: "x", name: "Stranger" })).ok === false; }
        catch { refused = true; }
        assert.isTrue(refused);

        // The chapel is done: the smokehouse (first in the queue) starts at once, the rookery waits.
        res = await ACTIONS.finishProject({ entryId, projectId: a }, game.user);
        assert.isTrue(res.ok, res.reason);
        let rec = getRecord(entry());
        assert.equal(rec.projects[c].state, "building");
        assert.equal(rec.projects[b].state, "queued");
        // Taking the rookery out of the queue makes it plain planned again.
        await click(b, "remove");
        assert.equal(getRecord(entry()).projects[b].state, "planned");
        await app.close();

        rec = getRecord(entry());
        const fids = Object.entries(rec.features).filter(([, f]) => f.id === "chapel").map(([fid]) => fid).slice(-1);
        await patchRecord(entry(), Object.fromEntries([
          ...[b, c].flatMap(id => [[`projects.${id}.state`, "planned"], [`projects.${id}.funded`, 0]]),
          ...fids.map(fid => [`features.${fid}`, undefined])
        ]));
        for (const id of [b, c]) await ACTIONS.removeProject({ entryId, projectId: id }, game.user);
      });

      it("the Prices setting re-prices planned projects; gold paid beyond the new price goes into the treasury", async () => {
        const { patchRecord } = await import("../store.js");
        const entry = () => getEntry(entryId);
        const res = await ACTIONS.planProject({ entryId, opts: { expansionId: "chapel" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        const pid = res.projectId;
        const dmgCost = getRecord(entry()).projects[pid].cost;
        const gold = getRecord(entry()).treasury ?? 0;
        try {
          await patchRecord(entry(), { [`projects.${pid}.funded`]: dmgCost });
          assert.equal(rules().crewHireCost, 50, "DMG crew price");
          await game.settings.set(MODULE_ID, "buildPrice", "fair");
          let p;
          for (let i = 0; i < 60 && (p = getRecord(entry()).projects[pid]).price?.scale !== 1.2; i++) await new Promise(r => setTimeout(r, 100));
          assert.equal(p.price?.scale, 1.2, "re-priced at Fair");
          assert.isBelow(p.cost, dmgCost, "cheaper");
          assert.equal(p.funded, p.cost, "paid in full at the new price");
          assert.equal(getRecord(entry()).treasury, gold + dmgCost - p.cost, "the rest went into the treasury");
          assert.equal(rules().crewHireCost, 40, "Fair crew price");
          // The catalog shows the Fair price too.
          const app = BastionSheet.open(entryId);
          app.tab = "projects";
          await app.render({ force: true });
          assert.include(app.element.querySelector(`[data-project="${pid}"]`).textContent, p.cost.toLocaleString());
          await app.close();
          await game.settings.set(MODULE_ID, "buildPrice", "dmg");
          for (let i = 0; i < 60 && getRecord(entry()).projects[pid].price?.scale !== 1; i++) await new Promise(r => setTimeout(r, 100));
          assert.equal(getRecord(entry()).projects[pid].cost, dmgCost, "back at the DMG's price");
        } finally {
          if (game.settings.get(MODULE_ID, "buildPrice") !== "dmg") await game.settings.set(MODULE_ID, "buildPrice", "dmg");
          await patchRecord(entry(), { treasury: gold, [`projects.${pid}.funded`]: 0 });
          await ACTIONS.removeProject({ entryId, projectId: pid }, game.user);
        }
      });

      it("a room with an enlarge project planned shows that instead of its upgrade arrow, until the project goes", async () => {
        const { ENLARGE } = await import("../data/catalog.js");
        const rec = getRecord(getEntry(entryId));
        const [fid] = Object.entries(rec.features).find(([, f]) => catalog().get(f.id)?.unit === "sized" && ENLARGE[f.size]) ?? [];
        assert.ok(fid, "the test Bastion has a room that can be enlarged");
        const app = BastionSheet.open(entryId, { tab: "facilities" });
        await app.render({ force: true });
        const row = () => app.element.querySelector(`.dxpb-facpage [data-fid="${fid}"]`);
        assert.equal(row()?.querySelector(".dxpb-fac-up")?.dataset.kind, "enlarge", "an enlarge arrow");
        const res = await ACTIONS.planProject({ entryId, opts: { kind: "enlarge", featureId: fid } }, game.user);
        assert.isTrue(res.ok, res.reason);
        await app.render({ force: true });
        assert.notExists(row().querySelector(".dxpb-fac-up"), "no arrow while the enlarge project is planned");
        assert.include(row().textContent, t("Busy.enlarge", { state: t("State.planned") }));
        await ACTIONS.removeProject({ entryId, projectId: res.projectId }, game.user);
        await app.render({ force: true });
        assert.exists(row().querySelector(".dxpb-fac-up"), "the arrow is back");
        app.tab = "projects";
        await app.render();
        assert.notExists(app.element.querySelector(".dxpb-built"), "no Built list on the Projects page");
        await app.close();
      });

      it("finishing a project always redraws the battle map, even one that adds no building to the layout", async () => {
        const { patchRecord } = await import("../store.js");
        if (!mapScene(getRecord(getEntry(entryId)))) await buildMap(getEntry(entryId), { notify: false });
        // A layout already in step with the buildings, so nothing else moves when this one finishes.
        const lay = syncLayout(getRecord(getEntry(entryId)), catalog(), rules());
        if (lay.changed) {
          const { writeRecordKeys } = await import("../store.js");
          await writeRecordKeys(getEntry(entryId), { ...getRecord(getEntry(entryId)), layout: lay.layout }, ["layout"]);
        }
        assert.isFalse(syncLayout(getRecord(getEntry(entryId)), catalog(), rules()).changed, "the layout is in step");
        const before = getRecord(getEntry(entryId)).map?.builtAt ?? 0;
        // The spike barricade is a ring along the wall: no layout item.
        const res = await ACTIONS.planProject({ entryId, opts: { expansionId: "spike-barricade" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        const out = await ACTIONS.finishProject({ entryId, projectId: res.projectId }, game.user);
        assert.isTrue(out.ok, out.reason);
        assert.isFalse(out.layoutChanged, "the finish changed nothing on the layout");
        let after = before;
        for (let i = 0; i < 200 && after === before; i++) {
          await new Promise(r => setTimeout(r, 100));
          after = getRecord(getEntry(entryId)).map?.builtAt ?? 0;
        }
        assert.isAbove(after, before, "the map was redrawn");
        const fid = out.completed[0].featureId;
        await patchRecord(getEntry(entryId), { [`features.${fid}`]: undefined });
        await buildMap(getEntry(entryId), { notify: false });
      });

      it("the GM's Finish all button in the Build header finishes every open project; players can't", async () => {
        const a = await ACTIONS.planProject({ entryId, opts: { expansionId: "rookery" } }, game.user);
        const b = await ACTIONS.planProject({ entryId, opts: { expansionId: "chapel" } }, game.user);
        assert.isTrue(a.ok && b.ok, a.reason ?? b.reason);
        const app = BastionSheet.open(entryId);
        app.tab = "projects";
        await app.render({ force: true });
        assert.ok(app.element.querySelector("thead th.dxpb-th-build [data-action=finishAllProjects]"), "the button sits in the Build header");
        await app.close();
        let threw = false;
        try { await ACTIONS.finishAllProjects({ entryId }, { isGM: false, id: "x", name: "Player" }); } catch { threw = true; }
        assert.isTrue(threw, "players can't");
        const out = await ACTIONS.finishAllProjects({ entryId }, game.user);
        assert.isTrue(out.ok, out.reason);
        const rec = getRecord(getEntry(entryId));
        assert.equal(rec.projects[a.projectId].state, "complete");
        assert.equal(rec.projects[b.projectId].state, "complete");
        assert.isFalse(Object.values(rec.projects).some(p => !["complete", "cancelled"].includes(p.state)), "nothing left open");
        const { patchRecord } = await import("../store.js");
        await patchRecord(getEntry(entryId), Object.fromEntries(out.completed.map(c => [`features.${c.featureId}`, undefined])));
      });

      it("a player can't start construction (GM only)", async () => {
        const fake = { isGM: false, id: "x", name: "Player" };
        let threw = false;
        try { await ACTIONS.construction({ entryId, projectId: "none", action: "start" }, fake); } catch { threw = true; }
        assert.isTrue(threw);
      });

      it("cancelling refunds the payers", async () => {
        const res = await ACTIONS.planProject({ entryId, opts: { expansionId: "chapel" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        const pid = res.projectId;
        const gpBefore = hero.system.currency.gp;
        await ACTIONS.fundProject({ entryId, projectId: pid, amount: 500, actorId: hero.id }, game.user);
        assert.equal(game.actors.get(hero.id).system.currency.gp, gpBefore - 500);
        await ACTIONS.construction({ entryId, projectId: pid, action: "cancel" }, game.user);
        assert.equal(game.actors.get(hero.id).system.currency.gp, gpBefore);
      });

      it("upgrades a tiered revenue building after it is built", async () => {
        const entry = getEntry(entryId);
        const { patchRecord } = await import("../store.js");
        await patchRecord(entry, { "features.testmarket": { id: "market-square", tier: 1 } });
        const res = await ACTIONS.planProject({ entryId, opts: { kind: "upgrade", featureId: "testmarket" } }, game.user);
        assert.isTrue(res.ok, res.reason);
        assert.include(getRecord(entry).projects[res.projectId].label, "Market hall");
      });

      it("sends dispatches: Sending is instant, an envoy takes days by distance", async () => {
        await ACTIONS.setPresence({ entryId, presence: "away" }, game.user);
        const rec = getRecord(getEntry(entryId));
        const facility = hero.itemTypes.facility.find(f => f.system.type.value === "special");
        let res = await ACTIONS.sendDispatch({ entryId, method: "sending", actorId: hero.id, distance: 300,
          orders: [{ type: "facility", facility: facility.uuid, facilityUuid: facility.uuid, facilityName: facility.name, order: "recruit" }] }, game.user);
        assert.isTrue(res.ok, res.reason);
        assert.isTrue(res.instant);
        res = await ACTIONS.sendDispatch({ entryId, method: "envoy", actorId: hero.id, distance: 120, gold: 100, orders: [] }, game.user);
        assert.isTrue(res.ok, res.reason);
        assert.equal(res.arrivesAt - now(), 7 * 86400);
        const report = await runTurn(getEntry(entryId), { systemAdvance: false });
        assert.notEqual(report.mode, "maintain", "the Sending dispatch counts as orders (unless it was lost)");
        void rec;
      });

      it("a turn covers its whole week: an envoy arriving mid-week is delivered", async () => {
        const facility = hero.itemTypes.facility.find(f => f.system.type.value === "special");
        const before = getRecord(getEntry(entryId));
        const due = (before.turn?.lastTime ?? now()) + rules().turnDays * 86400;
        const res = await ACTIONS.sendDispatch({ entryId, method: "envoy", actorId: hero.id, distance: 60,
          orders: [{ type: "facility", facility: facility.uuid, facilityUuid: facility.uuid, facilityName: facility.name, order: "recruit" }] }, game.user);
        assert.isTrue(res.ok, res.reason);
        assert.isAbove(res.arrivesAt, now(), "still on the road");
        assert.isAtMost(res.arrivesAt, due, "arrives before the turn is due");
        const report = await runTurn(getEntry(entryId), { systemAdvance: false });
        const d = getRecord(getEntry(entryId)).dispatches[res.dispatchId ?? res.id];
        if (d) assert.notEqual(d.status, "transit", "the dispatch was delivered or lost, not still on the road");
        assert.equal(getRecord(getEntry(entryId)).turn.lastTime, due, "the turn happened at its due time");
        void report;
      });

      it("away with nothing sent: Maintain and a Bastion event", async () => {
        const report = await runTurn(getEntry(entryId), { systemAdvance: false });
        assert.equal(report.mode, "maintain");
        const rec = getRecord(getEntry(entryId));
        assert.ok(Object.keys(rec.events ?? {}).length >= 1);
      });

      it("applies every one of the 11 Bastion events", async () => {
        for (const e of EVENTS) {
          const entry = getEntry(entryId);
          const record = getRecord(entry);
          const { stats, ctx } = statsFor(record);
          const ev = await applyEvent(entry, record, stats, ctx, { key: e.key, label: e.label, text: e.text, roll: null, source: "test" });
          assert.equal(ev.key, e.key);
        }
        const rec = getRecord(getEntry(entryId));
        assert.ok(rec.people.refugees > 0, "refugees arrived");
        assert.ok((rec.vault ?? []).length >= 2, "discovery and treasure are stored");
      });

      it("event decisions: pay the criminal hireling's bribe", async () => {
        const entry = getEntry(entryId);
        const record = getRecord(entry);
        const { stats, ctx } = statsFor(record);
        const ev = await applyEvent(entry, record, stats, ctx, { key: "criminal", label: "Criminal hireling", text: "", roll: null, source: "test" });
        const before = getRecord(entry).treasury;
        const res = await ACTIONS.resolveEvent({ entryId, eventId: ev.id, choice: "pay" }, game.user);
        assert.isTrue(res.ok, res.reason);
        assert.equal(getRecord(entry).treasury, before - ev.data.bribe);
      });

      it("buying a ware under 1 GP charges its real price", async () => {
        const { patchRecord } = await import("../store.js");
        await ACTIONS.setPresence({ entryId, presence: "present" }, game.user);
        await patchRecord(getEntry(entryId), { merchant: { id: "test", label: "Peddler", arrivedAt: now(), leavesAt: now() + 86400,
          stock: [{ uuid: "", name: "Test sack", img: "", price: 0.2, rarity: "mundane" }] } });
        await ally.update({ "system.currency": { pp: 0, gp: 2, ep: 0, sp: 0, cp: 0 } });
        const res = await ACTIONS.buy({ entryId, index: 0, actorId: ally.id, payFrom: "actor" }, game.user);
        assert.isTrue(res.ok, res.reason);
        const c = game.actors.get(ally.id).system.currency;
        const value = c.pp * 1000 + c.gp * 100 + c.ep * 50 + c.sp * 10 + c.cp;
        assert.equal(value, 180, "2 GP minus 2 SP leaves 1 GP 8 SP");
        assert.isTrue(getRecord(getEntry(entryId)).merchant.stock[0].sold);
        await ally.update({ "system.currency.gp": 5000 });
      });

      it("Bastion effects apply to owners inside and leave with them", async () => {
        const flagged = () => game.actors.get(ally.id).effects.filter(e => e.getFlag(MODULE_ID, "bastionEffect")?.entryId === entryId);
        // The responsible GM applies them (this client, or another GM after its update arrives): sync, then wait for it.
        const settled = async (n) => {
          await syncBastionEffects();
          for (let waited = 0; flagged().length !== n && waited < 5000; waited += 100) await new Promise(r => setTimeout(r, 100));
        };
        await ACTIONS.setPresence({ entryId, presence: "present" }, game.user);
        const res = await ACTIONS.saveBastionEffect({ entryId, effect: { name: "Test hearth", changes: [{ type: "ac", value: "1" },
          { type: "resistance", choice: "fire" }] } }, game.user);
        assert.isTrue(res.ok, res.reason);
        await settled(1);
        assert.equal(flagged().length, 1, "inside: the effect is on the character");
        assert.equal(flagged()[0].changes.length, 2);
        const app = BastionEffectsApp.open(entryId);
        await app.render({ force: true });
        assert.ok(app.element.querySelector(`[data-effect="${res.id}"]`), "the GM's list shows it");
        await app.close();
        await ACTIONS.setInside({ entryId, actorId: ally.id, inside: false }, game.user);
        await settled(0);
        assert.equal(flagged().length, 0, "outside: removed");
        await ACTIONS.setInside({ entryId, actorId: ally.id, inside: true }, game.user);
        await ACTIONS.toggleBastionEffect({ entryId, effectId: res.id, disabled: true }, game.user);
        await settled(0);
        assert.equal(flagged().length, 0, "switched off: removed");
        await ACTIONS.removeBastionEffect({ entryId, effectId: res.id }, game.user);
        await ACTIONS.setPresence({ entryId, presence: "present" }, game.user);
        assert.equal(getRecord(getEntry(entryId)).inside, undefined, "Leave / Return clears the marks");
      });

      it("every ware in the Trade tab opens its item page from the compendium", async () => {
        const { stats } = statsFor(getRecord(getEntry(entryId)));
        const stock = await fillStock({ budget: 2000, rarities: ["mundane", "common"] }, stats);
        assert.ok(stock.length, "the compendia have wares");
        const { patchRecord } = await import("../store.js");
        await patchRecord(getEntry(entryId), { merchant: { id: "test", label: "Peddler", arrivedAt: now(), leavesAt: now() + 86400, stock } });
        const app = BastionSheet.open(entryId);
        app.tab = "trade";
        await app.render({ force: true });
        const links = app.element.querySelectorAll("button.dxpb-ware[data-action=viewWare]");
        assert.equal(links.length, stock.length, "every ware is a link");
        links[0].click();
        // A compendium document can come back as a new object each time: look for any open page of it.
        const opened = () => [...foundry.applications.instances.values()].find(a => a.document?.uuid === stock[0].uuid && a.rendered);
        for (let i = 0; i < 100 && !opened(); i++) await new Promise(r => setTimeout(r, 50));
        assert.ok(opened(), `${stock[0].name}'s page opened`);
        await opened().close();
        await app.close();
        await patchRecord(getEntry(entryId), { merchant: null });
      });

      it("fills a merchant's stock within budget", async () => {
        const { stats } = statsFor(getRecord(getEntry(entryId)));
        const stock = await fillStock({ budget: 1000, rarities: ["mundane", "common"] }, stats);
        const total = stock.reduce((n, w) => n + w.price, 0);
        assert.ok(total <= 1000);
      });

      it("runs a live siege day by day", async () => {
        let res = await ACTIONS.startSiege({ entryId, forceKey: "warband" }, game.user);
        assert.isTrue(res.ok);
        res = await ACTIONS.siegeDay({ entryId }, game.user);
        assert.isTrue(res.ok);
        const s = getRecord(getEntry(entryId)).siege;
        assert.equal(s.day, 1);
        assert.isBelow(s.integrity, 160);
        await ACTIONS.endSiege({ entryId }, game.user);
        assert.isNull(getRecord(getEntry(entryId)).siege);
      });

      it("pays the party's dividend split between the owners", async () => {
        const { patchRecord } = await import("../store.js");
        await patchRecord(getEntry(entryId), { dividends: 101 });
        const h = game.actors.get(hero.id).system.currency.gp;
        const a = game.actors.get(ally.id).system.currency.gp;
        const res = await ACTIONS.claimDividend({ entryId }, game.user);
        assert.isTrue(res.ok);
        assert.equal(game.actors.get(hero.id).system.currency.gp, h + 50);
        assert.equal(game.actors.get(ally.id).system.currency.gp, a + 50);
        assert.equal(getRecord(getEntry(entryId)).dividends, 0);
      });

      it("renders every tab of the Bastion page, the wizard steps and the dashboard", async () => {
        const app = BastionSheet.open(entryId);
        await app.render({ force: true });
        for (const tab of ["stats", "defense", "facilities", "projects", "dispatches", "trade", "history", "overview"]) {
          // Click the real tab link, the way a user does.
          app.element.querySelector(`.dxpb-tab[data-tab="${tab}"]`).click();
          for (let i = 0; i < 60 && app.element.querySelector(".dxpb-tab.active")?.dataset.tab !== tab; i++) {
            await new Promise(r => setTimeout(r, 50));
          }
          assert.equal(app.element.querySelector(".dxpb-tab.active")?.dataset.tab, tab, `clicking the ${tab} tab`);
        }
        await app.close();
        const wiz = new FoundingWizard();
        for (let i = 0; i < 6; i++) {
          wiz.step = i;
          await wiz.render({ force: true });
          assert.ok(wiz.element.querySelector(".dxpb-steps li.active"), `step ${i}`);
        }
        await wiz.close();
        const dash = new BastionDashboard();
        await dash.render({ force: true });
        assert.ok(dash.element.querySelector(`[data-id="${entryId}"]`));
        await dash.close();
      });

      it("the house-rules window scrolls and downloads the default and in-use rules and catalog as JSON", async () => {
        const { RulesConfig } = await import("../apps/settings-apps.js");
        const { DEFAULT_RULES } = await import("../data/rules.js");
        const app = new RulesConfig();
        await app.render({ force: true });
        const body = app.element.querySelector(".dxpb-rules-body");
        assert.ok(body, "the body is there");
        assert.include(["auto", "scroll"], getComputedStyle(body).overflowY, "the body scrolls");
        app.element.querySelectorAll("details").forEach(d => { d.open = true; });
        assert.isAbove(body.scrollHeight, body.clientHeight, "with the defaults open there is more than fits: it scrolls");
        assert.ok(app.element.querySelector("button[type=submit]").getBoundingClientRect().bottom <= app.element.getBoundingClientRect().bottom + 1,
          "Save stays in the window");
        const saved = [];
        const orig = RulesConfig.saveFile;
        RulesConfig.saveFile = (data, type, name) => saved.push({ data, type, name });
        try {
          for (const file of ["default-rules", "rules-in-use", "default-catalog", "catalog-in-use"]) {
            app.element.querySelector(`[data-action=download][data-file="${file}"]`).click();
          }
        } finally { RulesConfig.saveFile = orig; }
        assert.equal(saved.length, 4);
        assert.deepEqual(JSON.parse(saved[0].data), JSON.parse(JSON.stringify(DEFAULT_RULES)), "the default rules, every key");
        assert.equal(saved[0].type, "application/json");
        assert.match(saved[0].name, /\.json$/);
        assert.deepEqual(JSON.parse(saved[1].data).price, rules().price, "the rules in use carry the Prices setting");
        assert.ok(JSON.parse(saved[2].data).chapel, "the default catalog, keyed by id");
        assert.ok(JSON.parse(saved[3].data).bedroom);
        await app.close();
      });

      it("the Bastions have a scene-control group of their own, after Journal Notes, that opens the list", async () => {
        await ui.controls.render({ reset: true });
        const controls = ui.controls.controls;
        const group = controls.dxpbBastions;
        assert.ok(group, "the Bastions group is there");
        assert.notOk(controls.notes?.tools?.dxpbBastions, "no longer under Journal Notes");
        if (controls.notes) assert.equal(group.order, controls.notes.order + 1, "right after Journal Notes");
        const orders = Object.values(controls).map(c => c.order);
        assert.equal(new Set(orders).size, orders.length, "no two groups share a place");
        assert.ok(group.tools.list?.button && group.tools.found?.button, "list and found buttons");
        assert.notOk(group.tools.mine, "players find their Bastion in their character sheet, not here");
        assert.ok(canvas.dxpbBastions, "the group has its own canvas layer");
        const btn = document.querySelector('#scene-controls [data-control="dxpbBastions"]');
        assert.ok(btn, "the group's button is on the screen");
        // Clicking the group must keep it the active group (on the token layer it fell back to the Token group).
        btn.click();
        for (let i = 0; i < 40 && ui.controls.control?.name !== "dxpbBastions"; i++) await new Promise(r => setTimeout(r, 50));
        await new Promise(r => setTimeout(r, 200));
        assert.equal(ui.controls.control?.name, "dxpbBastions", "the Bastions group stays open");
        assert.ok(document.querySelector('#scene-controls [data-tool="list"]'), "its tools are shown");
        ui.controls.activate({ control: "tokens" });
        group.tools.list.onChange();
        let dash;
        for (let i = 0; i < 40 && !(dash = [...foundry.applications.instances.values()].find(a => a instanceof BastionDashboard && a.rendered)); i++) {
          await new Promise(r => setTimeout(r, 50));
        }
        assert.ok(dash, "the list opened");
        await dash.close();
      });

      it("registers with Dxcufgb's Debug Recorder: a snapshot without names, and breadcrumbs only while recording", async () => {
        const { debugSnapshot } = await import("../debug-snapshot.js");
        const rec = await import("../debug-recorder.js");
        const snap = debugSnapshot();
        const json = JSON.stringify(snap);
        assert.isAtLeast(snap.bastions.total, 1);
        const mine = snap.bastions.list.find(b => b.docId === entryId);
        assert.ok(mine, "the test Bastion is in the snapshot by its document id");
        assert.ok(mine.statsOk);
        assert.isObject(mine.projects);
        assert.isObject(mine.crews);
        // Nothing private: no Bastion, character, place or user names, no image paths or URLs.
        const record = getRecord(getEntry(entryId));
        for (const text of [record.name, hero.name, ally.name, game.user.name, record.location?.settlement?.name, "modules/", "http"]) {
          if (text) assert.notInclude(json, text, `the snapshot doesn't hold "${text}"`);
        }
        const recorderMod = game.modules.get("dxcufgbs-debug-recorder");
        if (recorderMod?.active && recorderMod.api) assert.isTrue(rec.recorderConnected(), "registered with the installed recorder");

        // A stand-in recorder through the module's own registration path (the real one, if any, is put back after).
        const got = { registered: null, crumbs: [] };
        let recording = false;
        const fake = {
          register: (id, opts) => { got.registered = { id, snapshot: opts?.snapshot }; return true; },
          isRecording: () => recording,
          breadcrumb: (id, key, data) => got.crumbs.push({ id, key, data })
        };
        const restore = rec.testing.swap(fake);
        try {
          assert.equal(got.registered?.id, MODULE_ID, "registers under the module id");
          assert.equal(typeof got.registered.snapshot(), "object");
          const { request } = await import("../socket.js");
          await request("updateRecord", { entryId, changes: {} });
          assert.equal(got.crumbs.length, 0, "nothing while not recording");
          recording = true;
          await request("updateRecord", { entryId, changes: {} });
          const run = got.crumbs.find(c => c.key === "action.run");
          assert.ok(run, "an action leaves a breadcrumb while recording");
          assert.equal(run.id, MODULE_ID);
          // Exactly these fields, of these types: no room for a name.
          assert.sameMembers(Object.keys(run.data), ["action", "ok", "ms", "relayed", "byGM"]);
          assert.equal(run.data.action, "updateRecord");
          assert.isBoolean(run.data.ok);
          assert.isNumber(run.data.ms);
          assert.isBoolean(run.data.relayed);
          assert.isBoolean(run.data.byGM);
          const crumbs = JSON.stringify(got.crumbs);
          for (const text of [record.name, game.user.name]) assert.notInclude(crumbs, text);
          // Error codes stay short fixed codes.
          rec.noteError("self test: <code>");
          const err = got.crumbs.find(c => c.key === "error.caught");
          assert.equal(err.data.code, "selftestcode", "only letters, digits, dots and dashes stay");
        } finally {
          recording = false;
          restore();
        }
      });

      it("the holdout API answers for a preset force", () => {
        const api = game.modules.get(MODULE_ID)?.api ?? globalThis.DxcufgbsPlayerBastions;
        const h = api.siegeHoldout(entryId, "bandits");
        assert.ok(h.days > 0);
        assert.ok(FORCES.bandits);
      });

      it("places of the place list: a note of the name marks one, the GM marks another, distances from the marker", async () => {
        const marks = foundry.utils.deepClone(game.settings.get(MODULE_ID, "placeMarks"));
        const places = game.settings.get(MODULE_ID, "places");
        const map = await Scene.create({ name: `${PREFIX} Places`, width: 3000, height: 3000, grid: { type: 0, size: 50, distance: 10, units: "mi" } });
        try {
          await game.settings.set(MODULE_ID, "places", "faerun");
          const [wd] = await map.createEmbeddedDocuments("Note", [{ x: 1500, y: 1000, text: "Waterdeep" }]);
          invalidatePlaces();
          assert.equal(placeMarks("waterdeep", map.id).length, 1, "a note with the name marks the place");
          // Only the responsible GM remembers marks: the world's own Waterdeep mark (if it has a valid one) stays first.
          if (isResponsibleGM()) {
            const before = placeMarks("waterdeep").find(h => h.scene.id !== map.id);
            await autoMarkPlaces();
            const stored = game.settings.get(MODULE_ID, "placeMarks").waterdeep;
            const want = before ? { sceneId: before.scene.id, noteId: before.note.id } : { sceneId: map.id, noteId: wd.id };
            assert.deepEqual({ sceneId: stored?.sceneId, noteId: stored?.noteId }, want, "the mark is remembered");
          }
          const mark = await markPlace("candlekeep", { sceneUuid: map.uuid, x: 1000, y: 1500 });
          assert.equal(map.notes.get(mark.noteId)?.getFlag(MODULE_ID, "place"), "candlekeep");
          const record = { marker: { sceneUuid: map.uuid, x: 1000, y: 1000 } };
          assert.equal(placeDistance(record, "candlekeep"), 100, "500 px at 50 px a square of 10 miles");
          assert.equal(placeDistance(record, "waterdeep"), 100);
          assert.equal(placeDistance(record, "daggerford"), null, "an unmarked place has no distance");
          const listed = placeSettlements(record);
          assert.equal(listed.find(p => p.id === "candlekeep").distance, 100);
          assert.isTrue(await ensurePlaceMarked("candlekeep", { sceneUuid: map.uuid }), "already marked: nothing asked");
          assert.isFalse(await ensurePlaceMarked("candlekeep", { sceneUuid: "Scene.dxpbNoSuchScene" }),
            "the Bastion's map is gone: a mark on another scene doesn't count");
          // A note renamed to another place stands for that place from then on, not the old one.
          await wd.update({ text: "Neverwinter" });
          invalidatePlaces();
          assert.equal(placeMarks("waterdeep", map.id).length, 0, "the renamed note no longer marks Waterdeep");
          assert.equal(placeMarks("neverwinter", map.id).length, 1);
        } finally {
          await map.delete();
          await game.settings.set(MODULE_ID, "placeMarks", marks);
          await game.settings.set(MODULE_ID, "places", places);
          invalidatePlaces();
        }
      });

      it("lists the Bastion among all Bastions", () => {
        assert.ok(allBastions().some(e => e.id === entryId));
        void catalog;
      });

      it("the GM deletes a Bastion only after typing DELETE: record, marker, battle map and room facilities go", async () => {
        const res = await ACTIONS.found({ answers: {
          name: `${PREFIX} Doomed`, description: "Test", groupUuid: group.uuid, ownerUuids: [],
          location: { terrain: "hills", site: "hilltop", settlement: { name: "Town", size: "village", distance: 20 }, road: "trail",
            waterway: "river", waterOnSite: "table", climate: "temperate", land: "fertile", resources: ["stone"],
            danger: "frontier", visibility: "ordinary", political: "freehold" },
          structure: { type: "keep", acquisition: "reward" }, included: [], food: 100, treasury: 100, guards: 0, servants: 0,
          marker: { sceneUuid: scene.uuid, x: 1400, y: 1400 }
        } }, game.user);
        assert.isTrue(res.ok, res.reason);
        const id = res.entryId;
        made.entries.push(id);
        const noteId = getRecord(getEntry(id)).marker.noteId;
        const mapScene = await buildMap(getEntry(id), { notify: false });
        if (mapScene) made.scenes.push(mapScene.id);
        const [room] = await hero.createEmbeddedDocuments("Item", [{ name: "DXPB Test room", type: "facility",
          system: { type: { value: "basic" } }, flags: { [MODULE_ID]: { entryId: id, featureId: "x" } } }]);

        // Not without the word, and players never.
        assert.isFalse((await ACTIONS.deleteBastion({ entryId: id }, game.user)).ok);
        assert.isFalse((await ACTIONS.deleteBastion({ entryId: id, confirm: "delete" }, game.user)).ok);
        let threw = false;
        try { await ACTIONS.deleteBastion({ entryId: id, confirm: "DELETE" }, { isGM: false, id: "x", name: "Player" }); } catch { threw = true; }
        assert.isTrue(threw);
        assert.ok(getEntry(id), "still there");

        // The button on the page opens the dialog; Delete stays off until DELETE is typed.
        const app = BastionSheet.open(id);
        app.tab = "overview";
        await app.render({ force: true });
        app.element.querySelector("[data-action=deleteBastion]").click();
        let dialog;
        for (let i = 0; i < 40 && !(dialog = document.querySelector(".dxpb-delete-dialog")); i++) await new Promise(r => setTimeout(r, 50));
        assert.ok(dialog, "the dialog opened");
        assert.include(dialog.textContent, t("Delete.Warning", { name: `${PREFIX} Doomed` }));
        const input = dialog.querySelector("input[name=confirm]");
        const del = dialog.querySelector("button[data-action=delete]");
        assert.isTrue(del.disabled, "off at first");
        input.value = "delete"; input.dispatchEvent(new Event("input"));
        assert.isTrue(del.disabled, "lower case doesn't count");
        input.value = "DELETE"; input.dispatchEvent(new Event("input"));
        assert.isFalse(del.disabled, "on once DELETE is typed");
        del.click();
        for (let i = 0; i < 60 && getEntry(id); i++) await new Promise(r => setTimeout(r, 50));
        assert.notOk(getEntry(id), "the record is gone");
        assert.notOk(scene.notes.get(noteId), "the marker is gone");
        if (mapScene) assert.notOk(game.scenes.get(mapScene.id), "the battle map is gone");
        assert.notOk(hero.items.get(room.id), "the room facility is gone");
        assert.notOk(BastionSheet.instances.get?.(id)?.rendered, "the page closed");
      });

      it("deleting one of two Bastions with the same owners gives their sheets the other one's name", async () => {
        const res = await ACTIONS.found({ answers: {
          name: `${PREFIX} Second`, description: "Test", groupUuid: group.uuid, ownerUuids: [],
          location: { terrain: "hills", site: "hilltop", settlement: { name: "Town", size: "village", distance: 20 }, road: "trail",
            waterway: "river", waterOnSite: "table", climate: "temperate", land: "fertile", resources: ["stone"],
            danger: "frontier", visibility: "ordinary", political: "freehold" },
          structure: { type: "keep", acquisition: "reward" }, included: [], food: 100, treasury: 100, guards: 0, servants: 0
        } }, game.user);
        assert.isTrue(res.ok, res.reason);
        made.entries.push(res.entryId);
        const main = getRecord(getEntry(entryId)).name;
        // The sheet shows the Bastion about to go.
        await hero.update({ "system.bastion.name": `${PREFIX} Second` });
        const del = await ACTIONS.deleteBastion({ entryId: res.entryId, confirm: "DELETE" }, game.user);
        assert.isTrue(del.ok, del.reason);
        for (let i = 0; i < 60 && hero.system.bastion?.name !== main; i++) await new Promise(r => setTimeout(r, 50));
        assert.equal(hero.system.bastion?.name, main, "the remaining Bastion's name");
      });

      it("an open Bastion list shows a new Bastion as soon as it is founded and drops it as soon as it is deleted", async () => {
        const dash = new BastionDashboard();
        await dash.render({ force: true });
        const row = id => dash.element?.querySelector(`[data-id="${id}"]`);
        const waitFor = async test => { for (let i = 0; i < 60 && !test(); i++) await new Promise(r => setTimeout(r, 50)); return test(); };
        const res = await ACTIONS.found({ answers: {
          name: `${PREFIX} Listed`, description: "Test", groupUuid: group.uuid, ownerUuids: [],
          location: { terrain: "hills", site: "hilltop", settlement: { name: "Town", size: "village", distance: 20 }, road: "trail",
            waterway: "river", waterOnSite: "table", climate: "temperate", land: "fertile", resources: ["stone"],
            danger: "frontier", visibility: "ordinary", political: "freehold" },
          structure: { type: "keep", acquisition: "reward" }, included: [], food: 100, treasury: 100, guards: 0, servants: 0
        } }, game.user);
        assert.isTrue(res.ok, res.reason);
        made.entries.push(res.entryId);
        assert.ok(await waitFor(() => row(res.entryId)), "the new Bastion is in the list without reopening it");
        const del = await ACTIONS.deleteBastion({ entryId: res.entryId, confirm: "DELETE" }, game.user);
        assert.isTrue(del.ok, del.reason);
        assert.ok(await waitFor(() => !row(res.entryId)), "the deleted Bastion left the list");
        assert.ok(row(entryId), "the others are still listed");
        await dash.close();
      });
    });
  }, { displayName: "Player Bastions: inside Foundry" });
}

/** Runs the tests: Quench when it's active, otherwise the engine tests with a small built-in runner. */
export async function runSelfTests() {
  const quench = globalThis.quench;
  if (quench) {
    quench.app?.render?.(true);
    return quench.runBatches([`${MODULE_ID}.**`]);
  }
  const tests = [];
  const stack = [];
  const assert = {
    equal: (a, b, m) => { if (a != b) throw new Error(m ?? `${a} != ${b}`); },
    strictEqual: (a, b, m) => { if (a !== b) throw new Error(m ?? `${a} !== ${b}`); },
    deepEqual: (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(m ?? "not deep equal"); },
    ok: (v, m) => { if (!v) throw new Error(m ?? "not ok"); },
    isTrue: (v, m) => { if (v !== true) throw new Error(m ?? `${v} is not true`); },
    isFalse: (v, m) => { if (v !== false) throw new Error(m ?? `${v} is not false`); },
    closeTo: (a, b, d, m) => { if (Math.abs(a - b) > d) throw new Error(m ?? `${a} not near ${b}`); },
    include: (h, n, m) => { if (!h.includes(n)) throw new Error(m ?? `${n} missing`); }
  };
  registerCoreTests({ describe: (n, fn) => { stack.push(n); fn(); stack.pop(); }, it: (n, fn) => tests.push({ n: [...stack, n].join(" › "), fn }), assert });
  const fails = [];
  for (const test of tests) {
    try { await test.fn(); } catch (err) { fails.push(`${test.n}: ${err.message}`); }
  }
  const content = `<p>${t("SelfTest.Result", { pass: tests.length - fails.length, total: tests.length })}</p>${fails.length
    ? `<ul>${fails.map(f => `<li>${escapeHTML(f)}</li>`).join("")}</ul>` : ""}<p class="dxpb-muted">${t("SelfTest.QuenchHint")}</p>`;
  foundry.applications.api.DialogV2.prompt({ window: { title: t("SelfTest.Title") }, content });
  return { total: tests.length, failed: fails };
}
