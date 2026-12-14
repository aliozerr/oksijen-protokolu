import * as T from "three";

export interface PbrTextureSet {
  readonly map: T.CanvasTexture;
  readonly roughnessMap: T.CanvasTexture;
  readonly bumpMap: T.CanvasTexture;
}

export interface BunkerTextureKit {
  readonly concretePbr: PbrTextureSet | null;
  readonly wallPanelPbr: PbrTextureSet | null;
  readonly brushedSteelPbr: PbrTextureSet | null;
  readonly gratePbr: PbrTextureSet | null;
  readonly hazardStripePbr: PbrTextureSet | null;
  readonly glassFrameMap: T.CanvasTexture | null;
}

const ANISOTROPY = 4;

/** Deterministic LCG PRNG so generated textures never flicker between runs. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Seamless tileable 2D value noise on a periodic integer grid. */
function makePeriodicNoise(gridSize: number, seed: number): (u: number, v: number) => number {
  const rng = makeRng(seed);
  const grid = new Float32Array(gridSize * gridSize);
  for (let i = 0; i < grid.length; i++) grid[i] = rng();
  const sample = (gx: number, gy: number) => {
    const x = ((gx % gridSize) + gridSize) % gridSize;
    const y = ((gy % gridSize) + gridSize) % gridSize;
    return grid[y * gridSize + x]!;
  };
  return (u: number, v: number) => {
    const fx = u * gridSize;
    const fy = v * gridSize;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const n00 = sample(x0, y0);
    const n10 = sample(x0 + 1, y0);
    const n01 = sample(x0, y0 + 1);
    const n11 = sample(x0 + 1, y0 + 1);
    const nx0 = n00 + (n10 - n00) * sx;
    const nx1 = n01 + (n11 - n01) * sx;
    return nx0 + (nx1 - nx0) * sy;
  };
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/** Headless-safe canvas surface factory; returns null in Node/SSR without 2D canvas. */
function createSurface(width: number, height: number): CanvasRenderingContext2D | null {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return null;
  }
  const canvas = document.createElement("canvas");
  if (!canvas || typeof canvas.getContext !== "function") return null;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  return ctx;
}

function finalizeTexture(canvas: HTMLCanvasElement, isColor: boolean): T.CanvasTexture {
  const tex = new T.CanvasTexture(canvas);
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.anisotropy = ANISOTROPY;
  tex.colorSpace = isColor ? T.SRGBColorSpace : T.NoColorSpace;
  tex.userData.shared = true;
  tex.needsUpdate = true;
  return tex;
}

