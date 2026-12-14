import * as T from "three";
import { sector07, sledCenterX, solidMachineBarriers, type PublicMatchSnapshot } from "@oksijen/shared";
import type { WorldVisualsHandle } from "./visualTypes";

// =============================================================================
// Astra 3D Art Book Industrial Palette & Constants
// =============================================================================
const AMBER = 0xffb000;
const AMBER_GOLD = 0xffca42;
const CRIMSON = 0xff2a3c;
const CYAN = 0x38e8ff;
const MINT = 0x55ff99;
const OFF_DARK = 0x18252b;

const INK_CSS = "#0B0E11";
const IVORY_CSS = "#F4EBCD";
const GOLD_CSS = "#FFB000";
const RED_CSS = "#FF2A3C";
const CYAN_CSS = "#38E8FF";

const PI = Math.PI;
const TAU = PI * 2;
const HALF_PI = PI / 2;
const DIRS: readonly [-1, 1] = [-1, 1];

// Module-level zero-GC scratch math objects for per-frame updates
const _m4 = new T.Matrix4();
const _m4b = new T.Matrix4();
const _pos = new T.Vector3();
const _quat = new T.Quaternion();
const _scale = new T.Vector3();
const _euler = new T.Euler();
const _color = new T.Color();
const _yAxis = new T.Vector3(0, 1, 0);
const _dir = new T.Vector3();

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sanitizeLabel(text: string): string {
  return text.replace(/\u2082/g, "2").toUpperCase();
}

// =============================================================================
// Deterministic PRNG & SSR-Safe Cached Procedural Industrial PBR Textures
// =============================================================================
function createPrng(initialSeed = 731): () => number {
  let s = initialSeed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

interface CanvasTexOptions {
  srgb?: boolean;
  repeat?: boolean;
  fallbackRgba?: readonly [number, number, number, number];
}

function paintCanvasTexture(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  options: CanvasTexOptions = {},
): T.Texture {
  const { srgb = true, repeat = false, fallbackRgba = [210, 210, 210, 255] } = options;
  let texture: T.Texture;

  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      draw(ctx, width, height);
    }
    texture = new T.CanvasTexture(canvas);
  } else {
    // SSR / headless Node fallback texture
    const data = new Uint8Array(16);
    for (let i = 0; i < 16; i += 4) {
      data[i] = fallbackRgba[0];
      data[i + 1] = fallbackRgba[1];
      data[i + 2] = fallbackRgba[2];
      data[i + 3] = fallbackRgba[3];
    }
    const dt = new T.DataTexture(data, 2, 2, T.RGBAFormat);
    dt.needsUpdate = true;
    texture = dt;
  }

  texture.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
  texture.anisotropy = 4;
  if (repeat) {
    texture.wrapS = T.RepeatWrapping;
    texture.wrapT = T.RepeatWrapping;
  }
  texture.userData.shared = true;
  return texture;
}

interface CachedTextureBank {
  wearTex: T.Texture;
  brushedRoughTex: T.Texture;
  brushedBumpTex: T.Texture;
  hazardTex: T.Texture;
  hazardRoughTex: T.Texture;
  hazardBumpTex: T.Texture;
  glowTex: T.Texture;
  gaugeBarTex: T.Texture;
  gaugeTempTex: T.Texture;
  plasmaTex: T.Texture;
  sledBadgeWestTex: T.Texture;
  sledBadgeEastTex: T.Texture;
}

let sharedTextureBank: CachedTextureBank | null = null;
const plaqueTextureCache = new Map<string, T.Texture>();
const plaqueMaterialCache = new Map<string, T.MeshBasicMaterial>();

function createWearTexture(): T.Texture {
  const rand = createPrng(731);
  return paintCanvasTexture(
    256,
    256,
    (c, w, h) => {
      c.fillStyle = "#f7f7f5";
      c.fillRect(0, 0, w, h);
      // Subtle directional brushed grain
      for (let i = 0; i < 420; i++) {
        const y = rand() * h;
        const bright = rand() > 0.5;
        c.fillStyle = bright
          ? `rgba(255,255,255,${(rand() * 0.08).toFixed(3)})`
          : `rgba(28,32,36,${(rand() * 0.09).toFixed(3)})`;
        c.fillRect(0, y, w, 1 + rand() * 1.4);
      }
      // Subtle industrial panel edge darkening
      c.strokeStyle = "rgba(18,22,26,0.16)";
      c.lineWidth = 2;
      c.strokeRect(2, 2, w - 4, h - 4);
      c.beginPath();
      c.moveTo(0, h * 0.5);
      c.lineTo(w, h * 0.5);
      c.moveTo(w * 0.5, 0);
      c.lineTo(w * 0.5, h);
      c.stroke();

      // Fine mineral dust & micro-scratches
      for (let i = 0; i < 4800; i++) {
        c.fillStyle = `rgba(24,20,18,${(rand() * 0.14).toFixed(3)})`;
        c.fillRect(rand() * w, rand() * h, rand() * 2.2, rand() * 2.2);
      }
      for (let i = 0; i < 140; i++) {
        c.save();
        c.translate(rand() * w, rand() * h);
        c.rotate(rand() * PI);
        c.fillStyle = `rgba(38,27,21,${(rand() * 0.22).toFixed(3)})`;
        c.fillRect(0, 0, rand() ** 3 * 34 + 2, rand() * 1.3);
        c.restore();
      }
    },
    { srgb: true, repeat: true, fallbackRgba: [240, 240, 238, 255] },
  );
}

/**
 * Brushed industrial painted hull roughnessMap (linear, RepeatWrapping).
 * Mid-value painted steel with fine brushed grain, worn rougher edges & bolt wear halos.
 */
function createBrushedHullRoughnessTexture(): T.Texture {
  const rand = createPrng(1409);
  return paintCanvasTexture(
    256,
    256,
    (c, w, h) => {
      c.fillStyle = "rgb(142,142,142)";
      c.fillRect(0, 0, w, h);

      // Horizontal brushed-metal micro-streaks
      for (let i = 0; i < 650; i++) {
        const v = Math.floor(108 + rand() * 64);
        c.fillStyle = `rgba(${v},${v},${v},0.36)`;
        c.fillRect(rand() * w * 0.3, rand() * h, w * (0.35 + rand() * 0.65), 0.8 + rand() * 1.4);
      }

      // Slightly rougher chipped wear bands along panel edges and seams
      c.strokeStyle = "rgba(218,218,218,0.55)";
      c.lineWidth = 6;
      c.strokeRect(4, 4, w - 8, h - 8);
      c.beginPath();
      c.moveTo(0, h * 0.5);
      c.lineTo(w, h * 0.5);
      c.moveTo(w * 0.5, 0);
      c.lineTo(w * 0.5, h);
      c.stroke();

      // Deeper matte grime directly inside recessed panel seams
      c.strokeStyle = "rgba(235,235,235,0.85)";
      c.lineWidth = 2;
      c.strokeRect(1, 1, w - 2, h - 2);
      c.beginPath();
      c.moveTo(0, h * 0.5);
      c.lineTo(w, h * 0.5);
      c.moveTo(w * 0.5, 0);
      c.lineTo(w * 0.5, h);
      c.stroke();

      // Burnished smoother steel bolt heads in plate corners
      const boltCoords = [14, 114, 142, 242];
      for (const bx of boltCoords) {
        for (const by of boltCoords) {
          c.fillStyle = "rgba(76,76,76,0.75)";
          c.beginPath();
          c.arc(bx, by, 4.2, 0, TAU);
          c.fill();
        }
      }

      // Scattered micro-scuffs
      for (let i = 0; i < 1200; i++) {
        const v = Math.floor(95 + rand() * 130);
        c.fillStyle = `rgba(${v},${v},${v},0.22)`;
        c.fillRect(rand() * w, rand() * h, 1 + rand() * 3, 1 + rand() * 2);
      }
    },
    { srgb: false, repeat: true, fallbackRgba: [148, 148, 148, 255] },
  );
}

/**
 * Brushed industrial painted hull bumpMap (linear, RepeatWrapping).
 * Welded steel plate seams, bevel highlights, corner hex bolts, and fine brushed relief.
 */
function createBrushedHullBumpTexture(): T.Texture {
  const rand = createPrng(1777);
  return paintCanvasTexture(
    256,
    256,
    (c, w, h) => {
      c.fillStyle = "rgb(128,128,128)";
      c.fillRect(0, 0, w, h);

      // Fine horizontal brushed grain relief
      for (let i = 0; i < 700; i++) {
        const v = Math.floor(114 + rand() * 28);
        c.fillStyle = `rgba(${v},${v},${v},0.32)`;
        c.fillRect(0, rand() * h, w, 0.7 + rand() * 1.1);
      }

      // Raised bevel shoulder next to panel seams
      c.strokeStyle = "rgba(168,168,168,0.65)";
      c.lineWidth = 4;
      c.strokeRect(3, 3, w - 6, h - 6);
      c.beginPath();
      c.moveTo(0, h * 0.5 + 2);
      c.lineTo(w, h * 0.5 + 2);
      c.moveTo(w * 0.5 + 2, 0);
      c.lineTo(w * 0.5 + 2, h);
      c.stroke();

      // Recessed welded panel seam grooves
      c.strokeStyle = "rgb(36,36,36)";
      c.lineWidth = 2.4;
      c.strokeRect(1, 1, w - 2, h - 2);
      c.beginPath();
      c.moveTo(0, h * 0.5);
      c.lineTo(w, h * 0.5);
      c.moveTo(w * 0.5, 0);
      c.lineTo(w * 0.5, h);
      c.stroke();

      // Raised corner hex-bolt bosses with recessed socket center
      const boltCoords = [14, 114, 142, 242];
      for (const bx of boltCoords) {
        for (const by of boltCoords) {
          c.fillStyle = "rgb(66,66,66)";
          c.beginPath();
          c.arc(bx, by, 5.2, 0, TAU);
          c.fill();
          c.fillStyle = "rgb(220,220,220)";
          c.beginPath();
          c.arc(bx, by, 3.6, 0, TAU);
          c.fill();
          c.fillStyle = "rgb(92,92,92)";
          c.beginPath();
          c.arc(bx, by, 1.4, 0, TAU);
          c.fill();
        }
      }

      // Subtle dings & weld spatter scratches
      for (let i = 0; i < 85; i++) {
        c.save();
        c.translate(rand() * w, rand() * h);
        c.rotate(rand() * PI);
        c.fillStyle = rand() > 0.5 ? "rgba(75,75,75,0.4)" : "rgba(182,182,182,0.3)";
        c.fillRect(0, 0, 4 + rand() * 20, 1.1);
        c.restore();
      }
    },
    { srgb: false, repeat: true, fallbackRgba: [128, 128, 128, 255] },
  );
}

function createHazardTexture(): T.Texture {
  const rand = createPrng(919);
  return paintCanvasTexture(
    512,
    64,
    (c, w, h) => {
      c.fillStyle = INK_CSS;
      c.fillRect(0, 0, w, h);
      c.fillStyle = GOLD_CSS;
      for (let x = -64; x <= w + 64; x += 64) {
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x + 32, 0);
        c.lineTo(x - 4, h);
        c.lineTo(x - 36, h);
        c.closePath();
        c.fill();
      }
      // Subtle top/bottom metallic mounting border
      c.fillStyle = "rgba(11,14,17,0.52)";
      c.fillRect(0, 0, w, 5);
      c.fillRect(0, h - 5, w, 5);

      // Chipped bare-steel edge scratches & industrial soot
      for (let i = 0; i < 520; i++) {
        c.fillStyle = i % 5 === 0 ? "rgba(165,178,186,0.42)" : "rgba(32,24,18,0.36)";
        c.fillRect(rand() * w, rand() * h, 1 + rand() * 4.5, 1 + rand() * 2.8);
      }
      // Rivet heads along stripe flange
      for (let rx = 16; rx < w; rx += 64) {
        for (const ry of [6, h - 6]) {
          c.fillStyle = "#526068";
          c.beginPath();
          c.arc(rx, ry, 2.4, 0, TAU);
          c.fill();
        }
      }
    },
    { srgb: true, repeat: true, fallbackRgba: [220, 160, 20, 255] },
  );
}

function createHazardRoughnessTexture(): T.Texture {
  const rand = createPrng(923);
  return paintCanvasTexture(
    512,
    64,
    (c, w, h) => {
      c.fillStyle = "rgb(198,198,198)";
      c.fillRect(0, 0, w, h);
      // Yellow painted bands slightly glossier than matte black ink
      c.fillStyle = "rgb(122,122,122)";
      for (let x = -64; x <= w + 64; x += 64) {
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x + 32, 0);
        c.lineTo(x - 4, h);
        c.lineTo(x - 36, h);
        c.closePath();
        c.fill();
      }
      // Metallic scratches (low roughness bare steel specks)
      for (let i = 0; i < 320; i++) {
        c.fillStyle = i % 3 === 0 ? "rgba(64,64,64,0.65)" : "rgba(225,225,225,0.45)";
        c.fillRect(rand() * w, rand() * h, 2 + rand() * 7, 1 + rand() * 2);
      }
    },
    { srgb: false, repeat: true, fallbackRgba: [150, 150, 150, 255] },
  );
}

function createHazardBumpTexture(): T.Texture {
  const rand = createPrng(929);
  return paintCanvasTexture(
    512,
    64,
    (c, w, h) => {
      c.fillStyle = "rgb(124,124,124)";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "rgb(144,144,144)";
      for (let x = -64; x <= w + 64; x += 64) {
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x + 32, 0);
        c.lineTo(x - 4, h);
        c.lineTo(x - 36, h);
        c.closePath();
        c.fill();
      }
      for (let i = 0; i < 240; i++) {
        c.fillStyle = rand() > 0.5 ? "rgba(72,72,72,0.5)" : "rgba(182,182,182,0.35)";
        c.fillRect(rand() * w, rand() * h, 2 + rand() * 8, 1.2);
      }
      for (let rx = 16; rx < w; rx += 64) {
        for (const ry of [6, h - 6]) {
          c.fillStyle = "rgb(225,225,225)";
          c.beginPath();
          c.arc(rx, ry, 2.8, 0, TAU);
          c.fill();
        }
      }
    },
    { srgb: false, repeat: true, fallbackRgba: [128, 128, 128, 255] },
  );
}

function createGlowDiscTexture(): T.Texture {
  return paintCanvasTexture(
    128,
    128,
    (c) => {
      const grad = c.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(0.28, "rgba(255,255,255,0.52)");
      grad.addColorStop(0.6, "rgba(255,255,255,0.16)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = grad;
      c.fillRect(0, 0, 128, 128);
    },
    { srgb: true, fallbackRgba: [255, 255, 255, 255] },
  );
}

function getPlaqueTexture(
  text: string,
  fgHex: string,
  bgHex = INK_CSS,
  borderHex?: string,
): T.Texture {
  const safeText = sanitizeLabel(text);
  const key = `${safeText}|${fgHex}|${bgHex}|${borderHex ?? ""}`;
  let cached = plaqueTextureCache.get(key);
  if (!cached) {
    cached = paintCanvasTexture(
      512,
      160,
      (c, w, h) => {
        if (bgHex) {
          c.fillStyle = bgHex;
          c.fillRect(0, 0, w, h);
        }
        if (borderHex) {
          c.strokeStyle = borderHex;
          c.lineWidth = 8;
          c.strokeRect(10, 10, w - 20, h - 20);
        }
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillStyle = fgHex;
        c.font = "900 76px 'Chakra Petch', 'IBM Plex Mono', Arial, sans-serif";
        const metrics = c.measureText(safeText);
        const cy = (h + metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
        c.fillText(safeText, w / 2, cy, w - 48);
      },
      { srgb: true, fallbackRgba: [244, 235, 205, 255] },
    );
    plaqueTextureCache.set(key, cached);
  }
  return cached;
}

function getPlaqueMaterial(
  text: string,
  fgHex: string,
  bgHex = INK_CSS,
  borderHex?: string,
): T.MeshBasicMaterial {
  const safeText = sanitizeLabel(text);
  const key = `${safeText}|${fgHex}|${bgHex}|${borderHex ?? ""}`;
  let cached = plaqueMaterialCache.get(key);
  if (!cached) {
    cached = new T.MeshBasicMaterial({
      map: getPlaqueTexture(safeText, fgHex, bgHex, borderHex),
      transparent: !bgHex,
      alphaTest: bgHex ? 0 : 0.08,
    });
    cached.userData.shared = true;
    plaqueMaterialCache.set(key, cached);
  }
  return cached;
}

function createSledBadgeTexture(isEast: boolean): T.Texture {
  const rand = createPrng(isEast ? 402 : 201);
  return paintCanvasTexture(
    768,
    340,
    (c, w, h) => {
      c.fillStyle = isEast ? "#3B3124" : "#225B58";
      c.fillRect(0, 0, w, h);

      // Subtle weathered panel border
      c.strokeStyle = isEast ? GOLD_CSS : IVORY_CSS;
      c.lineWidth = 8;
      c.strokeRect(14, 14, w - 28, h - 28);

      // Left geometric emblem (Archive rack vs Seed leaf)
      c.save();
      c.translate(132, 170);
      c.strokeStyle = IVORY_CSS;
      c.fillStyle = isEast ? GOLD_CSS : CYAN_CSS;
      c.lineWidth = 10;
      if (isEast) {
        for (let j = -1; j <= 1; j++) {
          c.strokeRect(-72, j * 56 - 20, 144, 40);
          c.fillRect(-54, j * 56 - 7, 16, 14);
          c.fillStyle = IVORY_CSS;
          c.fillRect(-26, j * 56 - 4, 78, 8);
          c.fillStyle = GOLD_CSS;
        }
      } else {
        c.beginPath();
        c.moveTo(0, 86);
        c.lineTo(0, -14);
        c.stroke();
        c.beginPath();
        c.moveTo(0, 34);
        c.quadraticCurveTo(-80, 38, -90, -40);
        c.quadraticCurveTo(-6, -40, 0, 34);
        c.moveTo(0, 2);
        c.quadraticCurveTo(0, -78, 92, -88);
        c.quadraticCurveTo(88, 2, 0, 2);
        c.fill();
        c.fillStyle = IVORY_CSS;
        c.fillRect(-56, 74, 112, 12);
      }
      c.restore();

      // Right stencil text + industrial barcode
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
      c.fillStyle = isEast ? GOLD_CSS : CYAN_CSS;
      c.font = "700 32px 'IBM Plex Mono', monospace";
      c.fillText(isEast ? "HAFIZA ARŞİVİ" : "TOHUM BANKASI", 252, 92, 470);

      c.fillStyle = IVORY_CSS;
      c.font = "900 132px 'Chakra Petch', Arial, sans-serif";
      c.fillText(isEast ? "HA-02" : "TB-01", 246, 224, 480);

      c.fillStyle = IVORY_CSS;
      for (let x = 252; x < 712; x += 11) {
        c.fillRect(x, 256, 2 + rand() * 6, 36);
      }
    },
    { srgb: true, fallbackRgba: [48, 72, 74, 255] },
  );
}

function createGaugeFaceTexture(mode: "BAR" | "C"): T.Texture {
  return paintCanvasTexture(
    256,
    256,
    (c, w, h) => {
      c.translate(w / 2, h / 2);
      c.fillStyle = "#e6e0c6";
      c.beginPath();
      c.arc(0, 0, 122, 0, TAU);
      c.fill();

      c.strokeStyle = "#222c32";
      c.lineWidth = 4;
      c.stroke();

      for (let i = 0; i <= 40; i++) {
        c.save();
        c.rotate(-2.3 + (4.6 * i) / 40);
        c.fillStyle = i > 30 ? RED_CSS : INK_CSS;
        const major = i % 5 === 0;
        c.fillRect(-2, -112, 4, major ? 22 : 11);
        if (major) {
          c.translate(0, -76);
          c.rotate(2.3 - (4.6 * i) / 40);
          c.textAlign = "center";
          c.textBaseline = "middle";
          c.font = mode === "C" ? "700 17px monospace" : "700 20px monospace";
          c.fillText(String(mode === "C" ? 200 + i * 20 : i / 5), 0, 0);
        }
        c.restore();
      }

      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillStyle = INK_CSS;
      c.font = "900 22px monospace";
      c.fillText(mode === "C" ? "DEG C" : "BAR", 0, 56);
    },
    { srgb: true, fallbackRgba: [230, 224, 198, 255] },
  );
}

/**
 * Neutral high-contrast plasma energy filament map so runtime material tint shifts cleanly
 * between calm cyan/amber (healthy) and agitated crimson (bypass / critical stability).
 */
function createPlasmaTexture(): T.Texture {
  const rand = createPrng(511);
  return paintCanvasTexture(
    256,
    256,
    (c, w, h) => {
      const grad = c.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, "#242830");
      grad.addColorStop(0.2, "#aeb8c2");
      grad.addColorStop(0.5, "#ffffff");
      grad.addColorStop(0.8, "#aeb8c2");
      grad.addColorStop(1, "#242830");
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);

      for (let i = 0; i < 180; i++) {
        c.fillStyle = i % 3 === 0 ? "rgba(255,255,255,0.58)" : "rgba(24,30,38,0.38)";
        c.fillRect(rand() * w, rand() * h, 1.2 + rand() * 3.8, 12 + rand() * 78);
      }
    },
    { srgb: true, repeat: true, fallbackRgba: [200, 200, 200, 255] },
  );
}

function getSharedTextures(): CachedTextureBank {
  if (!sharedTextureBank) {
    sharedTextureBank = {
      wearTex: createWearTexture(),
      brushedRoughTex: createBrushedHullRoughnessTexture(),
      brushedBumpTex: createBrushedHullBumpTexture(),
      hazardTex: createHazardTexture(),
      hazardRoughTex: createHazardRoughnessTexture(),
      hazardBumpTex: createHazardBumpTexture(),
      glowTex: createGlowDiscTexture(),
      gaugeBarTex: createGaugeFaceTexture("BAR"),
      gaugeTempTex: createGaugeFaceTexture("C"),
      plasmaTex: createPlasmaTexture(),
      sledBadgeWestTex: createSledBadgeTexture(false),
      sledBadgeEastTex: createSledBadgeTexture(true),
    };
  }
  return sharedTextureBank;
}

// =============================================================================
// Cached Low-Poly Beveled Geometry & Kitbashing Primitives
// =============================================================================
function buildBevelBoxGeometry(w: number, h: number, d: number, bevel: number): T.BufferGeometry {
  const e = [w / 2, h / 2, d / 2] as const;
  const u = Math.min(bevel, e[0] * 0.85, e[1] * 0.85, e[2] * 0.85);
  const pos: number[] = [];
  const uv: number[] = [];

  const pt = (s: readonly [number, number, number], k: number): [number, number, number] => [
    s[0] * (e[0] - (k === 0 ? 0 : u)),
    s[1] * (e[1] - (k === 1 ? 0 : u)),
    s[2] * (e[2] - (k === 2 ? 0 : u)),
  ];

  const v0 = new T.Vector3();
  const v1 = new T.Vector3();
  const v2 = new T.Vector3();
  const vn = new T.Vector3();
  const quadUvs: readonly [number, number][] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];

  const pushFace = (q: [number, number, number][], n: [number, number, number]): void => {
    v0.set(q[0]![0], q[0]![1], q[0]![2]);
    v1.set(q[1]![0], q[1]![1], q[1]![2]).sub(v0);
    v2.set(q[2]![0], q[2]![1], q[2]![2]).sub(v0);
    vn.set(n[0], n[1], n[2]);
    if (v1.cross(v2).dot(vn) < 0) q.reverse();
    const indices = q.length === 4 ? [0, 1, 2, 0, 2, 3] : [0, 1, 2];
    for (const idx of indices) {
      const p = q[idx]!;
      const t = quadUvs[idx]!;
      pos.push(p[0], p[1], p[2]);
      uv.push(t[0], t[1]);
    }
  };

  for (let k = 0; k < 3; k++) {
    const i = (k + 1) % 3;
    const j = (k + 2) % 3;
    for (const a of DIRS) {
      const s: [number, number, number] = [0, 0, 0];
      s[k] = a;
      const corners: [number, number][] = [
        [1, 1],
        [-1, 1],
        [-1, -1],
        [1, -1],
      ];
      pushFace(
        corners.map(([r, t]) => {
          const v: [number, number, number] = [s[0], s[1], s[2]];
          v[i] = r;
          v[j] = t;
          return pt(v, k);
        }),
        s,
      );
      for (const t of DIRS) {
        const n: [number, number, number] = [0, 0, 0];
        n[i] = a;
        n[j] = t;
        const l: [number, number, number] = [n[0], n[1], n[2]];
        const r: [number, number, number] = [n[0], n[1], n[2]];
        l[k] = -1;
        r[k] = 1;
        pushFace([pt(l, i), pt(l, j), pt(r, j), pt(r, i)], n);
      }
    }
  }
  for (const a of DIRS) {
    for (const b of DIRS) {
      for (const c of DIRS) {
        const s: [number, number, number] = [a, b, c];
        pushFace([pt(s, 0), pt(s, 1), pt(s, 2)], s);
      }
    }
  }

  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

