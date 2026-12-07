import { TEMPLATE_PATH, t } from "../util.js";
import { getEntry, getRecord } from "../store.js";
import { request } from "../socket.js";
import { pickPoint } from "../marker.js";
import { placeText } from "../quests.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * The GM puts a place on a map by hand when it couldn't be found there: pick a scene, "Go to scene" opens it, then the
 * dialog shows the place's name and a button that picks the point on the map (marker.js pickPoint) and hands it to
 * `onPick(point)` (which returns { ok, reason }). One window per key. `PlacePinApp.ask(options)` resolves to the
 * picked point once it is placed, or null when the window is closed first.
 *
 * Options: { key, title, subtitle, name, hint, sceneId, lockScene, onPick }. With `lockScene` the place can only go on
 * `sceneId` (the dropdown is fixed to it).
 */
export class PlacePinApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static instances = new Map();

  static open(options) {
    if (!game.user.isGM) return null;
    let app = this.instances.get(options.key);
    if (!app) {
      app = new this(options);
      this.instances.set(options.key, app);
    }
    app.render({ force: true });
    return app;
  }

  /** Opens the dialog and waits: the point placed, or null when the GM closes it without placing one. */
  static ask(options) {
    const app = this.open(options);
    if (!app) return Promise.resolve(null);
    return new Promise(resolve => app.waiting.push(resolve));
  }

  constructor(options = {}) {
    super(options);
    this.key = options.key;
    this.place = { title: options.title ?? options.name ?? "", subtitle: options.subtitle ?? "", name: options.name ?? "",
      hint: options.hint ?? t("Places.PinHint") };
    this.onPick = options.onPick;
    /** The scene chosen in the dropdown: the one asked for, else the one on screen. */
    this.sceneId = options.sceneId ?? canvas?.scene?.id ?? game.scenes?.contents[0]?.id ?? "";
    this.lockScene = !!(options.lockScene && options.sceneId);
    /** Set once the GM went to the chosen scene: the place's name and the pin button show. */
    this.went = false;
    this.waiting = [];
    this.placed = null;
    /** Set once the window closes: a map pick still under way is cancelled and places nothing. */
    this.closed = false;
    this.picking = null;
    /** The onPick() under way: closing waits for it, so whoever asked hears of a pin that was placed after all. */
    this.placing = null;
  }

  static DEFAULT_OPTIONS = {
    id: "dxpb-place-pin-{id}",
    classes: ["dxpb", "dxpb-quest-pin"],
    tag: "div",
    window: { title: "DXPB.Places.PinTitle", icon: "fa-solid fa-location-crosshairs", resizable: false },
    position: { width: 420, height: "auto" },
    actions: {
      goScene: PlacePinApp.#onGoScene,
      pickPin: PlacePinApp.#onPickPin
    }
  };

  static PARTS = { body: { template: `${TEMPLATE_PATH}/quest-pin.hbs` } };

  _onClose(options) {
    super._onClose(options);
    this.closed = true;
    this.picking?.abort();
    PlacePinApp.instances.delete(this.key);
    const answer = () => { for (const resolve of this.waiting.splice(0)) resolve(this.placed); };
    if (this.placing) this.placing.then(answer, answer);
    else answer();
  }

  /** False when what is being placed is gone (a quest that left the board): the dialog says so. */
  get valid() {
    return true;
  }

  async _prepareContext() {
    if (!this.valid) return { missing: true };
    const scenes = (game.scenes?.contents ?? []).filter(s => !this.lockScene || s.id === this.sceneId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(s => ({ id: s.id, name: s.navName || s.name, selected: s.id === this.sceneId }));
    return { title: this.place.title, place: this.place.name, placeText: this.place.subtitle, hint: this.place.hint, scenes,
      went: this.went, locked: this.lockScene, sceneName: game.scenes?.get(this.sceneId)?.name ?? "" };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    // The dropdown only remembers the choice: nothing re-renders until "Go to scene".
    this.element.querySelector("select[data-scene]")?.addEventListener("change", ev => { this.sceneId = ev.currentTarget.value; });
  }

  /** Opens the chosen scene and shows the place's name with the pin button. */
  static async #onGoScene() {
    const scene = game.scenes?.get(this.lockScene ? this.sceneId : this.element.querySelector("select[data-scene]")?.value ?? this.sceneId);
    if (!scene) return ui.notifications.warn(t("Places.NoScene"));
    this.sceneId = scene.id;
    await scene.view();
    this.went = true;
    this.render();
  }

  /** Picks a point on the scene on screen and places the pin there. */
  static async #onPickPin() {
    if (!this.valid) return this.close();
    if (canvas.scene?.id !== this.sceneId) {
      const scene = game.scenes?.get(this.sceneId);
      if (scene) await scene.view();
    }
    // Closed at any await below: nothing is placed (whoever asked was already told it was cancelled).
    if (this.closed) return;
    await this.minimize();
    if (this.closed) return;
    this.picking = new AbortController();
    const point = await pickPoint({ signal: this.picking.signal });
    this.picking = null;
    if (this.closed) return;
    await this.maximize();
    if (this.closed || !point) return;
    if (this.lockScene && point.sceneUuid !== game.scenes?.get(this.sceneId)?.uuid) {
      return ui.notifications.warn(t("Places.WrongScene", { scene: game.scenes?.get(this.sceneId)?.name ?? "" }));
    }
    let res;
    this.placing = (async () => {
      res = await this.onPick?.(point);
      if (res?.ok !== false) this.placed = point;
    })();
    try { await this.placing; } finally { this.placing = null; }
    if (res?.ok === false) {
      if (res.reason) ui.notifications.warn(res.reason);
      return;
    }
    ui.notifications.info(t("Places.Pinned", { name: this.place.name }));
    if (!this.closed) this.close();
  }
}

/** A quest's GM-only pin, placed by hand (action pinQuest). One window per quest. */
export class QuestPinApp extends PlacePinApp {
  static open(entryId, questId) {
    const record = getRecord(getEntry(entryId));
    const quest = record?.quests?.[questId];
    if (!quest) return null;
    const sceneId = record?.marker?.sceneUuid ? fromUuidSync(record.marker.sceneUuid)?.id : undefined;
    return super.open.call(this, {
      key: `${entryId}.${questId}`, title: quest.title, subtitle: placeText(quest), name: quest.place?.name ?? "",
      hint: t("Quests.PinHint"), sceneId, entryId, questId,
      onPick: point => request("pinQuest", { entryId, questId, ...point })
    });
  }

  constructor(options = {}) {
    super(options);
    this.entryId = options.entryId;
    this.questId = options.questId;
  }

  get valid() {
    return !!getRecord(getEntry(this.entryId))?.quests?.[this.questId];
  }
}