function writeGrayCanvas(size: number, values: Uint8ClampedArray): HTMLCanvasElement | null {
  const ctx = createSurface(size, size);
  if (!ctx) return null;
  if (typeof ctx.createImageData === "function" && typeof ctx.putImageData === "function") {
    const img = ctx.createImageData(size, size);
    const dst = img.data;
    for (let i = 0, p = 0; i < values.length; i++, p += 4) {
      const g = values[i]!;
      dst[p] = g;
      dst[p + 1] = g;
      dst[p + 2] = g;
      dst[p + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  return ctx.canvas;
}

// =============================================================================
// 1. Concrete PBR (256x256): poured concrete, expansion joints, damp sheen
// =============================================================================
let cachedConcrete: PbrTextureSet | null | undefined;

export function concretePbr(): PbrTextureSet | null {
  if (cachedConcrete !== undefined) return cachedConcrete;
  const size = 256;
  const albedoCtx = createSurface(size, size);
  if (!albedoCtx) {
    cachedConcrete = null;
    return null;
  }

  const nLow = makePeriodicNoise(8, 1013);
  const nMid = makePeriodicNoise(24, 2027);
  const nHigh = makePeriodicNoise(64, 3037);
  const nDamp = makePeriodicNoise(6, 4049);
  const rng = makeRng(5051);

  const roughBuf = new Uint8ClampedArray(size * size);
  const bumpBuf = new Uint8ClampedArray(size * size);

  const hasImageData =
    typeof albedoCtx.createImageData === "function" && typeof albedoCtx.putImageData === "function";
  const img = hasImageData ? albedoCtx.createImageData(size, size) : null;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const tileY = y % 128;
    const distY = Math.min(tileY, 128 - tileY);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const tileX = x % 128;
      const distX = Math.min(tileX, 128 - tileX);
      const idx = y * size + x;

      const fbm = nLow(u, v) * 0.5 + nMid(u, v) * 0.32 + nHigh(u, v) * 0.18;
      const speck = (rng() - 0.5) * 14;

      // Subtle corner wear/patina near expansion joint intersections
      const cornerDist = Math.hypot(distX, distY);
      const cornerPatina = cornerDist < 22 ? (1 - cornerDist / 22) * 16 : 0;

      // Expansion tile joints (2x2 seamless concrete slabs)
      const onJoint = distX <= 1 || distY <= 1;
      const onBevel = !onJoint && (tileX === 2 || tileY === 2);

      // Subtle damp sheen spots (low frequency patches)
      const dampVal = nDamp(u, v);
      const dampFactor = dampVal > 0.67 ? Math.min(1, (dampVal - 0.67) / 0.22) : 0;

      // Neutral-bright poured concrete albedo so multiplying by material tint preserves V4 palette
      let base = 204 + (fbm - 0.5) * 34 + speck - cornerPatina - dampFactor * 14;
      if (onJoint) base -= 56;
      else if (onBevel) base += 12;

      const r = clampByte(base - 3);
      const g = clampByte(base);
      const b = clampByte(base + 4);
      if (img) {
        const p = idx * 4;
        img.data[p] = r;
        img.data[p + 1] = g;
        img.data[p + 2] = b;
        img.data[p + 3] = 255;
      }

      // Roughness: matte 0.78-0.94 (199-240), dipping subtly to ~0.58-0.68 in damp spots
      let rough = 0.8 + (1 - fbm) * 0.13 + (rng() - 0.5) * 0.03;
      if (dampFactor > 0) rough -= dampFactor * 0.21;
      if (onJoint) rough = 0.95;
      roughBuf[idx] = clampByte(rough * 255);

      // Bump: concrete grain + recessed expansion joints + crisp micro-bevel
      let bump = 148 + (fbm - 0.5) * 38 + speck * 0.9;
      if (onJoint) bump = 42;
      else if (onBevel) bump = 178;
      bumpBuf[idx] = clampByte(bump);
    }
  }

  if (img) albedoCtx.putImageData(img, 0, 0);

  // Subtle hairline aggregate cracks / trowel marks
  albedoCtx.strokeStyle = "rgba(32, 42, 48, 0.12)";
  albedoCtx.lineWidth = 1;
  for (let i = 0; i < 18; i++) {
    const sx = rng() * size;
    const sy = rng() * size;
    const len = 8 + rng() * 26;
    const ang = rng() * Math.PI * 2;
    albedoCtx.beginPath();
    albedoCtx.moveTo(sx, sy);
    albedoCtx.lineTo(sx + Math.cos(ang) * len, sy + Math.sin(ang) * len);
    albedoCtx.stroke();
  }

  const roughCanvas = writeGrayCanvas(size, roughBuf);
  const bumpCanvas = writeGrayCanvas(size, bumpBuf);
  if (!roughCanvas || !bumpCanvas) {
    cachedConcrete = null;
    return null;
  }

  cachedConcrete = {
    map: finalizeTexture(albedoCtx.canvas, true),
    roughnessMap: finalizeTexture(roughCanvas, false),
    bumpMap: finalizeTexture(bumpCanvas, false),
  };
  return cachedConcrete;
}

// =============================================================================
// 2. Wall Panel PBR (256x256): precast cladding, seams, rivets, lower grime
// =============================================================================
let cachedWallPanel: PbrTextureSet | null | undefined;

export function wallPanelPbr(): PbrTextureSet | null {
  if (cachedWallPanel !== undefined) return cachedWallPanel;
  const size = 256;
  const albedoCtx = createSurface(size, size);
  if (!albedoCtx) {
    cachedWallPanel = null;
    return null;
  }

  const nLow = makePeriodicNoise(8, 6067);
  const nMid = makePeriodicNoise(24, 7079);
  const nHigh = makePeriodicNoise(64, 8081);
  const rng = makeRng(9091);

  const roughBuf = new Uint8ClampedArray(size * size);
  const bumpBuf = new Uint8ClampedArray(size * size);
  const hasImageData =
    typeof albedoCtx.createImageData === "function" && typeof albedoCtx.putImageData === "function";
  const img = hasImageData ? albedoCtx.createImageData(size, size) : null;

  // Rivet positions along precast steel-reinforced panel edges
  const rivetXs = [12, 116, 140, 244];
  const rivetYs = [22, 92, 164, 232];

  for (let y = 0; y < size; y++) {
    const v = y / size;
    // Architectural vertical lighting wash + lower-wall grime gradient
    const topShadow = v < 0.09 ? (1 - v / 0.09) * 34 : 0;
    const lowerGrime = v > 0.66 ? ((v - 0.66) / 0.34) ** 1.45 * 92 : 0;
    const horzSeam = Math.abs(y - 128) <= 1;
    const horzBevel = y === 130;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const panelX = x % 128;
      const vertSeam = panelX <= 1 || panelX === 127;
      const vertBevel = panelX === 2;

      const fbm = nLow(u, v) * 0.48 + nMid(u, v) * 0.34 + nHigh(u, v) * 0.18;
      const fine = (rng() - 0.5) * 11;

      // Subtle vertical weather/condensation streaks in lower half
      const streak = nLow(u * 4, v * 0.5) > 0.64 && v > 0.52 ? (v - 0.52) * 26 : 0;

      let base = 224 + (fbm - 0.5) * 24 + fine - topShadow - lowerGrime - streak;
      let rough = 0.78 + (1 - fbm) * 0.12 + (v > 0.7 ? (v - 0.7) * 0.25 : 0);
      let bump = 148 + (fbm - 0.5) * 28 + fine * 0.7;

      if (vertSeam) {
        base -= 62;
        rough = 0.92;
        bump = 34;
      } else if (vertBevel) {
        base += 14;
        rough -= 0.08;
        bump = 176;
      }

      if (horzSeam) {
        base -= 40;
        rough = Math.max(rough, 0.89);
        bump = Math.min(bump, 68);
      } else if (horzBevel) {
        base += 9;
        bump = Math.max(bump, 166);
      }

      // Check proximity to nearest rivet
      for (let ri = 0; ri < rivetXs.length; ri++) {
        const dx = x - rivetXs[ri]!;
        if (Math.abs(dx) > 4) continue;
        for (let rj = 0; rj < rivetYs.length; rj++) {
          const dy = y - rivetYs[rj]!;
          const d2 = dx * dx + dy * dy;
          if (d2 <= 12) {
            if (d2 <= 4.5) {
              // Raised metallic rivet head (top-left catchlight)
              base += dy < 0 ? 22 : -10;
              rough = 0.48;
              bump = 224;
            } else {
              // Recessed rivet collar
              base -= 34;
              rough = 0.84;
              bump = 78;
            }
          }
        }
      }

      if (img) {
        const p = idx * 4;
        img.data[p] = clampByte(base - 2);
        img.data[p + 1] = clampByte(base);
        img.data[p + 2] = clampByte(base + 3);
        img.data[p + 3] = 255;
      }
      roughBuf[idx] = clampByte(rough * 255);
      bumpBuf[idx] = clampByte(bump);
    }
  }

  if (img) albedoCtx.putImageData(img, 0, 0);

  const roughCanvas = writeGrayCanvas(size, roughBuf);
  const bumpCanvas = writeGrayCanvas(size, bumpBuf);
  if (!roughCanvas || !bumpCanvas) {
    cachedWallPanel = null;
    return null;
  }

  cachedWallPanel = {
    map: finalizeTexture(albedoCtx.canvas, true),
    roughnessMap: finalizeTexture(roughCanvas, false),
    bumpMap: finalizeTexture(bumpCanvas, false),
  };
  return cachedWallPanel;
}