interface SharedKit {
  black: T.MeshStandardMaterial;
  rubber: T.MeshStandardMaterial;
  dark: T.MeshStandardMaterial;
  steel: T.MeshStandardMaterial;
  bright: T.MeshStandardMaterial;
  white: T.MeshStandardMaterial;
  yellow: T.MeshStandardMaterial;
  copper: T.MeshStandardMaterial;
  rust: T.MeshStandardMaterial;
  scarlet: T.MeshStandardMaterial;
  ice: T.MeshStandardMaterial;
  jade: T.MeshStandardMaterial;
  mergedPaintedMat: T.MeshStandardMaterial;
  mergedMetalMat: T.MeshStandardMaterial;
  hazardTex: T.Texture;
  hazardMat: T.MeshStandardMaterial;
  glowTex: T.Texture;
  gaugeBarTex: T.Texture;
  gaugeTempTex: T.Texture;
  gaugeBarMat: T.MeshBasicMaterial;
  gaugeTempMat: T.MeshBasicMaterial;
  brushedRoughTex: T.Texture;
  brushedBumpTex: T.Texture;
  wearTex: T.Texture;
  plasmaTex: T.Texture;
  sledBadgeWestTex: T.Texture;
  sledBadgeEastTex: T.Texture;
  geo: (key: string, make: () => T.BufferGeometry) => T.BufferGeometry;
}

function markDynamic<O extends T.Object3D>(obj: O): O {
  obj.userData.dynamic = true;
  return obj;
}

function localMatrixRelativeTo(obj: T.Object3D, ancestor: T.Object3D): T.Matrix4 {
  const mat = new T.Matrix4();
  const chain: T.Object3D[] = [];
  for (let cur: T.Object3D | null = obj; cur && cur !== ancestor; cur = cur.parent) {
    chain.push(cur);
  }
  for (let i = chain.length - 1; i >= 0; i--) {
    chain[i]!.updateMatrix();
    mat.multiply(chain[i]!.matrix);
  }
  return mat;
}

function mergeStaticGeometries(
  entries: readonly { geo: T.BufferGeometry; matrix: T.Matrix4; color?: T.Color }[],
  withVertexColors = false,
): T.BufferGeometry {
  const prepared: { g: T.BufferGeometry; color?: T.Color }[] = [];
  let totalVerts = 0;
  for (const { geo, matrix, color } of entries) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.applyMatrix4(matrix);
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    totalVerts += g.getAttribute("position").count;
    prepared.push({ g, color });
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = withVertexColors ? new Float32Array(totalVerts * 3) : null;
  let offset = 0;
  for (const { g, color } of prepared) {
    const pos = g.getAttribute("position");
    const norm = g.getAttribute("normal");
    const uv = g.getAttribute("uv");
    const count = pos.count;
    const cr = color ? color.r : 1;
    const cg = color ? color.g : 1;
    const cb = color ? color.b : 1;
    for (let i = 0; i < count; i++) {
      const i3 = (offset + i) * 3;
      const i2 = (offset + i) * 2;
      positions[i3] = pos.getX(i);
      positions[i3 + 1] = pos.getY(i);
      positions[i3 + 2] = pos.getZ(i);
      normals[i3] = norm.getX(i);
      normals[i3 + 1] = norm.getY(i);
      normals[i3 + 2] = norm.getZ(i);
      if (uv) {
        uvs[i2] = uv.getX(i);
        uvs[i2 + 1] = uv.getY(i);
      }
      if (colors) {
        colors[i3] = cr;
        colors[i3 + 1] = cg;
        colors[i3 + 2] = cb;
      }
    }
    offset += count;
    g.dispose();
  }
  const merged = new T.BufferGeometry();
  merged.setAttribute("position", new T.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new T.BufferAttribute(normals, 3));
  merged.setAttribute("uv", new T.BufferAttribute(uvs, 2));
  if (colors) {
    merged.setAttribute("color", new T.BufferAttribute(colors, 3));
  }
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function resolveBatchMaterial(mat: T.Material, kit?: SharedKit): { target: T.Material; useVertexColor: boolean } {
  if (kit && mat instanceof T.MeshStandardMaterial) {
    if (mat.userData.pbrTier === "painted") {
      return { target: kit.mergedPaintedMat, useVertexColor: true };
    }
    if (mat.userData.pbrTier === "metal") {
      return { target: kit.mergedMetalMat, useVertexColor: true };
    }
  }
  return { target: mat, useVertexColor: false };
}

/**
 * Aggressively merge static sub-parts inside a rigid rig into 1 draw call per PBR tier /
 * material (folding brushed painted-hull & machined-metal standard materials via vertex colors).
 */
function batchStaticRig(container: T.Object3D, kit?: SharedKit): void {
  const byTarget = new Map<
    T.Material,
    { useVertexColor: boolean; items: { mesh: T.Mesh; matrix: T.Matrix4; color?: T.Color }[] }
  >();

  function collect(node: T.Object3D): void {
    for (const child of node.children) {
      if (child.userData.dynamic) continue;
      if (child instanceof T.Mesh && !(child instanceof T.InstancedMesh)) {
        const mat = child.material;
        if (
          !Array.isArray(mat) &&
          (!mat.transparent || mat.alphaTest > 0) &&
          !(mat instanceof T.ShaderMaterial) &&
          child.renderOrder === 0
        ) {
          const { target, useVertexColor } = resolveBatchMaterial(mat, kit);
          let bucket = byTarget.get(target);
          if (!bucket) {
            bucket = { useVertexColor, items: [] };
            byTarget.set(target, bucket);
          }
          bucket.items.push({
            mesh: child,
            matrix: localMatrixRelativeTo(child, container),
            color: useVertexColor && mat instanceof T.MeshStandardMaterial ? mat.color : undefined,
          });
        }
      }
      if (child.children.length > 0) collect(child);
    }
  }

  collect(container);

  for (const [targetMat, { useVertexColor, items }] of byTarget) {
    if (!useVertexColor && items.length < 2) continue;
    const mergedGeo = mergeStaticGeometries(
      items.map(({ mesh, matrix, color }) => ({ geo: mesh.geometry, matrix, color })),
      useVertexColor,
    );
    for (const { mesh } of items) mesh.parent?.remove(mesh);
    container.add(new T.Mesh(mergedGeo, targetMat));
  }

  function pruneEmpty(node: T.Object3D): void {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i]!;
      if (child.userData.dynamic) continue;
      if (child.type === "Group") {
        pruneEmpty(child);
        if (child.children.length === 0 && !child.name) {
          node.remove(child);
        }
      }
    }
  }
  pruneEmpty(container);
}

/** Extract merged geometries per PBR tier / material from a temporary prototype group for instancing. */
function buildPrototypeLayers(proto: T.Group, kit?: SharedKit): { mat: T.Material; geo: T.BufferGeometry }[] {
  const byTarget = new Map<
    T.Material,
    { useVertexColor: boolean; entries: { geo: T.BufferGeometry; matrix: T.Matrix4; color?: T.Color }[] }
  >();
  function collect(node: T.Object3D): void {
    for (const child of node.children) {
      if (child instanceof T.Mesh && !Array.isArray(child.material)) {
        const mat = child.material;
        const { target, useVertexColor } = resolveBatchMaterial(mat, kit);
        let bucket = byTarget.get(target);
        if (!bucket) {
          bucket = { useVertexColor, entries: [] };
          byTarget.set(target, bucket);
        }
        bucket.entries.push({
          geo: child.geometry,
          matrix: localMatrixRelativeTo(child, proto),
          color: useVertexColor && mat instanceof T.MeshStandardMaterial ? mat.color : undefined,
        });
      }
      if (child.children.length > 0) collect(child);
    }
  }
  collect(proto);
  const layers: { mat: T.Material; geo: T.BufferGeometry }[] = [];
  for (const [mat, { useVertexColor, entries }] of byTarget) {
    layers.push({ mat, geo: mergeStaticGeometries(entries, useVertexColor) });
  }
  return layers;
}

function addMesh(
  parent: T.Object3D,
  geometry: T.BufferGeometry,
  material: T.Material,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): T.Mesh {
  const mesh = new T.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  if (rx || ry || rz) mesh.rotation.set(rx, ry, rz);
  parent.add(mesh);
  return mesh;
}

function addBox(
  kit: SharedKit,
  parent: T.Object3D,
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  bevel = 0.02,
  rx = 0,
  ry = 0,
  rz = 0,
): T.Mesh {
  const g =
    bevel > 0
      ? kit.geo(`b:${w.toFixed(3)},${h.toFixed(3)},${d.toFixed(3)},${bevel.toFixed(3)}`, () =>
          buildBevelBoxGeometry(w, h, d, bevel),
        )
      : kit.geo(`pbox:${w.toFixed(3)},${h.toFixed(3)},${d.toFixed(3)}`, () => new T.BoxGeometry(w, h, d));
  return addMesh(parent, g, mat, x, y, z, rx, ry, rz);
}

function addCyl(
  kit: SharedKit,
  parent: T.Object3D,
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  rBottom: number,
  h: number,
  rx = 0,
  rz = 0,
  seg = 16,
  rTop = rBottom,
  openEnded = false,
): T.Mesh {
  const g = kit.geo(
    `c:${rBottom.toFixed(3)},${rTop.toFixed(3)},${h.toFixed(3)},${seg},${openEnded ? 1 : 0}`,
    () => new T.CylinderGeometry(rTop, rBottom, h, seg, 1, openEnded),
  );
  return addMesh(parent, g, mat, x, y, z, rx, 0, rz);
}

function addDisk(
  kit: SharedKit,
  parent: T.Object3D,
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  r: number,
  depth: number,
  seg = 18,
): T.Mesh {
  return addCyl(kit, parent, mat, x, y, z, r, depth, HALF_PI, 0, seg);
}

function addHoop(
  kit: SharedKit,
  parent: T.Object3D,
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  r: number,
  tube: number,
  rx = 0,
  ry = 0,
  radialSeg = 8,
  tubularSeg = 28,
): T.Mesh {
  const g = kit.geo(
    `t:${r.toFixed(3)},${tube.toFixed(3)},${radialSeg},${tubularSeg}`,
    () => new T.TorusGeometry(r, tube, radialSeg, tubularSeg),
  );
  return addMesh(parent, g, mat, x, y, z, rx, ry, 0);
}

function addPipe(
  parent: T.Object3D,
  mat: T.Material,
  radius: number,
  points: readonly [number, number, number][],
  radialSeg = 8,
): T.Mesh {
  const curve = new T.CatmullRomCurve3(points.map(([px, py, pz]) => new T.Vector3(px, py, pz)));
  const geom = new T.TubeGeometry(curve, Math.max(8, points.length * 5), radius, radialSeg, false);
  const mesh = new T.Mesh(geom, mat);
  parent.add(mesh);
  return mesh;
}

function addBolts(
  kit: SharedKit,
  parent: T.Object3D,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  r = 0.026,
): void {
  for (const a of DIRS) {
    for (const b of DIRS) {
      addDisk(kit, parent, kit.bright, x + (a * w) / 2, y + (b * h) / 2, z + 0.01, r, 0.022, 6);
    }
  }
}

function addPlate(
  kit: SharedKit,
  parent: T.Object3D,
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d = 0.09,
  bevel = 0.025,
): T.Mesh {
  const m = addBox(kit, parent, mat, x, y, z, w, h, d, bevel);
  addBolts(kit, parent, x, y, z + d / 2, Math.max(0.05, w - 0.12), Math.max(0.05, h - 0.12), Math.min(h * 0.06, 0.028));
  return m;
}

function addHazardStripe(
  kit: SharedKit,
  parent: T.Object3D,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  ry = 0,
  rx = 0,
): T.Mesh {
  return addMesh(
    parent,
    kit.geo(`pl:${w.toFixed(3)},${h.toFixed(3)}`, () => new T.PlaneGeometry(w, h)),
    kit.hazardMat,
    x,
    y,
    z,
    rx,
    ry,
    0,
  );
}

function addPlaque(
  kit: SharedKit,
  parent: T.Object3D,
  text: string,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  fgHex: string,
  bgHex = INK_CSS,
  ry = 0,
  rx = 0,
  borderHex?: string,
): T.Mesh {
  const mat = getPlaqueMaterial(text, fgHex, bgHex, borderHex);
  return addMesh(
    parent,
    kit.geo(`pl:${w.toFixed(3)},${h.toFixed(3)}`, () => new T.PlaneGeometry(w, h)),
    mat,
    x,
    y,
    z,
    rx,
    ry,
    0,
  );
}

function addGrille(
  kit: SharedKit,
  parent: T.Object3D,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  slats: number,
): void {
  addBox(kit, parent, kit.rubber, x, y, z, w, h, 0.04, 0);
  for (let i = 0; i < slats; i++) {
    addBox(
      kit,
      parent,
      kit.steel,
      x,
      y - h / 2 + (h * (i + 0.5)) / slats,
      z + 0.028,
      w * 0.92,
      (h / slats) * 0.36,
      0.036,
      0.005,
      0.38,
    );
  }
}

interface SharedLedCluster {
  mat: T.MeshBasicMaterial;
  spriteMat: T.SpriteMaterial;
  sprites: T.Sprite[];
  add: (parent: T.Object3D, x: number, y: number, z: number, radius?: number) => void;
  setHex: (hex: number, glowOpacity?: number) => void;
}

/**
 * Shared LED cluster: all LEDs inside a rig that display identical status share ONE
 * MeshBasicMaterial (merged by batchStaticRig into 1 draw call) and ONE SpriteMaterial.
 */
function createSharedLedCluster(kit: SharedKit, initialHex: number): SharedLedCluster {
  const mat = new T.MeshBasicMaterial({ color: initialHex });
  const spriteMat = new T.SpriteMaterial({
    map: kit.glowTex,
    color: initialHex,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
    blending: T.AdditiveBlending,
  });
  const sprites: T.Sprite[] = [];
  return {
    mat,
    spriteMat,
    sprites,
    add(parent: T.Object3D, x: number, y: number, z: number, radius = 0.052) {
      addDisk(kit, parent, kit.black, x, y, z, radius * 1.5, 0.055, 12);
      addDisk(kit, parent, mat, x, y, z + 0.032, radius, 0.035, 12);
      const sprite = new T.Sprite(spriteMat);
      sprite.position.set(x, y, z + 0.08);
      sprite.scale.set(radius * 6.5, radius * 6.5, 1);
      parent.add(sprite);
      sprites.push(sprite);
    },
    setHex(hex: number, glowOpacity = 0.45) {
      mat.color.setHex(hex);
      spriteMat.color.setHex(hex);
      spriteMat.opacity = glowOpacity;
      const show = glowOpacity > 0.01;
      for (let i = 0; i < sprites.length; i++) {
        sprites[i]!.visible = show;
      }
    },
  };
}

interface GaugeHandle {
  setNormalized: (t01: number) => void;
}

function addAnalogGauge(
  kit: SharedKit,
  parent: T.Object3D,
  x: number,
  y: number,
  z: number,
  radius: number,
  mode: "BAR" | "C",
): GaugeHandle {
  const g = new T.Group();
  g.position.set(x, y, z);
  parent.add(g);

  addDisk(kit, g, kit.black, 0, 0, 0, radius, 0.14, 20);
  addHoop(kit, g, kit.bright, 0, 0, 0.075, radius * 0.92, radius * 0.08, 0, 0, 8, 24);
  addMesh(
    g,
    kit.geo(`gd:${radius.toFixed(3)}`, () => new T.CircleGeometry(radius * 0.88, 24)),
    mode === "C" ? kit.gaugeTempMat : kit.gaugeBarMat,
    0,
    0,
    0.08,
  );

  const needle = markDynamic(new T.Group());
  needle.position.set(0, 0, 0.095);
  g.add(needle);
  addBox(kit, needle, kit.scarlet, 0, radius * 0.25, 0, radius * 0.08, radius * 0.78, 0.016, 0);
  addDisk(kit, g, kit.black, 0, 0, 0.108, radius * 0.13, 0.032, 10);

  return {
    setNormalized(t01: number) {
      const clamped = clamp(t01, 0, 1);
      needle.rotation.z = 2.3 - clamped * 4.6;
    },
  };
}

function polarGroup(parent: T.Object3D, angle: number, radius = 0, y = 0): T.Group {
  const g = new T.Group();
  g.position.set(Math.sin(angle) * radius, y, Math.cos(angle) * radius);
  g.rotation.y = angle;
  parent.add(g);
  return g;
}

// =============================================================================
// Unified World-Space Pooled Volumetric Steam Shader (1 Draw Call Total!)
// =============================================================================
interface SteamPool {
  mesh: T.InstancedMesh;
  beginFrame: () => void;
  push: (
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rx: number,
    ry: number,
    rz: number,
    r: number,
    g: number,
    b: number,
    alpha: number,
  ) => void;
  endFrame: () => void;
}

function createSteamPool(maxCount: number): SteamPool {
  const baseGeo = new T.IcosahedronGeometry(0.24, 1);
  const colorAlphaArr = new Float32Array(maxCount * 4);
  const colorAlphaAttr = new T.InstancedBufferAttribute(colorAlphaArr, 4);
  colorAlphaAttr.setUsage(T.DynamicDrawUsage);
  baseGeo.setAttribute("aColorAlpha", colorAlphaAttr);

  const mat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `
      attribute vec4 aColorAlpha;
      varying vec4 vColorAlpha;
      varying float vShade;
      void main() {
        vColorAlpha = aColorAlpha;
        vec3 n = normalize(mat3(instanceMatrix) * normal);
        vShade = 0.72 + 0.28 * clamp(n.y * 0.65 + 0.35, 0.0, 1.0);
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec4 vColorAlpha;
      varying float vShade;
      void main() {
        if (vColorAlpha.a <= 0.005) discard;
        gl_FragColor = vec4(vColorAlpha.rgb * vShade, vColorAlpha.a);
      }
    `,
  });

  const mesh = new T.InstancedMesh(baseGeo, mat, maxCount);
  mesh.name = "PooledSteamFX";
  mesh.count = 0;
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);

  let cursor = 0;

  return {
    mesh,
    beginFrame() {
      cursor = 0;
    },
    push(x, y, z, sx, sy, sz, rx, ry, rz, r, g, b, alpha) {
      if (cursor >= maxCount || alpha <= 0.005) return;
      const safeY = Math.max(0.06 + 0.24 * sy, y);
      _pos.set(x, safeY, z);
      _euler.set(rx, ry, rz);
      _quat.setFromEuler(_euler);
      _scale.set(sx, sy, sz);
      _m4.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(cursor, _m4);
      const i4 = cursor * 4;
      colorAlphaArr[i4] = r;
      colorAlphaArr[i4 + 1] = g;
      colorAlphaArr[i4 + 2] = b;
      colorAlphaArr[i4 + 3] = alpha;
      cursor++;
    },
    endFrame() {
      mesh.count = cursor;
      mesh.visible = cursor > 0;
      if (cursor > 0) {
        mesh.instanceMatrix.needsUpdate = true;
        colorAlphaAttr.needsUpdate = true;
      }
    },
  };
}

// =============================================================================
// Unified Pooled Additive Spark/Arc Mesh (Zero-GC InstancedMesh)
// =============================================================================
interface SparkEmitterPool {
  mesh: T.InstancedMesh;
  beginFrame: () => void;
  push: (
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rx: number,
    ry: number,
    rz: number,
    hex: number,
  ) => void;
  endFrame: () => void;
}

function createSparkEmitterPool(maxCount: number, name: string): SparkEmitterPool {
  const geo = new T.OctahedronGeometry(0.075, 0);
  const mat = new T.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.94,
    blending: T.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new T.InstancedMesh(geo, mat, maxCount);
  mesh.name = name;
  mesh.count = 0;
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);

  // Initialize instanceColor buffer once so setColorAt never allocates
  _color.setHex(0xffffff);
  for (let i = 0; i < maxCount; i++) {
    mesh.setColorAt(i, _color);
  }
  if (mesh.instanceColor) mesh.instanceColor.setUsage(T.DynamicDrawUsage);

  let cursor = 0;

  return {
    mesh,
    beginFrame() {
      cursor = 0;
    },
    push(x, y, z, sx, sy, sz, rx, ry, rz, hex) {
      if (cursor >= maxCount) return;
      _pos.set(x, Math.max(0.04, y), z);
      _euler.set(rx, ry, rz);
      _quat.setFromEuler(_euler);
      _scale.set(sx, sy, sz);
      _m4.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(cursor, _m4);
      _color.setHex(hex);
      mesh.setColorAt(cursor, _color);
      cursor++;
    },
    endFrame() {
      mesh.count = cursor;
      mesh.visible = cursor > 0;
      if (cursor > 0) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    },
  };
}

// =============================================================================
// 1. Heavy Armored Rail Cargo Sled Builder (West TB-01 & East HA-02)
// =============================================================================
let sharedContactShadowMat: T.ShaderMaterial | null = null;
function getContactShadowMaterial(): T.ShaderMaterial {
  if (!sharedContactShadowMat) {
    sharedContactShadowMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: `
        varying vec2 v;
        void main() {
          v = uv*2.0-1.0;
          gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);
        }`,
      fragmentShader: `
        varying vec2 v;
        void main() {
          vec2 edge = max(abs(v)-vec2(0.44,0.38),0.0);
          float ao = exp(-14.0*dot(edge,edge));
          gl_FragColor = vec4(0.009,0.014,0.021,0.87*ao*(1.0-smoothstep(0.82,1.0,max(abs(v.x),abs(v.y)))));
        }`,
    });
    sharedContactShadowMat.userData.shared = true;
  }
  return sharedContactShadowMat;
}

/** Soft contact core and a wider penumbra. Dimensions are in unscaled world metres. */
function contactShadow(kit: SharedKit, parent: T.Group, width: number, depth: number, height: number): void {
  const shadow = new T.Mesh(
    kit.geo(`ao:${width.toFixed(2)},${depth.toFixed(2)}`, () => new T.PlaneGeometry(width * 1.62, depth * 1.8)),
    getContactShadowMaterial(),
  );
  shadow.name = "ContactAO";
  markDynamic(shadow);
  shadow.position.y = height;
  shadow.rotation.x = -HALF_PI;
  shadow.renderOrder = 1;
  parent.add(shadow);
}

interface WheelSlot {
  x: number;
  y: number;
  z: number;
  side: -1 | 1;
}

interface SledRig {
  group: T.Group;
  bodyGroup: T.Group;
  wheelInsts: T.InstancedMesh[];
  wheelSlots: readonly WheelSlot[];
  wheelAngle: number;
  lampMat: T.MeshBasicMaterial;
  beaconMat: T.MeshBasicMaterial;
  emblemRingMat: T.MeshBasicMaterial;
  barFill: T.Mesh;
  telemetryInst: T.InstancedMesh;
  sideLeds: SharedLedCluster;
  brakeLever: T.Group;
  primaryHex: number;
  recoilHaloMat: T.MeshBasicMaterial;
  recoilHalo: T.Mesh;
  currentX: number;
  facingDir: 1 | -1;
}

