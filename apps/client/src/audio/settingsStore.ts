export interface GameSettings {
  masterVolume: number;
  sfxVolume: number;
  ambientVolume: number;
  muted: boolean;
  crtScanlines: boolean;
  brightness: number;
  lookSensitivity: number;
}

export const DEFAULT_GAME_SETTINGS: GameSettings = Object.freeze({
  masterVolume: 75,
  sfxVolume: 85,
  ambientVolume: 45,
  muted: false,
  crtScanlines: true,
  brightness: 100,
  lookSensitivity: 100,
});

const key = "oksijen-protokolu.settings.v1";

function clamp(value: unknown, fallback: number, min = 0, max = 100): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function normalize(value: Partial<GameSettings> | null): GameSettings {
  const defaults = DEFAULT_GAME_SETTINGS;
  return {
    masterVolume: clamp(value?.masterVolume, defaults.masterVolume),
    sfxVolume: clamp(value?.sfxVolume, defaults.sfxVolume),
    ambientVolume: clamp(value?.ambientVolume, defaults.ambientVolume),
    muted: typeof value?.muted === "boolean" ? value.muted : defaults.muted,
    crtScanlines: typeof value?.crtScanlines === "boolean" ? value.crtScanlines : defaults.crtScanlines,
    brightness: clamp(value?.brightness, defaults.brightness, 80, 125),
    lookSensitivity: clamp(value?.lookSensitivity, defaults.lookSensitivity, 40, 220),
  };
}

export function loadGameSettings(): GameSettings {
  try {
    return normalize(JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    return { ...DEFAULT_GAME_SETTINGS };
  }
}

export function saveGameSettings(settings: GameSettings): void {
  try {
    localStorage.setItem(key, JSON.stringify(normalize(settings)));
  } catch {
    // The caller keeps the live settings even when storage is unavailable.
  }
}

export function resetGameSettings(): GameSettings {
  const settings = { ...DEFAULT_GAME_SETTINGS };
  saveGameSettings(settings);
  return settings;
}