// =============================================================================
// 3. Brushed Steel PBR (256x256): anisotropic brushed gunmetal, seams, bolts
// =============================================================================
let cachedBrushedSteel: PbrTextureSet | null | undefined;

export function brushedSteelPbr(): PbrTextureSet | null {
  if (cachedBrushedSteel !== undefined) return cachedBrushedSteel;
  const size = 256;
  const albedoCtx = createSurface(size, size);
  if (!albedoCtx) {
    cachedBrushedSteel = null;
    return null;
  }

  const nRow = makePeriodicNoise(64, 1103);
  const nBroad = makePeriodicNoise(8, 2207);
  const nFine = makePeriodicNoise(32, 3307);
  const rng = makeRng(4409);

  const roughBuf = new Uint8ClampedArray(size * size);
  const bumpBuf = new Uint8ClampedArray(size * size);
  const hasImageData =
    typeof albedoCtx.createImageData === "function" && typeof albedoCtx.putImageData === "function";
  const img = hasImageData ? albedoCtx.createImageData(size, size) : null;

  // Precompute directional row brush intensities for authentic milled steel grain
  const rowGrain = new Float32Array(size);
  for (let y = 0; y < size; y++) {
    rowGrain[y] = (rng() - 0.5) * 18 + (nRow(0.1, y / size) - 0.5) * 14;
  }

  const boltXs = [14, 118, 138, 242];
  const boltYs = [14, 118, 138, 242];

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const py = y % 128;
    const seamY = py <= 1 || py === 127;
    const edgeWearY = !seamY && (py === 2 || py === 126);
    const rg = rowGrain[y]!;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const px = x % 128;
      const seamX = px <= 1 || px === 127;
      const edgeWearX = !seamX && (px === 2 || px === 126);

      // Stretched horizontal brush streak
      const brush = nFine(u * 0.25, v * 2.5) * 20 - 10;
      const oilPatch = nBroad(u, v);

      // Neutral-bright steel albedo so tinted materials (STEEL, STEEL_BRIGHT, GRAPHITE) keep true colors
      let base = 216 + rg * 0.72 + brush + (oilPatch - 0.5) * 18;
      // Metallic roughness target: 0.35-0.65 (89-166)
      let rough = 0.45 + (1 - oilPatch) * 0.16 - rg * 0.0022 + (rng() - 0.5) * 0.025;
      let bump = 148 + rg * 0.9 + brush * 0.65;

      if (seamX || seamY) {
        base -= 68;
        rough = 0.65;
        bump = 44;
      } else if (edgeWearX || edgeWearY) {
        base += 18;
        rough = 0.35;
        bump = 176;
      }

      // Bolted corners
      for (let bi = 0; bi < boltXs.length; bi++) {
        const dx = x - boltXs[bi]!;
        if (Math.abs(dx) > 4) continue;
        for (let bj = 0; bj < boltYs.length; bj++) {
          const dy = y - boltYs[bj]!;
          const d2 = dx * dx + dy * dy;
          if (d2 <= 13) {
            if (d2 <= 5) {
              base += dy <= 0 ? 24 : -8;
              rough = 0.36;
              bump = 232;
            } else {
              base -= 44;
              rough = 0.62;
              bump = 70;
            }
          }
        }
      }

      if (img) {
        const p = idx * 4;
        img.data[p] = clampByte(base - 3);
        img.data[p + 1] = clampByte(base);
        img.data[p + 2] = clampByte(base + 4);
        img.data[p + 3] = 255;
      }
      roughBuf[idx] = clampByte(Math.min(0.65, Math.max(0.35, rough)) * 255);
      bumpBuf[idx] = clampByte(bump);
    }
  }

  if (img) albedoCtx.putImageData(img, 0, 0);

  const roughCanvas = writeGrayCanvas(size, roughBuf);
  const bumpCanvas = writeGrayCanvas(size, bumpBuf);
  if (!roughCanvas || !bumpCanvas) {
    cachedBrushedSteel = null;
    return null;
  }

  cachedBrushedSteel = {
    map: finalizeTexture(albedoCtx.canvas, true),
    roughnessMap: finalizeTexture(roughCanvas, false),
    bumpMap: finalizeTexture(bumpCanvas, false),
  };
  return cachedBrushedSteel;
}