function buildHeroSled(
  kit: SharedKit,
  parent: T.Group,
  label: "TB-01" | "HA-02",
  startX: number,
  facingDir: 1 | -1,
  hullColor: number,
  primaryHex: number,
  secondaryHex: number,
  plaqueCss: string,
): SledRig {
  const isEast = label === "HA-02";
  const group = new T.Group();
  group.name = label;
  group.position.set(startX, 0.11, 0);
  parent.add(group);
  contactShadow(kit, group, 3.1, 1.55, 0.004);

  // The rail gauge stays fixed while the skirting, levers and tow eye fit inside the collider.
  const chassis = new T.Group();
  chassis.scale.set(0.95, 0.96, 0.75);
  group.add(chassis);

  const bodyGroup = new T.Group();
  chassis.add(bodyGroup);

  // Brushed industrial painted steel PBR hull & trim (tagged for vertex-color PBR batching)
  const hullMat = new T.MeshStandardMaterial({
    color: hullColor,
    map: kit.wearTex,
    roughnessMap: kit.brushedRoughTex,
    bumpMap: kit.brushedBumpTex,
    bumpScale: 0.026,
    roughness: 0.86,
    metalness: 0.36,
    flatShading: true,
  });
  hullMat.userData.shared = true;
  hullMat.userData.pbrTier = "painted";

  const trimMat = new T.MeshStandardMaterial({
    color: primaryHex,
    map: kit.wearTex,
    roughnessMap: kit.brushedRoughTex,
    bumpMap: kit.brushedBumpTex,
    bumpScale: 0.018,
    roughness: 0.68,
    metalness: 0.3,
    flatShading: true,
  });
  trimMat.userData.shared = true;
  trimMat.userData.pbrTier = "painted";

  const lampMat = new T.MeshBasicMaterial({ color: primaryHex });
  const beaconMat = new T.MeshBasicMaterial({ color: secondaryHex });
  const emblemRingMat = new T.MeshBasicMaterial({ color: primaryHex });

  // Heavy rail bogie bed & armored underframe
  addBox(kit, bodyGroup, kit.black, 0, 0.27, 0, 2.86, 0.22, 1.72, 0.045);
  addBox(kit, bodyGroup, kit.dark, 0, 0.43, 0, 2.74, 0.18, 1.66, 0.04);

  // 6 Rotating Industrial Bogie Wheels -> 3 InstancedMeshes (count=6) instead of 18 draw calls!
  const wheelProto = new T.Group();
  addDisk(kit, wheelProto, kit.rubber, 0, 0, 0, 0.165, 0.17, 14);
  addDisk(kit, wheelProto, kit.steel, 0, 0, 0.08, 0.118, 0.055, 12);
  addDisk(kit, wheelProto, kit.bright, 0, 0, 0.11, 0.055, 0.036, 6);
  addBox(kit, wheelProto, kit.bright, 0, 0, 0.098, 0.19, 0.032, 0.022, 0);
  const wheelLayers = buildPrototypeLayers(wheelProto, kit);

  const wheelSlots: WheelSlot[] = [];
  for (const wx of [-0.94, 0, 0.94]) {
    for (const wz of [-0.54, 0.54]) {
      wheelSlots.push({
        x: wx,
        y: 0.165,
        z: wz / chassis.scale.z,
        side: wz < 0 ? -1 : 1,
      });
    }
  }
  const wheelInsts: T.InstancedMesh[] = wheelLayers.map(({ mat, geo }) => {
    const inst = markDynamic(new T.InstancedMesh(geo, mat, wheelSlots.length));
    inst.instanceMatrix.setUsage(T.DynamicDrawUsage);
    for (let i = 0; i < wheelSlots.length; i++) {
      const slot = wheelSlots[i]!;
      _pos.set(slot.x, slot.y, slot.z);
      _euler.set(0, slot.side < 0 ? PI : 0, 0);
      _quat.setFromEuler(_euler);
      _scale.set(1, 1, 1);
      _m4.compose(_pos, _quat, _scale);
      inst.setMatrixAt(i, _m4);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingBox();
    inst.computeBoundingSphere();
    chassis.add(inst);
    return inst;
  });

  // Side bogie frames, weathered metallic hazard skirting, red brake shoes, 5-bar telemetry & badges
  const badgeMat = new T.MeshBasicMaterial({
    map: isEast ? kit.sledBadgeEastTex : kit.sledBadgeWestTex,
  });
  badgeMat.userData.shared = true;

  const sideLeds = createSharedLedCluster(kit, primaryHex);
  const telemetryMat = new T.MeshBasicMaterial({ color: 0xffffff });
  const telemetryInst = markDynamic(
    new T.InstancedMesh(
      kit.geo("sledBar", () => new T.BoxGeometry(0.155, 0.056, 0.018)),
      telemetryMat,
      10,
    ),
  );
  _color.setHex(OFF_DARK);
  let barIdx = 0;

  for (const s of DIRS) {
    const flank = new T.Group();
    flank.position.set(0, 0, s * 0.86);
    flank.rotation.y = s < 0 ? PI : 0;
    bodyGroup.add(flank);

    // Lower armored skirt beam + weathered metallic hazard skirting
    addBox(kit, flank, kit.black, 0, 0.24, -0.05, 2.86, 0.18, 0.16, 0.03);
    addBox(kit, flank, kit.yellow, 0, 0.44, -0.02, 2.74, 0.13, 0.09, 0.02);
    addHazardStripe(kit, flank, 0, 0.44, 0.032, 2.58, 0.11);

    // Dual scarlet hydraulic brake shoes
    for (const bx of [-0.48, 0.48]) {
      addBox(kit, flank, kit.scarlet, bx, 0.25, 0.04, 0.24, 0.16, 0.09, 0.02);
      addBox(kit, flank, kit.rubber, bx, 0.16, 0.04, 0.27, 0.06, 0.11, 0.01);
    }

    // Main side armor bezel + crisp TB-01 / HA-02 badge nameplate
    addPlate(kit, flank, kit.yellow, 0, 0.94, -0.08, 2.38, 0.82, 0.1, 0.03);
    addBox(kit, flank, kit.black, -0.18, 0.94, -0.01, 1.32, 0.64, 0.06, 0.015);
    addMesh(
      flank,
      kit.geo("sledBadge", () => new T.PlaneGeometry(1.22, 0.54)),
      badgeMat,
      -0.18,
      0.94,
      0.028,
    );

    // Vertical 5-bar glowing side telemetry strip (instanced into 1 draw call!) + top status LED
    addBox(kit, flank, kit.black, 0.74, 0.94, -0.005, 0.25, 0.66, 0.07, 0.015);
    flank.updateMatrix();
    for (let j = 0; j < 5; j++) {
      _pos.set(0.74, 0.72 + j * 0.092, 0.034);
      _quat.identity();
      _scale.set(1, 1, 1);
      _m4b.compose(_pos, _quat, _scale);
      _m4.multiplyMatrices(flank.matrix, _m4b);
      telemetryInst.setMatrixAt(barIdx, _m4);
      telemetryInst.setColorAt(barIdx, _color);
      barIdx++;
    }
    sideLeds.add(flank, 0.74, 1.2, 0.03, 0.042);

    // Heavy armored vertical stanchions + exterior copper/rubber coolant tubing
    for (const ax of DIRS) {
      addBox(kit, flank, kit.black, ax * 1.04, 0.94, 0.01, 0.16, 0.96, 0.11, 0.02);
      addBox(kit, flank, kit.steel, ax * 1.04, 0.94, 0.07, 0.08, 0.88, 0.03, 0.01);
      addPipe(flank, kit.black, 0.035, [
        [ax * 1.18, 0.5, 0.03],
        [ax * 1.28, 0.72, 0.04],
        [ax * 1.28, 1.22, 0.04],
        [ax * 1.15, 1.4, -0.04],
      ]);
    }
    addPipe(flank, kit.copper, 0.022, [
      [-1.16, 0.62, 0.05],
      [-0.82, 0.5, 0.12],
      [-0.45, 0.52, 0.1],
      [-0.28, 0.62, 0.03],
    ]);
  }
  telemetryInst.instanceMatrix.needsUpdate = true;
  if (telemetryInst.instanceColor) telemetryInst.instanceColor.needsUpdate = true;
  telemetryInst.computeBoundingBox();
  telemetryInst.computeBoundingSphere();
  bodyGroup.add(telemetryInst);

  // Main beveled armored cargo hull
  addBox(kit, bodyGroup, hullMat, 0, 0.94, 0, 2.46, 0.88, 1.54, 0.07);
  addBox(kit, bodyGroup, kit.yellow, 0, 1.38, 0, 2.52, 0.12, 1.6, 0.035);
  addBox(kit, bodyGroup, kit.dark, 0, 1.47, 0, 1.98, 0.08, 1.34, 0.03);

  // Top cooling fins & high-contrast trim rails
  for (const sz of [-0.7, 0.7]) {
    addBox(kit, bodyGroup, trimMat, 0, 1.44, sz, 2.48, 0.07, 0.11, 0.015);
  }
  for (const ax of DIRS) {
    for (let j = 0; j < 4; j++) {
      addBox(kit, bodyGroup, kit.steel, ax * (0.64 + j * 0.1), 1.52, 0, 0.045, 0.05, 1.06, 0.008);
    }
  }

  // Top glowing emblem ring + circular hatch (rear half) + crisp roof nameplate (front half)
  const emblemX = -facingDir * 0.44;
  addCyl(kit, bodyGroup, kit.black, emblemX, 1.52, -0.08, 0.38, 0.07, 0, 0, 18);
  addCyl(kit, bodyGroup, kit.steel, emblemX, 1.56, -0.08, 0.3, 0.05, 0, 0, 14);
  addHoop(kit, bodyGroup, emblemRingMat, emblemX, 1.59, -0.08, 0.27, 0.026, HALF_PI, 0, 8, 24);
  addPlaque(
    kit,
    bodyGroup,
    isEast ? "02" : "01",
    emblemX,
    1.596,
    -0.08,
    0.34,
    0.24,
    IVORY_CSS,
    "",
    0,
    -HALF_PI,
  );

  const roofSignX = facingDir * 0.36;
  addBox(kit, bodyGroup, kit.black, roofSignX, 1.535, -0.08, 0.94, 0.06, 0.42, 0.015);
  addPlaque(
    kit,
    bodyGroup,
    label,
    roofSignX,
    1.574,
    -0.08,
    0.86,
    0.34,
    plaqueCss,
    INK_CSS,
    0,
    -HALF_PI,
    plaqueCss,
  );

  // Top dynamic linear progress track & fill bar (along roof front/south edge)
  addBox(kit, bodyGroup, kit.black, 0, 1.54, 0.56, 1.68, 0.055, 0.18, 0.01);
  const barFill = markDynamic(addBox(kit, bodyGroup, lampMat, 0, 1.565, 0.56, 1.58, 0.045, 0.11, 0));

  // Front Armored Bulkhead facing center lift: radial coolant grille, hydraulic bumpers, tow loop & headlights
  const frontEnd = new T.Group();
  frontEnd.position.set(facingDir * 1.24, 0, 0);
  frontEnd.rotation.y = facingDir * HALF_PI;
  bodyGroup.add(frontEnd);

  addPlate(kit, frontEnd, kit.dark, 0, 0.94, 0.03, 1.48, 0.86, 0.14, 0.04);
  addPlate(kit, frontEnd, kit.yellow, 0, 0.94, 0.11, 1.24, 0.72, 0.08, 0.025);
  // Radial coolant fan housing
  addDisk(kit, frontEnd, kit.black, 0, 0.94, 0.16, 0.34, 0.07, 16);
  addHoop(kit, frontEnd, kit.steel, 0, 0.94, 0.21, 0.3, 0.038, 0, 0, 8, 20);
  addHoop(kit, frontEnd, lampMat, 0, 0.94, 0.215, 0.24, 0.015, 0, 0, 6, 20);
  for (let i = 0; i < 3; i++) {
    addBox(kit, frontEnd, kit.black, 0, 0.8 + i * 0.14, 0.24, 0.58, 0.034, 0.03, 0);
  }
  // Heavy front hydraulic bumper + weathered hazard bar + twin hydraulic dampers + curved steel tow loop
  addBox(kit, frontEnd, kit.black, 0, 0.38, 0.16, 1.58, 0.28, 0.26, 0.04);
  addHazardStripe(kit, frontEnd, 0, 0.42, 0.3, 1.38, 0.1);
  for (const lz of [-0.52, 0.52]) {
    addCyl(kit, frontEnd, kit.bright, lz, 0.38, 0.3, 0.055, 0.14, HALF_PI, 0, 10);
    addBox(kit, frontEnd, lampMat, lz, 0.66, 0.22, 0.22, 0.11, 0.06, 0);
  }
  addPipe(frontEnd, kit.bright, 0.042, [
    [-0.36, 0.32, 0.26],
    [-0.28, 0.27, 0.32],
    [0, 0.26, 0.34],
    [0.28, 0.27, 0.32],
    [0.36, 0.32, 0.26],
  ]);

  // Rear Bulkhead + Twin Relief Exhaust Stacks (steam emitters) + Status Beacon Pylon
  const rearEnd = new T.Group();
  rearEnd.position.set(-facingDir * 1.24, 0, 0);
  rearEnd.rotation.y = -facingDir * HALF_PI;
  bodyGroup.add(rearEnd);

  addPlate(kit, rearEnd, kit.dark, 0, 0.94, 0.03, 1.48, 0.86, 0.14, 0.04);
  addGrille(kit, rearEnd, 0, 0.94, 0.12, 0.96, 0.54, 6);
  addBox(kit, rearEnd, kit.black, 0, 0.38, 0.12, 1.52, 0.24, 0.2, 0.035);
  addHazardStripe(kit, rearEnd, 0, 0.4, 0.23, 1.32, 0.09);

  // Twin vertical relief exhaust stacks with copper bands
  for (const sz of [-0.46, 0.46]) {
    const stack = new T.Group();
    stack.position.set(-facingDir * 1.12, 1.48, sz);
    bodyGroup.add(stack);
    addCyl(kit, stack, kit.dark, 0, 0.12, 0, 0.115, 0.28, 0, 0, 12);
    addCyl(kit, stack, kit.bright, 0, 0.28, 0, 0.082, 0.16, 0, 0, 12);
    addCyl(kit, stack, kit.black, 0, 0.37, 0, 0.105, 0.06, 0, 0, 12);
    addHoop(kit, stack, kit.copper, 0, 0.31, 0, 0.09, 0.018, HALF_PI, 0, 6, 14);
  }

  // Rear overhead status beacon pylon
  addBox(kit, bodyGroup, kit.black, -facingDir * 1.12, 1.58, 0, 0.22, 0.28, 0.22, 0.025);
  addBox(kit, bodyGroup, beaconMat, -facingDir * 1.12, 1.77, 0, 0.18, 0.14, 0.18, 0.015);

  // Articulated side hydraulic brake lever
  const brakeLever = markDynamic(new T.Group());
  brakeLever.position.set(facingDir * 1.16, 0.58, 0.92);
  bodyGroup.add(brakeLever);
  addDisk(kit, brakeLever, kit.black, 0, 0, 0, 0.095, 0.09, 10);
  addBox(kit, brakeLever, kit.bright, 0, 0.2, 0.05, 0.055, 0.4, 0.055, 0.01);
  addBox(kit, brakeLever, kit.scarlet, 0, 0.42, 0.05, 0.12, 0.22, 0.1, 0.02);

  // Batch static sub-parts inside the sled body & brake lever (1 draw call per PBR tier/material)
  batchStaticRig(brakeLever, kit);
  batchStaticRig(bodyGroup, kit);

  const recoilHaloMat = new T.MeshBasicMaterial({
    map: kit.glowTex,
    color: CRIMSON,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const recoilHalo = markDynamic(
    addMesh(
      group,
      kit.geo("recoilHalo", () => new T.PlaneGeometry(5.2, 3.8)),
      recoilHaloMat,
      0,
      0.012,
      0,
      -HALF_PI,
    ),
  );
  recoilHalo.visible = false;

  return {
    group,
    bodyGroup,
    wheelInsts,
    wheelSlots,
    wheelAngle: 0,
    lampMat,
    beaconMat,
    emblemRingMat,
    barFill,
    telemetryInst,
    sideLeds,
    brakeLever,
    primaryHex,
    recoilHaloMat,
    recoilHalo,
    currentX: startX,
    facingDir,
  };
}

// =============================================================================
// Main World Visuals Factory (Exact Contract Export)
// =============================================================================
export function createWorldVisuals(): WorldVisualsHandle & {
  setActiveStationFeedback(
    stationId: string | null,
    progress01: number,
    working: boolean,
    completedPulse: number,
    firstPerson?: boolean,
  ): void;
} {
  const root = new T.Group();
  const tex = getSharedTextures();

  // Brushed industrial painted metal PBR helper (cached textures, shared materials)
  const metal = (
    color: number,
    metalness = 0.38,
    roughness = 0.82,
    bumpScale = 0.022,
    pbrTier: "painted" | "metal" = "painted",
  ): T.MeshStandardMaterial => {
    const m = new T.MeshStandardMaterial({
      color,
      map: tex.wearTex,
      roughnessMap: tex.brushedRoughTex,
      bumpMap: tex.brushedBumpTex,
      bumpScale,
      metalness,
      roughness,
      flatShading: true,
    });
    m.userData.shared = true;
    m.userData.pbrTier = pbrTier;
    return m;
  };

  const mergedPaintedMat = new T.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: tex.wearTex,
    roughnessMap: tex.brushedRoughTex,
    bumpMap: tex.brushedBumpTex,
    bumpScale: 0.024,
    metalness: 0.3,
    roughness: 0.82,
    flatShading: true,
  });
  mergedPaintedMat.userData.shared = true;

  const mergedMetalMat = new T.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: tex.wearTex,
    roughnessMap: tex.brushedRoughTex,
    bumpMap: tex.brushedBumpTex,
    bumpScale: 0.02,
    metalness: 0.6,
    roughness: 0.58,
    flatShading: true,
  });
  mergedMetalMat.userData.shared = true;

  const hazardMat = new T.MeshStandardMaterial({
    map: tex.hazardTex,
    roughnessMap: tex.hazardRoughTex,
    bumpMap: tex.hazardBumpTex,
    bumpScale: 0.018,
    metalness: 0.42,
    roughness: 0.78,
    emissiveMap: tex.hazardTex,
    emissive: 0x4a3510,
    emissiveIntensity: 0.36,
  });
  hazardMat.userData.shared = true;

  const gaugeBarMat = new T.MeshBasicMaterial({ map: tex.gaugeBarTex });
  gaugeBarMat.userData.shared = true;
  const gaugeTempMat = new T.MeshBasicMaterial({ map: tex.gaugeTempTex });
  gaugeTempMat.userData.shared = true;

  const geoCache = new Map<string, T.BufferGeometry>();
  const kit: SharedKit = {
    black: metal(0x161d23, 0.26, 0.94, 0.018, "painted"),
    rubber: metal(0x101417, 0.08, 0.98, 0.012, "painted"),
    dark: metal(0x2f3e46, 0.38, 0.84, 0.024, "painted"),
    steel: metal(0x63757f, 0.56, 0.68, 0.024, "metal"),
    bright: metal(0xb4c2c6, 0.68, 0.52, 0.016, "metal"),
    white: metal(0xd4d2b8, 0.26, 0.78, 0.022, "painted"),
    yellow: metal(0xffae12, 0.28, 0.72, 0.022, "painted"),
    copper: metal(0xc87d46, 0.58, 0.62, 0.018, "metal"),
    rust: metal(0x9e4b1a, 0.4, 0.82, 0.026, "metal"),
    scarlet: metal(0xd92a27, 0.26, 0.74, 0.02, "painted"),
    ice: metal(0x90dbf0, 0.28, 0.6, 0.02, "painted"),
    jade: metal(0x31807b, 0.3, 0.74, 0.022, "painted"),
    mergedPaintedMat,
    mergedMetalMat,
    hazardTex: tex.hazardTex,
    hazardMat,
    glowTex: tex.glowTex,
    gaugeBarTex: tex.gaugeBarTex,
    gaugeTempTex: tex.gaugeTempTex,
    gaugeBarMat,
    gaugeTempMat,
    brushedRoughTex: tex.brushedRoughTex,
    brushedBumpTex: tex.brushedBumpTex,
    wearTex: tex.wearTex,
    plasmaTex: tex.plasmaTex,
    sledBadgeWestTex: tex.sledBadgeWestTex,
    sledBadgeEastTex: tex.sledBadgeEastTex,
    geo(key, make) {
      let cached = geoCache.get(key);
      if (!cached) {
        cached = make();
        geoCache.set(key, cached);
      }
      return cached;
    },
  };

  // =========================================================================
  // 1. Live Hero Rail Sleds: West TB-01 & East HA-02 + Center Lift Edge Trim
  // =========================================================================
  const westRail = sector07.rails.find((r) => r.side === "west")!;
  const eastRail = sector07.rails.find((r) => r.side === "east")!;

  const westSled = buildHeroSled(
    kit,
    root,
    "TB-01",
    westRail.start.x,
    1,
    0x273f47,
    CYAN,
    AMBER,
    CYAN_CSS,
  );
  const eastSled = buildHeroSled(
    kit,
    root,
    "HA-02",
    eastRail.start.x,
    -1,
    0x453524,
    AMBER,
    AMBER_GOLD,
    GOLD_CSS,
  );

  // Center lift dynamic lock ring + weathered metallic hazard edge trim collar
  const liftRingMat = new T.MeshBasicMaterial({
    color: AMBER,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
  });
  const liftStatusRing = addMesh(
    root,
    new T.RingGeometry(2.44, 2.6, 64),
    liftRingMat,
    0,
    0.095,
    0,
    -HALF_PI,
  );

  // Octagonal weathered metallic hazard stripe segments around the center lift perimeter
  const liftHazardProto = new T.Group();
  for (let i = 0; i < 8; i++) {
    const a = (i * TAU) / 8 + PI / 8;
    const seg = polarGroup(liftHazardProto, a, 2.74, 0.088);
    addHazardStripe(kit, seg, 0, 0, 0, 1.48, 0.13, 0, -HALF_PI);
  }
  batchStaticRig(liftHazardProto);
  liftHazardProto.name = "LiftHazardTrim";
  root.add(liftHazardProto);

  // =========================================================================
  // 2. 02 O2 DEPO Main O2 Bank (x: -5, z: -15)
  // =========================================================================
  function machine(id: string, modelWidth: number, modelDepth: number, vertical: number): T.Group {
    const bounds = solidMachineBarriers.find((b) => b.id === id)!;
    const base = new T.Group();
    base.name = id;
    base.position.set(bounds.x, 0.028, bounds.z);
    root.add(base);
    contactShadow(kit, base, bounds.width, bounds.depth, 0.009);
    const model = new T.Group();
    model.scale.set(bounds.width / modelWidth, vertical, bounds.depth / modelDepth);
    base.add(model);
    return model;
  }

  const bankGroup = machine("bank", 3.18, 2.28, 0.84);
  const bankRackZ = -0.38;

  // Front operator terminal console
  addBox(kit, bankGroup, kit.black, 0, 0.42, 0.77, 0.88, 0.84, 0.62, 0.03);
  addBox(kit, bankGroup, kit.steel, 0, 0.86, 0.77, 0.94, 0.08, 0.68, 0.02);
  const bankConsoleScreenMat = new T.MeshBasicMaterial({ color: CYAN });
  addBox(kit, bankGroup, bankConsoleScreenMat, 0, 0.92, 0.79, 0.58, 0.05, 0.3, 0);
  addPlaque(kit, bankGroup, "O2 DEPO", 0, 0.52, 1.098, 0.82, 0.3, CYAN_CSS, INK_CSS, 0, 0, CYAN_CSS);

  // Heavy brushed steel backplane & base plinth
  addBox(kit, bankGroup, kit.black, 0, 0.16, bankRackZ, 3.16, 0.32, 1.48, 0.06);
  addPlate(kit, bankGroup, kit.steel, 0, 0.22, bankRackZ + 0.72, 2.98, 0.22, 0.07, 0.02);
  addHazardStripe(kit, bankGroup, 0, 0.22, bankRackZ + 0.768, 2.68, 0.1);
  addBox(kit, bankGroup, kit.dark, 0, 1.56, bankRackZ - 0.54, 3.04, 2.6, 0.32, 0.06);
  for (const a of DIRS) {
    addPlate(kit, bankGroup, kit.steel, a * 1.4, 1.56, bankRackZ - 0.35, 0.24, 2.52, 0.18, 0.03);
    addBox(kit, bankGroup, kit.yellow, a * 1.4, 2.66, bankRackZ - 0.24, 0.24, 0.14, 0.05, 0.01);
  }

  // Overhead crisp "02 / O2 DEPO" header fascia + copper distribution manifold rail
  addPlate(kit, bankGroup, kit.white, 0, 2.74, bankRackZ - 0.28, 2.68, 0.38, 0.14, 0.03);
  addPlaque(kit, bankGroup, "02 / O2 DEPO", 0, 2.74, bankRackZ - 0.198, 2.28, 0.26, INK_CSS, "#D4D2B8");
  addCyl(kit, bankGroup, kit.copper, 0, 2.42, bankRackZ - 0.18, 0.072, 2.86, 0, HALF_PI, 12);

  // 3 Permanent Completed-Bank Indicator Pips -> 1 InstancedMesh(count=3)
  addBox(kit, bankGroup, kit.black, 0, 2.46, bankRackZ + 0.26, 1.12, 0.2, 0.14, 0.02);
  const bankPipInst = markDynamic(
    new T.InstancedMesh(
      kit.geo("bankPip", () => new T.BoxGeometry(0.24, 0.11, 0.04)),
      new T.MeshBasicMaterial({ color: 0xffffff }),
      3,
    ),
  );
  _color.setHex(OFF_DARK);
  for (let idx = 0; idx < 3; idx++) {
    _pos.set((idx - 1) * 0.34, 2.46, bankRackZ + 0.34);
    _quat.identity();
    _scale.set(1, 1, 1);
    _m4.compose(_pos, _quat, _scale);
    bankPipInst.setMatrixAt(idx, _m4);
    bankPipInst.setColorAt(idx, _color);
  }
  bankPipInst.instanceMatrix.needsUpdate = true;
  if (bankPipInst.instanceColor) bankPipInst.instanceColor.needsUpdate = true;
  bankPipInst.computeBoundingBox();
  bankPipInst.computeBoundingSphere();
  bankGroup.add(bankPipInst);

  // Central Glowing Vertical O2 Charge Column in armored glass containment cage
  const colZ = bankRackZ + 0.16;
  addCyl(kit, bankGroup, kit.black, 0, 0.36, colZ, 0.5, 0.18, 0, 0, 16);
  addCyl(kit, bankGroup, kit.steel, 0, 0.46, colZ, 0.44, 0.1, 0, 0, 16);
  addCyl(kit, bankGroup, kit.black, 0, 2.26, colZ, 0.48, 0.18, 0, 0, 16);
  for (let i = 0; i < 4; i++) {
    const a = (i * PI) / 2 + PI / 4;
    addBox(kit, bankGroup, kit.steel, Math.cos(a) * 0.42, 1.36, colZ + Math.sin(a) * 0.42, 0.07, 1.78, 0.07, 0.01);
  }
  addCyl(
    kit,
    bankGroup,
    new T.MeshStandardMaterial({
      color: CYAN,
      emissive: 0x0b4354,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    }),
    0,
    1.36,
    colZ,
    0.38,
    1.72,
    0,
    0,
    16,
  );
  addCyl(kit, bankGroup, kit.black, 0, 1.36, colZ, 0.24, 1.68, 0, 0, 12);

  const bankFillMat = new T.MeshBasicMaterial({ color: CYAN });
  const bankChargeColumn = markDynamic(addCyl(kit, bankGroup, bankFillMat, 0, 0.51, colZ, 0.31, 1.66, 0, 0, 16));

  const bankRingMat = new T.MeshBasicMaterial({ color: CYAN });
  addHoop(kit, bankGroup, bankRingMat, 0, 0.52, colZ, 0.42, 0.028, HALF_PI, 0, 8, 22);

  // Twin Flanking Pressurized "O2 300 BAR" Cyan Cylinders + Live Level Glow Gauges
  const bankTankLeds = createSharedLedCluster(kit, CYAN);
  const frostGeo = kit.geo("frost", () => new T.OctahedronGeometry(1, 0));
  const frostRand = createPrng(302);
  const bankTankLevelInst = markDynamic(
    new T.InstancedMesh(
      kit.geo("bankTankLevel", () => new T.BoxGeometry(0.065, 1.0, 0.024)),
      bankFillMat,
      2,
    ),
  );
  bankTankLevelInst.instanceMatrix.setUsage(T.DynamicDrawUsage);

  for (let ti = 0; ti < DIRS.length; ti++) {
    const s = DIRS[ti]!;
    const tx = s * 0.98;
    const tankGrp = new T.Group();
    tankGrp.position.set(tx, 0, colZ);
    bankGroup.add(tankGrp);

    // Pedestal collar + glowing ring + shared LED
    addCyl(kit, tankGrp, kit.black, 0, 0.36, 0, 0.36, 0.16, 0, 0, 16);
    addCyl(kit, tankGrp, kit.steel, 0, 0.45, 0, 0.33, 0.08, 0, 0, 16);
    addHoop(kit, tankGrp, bankRingMat, 0, 0.5, 0, 0.31, 0.024, HALF_PI, 0, 6, 20);
    bankTankLeds.add(tankGrp, s * 0.18, 0.38, 0.38, 0.038);

    // Pressurized ice-cyan tank body + tapered white frost dome + copper/bright valve head
    addCyl(kit, tankGrp, kit.ice, 0, 1.24, 0, 0.3, 1.44, 0, 0, 18);
    addCyl(kit, tankGrp, kit.white, 0, 2.04, 0, 0.3, 0.18, 0, 0, 18, 0.17);
    addCyl(kit, tankGrp, kit.copper, 0, 2.2, 0, 0.125, 0.16, 0, 0, 12);
    addCyl(kit, tankGrp, kit.bright, 0, 2.31, 0, 0.08, 0.12, 0, 0, 10);

    // Twin steel retention clamps
    for (const ry of [0.76, 1.76]) {
      addCyl(kit, tankGrp, kit.black, 0, ry, 0, 0.318, 0.12, 0, 0, 18);
      addCyl(kit, tankGrp, kit.steel, 0, ry, 0, 0.326, 0.068, 0, 0, 18);
      addBox(kit, tankGrp, kit.dark, 0, ry, 0.31, 0.16, 0.11, 0.05, 0.01);
    }

    // Crisp "O2" + "300 BAR" dark nameplate on front face (clearance prevents z-fighting)
    addBox(kit, tankGrp, kit.dark, 0, 1.26, 0.295, 0.42, 0.68, 0.045, 0.01);
    addPlaque(kit, tankGrp, "O2", 0, 1.38, 0.325, 0.35, 0.24, CYAN_CSS, "");
    addPlaque(kit, tankGrp, "300 BAR", 0, 1.12, 0.325, 0.36, 0.12, IVORY_CSS, "");
    addBox(kit, tankGrp, bankFillMat, 0, 0.99, 0.327, 0.28, 0.028, 0.015, 0);
    // Recessed vertical sight-glass bezel on inner tank flank for live cylinder level glow
    addBox(kit, tankGrp, kit.black, -s * 0.23, 1.26, 0.22, 0.09, 0.88, 0.04, 0.008);

    // Subtle crystalline rime accents near cylinder shoulders
    for (let j = 0; j < 10; j++) {
      const ang = (frostRand() - 0.5) * PI * 0.85;
      const sz = 0.018 + frostRand() * 0.03;
      const crystal = addMesh(
        tankGrp,
        frostGeo,
        j % 2 === 0 ? kit.ice : kit.white,
        Math.sin(ang) * 0.3,
        (j % 2 === 0 ? 1.88 : 0.66) + (frostRand() - 0.5) * 0.12,
        Math.cos(ang) * 0.3,
      );
      crystal.scale.set(sz * 0.7, sz * 1.5, sz * 0.6);
    }

    // Curved manifold tubing connecting cylinder valve to top manifold & central column
    addPipe(bankGroup, kit.rubber, 0.042, [
      [tx, 2.34, colZ],
      [tx, 2.48, colZ - 0.12],
      [tx * 0.78, 2.42, bankRackZ - 0.18],
    ]);
    addPipe(bankGroup, kit.copper, 0.034, [
      [tx - s * 0.26, 1.98, colZ],
      [tx - s * 0.42, 2.18, colZ + 0.06],
      [s * 0.34, 2.24, colZ],
    ]);

    _pos.set(tx - s * 0.23, 1.26, colZ + 0.244);
    _quat.identity();
    _scale.set(1, 0.8, 1);
    _m4.compose(_pos, _quat, _scale);
    bankTankLevelInst.setMatrixAt(ti, _m4);
  }
  bankTankLevelInst.instanceMatrix.needsUpdate = true;
  bankTankLevelInst.computeBoundingBox();
  bankTankLevelInst.computeBoundingSphere();
  bankGroup.add(bankTankLevelInst);

  // Sealed Overhead Lock Beacon (ONLY lights green/cyan when state.bankChargePercent >= 100!)
  addCyl(kit, bankGroup, kit.black, 0, 2.96, bankRackZ - 0.26, 0.36, 0.14, 0, 0, 14);
  const bankBeaconMat = new T.MeshBasicMaterial({ color: OFF_DARK });
  const bankBeacon = markDynamic(addCyl(kit, bankGroup, bankBeaconMat, 0, 3.16, bankRackZ - 0.26, 0.26, 0.3, 0, 0, 14, 0.22));
  const bankBeaconGlowMat = new T.SpriteMaterial({
    map: kit.glowTex,
    color: MINT,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: T.AdditiveBlending,
  });
  const bankBeaconGlow = new T.Sprite(bankBeaconGlowMat);
  bankBeaconGlow.position.set(0, 3.18, bankRackZ - 0.26);
  bankBeaconGlow.scale.set(2.1, 2.1, 1);
  bankBeaconGlow.visible = false;
  bankGroup.add(bankBeaconGlow);

  const bankHaloMat = new T.MeshBasicMaterial({
    map: kit.glowTex,
    color: CYAN,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
  });
  addMesh(bankGroup, kit.geo("halo46", () => new T.PlaneGeometry(4.6, 4.6)), bankHaloMat, 0, 0.055, 0, -HALF_PI);
  batchStaticRig(bankGroup, kit);

  // =========================================================================
  // 3. 01 REAKTÖR Core & Cooling Bypass (x: -16, z: -15)
  // =========================================================================
  const reactorGroup = machine("reactor", 3.4, 2.5, 0.82);
  const coreZ = -0.235;

  // Heavy base plinth & weathered hazard kickplate
  addBox(kit, reactorGroup, kit.black, 0, 0.15, coreZ + 0.12, 3.36, 0.3, 2.1, 0.07);
  addPlate(kit, reactorGroup, kit.steel, 0, 0.22, coreZ + 1.16, 3.12, 0.22, 0.08, 0.02);
  addHazardStripe(kit, reactorGroup, 0, 0.22, coreZ + 1.212, 2.82, 0.1);

  // Stepped cylindrical brushed-steel plasma containment housing
  const reactorFlowMat = new T.MeshBasicMaterial({ color: CYAN });
  for (const [mat, y, r, h] of [
    [kit.steel, 0.38, 0.94, 0.2],
    [kit.dark, 0.6, 0.88, 0.26],
    [kit.copper, 0.76, 0.92, 0.1],
    [kit.black, 0.9, 0.98, 0.18],
    [reactorFlowMat, 1.01, 0.88, 0.055],
    [kit.steel, 1.09, 0.92, 0.1],
    [kit.steel, 2.66, 0.92, 0.11],
    [reactorFlowMat, 2.75, 0.89, 0.055],
    [kit.black, 2.88, 0.98, 0.19],
    [kit.yellow, 3.04, 0.9, 0.13],
    [kit.steel, 3.17, 0.8, 0.14],
    [kit.dark, 3.3, 0.66, 0.12],
  ] as const) {
    addCyl(kit, reactorGroup, mat, 0, y, coreZ, r, h, 0, 0, 24);
  }

  // Stability-responsive glowing plasma core + rotating textured energy chamber + glass containment
  const reactorCoreMat = new T.MeshBasicMaterial({ color: CYAN });
  const reactorCore = markDynamic(addCyl(kit, reactorGroup, reactorCoreMat, 0, 1.88, coreZ, 0.52, 1.54, 0, 0, 20));

  const plasmaArcMat = new T.MeshBasicMaterial({
    color: CYAN,
    map: kit.plasmaTex,
    transparent: true,
    opacity: 0.88,
  });
  const reactorPlasmaArc = markDynamic(addCyl(kit, reactorGroup, plasmaArcMat, 0, 1.88, coreZ, 0.64, 1.56, 0, 0, 24));

  const reactorGlassMat = new T.MeshStandardMaterial({
    color: CYAN,
    emissive: 0x0b3648,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    roughness: 0.2,
  });
  addCyl(kit, reactorGroup, reactorGlassMat, 0, 1.88, coreZ, 0.76, 1.52, 0, 0, 24);

  // 6 armored vertical plasma cage stanchions + 5 horizontal containment rings
  for (let i = 0; i < 6; i++) {
    const g = polarGroup(reactorGroup, (i * TAU) / 6 + PI / 6, 0, 0);
    g.position.z += coreZ;
    addBox(kit, g, kit.black, 0, 1.88, 0.78, 0.13, 1.56, 0.16, 0.02);
    addBox(kit, g, kit.bright, 0, 1.88, 0.86, 0.065, 1.5, 0.05, 0.01);
    for (const cy of [1.26, 2.48]) {
      addBox(kit, g, kit.steel, 0, cy, 0.87, 0.19, 0.22, 0.14, 0.02);
      addBox(kit, g, kit.yellow, 0, cy, 0.95, 0.09, 0.1, 0.025, 0);
    }
  }
  for (let j = 0; j < 5; j++) {
    const ry = 1.28 + j * 0.3;
    const isHeavy = j % 2 === 0;
    addHoop(kit, reactorGroup, isHeavy ? kit.black : reactorCoreMat, 0, ry, coreZ, 0.74, isHeavy ? 0.042 : 0.014, HALF_PI, 0, 8, 24);
    if (isHeavy) {
      addHoop(kit, reactorGroup, kit.copper, 0, ry + 0.045, coreZ, 0.75, 0.014, HALF_PI, 0, 6, 24);
    }
  }

  // Rotating plasma containment rotor collar
  const reactorRotor = markDynamic(new T.Group());
  reactorRotor.position.set(0, 1.88, coreZ);
  reactorGroup.add(reactorRotor);
  addHoop(kit, reactorRotor, kit.steel, 0, 0.32, 0, 0.7, 0.03, HALF_PI, 0, 6, 20);
  addHoop(kit, reactorRotor, kit.steel, 0, -0.32, 0, 0.7, 0.03, HALF_PI, 0, 6, 20);
  for (let i = 0; i < 4; i++) {
    const a = (i * PI) / 2;
    addBox(kit, reactorRotor, reactorCoreMat, Math.cos(a) * 0.68, 0, Math.sin(a) * 0.68, 0.075, 0.68, 0.075, 0);
  }

  // Counter-rotating core cooling ring assembly (smooth mechanical life!)
  const reactorCoolingRing = markDynamic(new T.Group());
  reactorCoolingRing.position.set(0, 1.88, coreZ);
  reactorGroup.add(reactorCoolingRing);
  addHoop(kit, reactorCoolingRing, reactorFlowMat, 0, 0.56, 0, 0.72, 0.02, HALF_PI, 0, 6, 22);
  addHoop(kit, reactorCoolingRing, reactorFlowMat, 0, -0.56, 0, 0.72, 0.02, HALF_PI, 0, 6, 22);
  for (let i = 0; i < 6; i++) {
    const a = (i * TAU) / 6;
    addBox(kit, reactorCoolingRing, reactorFlowMat, Math.cos(a) * 0.73, 0.56, Math.sin(a) * 0.73, 0.08, 0.06, 0.08, 0);
    addBox(kit, reactorCoolingRing, reactorFlowMat, Math.cos(a) * 0.73, -0.56, Math.sin(a) * 0.73, 0.08, 0.06, 0.08, 0);
  }
  batchStaticRig(reactorCoolingRing, kit);

  // Thick Curved Copper Cooling Pipe Loops flanking BOTH sides + Heat-Exchanger Drums
  const reactorLeds = createSharedLedCluster(kit, CYAN);
  for (const a of DIRS) {
    const x = a * 1.34;
    addBox(kit, reactorGroup, kit.dark, x, 0.64, coreZ - 0.1, 0.52, 0.86, 1.06, 0.06);
    addCyl(kit, reactorGroup, kit.steel, x, 1.12, coreZ - 0.24, 0.32, 1.72, 0, 0, 14);
    addCyl(kit, reactorGroup, kit.dark, x, 2.02, coreZ - 0.24, 0.27, 0.26, 0, 0, 14);
    for (const fy of [0.46, 0.96, 1.76, 2.08]) {
      addCyl(kit, reactorGroup, kit.black, x, fy, coreZ - 0.24, 0.35, 0.1, 0, 0, 14);
    }

    // Outer thick curved copper cooling loop
    addPipe(reactorGroup, kit.copper, 0.135, [
      [a * 0.44, 3.08, coreZ - 0.04],
      [a * 1.04, 3.08, coreZ - 0.04],
      [x, 2.98, coreZ + 0.08],
      [a * 1.48, 2.7, coreZ + 0.36],
      [a * 1.48, 1.36, coreZ + 0.36],
      [x, 1.02, coreZ + 0.52],
      [a * 1.1, 0.86, coreZ + 0.72],
      [a * 1.1, 0.62, coreZ + 0.92],
    ]);
    // Inner secondary curved copper return loop
    addPipe(reactorGroup, kit.copper, 0.095, [
      [a * 0.62, 2.86, coreZ + 0.16],
      [a * 1.02, 2.76, coreZ + 0.44],
      [a * 1.12, 2.46, coreZ + 0.58],
      [a * 1.12, 1.52, coreZ + 0.58],
      [a * 1.24, 1.26, coreZ + 0.4],
      [x, 1.18, coreZ - 0.16],
    ]);

    // Manifold collars with glowing coolant indicator bands
    for (const cy of [1.5, 2.45]) {
      addCyl(kit, reactorGroup, kit.black, a * 1.48, cy, coreZ + 0.36, 0.175, 0.18, 0, 0, 12);
      addCyl(kit, reactorGroup, reactorFlowMat, a * 1.48, cy, coreZ + 0.36, 0.18, 0.04, 0, 0, 12);
      addCyl(kit, reactorGroup, kit.black, a * 1.12, cy, coreZ + 0.58, 0.128, 0.16, 0, 0, 12);
      addCyl(kit, reactorGroup, reactorFlowMat, a * 1.12, cy, coreZ + 0.58, 0.132, 0.036, 0, 0, 12);
    }
    for (const ry of [1.82, 1.96, 2.1]) {
      addHoop(kit, reactorGroup, kit.rust, a * 1.48, ry, coreZ + 0.36, 0.145, 0.02, HALF_PI, 0, 6, 14);
    }

    reactorLeds.add(reactorGroup, a * 0.78, 2.96, coreZ + 1.08, 0.062);
  }

  // Front "01 / REAKTÖR" Amber Header Plate
  addPlate(kit, reactorGroup, kit.black, 0, 2.96, coreZ + 0.98, 1.84, 0.4, 0.15, 0.03);
  addPlaque(kit, reactorGroup, "01 / REAKTÖR", 0, 2.96, coreZ + 1.068, 1.42, 0.25, INK_CSS, GOLD_CSS);

  // Front Control Housing: Filter Drawer (left), Thermal Analog Gauge (center), Red Bypass Wheel (right)
  const frontZ = coreZ + 0.96;
  addPlate(kit, reactorGroup, kit.dark, 0, 0.72, frontZ - 0.12, 2.98, 0.84, 0.52, 0.05);

  // Left: Yellow Filter 01 Drawer
  addPlate(kit, reactorGroup, kit.yellow, -0.98, 0.72, frontZ + 0.18, 0.78, 0.58, 0.12, 0.025);
  addPlaque(kit, reactorGroup, "FİLTRE 01", -0.98, 0.86, frontZ + 0.252, 0.62, 0.14, IVORY_CSS, INK_CSS);
  addPipe(reactorGroup, kit.black, 0.032, [
    [-1.2, 0.64, frontZ + 0.24],
    [-1.18, 0.64, frontZ + 0.38],
    [-0.78, 0.64, frontZ + 0.38],
    [-0.76, 0.64, frontZ + 0.24],
  ]);

  // Center: Analog Thermal Dial Gauge (°C) + Console Status Strip
  const reactorGauge = addAnalogGauge(kit, reactorGroup, 0, 0.76, frontZ + 0.2, 0.42, "C");
  const reactorScreenMat = new T.MeshBasicMaterial({ color: AMBER });
  addBox(kit, reactorGroup, reactorScreenMat, 0, 1.24, frontZ + 0.12, 0.74, 0.06, 0.18, 0);

  // Right: Red 5-Spoke Cooling Bypass Handwheel ("BAYPAS")
  addBox(kit, reactorGroup, kit.black, 0.98, 1.22, frontZ + 0.08, 0.68, 0.17, 0.12, 0.015);
  addPlaque(kit, reactorGroup, "BAYPAS", 0.98, 1.22, frontZ + 0.15, 0.62, 0.13, IVORY_CSS, INK_CSS);
  addDisk(kit, reactorGroup, kit.black, 0.98, 0.72, frontZ + 0.16, 0.36, 0.14, 14);
  addDisk(kit, reactorGroup, kit.copper, 0.98, 0.72, frontZ + 0.28, 0.19, 0.16, 10);

  const bypassWheel = markDynamic(new T.Group());
  bypassWheel.position.set(0.98, 0.72, frontZ + 0.42);
  reactorGroup.add(bypassWheel);
  addHoop(kit, bypassWheel, kit.scarlet, 0, 0, 0, 0.35, 0.056, 0, 0, 8, 22);
  for (let i = 0; i < 5; i++) {
    const spokeGrp = new T.Group();
    spokeGrp.rotation.z = (i * TAU) / 5;
    bypassWheel.add(spokeGrp);
    addBox(kit, spokeGrp, kit.scarlet, 0, 0.18, 0, 0.068, 0.3, 0.066, 0.01);
    if (i === 0) addBox(kit, spokeGrp, kit.white, 0, 0.35, 0.05, 0.085, 0.075, 0.02, 0);
  }
  addDisk(kit, bypassWheel, kit.scarlet, 0, 0, 0, 0.13, 0.13, 10);
  addDisk(kit, bypassWheel, kit.bright, 0, 0, 0.07, 0.058, 0.05, 6);

  // Plasma additive flare sprite + floor glow halo
  const reactorFlareMat = new T.SpriteMaterial({
    map: kit.glowTex,
    color: CYAN,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    blending: T.AdditiveBlending,
  });
  const reactorFlare = new T.Sprite(reactorFlareMat);
  reactorFlare.position.set(0, 1.92, coreZ + 0.65);
  reactorFlare.scale.set(2.8, 3.1, 1);
  reactorGroup.add(reactorFlare);

  const reactorHaloMat = new T.MeshBasicMaterial({
    map: kit.glowTex,
    color: CYAN,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  addMesh(reactorGroup, kit.geo("halo54", () => new T.PlaneGeometry(5.4, 5.4)), reactorHaloMat, 0, 0.055, 0, -HALF_PI);

  batchStaticRig(reactorRotor, kit);
  batchStaticRig(bypassWheel, kit);
  batchStaticRig(reactorGroup, kit);

  // =========================================================================
  // 4. 03 POMPA Twin-Wheel Pressure Station (x: 5, z: -15)
  // =========================================================================
  const pumpGroup = machine("pump", 3.3, 1.88, 0.8);
  const pumpZ = -0.235;

  // Heavy base plinth, steel front plate & weathered metallic hazard kickplate
  addBox(kit, pumpGroup, kit.black, 0, 0.17, pumpZ + 0.14, 3.26, 0.34, 1.56, 0.07);
  addPlate(kit, pumpGroup, kit.steel, 0, 0.26, pumpZ + 0.9, 3.06, 0.28, 0.08, 0.02);
  addHazardStripe(kit, pumpGroup, 0, 0.26, pumpZ + 0.952, 2.72, 0.12);
  addPlate(kit, pumpGroup, kit.dark, 0, 1.06, pumpZ - 0.3, 2.94, 1.46, 0.42, 0.06);

  // Central hydraulic compression barrel + animated reciprocating piston
  addCyl(kit, pumpGroup, kit.dark, 0, 1.32, pumpZ + 0.05, 0.28, 1.92, 0, 0, 16);
  for (const ry of [0.48, 0.86, 1.48, 1.72, 2.08]) {
    addCyl(kit, pumpGroup, kit.steel, 0, ry, pumpZ + 0.05, 0.315, 0.085, 0, 0, 16);
  }
  addCyl(kit, pumpGroup, kit.black, 0, 0.62, pumpZ + 0.56, 0.14, 0.48, 0, 0, 12);
  addCyl(kit, pumpGroup, kit.copper, 0, 0.84, pumpZ + 0.56, 0.158, 0.1, 0, 0, 12);

  const pumpPiston = markDynamic(new T.Group());
  pumpPiston.position.set(0, 0.95, pumpZ + 0.56);
  pumpGroup.add(pumpPiston);
  addCyl(kit, pumpPiston, kit.bright, 0, 0.22, 0, 0.082, 0.88, 0, 0, 12);
  addCyl(kit, pumpPiston, kit.scarlet, 0, 0.44, 0, 0.142, 0.18, 0, 0, 12);
  addCyl(kit, pumpGroup, kit.steel, 0, 1.78, pumpZ + 0.56, 0.132, 0.38, 0, 0, 12);
  addPipe(pumpGroup, kit.steel, 0.072, [
    [0, 1.9, pumpZ + 0.56],
    [0, 2.1, pumpZ + 0.46],
    [0, 2.14, pumpZ + 0.04],
  ]);

  // Twin secondary reciprocating turbine plungers (1 InstancedMesh(count=2))
  const pumpSidePistons = markDynamic(
    new T.InstancedMesh(
      kit.geo("pumpSidePlunger", () => new T.CylinderGeometry(0.09, 0.09, 0.54, 10)),
      kit.bright,
      2,
    ),
  );
  pumpSidePistons.instanceMatrix.setUsage(T.DynamicDrawUsage);
  for (let i = 0; i < 2; i++) {
    _pos.set(DIRS[i]! * 0.92, 1.78, pumpZ + 0.06);
    _quat.identity();
    _scale.set(1, 1, 1);
    _m4.compose(_pos, _quat, _scale);
    pumpSidePistons.setMatrixAt(i, _m4);
  }
  pumpSidePistons.instanceMatrix.needsUpdate = true;
  pumpSidePistons.computeBoundingBox();
  pumpSidePistons.computeBoundingSphere();
  pumpGroup.add(pumpSidePistons);

  // Overhead analog BAR pressure gauge + unobstructed "03 / POMPA" amber header plate
  addDisk(kit, pumpGroup, kit.dark, 0, 2.48, pumpZ + 0.22, 0.15, 0.38, 12);
  const pumpGauge = addAnalogGauge(kit, pumpGroup, 0, 2.48, pumpZ + 0.44, 0.4, "BAR");
  addPlate(kit, pumpGroup, kit.black, 0, 3.04, pumpZ + 0.26, 1.46, 0.36, 0.14, 0.025);
  addPlaque(kit, pumpGroup, "03 / POMPA", 0, 3.04, pumpZ + 0.342, 1.24, 0.24, INK_CSS, GOLD_CSS);

  const pumpBarMat = new T.MeshBasicMaterial({ color: AMBER });
  addBox(kit, pumpGroup, kit.black, 0, 0.44, pumpZ + 0.72, 1.24, 0.11, 0.18, 0.015);
  const pumpBar = markDynamic(addBox(kit, pumpGroup, pumpBarMat, 0, 0.47, pumpZ + 0.74, 1.14, 0.07, 0.12, 0));

  // Twin Oversized 6-Spoke Golden Industrial Handwheels -> Instanced across both mounts!
  const pumpWheelProto = new T.Group();
  addHoop(kit, pumpWheelProto, kit.yellow, 0, 0, 0, 0.56, 0.084, 0, 0, 10, 28);
  addHoop(kit, pumpWheelProto, kit.rust, 0, 0, -0.05, 0.47, 0.024, 0, 0, 6, 24);
  addHoop(kit, pumpWheelProto, kit.yellow, 0, 0, 0.052, 0.49, 0.028, 0, 0, 6, 24);
  for (let i = 0; i < 6; i++) {
    const spoke = new T.Group();
    spoke.rotation.z = (i * TAU) / 6;
    pumpWheelProto.add(spoke);
    addBox(kit, spoke, kit.yellow, 0, 0.32, 0, 0.092, 0.44, 0.09, 0.022);
    addDisk(kit, spoke, kit.steel, 0, 0.55, 0.078, 0.036, 0.024, 6);
    if (i === 0) {
      addBox(kit, spoke, kit.black, 0, 0.55, 0.09, 0.16, 0.085, 0.016, 0);
      addCyl(kit, spoke, pumpBarMat, 0, 0.39, 0.11, 0.052, 0.14, HALF_PI, 0, 10);
    }
  }
  addDisk(kit, pumpWheelProto, kit.yellow, 0, 0, 0, 0.19, 0.2, 14);
  addDisk(kit, pumpWheelProto, kit.black, 0, 0, 0.11, 0.125, 0.07, 12);
  addDisk(kit, pumpWheelProto, kit.bright, 0, 0, 0.155, 0.076, 0.05, 6);
  const pumpWheelLayers = buildPrototypeLayers(pumpWheelProto, kit);

  const pumpWheelInsts: T.InstancedMesh[] = pumpWheelLayers.map(({ mat, geo }) => {
    const inst = markDynamic(new T.InstancedMesh(geo, mat, 2));
    inst.instanceMatrix.setUsage(T.DynamicDrawUsage);
    for (let i = 0; i < 2; i++) {
      _pos.set(DIRS[i]! * 0.92, 1.24, pumpZ + 0.76);
      _euler.set(-PI / 10, 0, 0);
      _quat.setFromEuler(_euler);
      _scale.set(1, 1, 1);
      _m4.compose(_pos, _quat, _scale);
      inst.setMatrixAt(i, _m4);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingBox();
    inst.computeBoundingSphere();
    pumpGroup.add(inst);
    return inst;
  });

  // Crimson Warning Halo Rings around both handwheels during Pump Divert -> 1 InstancedMesh(count=2)
  const pumpFaultRingMat = new T.MeshBasicMaterial({
    color: CRIMSON,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const pumpFaultRingInst = markDynamic(
    new T.InstancedMesh(
      kit.geo("pumpFaultRing", () => new T.TorusGeometry(0.67, 0.048, 8, 26)),
      pumpFaultRingMat,
      2,
    ),
  );
  pumpFaultRingInst.visible = false;
  pumpFaultRingInst.instanceMatrix.setUsage(T.DynamicDrawUsage);
  pumpGroup.add(pumpFaultRingInst);

  const pumpLeds = createSharedLedCluster(kit, AMBER);
  for (const a of DIRS) {
    const wx = a * 0.92;
    addBox(kit, pumpGroup, kit.steel, wx, 0.84, pumpZ + 0.06, 0.34, 1.14, 0.68, 0.05);
    addCyl(kit, pumpGroup, kit.dark, wx, 1.24, pumpZ + 0.06, 0.36, 1.32, HALF_PI, 0, 16);
    addDisk(kit, pumpGroup, kit.copper, wx, 1.24, pumpZ + 0.46, 0.22, 0.38, 14);
    addCyl(kit, pumpGroup, kit.copper, wx, 1.56, pumpZ + 0.06, 0.14, 0.18, 0, 0, 12);

    // Sweeping outer copper pressure pipe + steel collars
    addPipe(pumpGroup, kit.copper, 0.088, [
      [a * 1.42, 0.34, pumpZ - 0.14],
      [a * 1.48, 1.54, pumpZ - 0.16],
      [a * 1.32, 2.02, pumpZ - 0.18],
      [a * 0.42, 2.02, pumpZ - 0.18],
      [a * 0.2, 1.78, pumpZ + 0.02],
    ]);
    for (let j = 0; j < 4; j++) {
      addCyl(kit, pumpGroup, kit.steel, a * 1.48, 0.64 + j * 0.26, pumpZ - 0.16, 0.115, 0.075, 0, 0, 12);
    }

    pumpLeds.add(pumpGroup, a * 1.24, 1.82, pumpZ + 0.02, 0.055);
  }

  const pumpHaloMat = new T.MeshBasicMaterial({
    map: kit.glowTex,
    color: AMBER,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
  });
  addMesh(pumpGroup, kit.geo("halo46", () => new T.PlaneGeometry(4.6, 4.6)), pumpHaloMat, 0, 0.055, 0, -HALF_PI);
  batchStaticRig(pumpPiston, kit);
  batchStaticRig(pumpGroup, kit);

  // =========================================================================
  // 5. 08 TAHLİYE 8-Seat Armored Personnel Escape Pod (x: 0, z: 15)
  // =========================================================================
  const podGroup = machine("pod", 4.8, 4.8, 0.84);

  // Launch cradle base, weathered metallic docking hazard collar, 4 stanchions & grated boarding ramp
  addBox(kit, podGroup, kit.black, 0, 0.09, 0, 4.4, 0.18, 3.8, 0.06);
  addBox(kit, podGroup, kit.steel, 0, 0.105, -1.77, 2.24, 0.17, 1.18, 0.03);
  addHazardStripe(kit, podGroup, 0, 0.194, -2.3, 2.1, 0.11, 0, -HALF_PI);
  addHazardStripe(kit, podGroup, 0, 0.184, 1.84, 3.6, 0.12, 0, -HALF_PI);
  for (let i = 0; i < 5; i++) {
    addBox(kit, podGroup, kit.dark, 0, 0.2, -2.27 + i * 0.25, 1.72, 0.025, 0.08, 0);
  }
  const rampStripMat = new T.MeshBasicMaterial({ color: AMBER });
  for (const sx of [-0.98, 0.98]) {
    addBox(kit, podGroup, rampStripMat, sx, 0.2, -1.77, 0.1, 0.04, 1.18, 0);
  }
  for (const a of DIRS) {
    for (const s of DIRS) {
      const pad = polarGroup(podGroup, a * 0.95 + (s < 0 ? PI : 0), 1.78, 0);
      addBox(kit, pad, kit.black, 0, 0.11, 0, 0.46, 0.22, 0.5, 0.04);
      addBox(kit, pad, kit.yellow, 0, 0.34, 0, 0.3, 0.34, 0.34, 0.03);
      addCyl(kit, pad, kit.bright, 0, 0.52, 0, 0.1, 0.24, 0, 0, 10);
    }
  }

  // Launchable Armored Escape Pod Vessel
  const podVessel = markDynamic(new T.Group());
  podGroup.add(podVessel);

  // Stepped cylindrical lower armored hull skirt & upper crown collar
  for (const [mat, y, r, h, top] of [
    [kit.black, 0.32, 1.56, 0.24, 1.8],
    [kit.steel, 0.49, 1.84, 0.12, 1.84],
    [kit.rubber, 0.58, 1.8, 0.08, 1.8],
    [kit.dark, 0.66, 1.86, 0.1, 1.86],
    [kit.black, 2.52, 1.8, 0.1, 1.8],
    [kit.steel, 2.62, 1.86, 0.11, 1.86],
    [kit.yellow, 2.78, 1.82, 0.2, 1.82],
    [kit.black, 2.93, 1.8, 0.09, 1.8],
    [kit.steel, 3.07, 1.72, 0.22, 1.32],
    [kit.dark, 3.21, 1.32, 0.08, 1.32],
  ] as const) {
    addCyl(kit, podVessel, mat, 0, y, 0, r, h, 0, 0, 28, top);
  }

  // Rear & side cylindrical armored fuselage ribs + weathered docking collar stripes
  const cabinWallStripMat = new T.MeshBasicMaterial({ color: CYAN });
  for (let i = 0; i < 18; i++) {
    const angle = (i * TAU) / 18;
    const distFromNorth = Math.abs(Math.atan2(Math.sin(angle - PI), Math.cos(angle - PI)));
    if (distFromNorth < 0.92) continue;

    const rib = polarGroup(podVessel, angle, 0, 0);
    addBox(kit, rib, kit.rubber, 0, 1.24, 1.56, 0.52, 1.12, 0.16, 0.02);
    addBox(kit, rib, i % 3 === 0 ? kit.yellow : kit.steel, 0, 1.24, 1.65, 0.48, 1.0, 0.08, 0.02);
    if (i % 3 === 0) {
      addHazardStripe(kit, rib, 0, 0.78, 1.71, 0.44, 0.09);
    }
    addBox(kit, rib, kit.dark, 0, 1.98, 1.68, 0.14, 1.12, 0.14, 0.02);
    if (i % 2 === 0) {
      addCyl(kit, rib, kit.bright, 0, 1.62, 1.76, 0.055, 1.22, 0, 0, 8);
      addCyl(kit, rib, kit.yellow, 0, 1.16, 1.76, 0.082, 0.1, 0, 0, 8);
      addCyl(kit, rib, kit.yellow, 0, 2.08, 1.76, 0.082, 0.1, 0, 0, 8);
    } else {
      addBox(kit, rib, cabinWallStripMat, 0, 1.64, 1.52, 0.055, 1.42, 0.03, 0);
    }
  }

  // Translucent armored panoramic cockpit glass belt
  const podCanopyGlassMat = new T.MeshStandardMaterial({
    color: CYAN,
    emissive: 0x0b3642,
    roughness: 0.15,
    metalness: 0.2,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    side: T.DoubleSide,
  });
  addCyl(kit, podVessel, podCanopyGlassMat, 0, 2.12, 0, 1.62, 0.72, 0, 0, 24, 1.62, true);

  // Interior Cabin Floor & 8 Sculpted Personnel Crash Seats (Harnesses & Seat LEDs instanced -> 2 draw calls!)
  const cabinFloorGlowMat = new T.MeshBasicMaterial({ color: OFF_DARK });
  addCyl(kit, podVessel, kit.dark, 0, 0.72, 0, 1.5, 0.08, 0, 0, 24);
  addMesh(
    podVessel,
    kit.geo("cabinGlow", () => new T.CircleGeometry(1.38, 24)),
    cabinFloorGlowMat,
    0,
    0.77,
    0,
    -HALF_PI,
  );
  addBox(kit, podVessel, kit.dark, 0, 0.94, 0.56, 2.34, 0.42, 0.84, 0.04);

  const podHarnessInst = markDynamic(
    new T.InstancedMesh(
      kit.geo("unitBox", () => new T.BoxGeometry(1, 1, 1)),
      new T.MeshBasicMaterial({ color: 0xffffff }),
      32,
    ),
  );
  const podSeatLedInst = markDynamic(
    new T.InstancedMesh(
      kit.geo("unitBox", () => new T.BoxGeometry(1, 1, 1)),
      new T.MeshBasicMaterial({ color: 0xffffff }),
      16,
    ),
  );
  if (podHarnessInst.instanceColor) podHarnessInst.instanceColor.setUsage(T.DynamicDrawUsage);
  if (podSeatLedInst.instanceColor) podSeatLedInst.instanceColor.setUsage(T.DynamicDrawUsage);

  let harnessIdx = 0;
  let seatLedIdx = 0;

  function buildInteriorSeat(x: number, y: number, z: number): void {
    const sGrp = new T.Group();
    sGrp.position.set(x, y, z);
    sGrp.rotation.y = PI;
    podVessel.add(sGrp);

    // Seat base, cushioned pan, high backrest & white headrest
    addBox(kit, sGrp, kit.steel, 0, 0.12, 0, 0.34, 0.24, 0.32, 0.025);
    addBox(kit, sGrp, kit.black, 0, 0.26, 0.04, 0.44, 0.12, 0.46, 0.025);
    addBox(kit, sGrp, kit.steel, 0, 0.58, -0.15, 0.44, 0.72, 0.12, 0.03);
    addBox(kit, sGrp, kit.rubber, 0, 0.56, -0.07, 0.36, 0.52, 0.11, 0.025);
    addBox(kit, sGrp, kit.white, 0, 0.88, -0.08, 0.34, 0.19, 0.14, 0.03);
    addDisk(kit, sGrp, kit.bright, 0, 0.44, 0.068, 0.064, 0.04, 8);
    addDisk(kit, sGrp, kit.scarlet, 0, 0.44, 0.094, 0.04, 0.02, 8);

    sGrp.updateMatrix();
    _color.setHex(AMBER);
    for (const a of DIRS) {
      // Shoulder strap
      _pos.set(a * 0.082, 0.62, 0.032);
      _euler.set(0, 0, -a * 0.28);
      _quat.setFromEuler(_euler);
      _scale.set(0.062, 0.38, 0.035);
      _m4b.compose(_pos, _quat, _scale);
      _m4.multiplyMatrices(sGrp.matrix, _m4b);
      podHarnessInst.setMatrixAt(harnessIdx, _m4);
      podHarnessInst.setColorAt(harnessIdx, _color);
      harnessIdx++;

      // Lap strap
      _pos.set(a * 0.105, 0.41, 0.048);
      _euler.set(0, 0, -a * 0.22);
      _quat.setFromEuler(_euler);
      _scale.set(0.16, 0.056, 0.03);
      _m4b.compose(_pos, _quat, _scale);
      _m4.multiplyMatrices(sGrp.matrix, _m4b);
      podHarnessInst.setMatrixAt(harnessIdx, _m4);
      podHarnessInst.setColorAt(harnessIdx, _color);
      harnessIdx++;
    }

    // Per-seat illuminated status strip on headrest top & seat base front
    _color.setHex(OFF_DARK);
    _quat.identity();
    _pos.set(0, 1.0, -0.08);
    _scale.set(0.28, 0.06, 0.1);
    _m4b.compose(_pos, _quat, _scale);
    _m4.multiplyMatrices(sGrp.matrix, _m4b);
    podSeatLedInst.setMatrixAt(seatLedIdx, _m4);
    podSeatLedInst.setColorAt(seatLedIdx, _color);
    seatLedIdx++;

    _pos.set(0, 0.26, 0.28);
    _scale.set(0.24, 0.04, 0.02);
    _m4b.compose(_pos, _quat, _scale);
    _m4.multiplyMatrices(sGrp.matrix, _m4b);
    podSeatLedInst.setMatrixAt(seatLedIdx, _m4);
    podSeatLedInst.setColorAt(seatLedIdx, _color);
    seatLedIdx++;
  }

  for (let i = 0; i < 4; i++) {
    const sx = (i - 1.5) * 0.56;
    buildInteriorSeat(sx, 0.76, -0.34);
    buildInteriorSeat(sx, 1.15, 0.56);
  }
  podHarnessInst.instanceMatrix.needsUpdate = true;
  if (podHarnessInst.instanceColor) podHarnessInst.instanceColor.needsUpdate = true;
  podHarnessInst.computeBoundingBox();
  podHarnessInst.computeBoundingSphere();
  podVessel.add(podHarnessInst);

  podSeatLedInst.instanceMatrix.needsUpdate = true;
  if (podSeatLedInst.instanceColor) podSeatLedInst.instanceColor.needsUpdate = true;
  podSeatLedInst.computeBoundingBox();
  podSeatLedInst.computeBoundingSphere();
  podVessel.add(podSeatLedInst);

  // Prominent "08 / TAHLİYE" Top Banners
  const isoBannerGrp = new T.Group();
  isoBannerGrp.position.set(0, 2.86, 1.72);
  isoBannerGrp.rotation.x = -0.36;
  podVessel.add(isoBannerGrp);
  addPlate(kit, isoBannerGrp, kit.black, 0, 0, 0, 2.18, 0.46, 0.16, 0.03);
  addPlaque(kit, isoBannerGrp, "08 / TAHLİYE", 0, 0, 0.092, 1.88, 0.32, GOLD_CSS, INK_CSS, 0, 0, GOLD_CSS);

  const northBannerGrp = new T.Group();
  northBannerGrp.position.set(0, 2.78, -1.84);
  northBannerGrp.rotation.y = PI;
  podVessel.add(northBannerGrp);
  addPlate(kit, northBannerGrp, kit.black, 0, 0, 0, 1.98, 0.42, 0.15, 0.03);
  addPlaque(kit, northBannerGrp, "08 / TAHLİYE", 0, 0, 0.088, 1.68, 0.28, GOLD_CSS, INK_CSS);

  // Top Crown Beacon & crisp "08" roof stencil + Prep progress bars
  const podCrownMat = new T.MeshBasicMaterial({ color: AMBER });
  addCyl(kit, podVessel, kit.black, 0, 3.28, 0, 0.96, 0.09, 0, 0, 18);
  addCyl(kit, podVessel, kit.yellow, 0, 3.35, 0, 0.82, 0.06, 0, 0, 18);
  addCyl(kit, podVessel, kit.steel, 0, 3.4, 0, 0.68, 0.05, 0, 0, 18);
  addHoop(kit, podVessel, podCrownMat, 0, 3.43, 0, 0.74, 0.04, HALF_PI, 0, 8, 24);
  addPlaque(kit, podVessel, "08", 0, 3.442, 0, 0.76, 0.56, INK_CSS, "#D4D2B8", 0, -HALF_PI);

  // Pod preparation progress bar mounted on south & north rims -> 1 InstancedMesh(count=2)
  addBox(kit, podVessel, kit.black, 0, 2.52, 1.84, 1.74, 0.16, 0.14, 0.02);
  addBox(kit, podVessel, kit.black, 0, 2.52, -1.84, 1.74, 0.16, 0.14, 0.02);
  const podPrepBarMat = new T.MeshBasicMaterial({ color: AMBER });
  const podPrepBarInst = markDynamic(
    new T.InstancedMesh(
      kit.geo("podPrepBar", () => new T.BoxGeometry(1.6, 0.09, 0.06)),
      podPrepBarMat,
      2,
    ),
  );
  podPrepBarInst.instanceMatrix.setUsage(T.DynamicDrawUsage);
  for (let i = 0; i < 2; i++) {
    _pos.set(0, 2.52, i === 0 ? 1.92 : -1.92);
    _quat.identity();
    _scale.set(0.04, 1, 1);
    _m4.compose(_pos, _quat, _scale);
    podPrepBarInst.setMatrixAt(i, _m4);
  }
  podPrepBarInst.instanceMatrix.needsUpdate = true;
  podPrepBarInst.computeBoundingBox();
  podPrepBarInst.computeBoundingSphere();
  podVessel.add(podPrepBarInst);

  // Sliding Curved Blast Doors (2 curved armored leaves wrapping around the north opening)
  const podDoors: { pivot: T.Group; dir: -1 | 1; rod: T.Group }[] = [];
  for (const a of DIRS) {
    const doorPivot = markDynamic(new T.Group());
    podVessel.add(doorPivot);

    for (let i = 0; i < 3; i++) {
      const segAngle = PI + a * (i + 0.5) * 0.305;
      const seg = polarGroup(doorPivot, segAngle, 1.84, 0);
      addBox(kit, seg, kit.rubber, 0, 1.58, 0, 0.62, 1.82, 0.11, 0.02);
      addPlate(kit, seg, i === 0 || i === 2 ? kit.yellow : kit.white, 0, 1.58, 0.07, 0.56, 1.7, 0.1, 0.025);
      addHazardStripe(kit, seg, 0, 0.86, 0.132, 0.5, 0.11);
      if (i === 1) {
        addDisk(kit, seg, kit.rubber, 0, 1.88, 0.14, 0.22, 0.08, 14);
        addHoop(kit, seg, kit.bright, 0, 1.88, 0.185, 0.18, 0.028, 0, 0, 6, 16);
        addDisk(kit, seg, kit.jade, 0, 1.88, 0.185, 0.15, 0.024, 14);
        addGrille(kit, seg, 0, 1.28, 0.13, 0.38, 0.36, 5);
      }
    }

    const rod = markDynamic(new T.Group());
    rod.position.set(a * 0.72, 2.52, -1.78);
    podVessel.add(rod);
    addCyl(kit, rod, kit.bright, 0, 0, 0, 0.042, 0.76, 0, HALF_PI, 8);
    addCyl(kit, podVessel, kit.black, a * 1.12, 2.52, -1.78, 0.085, 0.72, 0, HALF_PI, 10);
    addCyl(kit, podVessel, kit.yellow, a * 0.8, 2.52, -1.78, 0.098, 0.09, 0, HALF_PI, 10);

    podDoors.push({ pivot: doorPivot, dir: a, rod });
  }

  // 3 Articulated Exterior Locking Hydraulic Clamps -> Instanced across all 3 arms!
  const clampAngles: readonly number[] = [PI, PI / 3, -PI / 3];
  const clampBaseMatrices: T.Matrix4[] = [];
  for (const ang of clampAngles) {
    const mount = polarGroup(podVessel, ang, 1.94, 0);
    addPlate(kit, mount, kit.steel, 0, 1.25, 0.02, 0.42, 0.54, 0.18, 0.03);
    addDisk(kit, mount, kit.black, 0, 1.25, 0.12, 0.15, 0.09, 12);
    mount.updateMatrix();
    const pivotLocal = new T.Matrix4().makeTranslation(0, 1.25, 0.16);
    clampBaseMatrices.push(new T.Matrix4().multiplyMatrices(mount.matrix, pivotLocal));
  }

  const clampArmProto = new T.Group();
  addBox(kit, clampArmProto, kit.yellow, 0, 0.48, 0.04, 0.26, 1.02, 0.16, 0.035);
  addBox(kit, clampArmProto, kit.black, 0, 0.96, -0.06, 0.32, 0.24, 0.28, 0.03);
  addBox(kit, clampArmProto, kit.bright, 0, 0.52, 0.13, 0.1, 0.68, 0.05, 0.01);
  addDisk(kit, clampArmProto, kit.bright, 0, 0, 0.08, 0.11, 0.07, 8);
  addDisk(kit, clampArmProto, kit.black, 0, 0, 0.12, 0.055, 0.04, 6);
  addDisk(kit, clampArmProto, kit.black, 0, 0.52, 0.16, 0.078, 0.055, 12);
  const clampArmLayers = buildPrototypeLayers(clampArmProto, kit);

  const clampArmInsts: T.InstancedMesh[] = clampArmLayers.map(({ mat, geo }) => {
    const inst = markDynamic(new T.InstancedMesh(geo, mat, 3));
    inst.instanceMatrix.setUsage(T.DynamicDrawUsage);
    for (let i = 0; i < 3; i++) inst.setMatrixAt(i, clampBaseMatrices[i]!);
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingBox();
    inst.computeBoundingSphere();
    podVessel.add(inst);
    return inst;
  });

  const clampLedInst = markDynamic(
    new T.InstancedMesh(
      kit.geo("clampLedDisc", () => {
        const g = new T.CylinderGeometry(0.052, 0.052, 0.035, 12);
        g.rotateX(HALF_PI);
        g.translate(0, 0.52, 0.192);
        return g;
      }),
      new T.MeshBasicMaterial({ color: 0xffffff }),
      3,
    ),
  );
  clampLedInst.instanceMatrix.setUsage(T.DynamicDrawUsage);
  _color.setHex(CYAN);
  for (let i = 0; i < 3; i++) {
    clampLedInst.setMatrixAt(i, clampBaseMatrices[i]!);
    clampLedInst.setColorAt(i, _color);
  }
  clampLedInst.instanceMatrix.needsUpdate = true;
  if (clampLedInst.instanceColor) {
    clampLedInst.instanceColor.setUsage(T.DynamicDrawUsage);
    clampLedInst.instanceColor.needsUpdate = true;
  }
  clampLedInst.computeBoundingBox();
  clampLedInst.computeBoundingSphere();
  podVessel.add(clampLedInst);

  // 8 Base Launch Thruster Nozzles + Instanced Thruster Cones (2 draw calls when launching, 0 when landed!)
  for (let i = 0; i < 8; i++) {
    const a = (i * TAU) / 8;
    const nozzle = polarGroup(podVessel, a, 1.42, 0.18);
    addCyl(kit, nozzle, kit.steel, 0, 0.1, 0, 0.24, 0.26, 0, 0, 12, 0.17);
    addCyl(kit, nozzle, kit.rubber, 0, -0.03, 0, 0.27, 0.09, 0, 0, 12);
    addCyl(kit, nozzle, kit.copper, 0, 0.19, 0, 0.2, 0.05, 0, 0, 12);
  }

  const thrusterOuterMat = new T.MeshBasicMaterial({
    color: CYAN,
    transparent: true,
    opacity: 0.78,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
  });
  const thrusterCoreMat = new T.MeshBasicMaterial({
    color: AMBER_GOLD,
    transparent: true,
    opacity: 0.92,
    blending: T.AdditiveBlending,
    depthWrite: false,
  });

  const outerJetProto = new T.Group();
  addCyl(kit, outerJetProto, thrusterOuterMat, 0, -0.34, 0, 0.08, 0.68, 0, 0, 12, 0.26, true);
  addHoop(kit, outerJetProto, thrusterOuterMat, 0, -0.02, 0, 0.24, 0.032, HALF_PI, 0, 6, 14);
  const outerJetGeo = buildPrototypeLayers(outerJetProto)[0]!.geo;

  const coreJetProto = new T.Group();
  addCyl(kit, coreJetProto, thrusterCoreMat, 0, -0.24, 0, 0.04, 0.44, 0, 0, 10, 0.15);
  const coreJetGeo = buildPrototypeLayers(coreJetProto)[0]!.geo;

  const thrusterGroup = markDynamic(new T.Group());
  thrusterGroup.visible = false;
  podVessel.add(thrusterGroup);

  const thrusterOuterInst = markDynamic(new T.InstancedMesh(outerJetGeo, thrusterOuterMat, 8));
  const thrusterCoreInst = markDynamic(new T.InstancedMesh(coreJetGeo, thrusterCoreMat, 8));
  thrusterOuterInst.instanceMatrix.setUsage(T.DynamicDrawUsage);
  thrusterCoreInst.instanceMatrix.setUsage(T.DynamicDrawUsage);
  for (let i = 0; i < 8; i++) {
    const a = (i * TAU) / 8;
    _pos.set(Math.sin(a) * 1.42, 0.14, Math.cos(a) * 1.42);
    _euler.set(0, a, 0);
    _quat.setFromEuler(_euler);
    _scale.set(1, 0.12, 1);
    _m4.compose(_pos, _quat, _scale);
    thrusterOuterInst.setMatrixAt(i, _m4);
    thrusterCoreInst.setMatrixAt(i, _m4);
  }
  thrusterOuterInst.instanceMatrix.needsUpdate = true;
  thrusterCoreInst.instanceMatrix.needsUpdate = true;
  thrusterOuterInst.computeBoundingBox();
  thrusterOuterInst.computeBoundingSphere();
  thrusterCoreInst.computeBoundingBox();
  thrusterCoreInst.computeBoundingSphere();
  thrusterGroup.add(thrusterOuterInst, thrusterCoreInst);

  const podGlowMat = new T.MeshBasicMaterial({
    map: kit.glowTex,
    color: CYAN,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
  });
  addMesh(podGroup, kit.geo("halo70", () => new T.PlaneGeometry(7.0, 7.0)), podGlowMat, 0, 0.096, -0.1, -HALF_PI);
  for (const d of podDoors) batchStaticRig(d.pivot, kit);
  batchStaticRig(podVessel, kit);
  batchStaticRig(podGroup, kit);

  // =========================================================================
  // 5b. Live Sweeping Radar Dish in 06 BASINÇ ODASI (station "radar": 3.6, -3.6)
  // =========================================================================
  const radarStation = sector07.stations.find((st) => st.id === "radar");
  const radarMount = new T.Group();
  radarMount.name = "RadarDishRig";
  radarMount.position.set(radarStation?.x ?? 3.6, 1.435, radarStation?.z ?? -3.6);
  root.add(radarMount);

  const radarSweepMat = new T.MeshBasicMaterial({
    color: CYAN,
    transparent: true,
    opacity: 0.44,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
  });
  const radarTipMat = new T.MeshBasicMaterial({ color: CYAN });

  const radarTurret = markDynamic(new T.Group());
  radarMount.add(radarTurret);
  // Compact rotating base turret + twin gimbal yoke + parabolic dish + feed horn
  addCyl(kit, radarTurret, kit.dark, 0, 0.06, 0, 0.12, 0.1, 0, 0, 12);
  addBox(kit, radarTurret, kit.steel, -0.1, 0.22, 0, 0.045, 0.24, 0.06, 0.008);
  addBox(kit, radarTurret, kit.steel, 0.1, 0.22, 0, 0.045, 0.24, 0.06, 0.008);

  const dishTilt = new T.Group();
  dishTilt.position.set(0, 0.34, 0);
  dishTilt.rotation.x = -0.46;
  radarTurret.add(dishTilt);
  addCyl(kit, dishTilt, kit.steel, 0, 0, -0.04, 0.26, 0.06, HALF_PI, 0, 14, 0.14);
  addHoop(kit, dishTilt, kit.yellow, 0, 0, 0.005, 0.25, 0.018, 0, 0, 6, 16);
  addCyl(kit, dishTilt, kit.copper, 0, 0, 0.12, 0.022, 0.24, HALF_PI, 0, 8);
  addCyl(kit, dishTilt, radarTipMat, 0, 0, 0.25, 0.042, 0.048, HALF_PI, 0, 8);

  // Holographic radar sweep fan skimming cleanly above the scope face (zero z-fighting)
  const radarFan = addMesh(
    radarTurret,
    kit.geo("radarFan", () => new T.CircleGeometry(0.32, 12, 0, PI * 0.42)),
    radarSweepMat,
    0,
    0.018,
    0,
    -HALF_PI,
  );
  radarFan.renderOrder = 4;
  batchStaticRig(radarTurret, kit);

  // =========================================================================
  // 6. Interactive Station Highlight Ring (pulsing beacon on nearestStationId)
  // =========================================================================
  const stationLookup = new Map(sector07.stations.map((st) => [st.id, st]));
  const stationReachLookup = new Map<string, number>();
  for (const st of sector07.stations) {
    const bounds = solidMachineBarriers.find((b) => b.id === st.id);
    stationReachLookup.set(st.id, bounds ? Math.max(1, Math.hypot(bounds.width, bounds.depth) / 2.2) : 1);
  }

  const highlightGroup = new T.Group();
  highlightGroup.visible = false;
  root.add(highlightGroup);

  const hlOuterMat = new T.MeshBasicMaterial({
    color: CYAN,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  const hlOuterRing = addMesh(
    highlightGroup,
    new T.RingGeometry(1.18, 1.32, 48),
    hlOuterMat,
    0,
    0.135,
    0,
    -HALF_PI,
  );
  hlOuterRing.renderOrder = 4;

  const hlPulseMat = new T.MeshBasicMaterial({
    color: CYAN,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
  });
  const hlPulseRing = addMesh(
    highlightGroup,
    new T.RingGeometry(0.92, 1.05, 48),
    hlPulseMat,
    0,
    0.132,
    0,
    -HALF_PI,
  );
  hlPulseRing.renderOrder = 4;

  const hlSpinner = new T.Group();
  hlSpinner.position.y = 0.145;
  highlightGroup.add(hlSpinner);
  for (let i = 0; i < 4; i++) {
    const a = (i * PI) / 2;
    addMesh(
      hlSpinner,
      kit.geo("hlTick", () => new T.BoxGeometry(0.32, 0.04, 0.08)),
      hlOuterMat,
      Math.cos(a) * 1.42,
      0,
      Math.sin(a) * 1.42,
      0,
      -a + HALF_PI,
      0,
    );
  }
  // Merge all 4 spinner ticks into 1 single draw call
  const hlTickEntries: { geo: T.BufferGeometry; matrix: T.Matrix4 }[] = [];
  for (const child of [...hlSpinner.children]) {
    if (child instanceof T.Mesh) {
      child.updateMatrix();
      hlTickEntries.push({ geo: child.geometry, matrix: child.matrix.clone() });
      hlSpinner.remove(child);
    }
  }
  const hlTicksMesh = new T.Mesh(mergeStaticGeometries(hlTickEntries), hlOuterMat);
  hlTicksMesh.renderOrder = 4;
  hlSpinner.add(hlTicksMesh);

  // =========================================================================
  // 7. Phase 2 Sabotage FX + Pooled Steam & Fault Sparks (Zero-GC!)
  // =========================================================================
  const worldSteam = createSteamPool(96);
  root.add(worldSteam.mesh);

  const faultSparks = createSparkEmitterPool(36, "PooledFaultSparks");
  root.add(faultSparks.mesh);

  const workSparks = createSparkEmitterPool(24, "PooledWorkSparks");
  root.add(workSparks.mesh);

  // Precomputed deterministic launch-cloud seeds (zero runtime allocation)
  const launchSteamRand = createPrng(808);
  const launchAngles = new Float32Array(28);
  const launchPhases = new Float32Array(28);
  const launchSpeeds = new Float32Array(28);
  const launchRises = new Float32Array(28);
  for (let i = 0; i < 28; i++) {
    launchAngles[i] = (i * TAU) / 8 + launchSteamRand() * 0.42;
    launchPhases[i] = launchSteamRand();
    launchSpeeds[i] = 0.55 + launchSteamRand() * 0.55;
    launchRises[i] = launchSteamRand();
  }

  interface AirlockBeamRig {
    group: T.Group;
    beamMat: T.MeshBasicMaterial;
    fieldMat: T.MeshBasicMaterial;
    haloMat: T.MeshBasicMaterial;
  }

  function buildAirlockLockBeams(centerX: number): AirlockBeamRig {
    const group = new T.Group();
    group.position.set(centerX, 0, 8);
    group.visible = false;
    root.add(group);

    const beamMat = new T.MeshBasicMaterial({ color: CRIMSON });
    const fieldMat = new T.MeshBasicMaterial({
      color: CRIMSON,
      transparent: true,
      opacity: 0.24,
      blending: T.AdditiveBlending,
      depthWrite: false,
      side: T.DoubleSide,
    });
    const haloMat = new T.MeshBasicMaterial({
      map: kit.glowTex,
      color: CRIMSON,
      blending: T.AdditiveBlending,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });

    for (const doorZ of [-1.5, 1.5]) {
      for (const beamY of [0.42, 0.84, 1.26]) {
        addMesh(group, kit.geo("airBeam", () => new T.BoxGeometry(2.92, 0.075, 0.075)), beamMat, 0, beamY, doorZ);
      }
      addMesh(group, kit.geo("airField", () => new T.PlaneGeometry(2.9, 1.38)), fieldMat, 0, 0.78, doorZ);
    }
    addMesh(group, kit.geo("airTopBeam", () => new T.BoxGeometry(2.94, 0.08, 0.14)), beamMat, 0, 1.52, -1.5);
    addMesh(group, kit.geo("airTopBeam", () => new T.BoxGeometry(2.94, 0.08, 0.14)), beamMat, 0, 1.52, 1.5);
    addMesh(group, kit.geo("halo46", () => new T.PlaneGeometry(4.6, 4.6)), haloMat, 0, 0.11, 0, -HALF_PI);
    batchStaticRig(group);

    return { group, beamMat, fieldMat, haloMat };
  }

  const airlockABeams = buildAirlockLockBeams(-12);
  const airlockBBeams = buildAirlockLockBeams(12);

  // Power Bus Reroute Halo at 04 ŞALT (x: 16, z: -15) — arcs & sparks rendered via pooled faultSparks!
  const busFaultGroup = new T.Group();
  busFaultGroup.position.set(16, 0, -15);
  busFaultGroup.visible = false;
  root.add(busFaultGroup);
  const busHaloMat = new T.MeshBasicMaterial({
    map: kit.glowTex,
    color: CRIMSON,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  addMesh(busFaultGroup, kit.geo("halo44", () => new T.PlaneGeometry(4.4, 4.4)), busHaloMat, 0, 0.11, -0.2, -HALF_PI);

  // 30s Missing-Fuse Radar Ping Beacon
  const fuseRadarGroup = new T.Group();
  fuseRadarGroup.visible = false;
  root.add(fuseRadarGroup);

  const radarCoreMat = new T.MeshBasicMaterial({
    color: CRIMSON,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });
  const radarCoreRing = addMesh(
    fuseRadarGroup,
    new T.RingGeometry(0.62, 0.78, 40),
    radarCoreMat,
    0,
    0.15,
    0,
    -HALF_PI,
  );
  radarCoreRing.renderOrder = 5;

  const radarWaveMats: T.MeshBasicMaterial[] = [];
  const radarWaves: T.Mesh[] = [];
  for (let i = 0; i < 2; i++) {
    const mat = new T.MeshBasicMaterial({
      color: CRIMSON,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
    });
    const ring = addMesh(
      fuseRadarGroup,
      kit.geo("radarWave", () => new T.RingGeometry(0.88, 1.04, 48)),
      mat,
      0,
      0.148 + i * 0.002,
      0,
      -HALF_PI,
    );
    ring.renderOrder = 5;
    radarWaveMats.push(mat);
    radarWaves.push(ring);
  }
  const radarPillarMat = new T.MeshBasicMaterial({
    color: CRIMSON,
    transparent: true,
    opacity: 0.24,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
  });
  addMesh(fuseRadarGroup, new T.CylinderGeometry(0.18, 0.48, 3.0, 14, 1, true), radarPillarMat, 0, 1.5, 0);

  // Pulled Fuse Panel Fault Marker (marks which fuse-01..08 socket is currently empty)
  const pulledFuseGroup = new T.Group();
  pulledFuseGroup.visible = false;
  root.add(pulledFuseGroup);
  const pulledFuseMat = new T.MeshBasicMaterial({
    color: CRIMSON,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  const pulledFuseRing = addMesh(
    pulledFuseGroup,
    new T.RingGeometry(0.76, 0.94, 32),
    pulledFuseMat,
    0,
    0.14,
    0,
    -HALF_PI,
  );
  pulledFuseRing.renderOrder = 5;
  const pulledFuseHaloMat = new T.MeshBasicMaterial({
    map: kit.glowTex,
    color: CRIMSON,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  addMesh(pulledFuseGroup, kit.geo("halo28", () => new T.PlaneGeometry(2.8, 2.8)), pulledFuseHaloMat, 0, 0.112, 0, -HALF_PI);

  // =========================================================================
  // 8. Phase 3 Protocol Hearing & Line Protection 3D World Cues (Batched!)
  // =========================================================================
  const leverStation = stationLookup.get("lever");
  const leverAlertGroup = new T.Group();
  leverAlertGroup.position.set(leverStation?.x ?? -3.6, 0, leverStation?.z ?? 3.6);
  leverAlertGroup.visible = false;
  root.add(leverAlertGroup);

  const leverOuterMat = new T.MeshBasicMaterial({
    color: AMBER,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  const leverOuterRing = addMesh(
    leverAlertGroup,
    new T.RingGeometry(0.94, 1.14, 44),
    leverOuterMat,
    0,
    0.142,
    0,
    -HALF_PI,
  );
  leverOuterRing.renderOrder = 5;

  const leverPulseMat = new T.MeshBasicMaterial({
    color: AMBER_GOLD,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const leverPulseRing = addMesh(
    leverAlertGroup,
    new T.RingGeometry(0.72, 0.88, 44),
    leverPulseMat,
    0,
    0.146,
    0,
    -HALF_PI,
  );
  leverPulseRing.renderOrder = 5;

  const leverFlareMat = new T.MeshBasicMaterial({
    map: kit.glowTex,
    color: AMBER,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  addMesh(leverAlertGroup, kit.geo("halo44", () => new T.PlaneGeometry(4.4, 4.4)), leverFlareMat, 0, 0.112, 0, -HALF_PI);

  const leverPillarMat = new T.MeshBasicMaterial({
    color: AMBER_GOLD,
    transparent: true,
    opacity: 0.24,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide,
  });
  addMesh(leverAlertGroup, new T.CylinderGeometry(0.16, 0.42, 2.7, 14, 1, true), leverPillarMat, 0, 1.35, 0);

  // Protective Cyan Rail Glow along West & East rails -> merged into 2 meshes (10 -> 2!)
  const railProtectGroup = new T.Group();
  railProtectGroup.visible = false;
  root.add(railProtectGroup);

  const railProtectStripMat = new T.MeshBasicMaterial({
    color: CYAN,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const railProtectWashMat = new T.MeshBasicMaterial({
    color: CYAN,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
  });

  const stripEntries: { geo: T.BufferGeometry; matrix: T.Matrix4 }[] = [];
  const washEntries: { geo: T.BufferGeometry; matrix: T.Matrix4 }[] = [];
  const tempObj = new T.Object3D();

  for (const rail of [westRail, eastRail]) {
    const centerX = (rail.start.x + rail.end.x) / 2;
    const length = Math.abs(rail.end.x - rail.start.x);
    const stripGeo = kit.geo(`rpStrip:${length.toFixed(2)}`, () => new T.BoxGeometry(length, 0.048, 0.095));
    const capGeo = kit.geo("rpCap", () => new T.BoxGeometry(0.14, 0.12, 1.48));
    const washGeo = kit.geo(`rpWash:${length.toFixed(2)}`, () => new T.PlaneGeometry(length + 0.5, 2.2));

    for (const rz of [-0.54, 0.54]) {
      tempObj.position.set(centerX, 0.118, rz);
      tempObj.rotation.set(0, 0, 0);
      tempObj.scale.set(1, 1, 1);
      tempObj.updateMatrix();
      stripEntries.push({ geo: stripGeo, matrix: tempObj.matrix.clone() });
    }
    for (const endX of [rail.start.x, rail.end.x]) {
      tempObj.position.set(endX, 0.14, 0);
      tempObj.rotation.set(0, 0, 0);
      tempObj.scale.set(1, 1, 1);
      tempObj.updateMatrix();
      stripEntries.push({ geo: capGeo, matrix: tempObj.matrix.clone() });
    }
    tempObj.position.set(centerX, 0.102, 0);
    tempObj.rotation.set(-HALF_PI, 0, 0);
    tempObj.scale.set(1, 1, 1);
    tempObj.updateMatrix();
    washEntries.push({ geo: washGeo, matrix: tempObj.matrix.clone() });
  }
  const rpStripsMesh = new T.Mesh(mergeStaticGeometries(stripEntries), railProtectStripMat);
  rpStripsMesh.renderOrder = 4;
  const rpWashMesh = new T.Mesh(mergeStaticGeometries(washEntries), railProtectWashMat);
  rpWashMesh.renderOrder = 3;
  railProtectGroup.add(rpStripsMesh, rpWashMesh);

  // =========================================================================
  // 9. Live [E] Active Station Feedback Ring + Completion Flash + Spark Pool
  // =========================================================================
  const feedback = new T.Group();
  feedback.visible = false;
  root.add(feedback);
  const segments = 128;
  function makeArc(inner: number, outer: number, order: number, yOffset: number) {
    const geometry = new T.RingGeometry(inner, outer, segments, 1, HALF_PI);
    const material = new T.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
    const mesh = new T.Mesh(geometry, material);
    mesh.position.y = yOffset;
    mesh.rotation.x = -HALF_PI;
    mesh.renderOrder = order;
    feedback.add(mesh);
    return mesh;
  }
  const track = makeArc(1.17, 1.33, 5, 0);
  const glow = makeArc(1.12, 1.38, 6, 0.004);
  const arc = makeArc(1.18, 1.32, 7, 0.008);

  const completionFlashMat = new T.MeshBasicMaterial({
    map: kit.glowTex,
    color: MINT,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    toneMapped: false,
  });
  const completionFlash = addMesh(
    feedback,
    kit.geo("completeFlash", () => new T.PlaneGeometry(3.2, 3.2)),
    completionFlashMat,
    0,
    0.012,
    0,
    -HALF_PI,
  );
  completionFlash.renderOrder = 8;
  completionFlash.visible = false;

  // Pooled [E] work & completion sparks (24 motes in flat typed arrays — zero GC!)
  const WORK_SPARK_COUNT = 24;
  const wsPx = new Float32Array(WORK_SPARK_COUNT);
  const wsPy = new Float32Array(WORK_SPARK_COUNT);
  const wsPz = new Float32Array(WORK_SPARK_COUNT);
  const wsVx = new Float32Array(WORK_SPARK_COUNT);
  const wsVy = new Float32Array(WORK_SPARK_COUNT);
  const wsVz = new Float32Array(WORK_SPARK_COUNT);
  const wsAge = new Float32Array(WORK_SPARK_COUNT);
  const wsLife = new Float32Array(WORK_SPARK_COUNT);
  const wsHex = new Uint32Array(WORK_SPARK_COUNT);
  let wsCursor = 0;
  let wsEmitAcc = 0;
  let wsRandState = 1337;
  let lastCompletedPulse = 0;
  let activeWorkStationId: string | null = null;
  let activeWorkWorking = false;
  let activeWorkFirstPerson = false;

  function nextWorkRand(): number {
    wsRandState = (Math.imul(wsRandState, 1664525) + 1013904223) >>> 0;
    return wsRandState / 4294967296;
  }

  function spawnWorkSpark(
    ox: number,
    oy: number,
    oz: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    hex: number,
  ): void {
    const idx = wsCursor;
    wsCursor = (wsCursor + 1) % WORK_SPARK_COUNT;
    wsPx[idx] = ox;
    wsPy[idx] = oy;
    wsPz[idx] = oz;
    wsVx[idx] = vx;
    wsVy[idx] = vy;
    wsVz[idx] = vz;
    wsAge[idx] = 0;
    wsLife[idx] = life;
    wsHex[idx] = hex;
  }

  function getStationWorkOrigin(
    stationId: string,
    sx: number,
    sz: number,
    firstPerson: boolean,
    out: T.Vector3,
  ): void {
    // Place sparks at the interactive front face / console height so they read cleanly in Iso & FPS
    const y = firstPerson ? 1.12 : 1.06;
    if (stationId === "reactor") {
      out.set(sx, y, sz + 1.05);
    } else if (stationId === "bank") {
      out.set(sx, y, sz + 0.72);
    } else if (stationId === "pump") {
      out.set(sx, y, sz + 0.76);
    } else if (stationId === "pod") {
      out.set(sx, y + 0.12, sz - 1.38);
    } else {
      out.set(sx, y, sz);
    }
  }

  // =========================================================================
  // Live Animation State & Zero-Allocation Per-Frame Update
  // =========================================================================
  let elapsed = 0;
  let doorOpenAmount = 0;
  let clampLockAmount = 1;
  let podLiftOffset = 0;
  let pumpWheelPhase = 0;
  let bypassWheelTurn = 0;
  let radarAngle = 0;

  function updateSled(
    sled: SledRig,
    side: "west" | "east",
    progressPct: number,
    pullToCenter: boolean,
    sealed: boolean,
    recoilWarning: number,
    unlockRemaining: number,
    dt: number,
  ): void {
    const p = clamp(progressPct / 100, 0, 1);
    const prevX = sled.currentX;
    sled.currentX = sledCenterX(side, progressPct, pullToCenter);
    sled.group.position.x = sled.currentX;

    // Spin all 6 steel bogie wheels proportionally to linear rail travel (3 InstancedMeshes)
    const deltaX = sled.currentX - prevX;
    if (Math.abs(deltaX) > 1e-6) {
      sled.wheelAngle -= deltaX / (0.165 * 0.96);
      const slots = sled.wheelSlots;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]!;
        _pos.set(slot.x, slot.y, slot.z);
        _euler.set(0, slot.side < 0 ? PI : 0, slot.side < 0 ? -sled.wheelAngle : sled.wheelAngle);
        _quat.setFromEuler(_euler);
        _scale.set(1, 1, 1);
        _m4.compose(_pos, _quat, _scale);
        for (let k = 0; k < sled.wheelInsts.length; k++) {
          sled.wheelInsts[k]!.setMatrixAt(i, _m4);
        }
      }
      for (let k = 0; k < sled.wheelInsts.length; k++) {
        sled.wheelInsts[k]!.instanceMatrix.needsUpdate = true;
      }
    }

    // Top progress fill bar & vertical 5-bar glowing side telemetry (1 InstancedMesh)
    const barScale = Math.max(0.04, p);
    sled.barFill.scale.x = barScale;
    sled.barFill.position.x = (barScale - 1) * 0.79 * sled.facingDir;

    const recoiling = recoilWarning > 0;
    const unlocked = unlockRemaining > 0;
    const strobe = Math.sin(elapsed * 22) > 0;

    const litBars = recoiling ? 5 : Math.ceil(p * 5);
    const barColor = recoiling
      ? strobe
        ? CRIMSON
        : AMBER_GOLD
      : unlocked && Math.sin(elapsed * 12) > 0
        ? CRIMSON
        : pullToCenter
          ? MINT
          : sled.primaryHex;
    for (let flankIdx = 0; flankIdx < 2; flankIdx++) {
      for (let j = 0; j < 5; j++) {
        _color.setHex(j < litBars ? barColor : OFF_DARK);
        sled.telemetryInst.setColorAt(flankIdx * 5 + j, _color);
      }
    }
    if (sled.telemetryInst.instanceColor) sled.telemetryInst.instanceColor.needsUpdate = true;

    // Brake lever angle & chassis wobble / recoil shudder
    const targetBrakeAngle = recoiling ? 0.95 : -0.32;
    sled.brakeLever.rotation.z += (targetBrakeAngle - sled.brakeLever.rotation.z) * (1 - Math.exp(-10 * dt));

    // Keep wheels planted at z = ±0.54. Only the sprung body shudders upward (>= 0).
    const shudder = recoiling
      ? Math.abs(Math.sin(elapsed * 42)) * 0.024
      : unlocked
        ? Math.abs(Math.sin(elapsed * 15)) * 0.014
        : 0;
    sled.bodyGroup.position.y = shudder;
    const sledY = 0.082 + 0.028 * T.MathUtils.smoothstep(Math.abs(sled.currentX), 0.4, 1.6);
    sled.group.position.y = sledY;

    // Phase 2: Pooled 3D White Pressure Steam Plumes from Twin Relief Stacks + Side Vents
    if (recoiling) {
      for (let i = 0; i < 18; i++) {
        const phase = (elapsed * 3.1 + i / 18) % 1;
        const sideSign = i % 2 === 0 ? 1 : -1;
        const fromStack = i < 10;
        let lx: number;
        let ly: number;
        let lz: number;
        if (fromStack) {
          lx = -sled.facingDir * (1.12 + phase * 0.55) + Math.sin(phase * 8 + i) * 0.14;
          ly = 1.86 + phase * 1.65;
          lz = sideSign * (0.46 + phase * 0.45);
        } else {
          const xOff = ((i % 4) - 1.5) * 0.56;
          lx = xOff + Math.sin(phase * 7 + i) * 0.16;
          ly = 0.55 + phase * 1.4;
          lz = sideSign * (0.82 + phase * 1.1);
        }
        const s = (0.36 + phase * 1.42);
        const alpha = phase < 0.15 ? (phase / 0.15) * 0.88 : (1 - (phase - 0.15) / 0.85) * 0.88;
        const coolTint = i % 3 === 0;
        worldSteam.push(
          sled.currentX + lx * 0.95,
          sledY + ly * 0.96,
          lz * 0.75,
          s,
          s,
          s,
          phase * 2.1,
          i * 0.7,
          0,
          coolTint ? 0.86 : 0.97,
          coolTint ? 0.96 : 0.99,
          1.0,
          alpha,
        );
      }

      const warnHex = strobe ? CRIMSON : AMBER_GOLD;
      sled.lampMat.color.setHex(warnHex);
      sled.beaconMat.color.setHex(warnHex);
      sled.emblemRingMat.color.setHex(warnHex);
      sled.sideLeds.setHex(warnHex, 0.72);

      sled.recoilHalo.visible = true;
      sled.recoilHaloMat.color.setHex(strobe ? CRIMSON : AMBER);
      sled.recoilHaloMat.opacity = 0.42 + Math.abs(Math.sin(elapsed * 16)) * 0.35;
    } else {
      sled.recoilHalo.visible = false;

      const activeLampHex = unlocked && Math.sin(elapsed * 12) > 0 ? CRIMSON : sled.primaryHex;
      sled.lampMat.color.setHex(activeLampHex);
      sled.emblemRingMat.color.setHex(pullToCenter ? MINT : activeLampHex);

      const moving = Math.abs(deltaX) > 0.002;
      const beaconHex = unlocked
        ? Math.sin(elapsed * 14) > 0
          ? CRIMSON
          : AMBER
        : pullToCenter
          ? MINT
          : sealed
            ? CYAN
            : moving
              ? Math.sin(elapsed * 14) > 0
                ? AMBER_GOLD
                : AMBER
              : AMBER;
      sled.beaconMat.color.setHex(beaconHex);
      sled.sideLeds.setHex(unlocked ? CRIMSON : pullToCenter ? MINT : sled.primaryHex, 0.52);
    }
  }

  function update(state: PublicMatchSnapshot, nearestStationId: string, dt: number): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    elapsed += safeDt;

    worldSteam.beginFrame();
    faultSparks.beginFrame();

    // 1. Update West TB-01 & East HA-02 Rail Cargo Sleds (zero-allocation winner lookup)
    const activeWinner =
      state.cycle <= 1 ? state.cycleWinner1 : state.cycle === 2 ? state.cycleWinner2 : state.cycleWinner3;
    const westWinsNow =
      state.phase === "race"
        ? activeWinner === "west"
        : state.westSledProgress >= 100 && state.westSledProgress >= state.eastSledProgress;
    const eastWinsNow =
      state.phase === "race"
        ? activeWinner === "east"
        : !westWinsNow && state.eastSledProgress >= 100 && state.eastSledProgress > state.westSledProgress;

    updateSled(
      westSled,
      "west",
      state.westSledProgress,
      state.phase === "race" && westWinsNow,
      westWinsNow,
      state.westRecoilWarning ?? 0,
      state.cartWestUnlockRemaining ?? 0,
      safeDt,
    );
    updateSled(
      eastSled,
      "east",
      state.eastSledProgress,
      state.phase === "race" && eastWinsNow,
      eastWinsNow,
      state.eastRecoilWarning ?? 0,
      state.cartEastUnlockRemaining ?? 0,
      safeDt,
    );

    // Center lift lock ring status
    if (state.outcome === "collapsed") {
      liftRingMat.color.setHex(CRIMSON);
      liftRingMat.opacity = 0.45 + Math.sin(elapsed * 8) * 0.25;
    } else if (state.phase === "race" || westWinsNow || eastWinsNow) {
      liftRingMat.color.setHex(AMBER_GOLD);
      liftRingMat.opacity = 0.72 + Math.sin(elapsed * 11) * 0.25;
    } else if (state.phase === "hearing") {
      liftRingMat.color.setHex(AMBER_GOLD);
      liftRingMat.opacity = 0.65 + Math.sin(elapsed * 8) * 0.25;
    } else if (state.phase === "evacuation") {
      liftRingMat.color.setHex(CYAN);
      liftRingMat.opacity = 0.55 + Math.sin(elapsed * 5) * 0.22;
    } else {
      liftRingMat.color.setHex(AMBER);
      liftRingMat.opacity = 0.32 + Math.sin(elapsed * 2.5) * 0.1;
    }
    liftStatusRing.rotation.z = elapsed * 0.25;

    // 2. Update 02 O2 DEPO Main Bank (with flanking cylinder level glow!)
    const bankSealed = state.bankChargePercent >= 100;
    const bankFillFrac = clamp(bankSealed ? 1 : state.bankChargePercent / 100, 0.04, 1);
    const bankBreath = 1 + Math.sin(elapsed * (bankSealed ? 5.5 : 2.6)) * 0.03;
    bankChargeColumn.scale.y = bankFillFrac;
    bankChargeColumn.position.y = 0.51 + (1.66 * bankFillFrac) / 2;

    // Update flanking cylinder level sight gauges smoothly with bankChargePercent
    for (let ti = 0; ti < 2; ti++) {
      const s = DIRS[ti]!;
      const levelH = 0.82 * bankFillFrac;
      _pos.set(s * 0.98 - s * 0.23, 0.85 + levelH * 0.5, colZ + 0.244);
      _quat.identity();
      _scale.set(1, levelH, 1);
      _m4.compose(_pos, _quat, _scale);
      bankTankLevelInst.setMatrixAt(ti, _m4);
    }
    bankTankLevelInst.instanceMatrix.needsUpdate = true;

    if (bankSealed) {
      const pulse = Math.sin(elapsed * 6) > 0;
      const sealHex = pulse ? MINT : CYAN;
      bankFillMat.color.setHex(MINT);
      bankRingMat.color.setHex(MINT);
      bankBeaconMat.color.setHex(sealHex);
      bankBeacon.scale.setScalar(1 + Math.sin(elapsed * 6) * 0.06);
      bankBeaconGlow.visible = true;
      bankBeaconGlowMat.color.setHex(sealHex);
      bankBeaconGlowMat.opacity = 0.55 + Math.sin(elapsed * 6) * 0.22;
      bankConsoleScreenMat.color.setHex(MINT);
      bankHaloMat.color.setHex(MINT);
      bankHaloMat.opacity = 0.36 + Math.sin(elapsed * 5) * 0.1;
      bankTankLeds.setHex(MINT, 0.62);
    } else {
      bankFillMat.color.setHex(CYAN);
      bankRingMat.color.setHex(CYAN);
      bankBeaconMat.color.setHex(OFF_DARK);
      bankBeacon.scale.setScalar(1);
      bankBeaconGlow.visible = false;
      bankBeaconGlowMat.opacity = 0;
      bankConsoleScreenMat.color.setHex(CYAN);
      bankHaloMat.color.setHex(CYAN);
      bankHaloMat.opacity = (0.16 + bankFillFrac * 0.18) * bankBreath;
      bankTankLeds.setHex(CYAN, 0.36 + bankFillFrac * 0.22);
    }
    for (let i = 0; i < 3; i++) {
      _color.setHex(state.banksCompleted > i ? MINT : OFF_DARK);
      bankPipInst.setColorAt(i, _color);
    }
    if (bankPipInst.instanceColor) bankPipInst.instanceColor.needsUpdate = true;

    // 3. Update 01 REAKTÖR Core & Cooling Bypass (calm cyan/amber when healthy, agitated crimson when bypassed!)
    const stability = clamp(state.reactorStability, 0, 100);
    const reactorBypass = (state.reactorBypassRemaining ?? 0) > 0;
    const pulseRate = reactorBypass ? 18 : stability <= 40 ? 11 : stability <= 70 ? 5.2 : 2.4;
    const pulseWave = 0.5 + 0.5 * Math.sin(elapsed * pulseRate);
    const faultFlicker = Math.sin(elapsed * 31) * Math.cos(elapsed * 19);
    const heatNorm = clamp(reactorBypass ? 0.96 : 1 - stability / 100, 0.08, 1);

    const coreColor = reactorBypass
      ? faultFlicker > 0
        ? CRIMSON
        : 0xff6b57
      : stability <= 42
        ? CRIMSON
        : stability <= 72
          ? AMBER
          : CYAN;
    const plasmaTint = reactorBypass
      ? CRIMSON
      : stability <= 42
        ? 0xff5a42
        : stability <= 72
          ? AMBER_GOLD
          : 0x7aefff;

    reactorCoreMat.color.setHex(coreColor);
    plasmaArcMat.color.setHex(plasmaTint);
    reactorGlassMat.color.setHex(coreColor);
    reactorGlassMat.emissive.setHex(reactorBypass || stability <= 42 ? 0x550812 : stability <= 72 ? 0x452704 : 0x0a3848);
    reactorScreenMat.color.setHex(reactorBypass ? (faultFlicker > 0 ? CRIMSON : AMBER) : stability <= 42 ? CRIMSON : AMBER);
    reactorFlowMat.color.setHex(reactorBypass ? (faultFlicker > 0 ? CRIMSON : 0x8a101b) : stability <= 42 ? AMBER : CYAN);
    reactorGauge.setNormalized(heatNorm + Math.sin(elapsed * 7) * 0.02);

    const corePulseScale = 0.95 + pulseWave * (reactorBypass ? 0.22 : stability <= 40 ? 0.13 : 0.055);
    reactorCore.scale.set(corePulseScale, 1, corePulseScale);
    reactorPlasmaArc.rotation.y += safeDt * (reactorBypass ? 2.6 : 0.42 + heatNorm * 0.8);
    reactorRotor.rotation.y += safeDt * (reactorBypass ? 8.2 : 0.65 + heatNorm * 3.4);
    reactorCoolingRing.rotation.y -= safeDt * (reactorBypass ? 5.4 : 0.9 + heatNorm * 1.8);

    const targetBypassTurn = reactorBypass ? bypassWheelTurn + safeDt * 5.2 : Math.round(bypassWheelTurn / TAU) * TAU;
    bypassWheelTurn = reactorBypass
      ? targetBypassTurn
      : bypassWheelTurn + (targetBypassTurn - bypassWheelTurn) * (1 - Math.exp(-5 * safeDt));
    bypassWheel.rotation.z = -bypassWheelTurn;

    const ledHex = reactorBypass ? (pulseWave > 0.5 ? CRIMSON : AMBER_GOLD) : stability <= 45 ? AMBER : CYAN;
    reactorLeds.setHex(ledHex, reactorBypass ? 0.78 : 0.48);

    reactorFlareMat.color.setHex(reactorBypass ? CRIMSON : coreColor);
    reactorFlareMat.opacity = (reactorBypass ? 0.74 : 0.34 + heatNorm * 0.22) + pulseWave * 0.16;
    reactorHaloMat.color.setHex(reactorBypass ? CRIMSON : coreColor);
    reactorHaloMat.opacity = (reactorBypass ? 0.58 : stability <= 40 ? 0.38 : 0.22) + pulseWave * 0.22;

    if (reactorBypass) {
      // Pooled crimson-tinted bypass steam venting from reactor crown
      for (let i = 0; i < 14; i++) {
        const phase = (elapsed * 2.6 + i / 14) % 1;
        const angle = i * 1.15 + elapsed * 2.2;
        const spread = 0.22 + phase * 0.72;
        const s = 0.42 + phase * 1.55;
        const alpha = phase < 0.16 ? (phase / 0.16) * 0.85 : (1 - (phase - 0.16) / 0.84) * 0.85;
        const redTint = i % 3 === 0;
        worldSteam.push(
          -16 + Math.cos(angle) * spread,
          2.68 + phase * 1.55,
          -15.22 + Math.sin(angle) * spread,
          s,
          s,
          s,
          phase * 1.8,
          angle,
          0,
          1.0,
          redTint ? 0.72 : 0.94,
          redTint ? 0.75 : 0.97,
          alpha,
        );
      }
      // Pooled bypass fault sparks sputtering off the red handwheel & cooling manifold
      for (let i = 0; i < 5; i++) {
        const p = (elapsed * 3.6 + i * 0.2) % 1;
        const a = i * 1.7 + elapsed * 4.5;
        faultSparks.push(
          -15.22 + Math.cos(a) * (0.14 + p * 0.65),
          0.92 + p * 0.52 - p * p * 0.92,
          -13.95 + Math.sin(a) * (0.12 + p * 0.48),
          0.9 - p * 0.7,
          1.6 - p * 1.2,
          0.9 - p * 0.7,
          a,
          p * 4,
          0,
          i % 2 === 0 ? CRIMSON : AMBER_GOLD,
        );
      }
    }

    // 4. Update 03 POMPA Twin-Wheel Pressure Station (instanced flywheels + side plungers + divert steam!)
    const pressure = clamp(state.pumpPressure, 0, 100);
    const pumpDivert = (state.pumpDivertRemaining ?? 0) > 0;
    const spinSpeed = pumpDivert
      ? -1.8 + Math.sin(elapsed * 22) * 3.2
      : 0.45 + (pressure / 100) * 4.8;
    pumpWheelPhase += safeDt * spinSpeed;

    for (let i = 0; i < 2; i++) {
      const wx = DIRS[i]! * 0.92;
      _pos.set(wx, 1.24, pumpZ + 0.76);
      _euler.set(-PI / 10, 0, i === 0 ? pumpWheelPhase : -pumpWheelPhase);
      _quat.setFromEuler(_euler);
      _scale.set(1, 1, 1);
      _m4.compose(_pos, _quat, _scale);
      for (let k = 0; k < pumpWheelInsts.length; k++) {
        pumpWheelInsts[k]!.setMatrixAt(i, _m4);
      }
      // Twin side compression plungers reciprocating smoothly in anti-phase
      _pos.set(wx, 1.74 - Math.cos(pumpWheelPhase + i * 0.6) * 0.14, pumpZ + 0.06);
      _quat.identity();
      _m4.compose(_pos, _quat, _scale);
      pumpSidePistons.setMatrixAt(i, _m4);
    }
    for (let k = 0; k < pumpWheelInsts.length; k++) {
      pumpWheelInsts[k]!.instanceMatrix.needsUpdate = true;
    }
    pumpSidePistons.instanceMatrix.needsUpdate = true;

    // Reciprocating center hydraulic piston + analog BAR pressure gauge
    pumpPiston.position.y = 0.92 + Math.cos(pumpWheelPhase) * 0.22;
    pumpGauge.setNormalized(clamp(pressure / 100 + Math.cos(pumpWheelPhase) * 0.03, 0, 1));

    pumpBar.scale.x = Math.max(0.06, pressure / 100);
    const pumpFlash = Math.sin(elapsed * 18) > 0;
    const pumpFlicker = Math.sin(elapsed * 29) > -0.2;
    const pumpActiveColor = pumpDivert
      ? pumpFlash
        ? CRIMSON
        : AMBER
      : pressure <= 35
        ? CRIMSON
        : pressure <= 65
          ? AMBER
          : AMBER_GOLD;
    pumpBarMat.color.setHex(pumpActiveColor);
    pumpLeds.setHex(pumpDivert ? (pumpFlash ? CRIMSON : AMBER_GOLD) : AMBER, pumpDivert ? 0.78 : 0.48);

    pumpHaloMat.color.setHex(pumpDivert ? (pumpFlicker ? CRIMSON : 0x7a121a) : AMBER);
    pumpHaloMat.opacity = pumpDivert ? 0.36 + (pumpFlash ? 0.3 : 0.06) : 0.22;
    pumpFaultRingInst.visible = pumpDivert;
    if (pumpDivert) {
      pumpFaultRingMat.opacity = pumpFlash ? 0.94 : 0.28;
      const ringScale = pumpFlash ? 1.07 : 0.96;
      for (let i = 0; i < 2; i++) {
        _pos.set(DIRS[i]! * 0.92, 1.24, pumpZ + 0.8);
        _euler.set(-PI / 10, 0, 0);
        _quat.setFromEuler(_euler);
        _scale.setScalar(ringScale);
        _m4.compose(_pos, _quat, _scale);
        pumpFaultRingInst.setMatrixAt(i, _m4);
      }
      pumpFaultRingInst.instanceMatrix.needsUpdate = true;

      // Pressurized steam puffs & fault sparks venting from diverted pump valve
      for (let i = 0; i < 8; i++) {
        const phase = (elapsed * 2.9 + i / 8) % 1;
        const sideSign = i % 2 === 0 ? 1 : -1;
        const s = 0.32 + phase * 1.1;
        const alpha = (1 - phase) * 0.78;
        worldSteam.push(
          5 + sideSign * (0.25 + phase * 0.95),
          1.42 + phase * 1.05,
          -14.75 + Math.sin(phase * 7 + i) * 0.22,
          s,
          s,
          s,
          phase * 2,
          i,
          0,
          1.0,
          0.92,
          0.82,
          alpha,
        );
      }
      for (let i = 0; i < 4; i++) {
        const p = (elapsed * 4.2 + i * 0.25) % 1;
        const a = i * 2.1 + elapsed * 5.0;
        faultSparks.push(
          5 + Math.cos(a) * (0.2 + p * 0.7),
          1.15 + p * 0.5 - p * p * 0.95,
          -14.4 + Math.sin(a) * (0.18 + p * 0.5),
          0.85 - p * 0.65,
          1.4 - p * 1.0,
          0.85 - p * 0.65,
          a,
          p * 3.5,
          0,
          i % 2 === 0 ? AMBER_GOLD : CRIMSON,
        );
      }
    }

    // 5. Update 08 TAHLİYE 8-Seat Armored Escape Pod
    const podPrep = clamp(state.podPrepPercent, 0, 100);
    const evacuated = state.outcome === "evacuated";
    const doorsShouldOpen = state.podReady && state.phase === "evacuation" && !evacuated;

    const targetDoor = doorsShouldOpen ? 1 : 0;
    doorOpenAmount += (targetDoor - doorOpenAmount) * (1 - Math.exp(-4.6 * safeDt));

    for (let i = 0; i < podDoors.length; i++) {
      const { pivot, dir, rod } = podDoors[i]!;
      pivot.rotation.y = dir * 1.08 * doorOpenAmount;
      const closedFrac = 1 - doorOpenAmount;
      rod.scale.x = 0.92 * closedFrac + 0.08;
      rod.position.x = dir * (0.98 - rod.scale.x * 0.36);
    }

    // 3 exterior locking hydraulic clamps (instanced!)
    const targetClampLock = doorsShouldOpen ? 0 : 1;
    clampLockAmount += (targetClampLock - clampLockAmount) * (1 - Math.exp(-5.4 * safeDt));
    const clampRotZ = 1.08 * (1 - clampLockAmount);
    const clampRotX = 0.015 * (1 - clampLockAmount);
    _euler.set(clampRotX, 0, clampRotZ);
    _quat.setFromEuler(_euler);
    _pos.set(0, 0, 0);
    _scale.set(1, 1, 1);
    _m4b.compose(_pos, _quat, _scale);

    for (let i = 0; i < 3; i++) {
      _m4.multiplyMatrices(clampBaseMatrices[i]!, _m4b);
      for (let k = 0; k < clampArmInsts.length; k++) {
        clampArmInsts[k]!.setMatrixAt(i, _m4);
      }
      clampLedInst.setMatrixAt(i, _m4);
      const ledColor = evacuated
        ? AMBER_GOLD
        : doorsShouldOpen
          ? Math.sin(elapsed * 7 + i) > 0
            ? MINT
            : CYAN
          : state.podReady
            ? CYAN
            : AMBER;
      _color.setHex(ledColor);
      clampLedInst.setColorAt(i, _color);
    }
    for (let k = 0; k < clampArmInsts.length; k++) {
      clampArmInsts[k]!.instanceMatrix.needsUpdate = true;
    }
    clampLedInst.instanceMatrix.needsUpdate = true;
    if (clampLedInst.instanceColor) clampLedInst.instanceColor.needsUpdate = true;

    // Pod preparation progress bar (instanced north & south)
    const prepScale = Math.max(0.04, podPrep / 100);
    _quat.identity();
    _scale.set(prepScale, 1, 1);
    _pos.set(0, 2.52, 1.92);
    _m4.compose(_pos, _quat, _scale);
    podPrepBarInst.setMatrixAt(0, _m4);
    _pos.set(0, 2.52, -1.92);
    _m4.compose(_pos, _quat, _scale);
    podPrepBarInst.setMatrixAt(1, _m4);
    podPrepBarInst.instanceMatrix.needsUpdate = true;
    podPrepBarMat.color.setHex(evacuated || state.podReady ? MINT : CYAN);

    // 8 interior seats + yellow harness highlights (instanced!)
    const litSeats = evacuated || state.podReady ? 8 : Math.floor((podPrep / 100) * 8);
    for (let i = 0; i < 8; i++) {
      let seatHex: number;
      let harnessHex: number;
      if (evacuated) {
        seatHex = CYAN;
        harnessHex = AMBER_GOLD;
      } else if (doorsShouldOpen) {
        const wave = Math.sin(elapsed * 6 - i * 0.55) > -0.15;
        seatHex = wave ? MINT : CYAN;
        harnessHex = wave ? AMBER_GOLD : AMBER;
      } else if (i < litSeats) {
        seatHex = AMBER;
        harnessHex = AMBER_GOLD;
      } else {
        seatHex = OFF_DARK;
        harnessHex = 0xb87c0a;
      }
      _color.setHex(seatHex);
      podSeatLedInst.setColorAt(i * 2, _color);
      podSeatLedInst.setColorAt(i * 2 + 1, _color);
      _color.setHex(harnessHex);
      const hBase = i * 4;
      podHarnessInst.setColorAt(hBase, _color);
      podHarnessInst.setColorAt(hBase + 1, _color);
      podHarnessInst.setColorAt(hBase + 2, _color);
      podHarnessInst.setColorAt(hBase + 3, _color);
    }
    if (podSeatLedInst.instanceColor) podSeatLedInst.instanceColor.needsUpdate = true;
    if (podHarnessInst.instanceColor) podHarnessInst.instanceColor.needsUpdate = true;

    // Thruster cones (mathematically clamped so min.y > 0 always!), launch lift & pooled launch steam
    if (evacuated) {
      podLiftOffset += (0.92 - podLiftOffset) * (1 - Math.exp(-2.1 * safeDt));
      podVessel.position.y = podLiftOffset + Math.sin(elapsed * 32) * 0.025;
      podCrownMat.color.setHex(MINT);
      cabinFloorGlowMat.color.setHex(CYAN);
      cabinWallStripMat.color.setHex(AMBER_GOLD);
      rampStripMat.color.setHex(MINT);

      thrusterGroup.visible = true;
      thrusterOuterMat.opacity = 0.72 + Math.sin(elapsed * 22) * 0.2;
      thrusterCoreMat.opacity = 0.85 + Math.cos(elapsed * 28) * 0.15;
      const liftScale = Math.min(1, 0.2 + podLiftOffset * 1.4);
      const maxSafeJetScale = Math.max(0.08, (podVessel.position.y + 0.1) / 0.68);
      for (let i = 0; i < 8; i++) {
        const a = (i * TAU) / 8;
        const jetY = Math.min(maxSafeJetScale, liftScale * (0.92 + Math.sin(elapsed * 38 + i * 1.1) * 0.18));
        _pos.set(Math.sin(a) * 1.42, 0.14, Math.cos(a) * 1.42);
        _euler.set(0, a, 0);
        _quat.setFromEuler(_euler);
        _scale.set(1, jetY, 1);
        _m4.compose(_pos, _quat, _scale);
        thrusterOuterInst.setMatrixAt(i, _m4);
        thrusterCoreInst.setMatrixAt(i, _m4);
      }
      thrusterOuterInst.instanceMatrix.needsUpdate = true;
      thrusterCoreInst.instanceMatrix.needsUpdate = true;

      // Billowing 3D White Launch Steam via unified worldSteam pool (guaranteed above floor!)
      for (let i = 0; i < 28; i++) {
        const u = (elapsed * launchSpeeds[i]! + launchPhases[i]!) % 1;
        const rise = launchRises[i]!;
        const r = (1.55 + u * (1.85 + rise * 0.95)) * (3 / 4.8);
        const a = launchAngles[i]! + u * 0.22;
        const s = (0.45 + Math.sin(u * PI) * 1.45) * 1.35;
        const cool = i % 4 === 0;
        worldSteam.push(
          Math.sin(a) * r,
          0.26 + u * u * (0.55 + rise * 1.15),
          15 + Math.cos(a) * r,
          s,
          s * 0.72,
          s,
          u * 2.4,
          a + u * 3.1,
          u * 1.5,
          cool ? 0.86 : 0.97,
          cool ? 0.96 : 0.98,
          1.0,
          0.82 * (1 - u * u),
        );
      }

      podGlowMat.color.setHex(AMBER_GOLD);
      podGlowMat.opacity = 0.56 + Math.sin(elapsed * 14) * 0.16;
    } else {
      podLiftOffset += (0 - podLiftOffset) * (1 - Math.exp(-6 * safeDt));
      podVessel.position.y = podLiftOffset;
      thrusterGroup.visible = false;

      if (doorsShouldOpen) {
        podCrownMat.color.setHex(Math.sin(elapsed * 7) > 0 ? MINT : CYAN);
        cabinFloorGlowMat.color.setHex(MINT);
        cabinWallStripMat.color.setHex(MINT);
        rampStripMat.color.setHex(MINT);
        podGlowMat.color.setHex(MINT);
        podGlowMat.opacity = 0.36 + Math.sin(elapsed * 5) * 0.12;
      } else {
        podCrownMat.color.setHex(state.podReady ? CYAN : AMBER);
        cabinFloorGlowMat.color.setHex(state.podReady ? 0x174854 : OFF_DARK);
        cabinWallStripMat.color.setHex(state.podReady ? CYAN : AMBER);
        rampStripMat.color.setHex(state.podReady ? CYAN : AMBER);
        podGlowMat.color.setHex(CYAN);
        podGlowMat.opacity = 0.14 + (podPrep / 100) * 0.14;
      }
    }

    // 5b. Sweeping Radar Dish in 06 BASINÇ ODASI
    const radarUrgent = Boolean(state.missingFuseRadarVisible) || (state.activeFaultCount ?? 0) > 0;
    const radarSpeed = radarUrgent ? 3.5 : state.phase === "hearing" ? 2.2 : 1.25;
    radarAngle = (radarAngle + safeDt * radarSpeed) % TAU;
    radarTurret.rotation.y = radarAngle;
    const radarHex = radarUrgent
      ? Math.sin(elapsed * 14) > 0
        ? CRIMSON
        : AMBER_GOLD
      : state.phase === "hearing"
        ? AMBER
        : CYAN;
    radarSweepMat.color.setHex(radarHex);
    radarSweepMat.opacity = radarUrgent ? 0.52 + Math.sin(elapsed * 10) * 0.18 : 0.38;
    radarTipMat.color.setHex(radarHex);

    // 6. Update Interactive Highlight Ring around nearestStationId (O(1) reach lookup)
    const targetStation = nearestStationId ? stationLookup.get(nearestStationId) : undefined;
    if (targetStation) {
      highlightGroup.visible = true;
      highlightGroup.position.set(targetStation.x, 0, targetStation.z);
      const reach = stationReachLookup.get(targetStation.id) ?? 1;
      highlightGroup.scale.set(reach, 1, reach);

      const accentHex =
        targetStation.id === "pod" && state.podReady
          ? MINT
          : targetStation.id === "reactor" || targetStation.id.startsWith("fuse")
            ? CRIMSON
            : targetStation.id === "pump" ||
                targetStation.id === "lever" ||
                targetStation.id === "cart-east" ||
                targetStation.id === "brake-east"
              ? AMBER
              : CYAN;

      hlOuterMat.color.setHex(accentHex);
      hlPulseMat.color.setHex(accentHex);

      const wave = (elapsed * 1.35) % 1;
      const pulseScale = 0.78 + wave * 0.62;
      hlPulseRing.scale.set(pulseScale, pulseScale, 1);
      hlPulseMat.opacity = (1 - wave) * 0.68;

      const outerScale = 1 + Math.sin(elapsed * 6) * 0.045;
      hlOuterRing.scale.set(outerScale, outerScale, 1);
      hlOuterMat.opacity = 0.75 + Math.sin(elapsed * 6) * 0.2;
      hlSpinner.rotation.y = elapsed * 1.4;
    } else {
      highlightGroup.visible = false;
    }

    // 7. Update Phase 2 Sabotage World FX (with pooled steam & fault sparks!)
    const airA = (state.airlockADelayRemaining ?? 0) > 0;
    airlockABeams.group.visible = airA;
    if (airA) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 16);
      const flick = Math.sin(elapsed * 33) > -0.3;
      airlockABeams.beamMat.color.setHex(flick ? (pulse > 0.4 ? CRIMSON : AMBER) : 0x7c0e18);
      airlockABeams.fieldMat.opacity = 0.16 + pulse * 0.22;
      airlockABeams.haloMat.opacity = 0.32 + pulse * 0.32;
      for (let i = 0; i < 4; i++) {
        const phase = (elapsed * 2.4 + i * 0.25) % 1;
        const doorZ = i % 2 === 0 ? 6.5 : 9.5;
        const sideSign = i < 2 ? -1 : 1;
        const s = 0.28 + phase * 0.9;
        worldSteam.push(
          -12 + sideSign * (0.95 - phase * 0.3),
          1.45 - phase * 0.55,
          doorZ,
          s,
          s,
          s,
          phase * 1.5,
          i,
          0,
          0.98,
          0.86,
          0.86,
          (1 - phase) * 0.65,
        );
      }
    }

    const airB = (state.airlockBDelayRemaining ?? 0) > 0;
    airlockBBeams.group.visible = airB;
    if (airB) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 16 + 1.2);
      const flick = Math.sin(elapsed * 33 + 0.8) > -0.3;
      airlockBBeams.beamMat.color.setHex(flick ? (pulse > 0.4 ? CRIMSON : AMBER) : 0x7c0e18);
      airlockBBeams.fieldMat.opacity = 0.16 + pulse * 0.22;
      airlockBBeams.haloMat.opacity = 0.32 + pulse * 0.32;
      for (let i = 0; i < 4; i++) {
        const phase = (elapsed * 2.4 + i * 0.25 + 0.1) % 1;
        const doorZ = i % 2 === 0 ? 6.5 : 9.5;
        const sideSign = i < 2 ? -1 : 1;
        const s = 0.28 + phase * 0.9;
        worldSteam.push(
          12 + sideSign * (0.95 - phase * 0.3),
          1.45 - phase * 0.55,
          doorZ,
          s,
          s,
          s,
          phase * 1.5,
          i,
          0,
          0.98,
          0.86,
          0.86,
          (1 - phase) * 0.65,
        );
      }
    }

    const busFault = (state.powerBusRerouteRemaining ?? 0) > 0;
    busFaultGroup.visible = busFault;
    if (busFault) {
      const flicker = Math.sin(elapsed * 37) * Math.cos(elapsed * 23);
      busHaloMat.color.setHex(flicker > -0.2 ? AMBER : CRIMSON);
      busHaloMat.opacity = 0.28 + Math.abs(flicker) * 0.48;
      // 6 jagged electric bus arcs + 8 flying fault sparks via pooled faultSparks!
      for (let i = 0; i < 6; i++) {
        faultSparks.push(
          16 + (i - 2.5) * 0.2,
          1.15 + (i % 3) * 0.18,
          -15.4,
          (0.65 + Math.abs(Math.sin(elapsed * 28 + i)) * 0.9) * 3.1,
          0.42,
          0.42,
          0,
          Math.cos(elapsed * 31 + i * 1.9) * 0.6,
          Math.sin(elapsed * 42 + i * 2.3) * 0.75,
          flicker > 0 ? AMBER_GOLD : CRIMSON,
        );
      }
      for (let i = 0; i < 8; i++) {
        const p = (elapsed * 3.8 + i / 8) % 1;
        const angle = i * 2.4 + elapsed * 5.2;
        const sc = Math.max(0.08, 1 - p) * 1.25;
        faultSparks.push(
          16 + Math.cos(angle) * (0.25 + p * 0.95),
          1.35 + p * 0.65 - p * p * 1.15,
          -15.4 + Math.sin(angle) * (0.25 + p * 0.85),
          sc,
          sc,
          sc,
          angle,
          p * 4,
          0,
          i % 2 === 0 ? CRIMSON : AMBER_GOLD,
        );
      }
      // Subtle electrical ozone smoke puffs rising off 04 ŞALT coils
      for (let i = 0; i < 4; i++) {
        const phase = (elapsed * 1.9 + i * 0.25) % 1;
        const s = 0.26 + phase * 0.82;
        worldSteam.push(
          16 + (i % 2 === 0 ? -0.58 : 0.58) + Math.sin(phase * 6 + i) * 0.15,
          1.42 + phase * 0.95,
          -15.4,
          s,
          s,
          s,
          phase,
          i,
          0,
          0.85,
          0.62,
          0.48,
          (1 - phase) * 0.52,
        );
      }
    }

    const radarVisible = Boolean(state.missingFuseRadarVisible);
    fuseRadarGroup.visible = radarVisible;
    if (radarVisible) {
      fuseRadarGroup.position.set(state.missingFuseRadarX ?? 0, 0, state.missingFuseRadarZ ?? 0);
      const corePulse = 1 + Math.sin(elapsed * 12) * 0.1;
      radarCoreRing.scale.set(corePulse, corePulse, 1);
      radarPillarMat.opacity = 0.16 + Math.abs(Math.sin(elapsed * 8)) * 0.18;
      for (let i = 0; i < radarWaves.length; i++) {
        const wave = (elapsed * 1.15 + i * 0.5) % 1;
        const s = 0.55 + wave * 3.1;
        radarWaves[i]!.scale.set(s, s, 1);
        radarWaveMats[i]!.opacity = (1 - wave) * 0.85;
      }
    }

    const pulledStation =
      state.blackoutActive && state.missingFuseStationId
        ? stationLookup.get(state.missingFuseStationId)
        : undefined;
    pulledFuseGroup.visible = Boolean(pulledStation);
    if (pulledStation) {
      pulledFuseGroup.position.set(pulledStation.x, 0, pulledStation.z);
      const s = 0.95 + Math.sin(elapsed * 14) * 0.14;
      const fuseFlick = Math.sin(elapsed * 27) > -0.25;
      pulledFuseRing.scale.set(s, s, 1);
      pulledFuseMat.color.setHex(fuseFlick ? CRIMSON : AMBER);
      pulledFuseMat.opacity = 0.5 + Math.abs(Math.sin(elapsed * 14)) * 0.45;
      pulledFuseHaloMat.color.setHex(fuseFlick ? CRIMSON : AMBER);
      pulledFuseHaloMat.opacity = 0.28 + Math.abs(Math.sin(elapsed * 18)) * 0.35;

      // Fault sparks & smoke wisps right at the empty fuse socket
      for (let i = 0; i < 5; i++) {
        const p = (elapsed * 3.5 + i * 0.2) % 1;
        const a = i * 1.9 + elapsed * 4.8;
        const sc = Math.max(0.08, 1 - p) * 1.1;
        faultSparks.push(
          pulledStation.x + Math.cos(a) * (0.08 + p * 0.55),
          0.92 + p * 0.48 - p * p * 0.85,
          pulledStation.z + Math.sin(a) * (0.08 + p * 0.55),
          sc,
          sc * 1.4,
          sc,
          a,
          p * 4,
          0,
          i % 2 === 0 ? CRIMSON : AMBER_GOLD,
        );
      }
      for (let i = 0; i < 3; i++) {
        const phase = (elapsed * 1.8 + i / 3) % 1;
        const sc = 0.22 + phase * 0.65;
        worldSteam.push(
          pulledStation.x + Math.sin(phase * 5 + i) * 0.12,
          0.98 + phase * 0.78,
          pulledStation.z + Math.cos(phase * 5 + i) * 0.12,
          sc,
          sc,
          sc,
          phase,
          i,
          0,
          0.92,
          0.55,
          0.45,
          (1 - phase) * 0.48,
        );
      }
    }

    // 8. Update Phase 3 World Cues (Yellow Protocol Lever Pillar + Cyan Rail Aura)
    const leverAlertActive = (state.hearingRequestRemaining ?? 0) > 0 || state.phase === "hearing";
    leverAlertGroup.visible = leverAlertActive;
    if (leverAlertActive) {
      const isHearing = state.phase === "hearing";
      const speed = isHearing ? 1.85 : 1.25;
      const wave = (elapsed * speed) % 1;
      const pulseScale = 0.72 + wave * 1.45;
      leverPulseRing.scale.set(pulseScale, pulseScale, 1);
      leverPulseMat.opacity = (1 - wave) * 0.85;

      const breath = 0.5 + 0.5 * Math.sin(elapsed * (isHearing ? 11 : 7));
      const outerScale = 0.98 + breath * 0.1;
      leverOuterRing.scale.set(outerScale, outerScale, 1);
      leverOuterMat.color.setHex(isHearing && breath > 0.55 ? AMBER_GOLD : AMBER);
      leverOuterMat.opacity = 0.65 + breath * 0.3;
      leverFlareMat.opacity = 0.34 + breath * 0.34;
      leverPillarMat.opacity = 0.16 + breath * 0.2;
    }

    const lineProtLeft = state.lineProtectionRemaining ?? 0;
    railProtectGroup.visible = lineProtLeft > 0;
    if (lineProtLeft > 0) {
      const expiring = lineProtLeft <= 5;
      const rate = expiring ? 14 : 4.2;
      const wave = 0.5 + 0.5 * Math.sin(elapsed * rate);
      railProtectStripMat.opacity = expiring ? 0.32 + wave * 0.62 : 0.52 + wave * 0.34;
      railProtectWashMat.opacity = expiring ? 0.08 + wave * 0.18 : 0.11 + wave * 0.1;
    }

    // 9. Step pooled [E] Work Sparks & Completion Burst motes (zero-GC!)
    if (activeWorkWorking && activeWorkStationId) {
      const st = stationLookup.get(activeWorkStationId);
      if (st) {
        wsEmitAcc += safeDt * 26;
        getStationWorkOrigin(st.id, st.x, st.z, activeWorkFirstPerson, _pos);
        const ox = _pos.x;
        const oy = _pos.y;
        const oz = _pos.z;
        const cyanStation = st.id === "bank" || st.id === "radar" || st.id === "cart-west" || st.id === "pod";
        while (wsEmitAcc >= 1) {
          wsEmitAcc -= 1;
          const ang = nextWorkRand() * TAU;
          const spd = 0.75 + nextWorkRand() * 1.35;
          const vy = 1.05 + nextWorkRand() * 1.45;
          const life = 0.28 + nextWorkRand() * 0.26;
          const r = nextWorkRand();
          const sparkHex = r < 0.2 ? 0xfff3d1 : cyanStation && r > 0.55 ? CYAN : AMBER_GOLD;
          spawnWorkSpark(
            ox + (nextWorkRand() - 0.5) * 0.24,
            oy + (nextWorkRand() - 0.5) * 0.12,
            oz + (nextWorkRand() - 0.5) * 0.24,
            Math.cos(ang) * spd,
            vy,
            Math.sin(ang) * spd,
            life,
            sparkHex,
          );
        }
      }
    } else {
      wsEmitAcc = 0;
    }

    workSparks.beginFrame();
    for (let i = 0; i < WORK_SPARK_COUNT; i++) {
      const life = wsLife[i]!;
      if (life <= 0) continue;
      const age = wsAge[i]! + safeDt;
      if (age >= life) {
        wsLife[i] = 0;
        continue;
      }
      wsAge[i] = age;
      wsVy[i] = wsVy[i]! - 6.8 * safeDt;
      let nx = wsPx[i]! + wsVx[i]! * safeDt;
      let ny = wsPy[i]! + wsVy[i]! * safeDt;
      let nz = wsPz[i]! + wsVz[i]! * safeDt;
      if (ny < 0.06) {
        ny = 0.06;
        wsVy[i] = Math.abs(wsVy[i]!) * 0.34;
        wsVx[i] = wsVx[i]! * 0.72;
        wsVz[i] = wsVz[i]! * 0.72;
      }
      wsPx[i] = nx;
      wsPy[i] = ny;
      wsPz[i] = nz;

      const t = 1 - age / life;
      const vx = wsVx[i]!;
      const vy = wsVy[i]!;
      const vz = wsVz[i]!;
      const speed = Math.hypot(vx, vy, vz);
      const streak = 0.65 + Math.min(2.4, speed * 0.72);
      const thickness = 0.42 + t * 0.58;
      if (speed > 0.05) {
        _dir.set(vx / speed, vy / speed, vz / speed);
        _quat.setFromUnitVectors(_yAxis, _dir);
        _euler.setFromQuaternion(_quat);
      } else {
        _euler.set(0, 0, 0);
      }
      workSparks.push(nx, ny, nz, thickness * 0.55, streak * t, thickness * 0.55, _euler.x, _euler.y, _euler.z, wsHex[i]!);
    }
    workSparks.endFrame();

    worldSteam.endFrame();
    faultSparks.endFrame();
  }

  function setActiveStationFeedback(
    stationId: string | null,
    progress01: number,
    working: boolean,
    completedPulse: number,
    firstPerson = false,
  ): void {
    activeWorkStationId = stationId;
    activeWorkWorking = working;
    activeWorkFirstPerson = firstPerson;

    const station = stationId ? stationLookup.get(stationId) : undefined;
    const burst = completedPulse > 0;

    // Trigger crisp radial emerald/cyan completion spark burst on rising edge of completedPulse
    if (station && burst && completedPulse > lastCompletedPulse + 0.15) {
      getStationWorkOrigin(station.id, station.x, station.z, firstPerson, _pos);
      const ox = _pos.x;
      const oy = firstPerson ? 1.16 : 0.36;
      const oz = _pos.z;
      for (let i = 0; i < 14; i++) {
        const ang = (i * TAU) / 14 + (nextWorkRand() - 0.5) * 0.18;
        const spd = 1.65 + nextWorkRand() * 1.1;
        spawnWorkSpark(
          ox + Math.cos(ang) * 0.25,
          oy,
          oz + Math.sin(ang) * 0.25,
          Math.cos(ang) * spd,
          1.35 + nextWorkRand() * 1.25,
          Math.sin(ang) * spd,
          0.38 + nextWorkRand() * 0.24,
          i % 2 === 0 ? MINT : CYAN,
        );
      }
    }
    lastCompletedPulse = completedPulse;

    feedback.visible = !!station && (working || burst);
    if (!station || !feedback.visible) {
      completionFlash.visible = false;
      return;
    }

    highlightGroup.visible = false;
    const reach = stationReachLookup.get(station.id) ?? 1;
    const scale = reach * (burst ? 1 + 0.65 * (1 - completedPulse ** 2) : 1);
    feedback.position.set(station.x, firstPerson ? 1.15 : 0.15, station.z);
    feedback.scale.setScalar(scale);

    track.visible = !burst;
    track.material.color.setHex(CYAN);
    track.material.opacity = 0.22;

    const count = burst ? segments : Math.max(1, Math.round(Math.min(1, progress01) * segments));
    arc.geometry.setDrawRange(0, count * 6);
    glow.geometry.setDrawRange(0, count * 6);
    arc.material.color.setHex(burst ? MINT : AMBER);
    glow.material.color.setHex(burst ? MINT : CYAN);
    arc.material.opacity = burst ? completedPulse : 1;
    glow.material.opacity = burst ? completedPulse * 0.58 : 0.3 + 0.15 * Math.sin(elapsed * 9);

    completionFlash.visible = burst;
    if (burst) {
      completionFlashMat.color.setHex(completedPulse > 0.55 ? MINT : CYAN);
      completionFlashMat.opacity = completedPulse * 0.52;
    }
  }

  return { root, update, setActiveStationFeedback };
}
