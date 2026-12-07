import { TEMPLATE_PATH, t } from "../util.js";
import { getEntry, getRecord } from "../store.js";
import { request } from "../socket.js";
import { pickPoint } from "../marker.js";
import { placeText } from "../quests.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * The GM places a quest's pin by hand when its place couldn't be found on a map: pick a scene, "Go to scene" opens it,
 * then the dialog shows the place's name and a button that picks the point on the map (marker.js pickPoint) and pins
 * it there (action pinQuest). One window per quest.
 */
export class QuestPinApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static instances = new Map();

  static open(entryId, questId) {
    if (!game.user.isGM) return null;
    const key = `${entryId}.${questId}`;
    let app = this.instances.get(key);
    if (!app) {
      app = new this({ entryId, questId });
      this.instances.set(key, app);
    }
    app.render({ force: true });
    return app;
  }

  constructor(options = {}) {
    super(options);
    this.entryId = options.entryId;
    this.questId = options.questId;
    const record = getRecord(getEntry(this.entryId));
    /** The scene chosen in the dropdown: the Bastion's map first, else the one on screen. */
    this.sceneId = (record?.marker?.sceneUuid ? fromUuidSync(record.marker.sceneUuid)?.id : null) ?? canvas?.scene?.id ?? game.scenes?.contents[0]?.id ?? "";
    /** Set once the GM went to the chosen scene: the place's name and the pin button show. */
    this.went = false;
  }

  static DEFAULT_OPTIONS = {
    id: "dxpb-quest-pin-{id}",
    classes: ["dxpb", "dxpb-quest-pin"],
    tag: "div",
    window: { title: "DXPB.Quests.PinTitle", icon: "fa-solid fa-location-crosshairs", resizable: false },
    position: { width: 420, height: "auto" },
    actions: {
      goScene: QuestPinApp.#onGoScene,
      pickPin: QuestPinApp.#onPickPin
    }
  };

  static PARTS = { body: { template: `${TEMPLATE_PATH}/quest-pin.hbs` } };

  _onClose(options) {
    super._onClose(options);
    QuestPinApp.instances.delete(`${this.entryId}.${this.questId}`);
  }

  get quest() {
    return getRecord(getEntry(this.entryId))?.quests?.[this.questId] ?? null;
  }

  async _prepareContext() {
    const quest = this.quest;
    if (!quest) return { missing: true };
    const scenes = (game.scenes?.contents ?? []).slice().sort((a, b) => a.name.localeCompare(b.name))
      .map(s => ({ id: s.id, name: s.name, selected: s.id === this.sceneId }));
    return { title: quest.title, place: quest.place?.name ?? "", placeText: placeText(quest), scenes, went: this.went,
      sceneName: game.scenes?.get(this.sceneId)?.name ?? "" };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    // The dropdown only remembers the choice: nothing re-renders until "Go to scene".
    this.element.querySelector("select[data-scene]")?.addEventListener("change", ev => { this.sceneId = ev.currentTarget.value; });
  }

  /** Opens the chosen scene and shows the place's name with the pin button. */
  static async #onGoScene() {
    const scene = game.scenes?.get(this.element.querySelector("select[data-scene]")?.value ?? this.sceneId);
    if (!scene) return ui.notifications.warn(t("Quests.NoScene"));
    this.sceneId = scene.id;
    await scene.view();
    this.went = true;
    this.render();
  }

  /** Picks a point on the scene on screen and pins the quest there. */
  static async #onPickPin() {
    if (!this.quest) return this.close();
    if (canvas.scene?.id !== this.sceneId) {
      const scene = game.scenes?.get(this.sceneId);
      if (scene) await scene.view();
    }
    await this.minimize();
    const point = await pickPoint();
    await this.maximize();
    if (!point) return;
    const res = await request("pinQuest", { entryId: this.entryId, questId: this.questId, ...point });
    if (res?.ok) {
      ui.notifications.info(t("Quests.Pinned", { title: this.quest?.title ?? "" }));
      this.close();
    } else if (res?.reason) ui.notifications.warn(res.reason);
  }
}