// =============================================================================
// 4. Industrial Floor Grate PBR (128x128): slotted diamond-tread metal grating
// =============================================================================
let cachedGrate: PbrTextureSet | null | undefined;

export function gratePbr(): PbrTextureSet | null {
  if (cachedGrate !== undefined) return cachedGrate;
  const size = 128;
  const albedoCtx = createSurface(size, size);
  if (!albedoCtx) {
    cachedGrate = null;
    return null;
  }

  const rng = makeRng(7717);
  const roughBuf = new Uint8ClampedArray(size * size);
  const bumpBuf = new Uint8ClampedArray(size * size);
  const hasImageData =
    typeof albedoCtx.createImageData === "function" && typeof albedoCtx.putImageData === "function";
  const img = hasImageData ? albedoCtx.createImageData(size, size) : null;

  // 4x4 slotted structural grate cells per 128x128 tile (32px cell pitch)
  const cell = 32;
  for (let y = 0; y < size; y++) {
    const cy = y % cell;
    for (let x = 0; x < size; x++) {
      const cx = x % cell;
      const idx = y * size + x;
      const noise = (rng() - 0.5) * 10;

      // Primary structural crossbars + internal recessed dual slots
      const isOuterBar = cx < 4 || cx >= cell - 4 || cy < 5 || cy >= cell - 5;
      const isMidRib = Math.abs(cx - cell / 2) <= 2;

      // Raised diamond tread bosses on bar intersections & ribs
      const dCorner = Math.abs(cx - 2) + Math.abs(cy - 2);
      const dMid = Math.abs(cx - 16) + Math.abs(cy - 2);
      const isDiamond =
        (isOuterBar && (dCorner < 4 || dMid < 4 || Math.abs(cx - 8) + Math.abs(cy - 29) < 3)) ||
        (isMidRib && Math.abs((cy % 10) - 5) < 2 && Math.abs(cx - 16) <= 1);

      let base: number;
      let rough: number;
      let bump: number;

      if (isOuterBar || isMidRib) {
        if (isDiamond) {
          base = 178 + noise;
          rough = 0.36;
          bump = 242;
        } else {
          // Slight bevel near slot edges
          const nearSlot = cx === 4 || cx === cell - 5 || cy === 5 || cy === cell - 6;
          base = (nearSlot ? 142 : 114) + noise;
          rough = nearSlot ? 0.44 : 0.56;
          bump = nearSlot ? 186 : 162;
        }
      } else {
        // Deep dark recessed slot void
        base = 20 + noise * 0.4;
        rough = 0.93;
        bump = 16;
      }

      if (img) {
        const p = idx * 4;
        img.data[p] = clampByte(base - 4);
        img.data[p + 1] = clampByte(base + 1);
        img.data[p + 2] = clampByte(base + 6);
        img.data[p + 3] = 255;
      }
      roughBuf[idx] = clampByte(rough * 255);
      bumpBuf[idx] = clampByte(bump);
    }
  }

  if (img) albedoCtx.putImageData(img, 0, 0);

  const roughCanvas = writeGrayCanvas(size, roughBuf);
  const bumpCanvas = writeGrayCanvas(size, bumpBuf);
  if (!roughCanvas || !bumpCanvas) {
    cachedGrate = null;
    return null;
  }

  cachedGrate = {
    map: finalizeTexture(albedoCtx.canvas, true),
    roughnessMap: finalizeTexture(roughCanvas, false),
    bumpMap: finalizeTexture(bumpCanvas, false),
  };
  return cachedGrate;
}

