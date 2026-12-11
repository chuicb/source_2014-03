// C5 — KOM-sourced textures. Extracted from the 2014-03 data/*.kom archives
// by rewrite/tools/extract_art.py (TGA → PNG, stdlib encoder) into
// public/art/. Renderers call art(key) and fall back to the procedural
// placeholder colors while an image is still loading (or if extraction was
// not run).

const MANIFEST: Record<string, string> = {
  villageGround: "art/village_ground.png", // Dragon_Road_Scarp512 (data007)
  villageGlow: "art/village_glow.png", // Altera_Village_light_up (data002)
  dungeonGround: "art/dungeon_ground.png", // sp1a-2 stone floor (data002)
  stageBanner: "art/stage_banner.png", // Besma stage emblem (data007)
  potionHp: "art/hud_potion_hp.png", // Item_PotionHp_1 (data004)
  potionMp: "art/hud_potion_mp.png", // Item_PotionMp_1 (data004)
  unitFace: "art/unit_face.png", // Elsword01_basic_face (data005)
};

export type ArtKey = keyof typeof MANIFEST;

interface Entry {
  img: HTMLImageElement;
  ready: boolean;
}

const images = new Map<string, Entry>();

/** loaded image for a key, or null while loading / on failure */
export function art(key: ArtKey): HTMLImageElement | null {
  const e = images.get(key);
  return e && e.ready ? e.img : null;
}

/**
 * Start loading every texture; `onSettled` fires after each image finishes
 * (successfully or not) so the active scene can repaint with real art as it
 * arrives. Safe to call once at startup.
 */
export function preloadArt(onSettled?: () => void): void {
  for (const [key, src] of Object.entries(MANIFEST)) {
    if (images.has(key)) continue;
    const img = new Image();
    const entry: Entry = { img, ready: false };
    images.set(key, entry);
    const settle = (): void => {
      entry.ready = true;
      onSettled?.();
    };
    img.onload = settle;
    img.onerror = settle; // missing art → procedural fallback stays
    img.src = src;
  }
}
