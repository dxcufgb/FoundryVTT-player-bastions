/**
 * Random items from the item compendiums (system and module packs, not the world's own): for treasure events and
 * quest rewards.
 */

const KINDS = ["equipment", "consumable", "weapon", "tool", "loot"];

/** A random item of a rarity ("common", "uncommon", "rare", "veryRare", "legendary"), or null when none is found.
 *  consumable: only potions, scrolls and the like. */
export async function randomMagicItem(rarity, { consumable = false } = {}) {
  const pools = game.packs.filter(p => p.documentName === "Item" && p.metadata.packageType !== "world");
  const kinds = consumable ? ["consumable"] : KINDS;
  const hits = [];
  for (const pack of pools) {
    try {
      const index = await pack.getIndex({ fields: ["system.rarity", "type"] });
      for (const e of index) if (e.system?.rarity === rarity && kinds.includes(e.type)) hits.push(e.uuid);
    } catch { /* skip */ }
    if (hits.length > 400) break;
  }
  if (!hits.length) return null;
  return fromUuid(hits[Math.floor(Math.random() * hits.length)]);
}