// =============================================================================
// 5. Hazard Stripe PBR (128x128): weathered amber/charcoal industrial stripes
// =============================================================================
let cachedHazard: PbrTextureSet | null | undefined;

export function hazardStripePbr(): PbrTextureSet | null {
  if (cachedHazard !== undefined) return cachedHazard;
  const size = 128;
  const albedoCtx = createSurface(size, size);
  if (!albedoCtx) {
    cachedHazard = null;
    return null;
  }

  const nWear = makePeriodicNoise(16, 8821);
  const nChip = makePeriodicNoise(48, 9923);
  const rng = makeRng(6619);

  const roughBuf = new Uint8ClampedArray(size * size);
  const bumpBuf = new Uint8ClampedArray(size * size);
  const hasImageData =
    typeof albedoCtx.createImageData === "function" && typeof albedoCtx.putImageData === "function";
  const img = hasImageData ? albedoCtx.createImageData(size, size) : null;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;

      // Exact periodic 45-degree repeating band (period = 32px, 4 cycles per 128px)
      const diag = (x + y) & 31;
      const edgeDist = Math.min(diag, Math.abs(diag - 16), 32 - diag);
      const isAmber = diag < 16;

      const wear = nWear(u, v);
      const chip = nChip(u, v);
      const grain = (rng() - 0.5) * 10;

      // Chipped paint along stripe boundaries & scattered wear specks
      const isChipped = (edgeDist <= 1 && chip > 0.62) || (wear > 0.78 && chip > 0.66);

      let r: number;
      let g: number;
      let b: number;
      let rough: number;
      let bump: number;

      if (isChipped) {
        // Exposed weathered primer/steel undercoat
        const steel = 92 + (wear - 0.5) * 24 + grain;
        r = steel - 4;
        g = steel + 2;
        b = steel + 7;
        rough = 0.84;
        bump = 96;
      } else if (isAmber) {
        // Weathered industrial safety amber
        const shade = 0.88 + wear * 0.16;
        r = 228 * shade + grain;
        g = 152 * shade + grain * 0.7;
        b = 20 * shade + grain * 0.3;
        rough = 0.58 + (1 - wear) * 0.14;
        bump = 160 + grain * 0.5;
      } else {
        // Matte charcoal stripe
        const shade = 0.85 + wear * 0.22;
        r = 26 * shade + grain * 0.5;
        g = 34 * shade + grain * 0.5;
        b = 41 * shade + grain * 0.5;
        rough = 0.66 + (1 - wear) * 0.12;
        bump = 138 + grain * 0.4;
      }

      if (img) {
        const p = idx * 4;
        img.data[p] = clampByte(r);
        img.data[p + 1] = clampByte(g);
        img.data[p + 2] = clampByte(b);
        img.data[p + 3] = 255;
      }
      roughBuf[idx] = clampByte(rough * 255);
      bumpBuf[idx] = clampByte(bump);
    }
  }

  if (img) albedoCtx.putImageData(img, 0, 0);

  const roughCanvas = writeGrayCanvas(size, roughBuf);
  const bumpCanvas = writeGrayCanvas(size, bumpBuf);
  if (!roughCanvas || !bumpCanvas) {
    cachedHazard = null;
    return null;
  }

  cachedHazard = {
    map: finalizeTexture(albedoCtx.canvas, true),
    roughnessMap: finalizeTexture(roughCanvas, false),
    bumpMap: finalizeTexture(bumpCanvas, false),
  };
  return cachedHazard;
}

// =============================================================================
// 6. Armored Glass Frame Map (128x128): interior framing rim & micro-scratches
// =============================================================================
let cachedGlassFrame: T.CanvasTexture | null | undefined;

export function glassFrameMap(): T.CanvasTexture | null {
  if (cachedGlassFrame !== undefined) return cachedGlassFrame;
  const size = 128;
  const ctx = createSurface(size, size);
  if (!ctx) {
    cachedGlassFrame = null;
    return null;
  }

  const rng = makeRng(31337);

  // Clean translucent-ready cyan-white glass interior keeping clear sightlines
  const diagGrad = ctx.createLinearGradient(0, 0, size, size);
  diagGrad.addColorStop(0, "#e6fbff");
  diagGrad.addColorStop(0.45, "#cff2fa");
  diagGrad.addColorStop(0.54, "#f4fdff");
  diagGrad.addColorStop(0.62, "#cbeefa");
  diagGrad.addColorStop(1, "#dff8ff");
  ctx.fillStyle = diagGrad;
  ctx.fillRect(0, 0, size, size);

  // Faint armored-glass internal reinforcement wire grid
  ctx.strokeStyle = "rgba(88, 170, 192, 0.14)";
  ctx.lineWidth = 1;
  for (let i = 24; i < size; i += 24) {
    ctx.beginPath();
    ctx.moveTo(0, i + 0.5);
    ctx.lineTo(size, i + 0.5);
    ctx.stroke();
  }

  // Subtle diagonal micro-scratches catching light
  ctx.strokeStyle = "rgba(255, 255, 255, 0.36)";
  ctx.lineWidth = 0.9;
  for (let i = 0; i < 11; i++) {
    const sx = 12 + rng() * (size - 24);
    const sy = 12 + rng() * (size - 24);
    const len = 8 + rng() * 20;
    const ang = -0.65 + (rng() - 0.5) * 0.45;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + Math.cos(ang) * len, sy + Math.sin(ang) * len);
    ctx.stroke();
  }

  // Interior armored-glass perimeter framing rim tint
  ctx.strokeStyle = "rgba(42, 92, 108, 0.58)";
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, size - 8, size - 8);

  ctx.strokeStyle = "rgba(182, 244, 255, 0.55)";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(8.5, 8.5, size - 17, size - 17);

  cachedGlassFrame = finalizeTexture(ctx.canvas, true);
  return cachedGlassFrame;
}

// =============================================================================
// Shared Tiled Texture Clone Cache (zero extra canvas memory, preserves shared flag)
// =============================================================================
const tiledCache = new WeakMap<T.CanvasTexture, Map<string, T.CanvasTexture>>();

export function tiledTexture(
  base: T.CanvasTexture,
  repeatX: number,
  repeatY: number,
): T.CanvasTexture {
  if (repeatX === 1 && repeatY === 1) return base;
  let byRepeat = tiledCache.get(base);
  if (!byRepeat) {
    byRepeat = new Map();
    tiledCache.set(base, byRepeat);
  }
  const key = `${repeatX.toFixed(3)}x${repeatY.toFixed(3)}`;
  let cloned = byRepeat.get(key);
  if (!cloned) {
    cloned = base.clone();
    cloned.source = base.source;
    cloned.wrapS = T.RepeatWrapping;
    cloned.wrapT = T.RepeatWrapping;
    cloned.repeat.set(repeatX, repeatY);
    cloned.anisotropy = ANISOTROPY;
    cloned.colorSpace = base.colorSpace;
    cloned.userData.shared = true;
    cloned.needsUpdate = true;
    byRepeat.set(key, cloned);
  }
  return cloned;
}

export function getBunkerTextures(): BunkerTextureKit {
  return {
    concretePbr: concretePbr(),
    wallPanelPbr: wallPanelPbr(),
    brushedSteelPbr: brushedSteelPbr(),
    gratePbr: gratePbr(),
    hazardStripePbr: hazardStripePbr(),
    glassFrameMap: glassFrameMap(),
  };
}
