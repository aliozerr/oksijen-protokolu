import * as T from "three";
import { sector07, solidMachineBarriers } from "@oksijen/shared";
import {
  brushedSteelPbr,
  concretePbr,
  glassFrameMap,
  gratePbr,
  hazardStripePbr,
  tiledTexture,
  wallPanelPbr,
} from "./textures";

// Astra Brutalist Industrial Palette (V4 Art-Book)
const AMBER = 0xffb000;
const AMBER_DIM = 0xb87614;
const CRIMSON = 0xff2a3c;
const CYAN = 0x38e8ff;
const STEEL = 0x455560;
const STEEL_BRIGHT = 0x6f828d;
const WALL_CONCRETE = 0x687780;
const GRAPHITE = 0x131a20;
const VOID_BLACK = 0x0b0e11;
const BAY_LIGHT: Record<string, number> = {
  "01": CRIMSON, "02": CYAN, "03": 0xff9b32, "04": 0xebca75,
  "05": 0x66c8ec, "06": AMBER, "07": 0xfba743, "08": 0x79cde9,
};

function canvasSurface(width: number, height: number): CanvasRenderingContext2D | null {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return null;
  }
  const canvas = document.createElement("canvas");
  if (!canvas || typeof canvas.getContext !== "function") return null;
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d");
}

function surfaceMap(ctx: CanvasRenderingContext2D, color = true): T.CanvasTexture {
  const texture = new T.CanvasTexture(ctx.canvas);
  texture.colorSpace = color ? T.SRGBColorSpace : T.NoColorSpace;
  texture.anisotropy = 4;
  texture.userData.shared = true;
  return texture;
}

function randomSequence(seed: number): () => number {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function markSharedGeo<G extends T.BufferGeometry>(geo: G): G {
  geo.userData.shared = true;
  return geo;
}

function markSharedMat<M extends T.Material>(mat: M): M {
  mat.userData.shared = true;
  return mat;
}

/** Bake joints, concrete grain patina, grazing wear and wall AO once in map coordinates. */
function buildDeck(): T.Mesh<T.PlaneGeometry, T.MeshStandardMaterial> {
  const { width, depth, walls, windows, rooms } = sector07;
  const px = 40;
  const c = canvasSurface(width * px, depth * px);
  const wear = canvasSurface(width * px, depth * px);
  const concrete = concretePbr();

  let material: T.MeshStandardMaterial;
  if (c && wear) {
    const random = randomSequence(731);
    for (const layer of [c, wear]) {
      layer.scale(px, px);
      layer.translate(width / 2, depth / 2);
      layer.fillStyle = layer === c ? "#121b20" : "#ffffff";
      layer.fillRect(-width / 2, -depth / 2, width, depth);
    }
    for (let x = -width / 2; x < width / 2; x += 2) {
      for (let z = -depth / 2; z < depth / 2; z += 2) {
        const shade = 64 + Math.floor(random() * 10);
        c.fillStyle = `rgb(${shade},${shade + 11},${shade + 19})`;
        c.fillRect(x + 0.014, z + 0.014, 1.972, 1.972);
        c.fillStyle = "#b4c4c933";
        c.fillRect(x + 0.04, z + 0.02, 1.9, 0.019);
        c.fillRect(x + 0.02, z + 0.04, 0.019, 1.9);
        wear.fillStyle = `hsl(0,0%,${60 + random() * 26}%)`;
        wear.fillRect(x + 0.02, z + 0.02, 1.96, 1.96);
        for (const u of [0.105, 1.895]) for (const v of [0.105, 1.895]) {
          c.fillStyle = "#1c282e";
          c.fillRect(x + u - 0.025, z + v - 0.025, 0.05, 0.05);
        }
      }
    }

    // Composite procedural poured concrete grain & damp-sheen variation onto baked slabs
    if (concrete && typeof c.createPattern === "function") {
      const grainPat = c.createPattern(concrete.map.image as HTMLCanvasElement, "repeat");
      if (grainPat) {
        c.save();
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalCompositeOperation = "multiply";
        c.globalAlpha = 0.42;
        c.fillStyle = grainPat;
        c.fillRect(0, 0, width * px, depth * px);
        c.restore();
      }
      const roughPat = wear.createPattern(concrete.roughnessMap.image as HTMLCanvasElement, "repeat");
      if (roughPat) {
        wear.save();
        wear.setTransform(1, 0, 0, 1, 0, 0);
        wear.globalAlpha = 0.38;
        wear.fillStyle = roughPat;
        wear.fillRect(0, 0, width * px, depth * px);
        wear.restore();
      }
    }

    for (let i = 0; i < 95000; i++) {
      const x = (random() - 0.5) * width, z = (random() - 0.5) * depth;
      const length = 0.02 + random() ** 5 * 0.62;
      c.fillStyle = i % 2 ? "#eefaff14" : "#080d1638";
      c.fillRect(x, z, length, 0.018);
      if (length > 0.18) {
        wear.fillStyle = "#14141452";
        wear.fillRect(x, z, length, 0.035);
      }
    }
    for (const room of rooms) {
      c.save();
      c.translate(room.x, room.z);
      c.scale(room.width * 0.61, room.depth * 0.64);
      const vignette = c.createRadialGradient(0, 0, 0.35, 0, 0, 1.1);
      vignette.addColorStop(0, "#03091000");
      vignette.addColorStop(1, "#03091097");
      c.fillStyle = vignette;
      c.fillRect(-0.82, -0.78, 1.64, 1.56);
      c.restore();
    }
    for (const wall of [...walls, ...windows]) {
      c.save();
      c.translate(wall.x, wall.z);
      if (wall.depth > wall.width) c.rotate(Math.PI / 2);
      const length = Math.max(wall.width, wall.depth);
      const half = Math.min(wall.width, wall.depth) / 2;
      // Nested strokes give rounded AO returns at door jambs without a hard rectangle.
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(-length / 2 + half, 0);
      c.lineTo(length / 2 - half, 0);
      c.strokeStyle = "#03070a19";
      for (let i = 1; i <= 18; i++) {
        c.lineWidth = 2 * (half + (i / 18) ** 2 * 1.08);
        c.stroke();
      }
      c.restore();
    }
    material = markSharedMat(new T.MeshStandardMaterial({
      map: surfaceMap(c),
      roughnessMap: surfaceMap(wear, false),
      bumpMap: concrete ? tiledTexture(concrete.bumpMap, width / 4, depth / 4) : null,
      bumpScale: 0.025,
      roughness: 0.94,
      metalness: 0.19,
    }));
  } else {
    material = markSharedMat(new T.MeshStandardMaterial({
      color: 0x3b4851,
      roughness: 0.9,
      metalness: 0.18,
    }));
  }

  const deck = new T.Mesh(markSharedGeo(new T.PlaneGeometry(width, depth)), material);
  deck.rotation.x = -Math.PI / 2;
  return deck;
}

const EMISSIVE_COLORS = new Set<number>(Object.values(BAY_LIGHT).concat(AMBER, CRIMSON, CYAN));

function sanitizeLabel(text: string): string {
  return text.replace(/\u2082/g, "2").toUpperCase();
}

let cachedGlowTexture: T.CanvasTexture | null | undefined;

function createGlowTexture(): T.CanvasTexture | null {
  if (cachedGlowTexture !== undefined) return cachedGlowTexture;
  const ctx = canvasSurface(128, 128);
  if (!ctx) {
    cachedGlowTexture = null;
    return null;
  }
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.35, "rgba(255,255,255,0.28)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new T.CanvasTexture(ctx.canvas);
  tex.anisotropy = 4;
  tex.userData.shared = true;
  cachedGlowTexture = tex;
  return cachedGlowTexture;
}

/** Static bunker geometry is batched by material so draw calls stay low and crisp. */
export function createSector(): T.Group {
  const group = new T.Group();
  const concrete = concretePbr();
  const wallPbr = wallPanelPbr();
  const steelPbr = brushedSteelPbr();
  const grateSet = gratePbr();
  const hazardSet = hazardStripePbr();
  const glassTex = glassFrameMap();

  const materials = new Map<number, T.Material>();

  // Precast steel-reinforced concrete bunker wall cladding
  materials.set(WALL_CONCRETE, markSharedMat(new T.MeshStandardMaterial({
    color: WALL_CONCRETE,
    map: wallPbr?.map ?? null,
    roughnessMap: wallPbr?.roughnessMap ?? null,
    bumpMap: wallPbr?.bumpMap ?? null,
    bumpScale: 0.028,
    roughness: wallPbr ? 1.0 : 0.88,
    metalness: 0.12,
  })));

  // Shared industrial floor grating material (diamond/slotted metal deck)
  const grateMat = markSharedMat(new T.MeshStandardMaterial({
    color: 0xd0dce3,
    map: grateSet ? tiledTexture(grateSet.map, 2, 1) : null,
    roughnessMap: grateSet ? tiledTexture(grateSet.roughnessMap, 2, 1) : null,
    bumpMap: grateSet ? tiledTexture(grateSet.bumpMap, 2, 1) : null,
    bumpScale: 0.04,
    roughness: grateSet ? 1.0 : 0.62,
    metalness: 0.56,
  }));

  // Shared weathered amber/charcoal industrial hazard stripe material
  const hazardMat = markSharedMat(new T.MeshStandardMaterial({
    color: 0xffffff,
    map: hazardSet?.map ?? null,
    roughnessMap: hazardSet?.roughnessMap ?? null,
    bumpMap: hazardSet?.bumpMap ?? null,
    bumpScale: 0.012,
    roughness: hazardSet ? 1.0 : 0.68,
    metalness: 0.14,
  }));

  // Concrete hub / airlock / ceiling slab materials (sharing concretePbr source)
  function concreteMat(color: number, repeatX: number, repeatY: number, metalness = 0.2): T.MeshStandardMaterial {
    return markSharedMat(new T.MeshStandardMaterial({
      color,
      map: concrete ? tiledTexture(concrete.map, repeatX, repeatY) : null,
      roughnessMap: concrete ? tiledTexture(concrete.roughnessMap, repeatX, repeatY) : null,
      bumpMap: concrete ? tiledTexture(concrete.bumpMap, repeatX, repeatY) : null,
      bumpScale: 0.025,
      roughness: concrete ? 1.0 : 0.88,
      metalness,
    }));
  }

  const batches = new Map<T.Material, T.Matrix4[]>();
  const transform = new T.Object3D();
  const ceilingGroup = new T.Group();
  ceilingGroup.name = "CeilingGroup";
  ceilingGroup.visible = false;
  group.add(ceilingGroup);
  const caps = new Map<T.Material, T.Matrix4[]>();
  const roof = new Map<T.Material, T.Matrix4[]>();
  const footprints: T.Matrix4[] = [];
  const pools: { matrix: T.Matrix4; tint: T.Color }[] = [];

  // One atlas and one draw for all floor stencils (headless-safe).
  const ctx = canvasSurface(2048, 2048);
  const stencilRng = randomSequence(9187);
  const positions: number[] = [];
  const uv: number[] = [];
  function stencilSign(x: number, z: number, text: string, color: string,
    w: number, d: number, angle = 0, elevation = 0.065): void {
    const index = positions.length / 18;
    const left = (index % 4) * 512;
    const top = Math.floor(index / 4) * 128;
    if (ctx) {
      ctx.save();
      ctx.globalAlpha = 0.88;
      ctx.fillStyle = color;
      ctx.font = "bold 54px monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(sanitizeLabel(text), left + 256, top + 65, 456);
      for (const y of [12, 112]) ctx.fillRect(left + 24, top + y, 464, 2);
      // Crisp industrial stencil corner ticks
      for (const cx of [left + 24, left + 482]) {
        ctx.fillRect(cx, top + 12, 6, 16);
        ctx.fillRect(cx, top + 98, 6, 16);
      }
      // Subtle painted concrete wear scuffs so floor markings integrate with concrete grain
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = "#000000";
      for (let i = 0; i < 42; i++) {
        const sx = left + 20 + stencilRng() * 472;
        const sy = top + 10 + stencilRng() * 108;
        ctx.fillRect(sx, sy, 2 + stencilRng() * 11, 1 + stencilRng() * 2.5);
      }
      ctx.restore();
    }
    for (const corner of [0, 2, 1, 1, 2, 3]) {
      const u = corner % 2;
      const v = Math.floor(corner / 2);
      const dx = (u - 0.5) * w;
      const dz = (v - 0.5) * d;
      positions.push(x + dx * Math.cos(angle) + dz * Math.sin(angle), elevation,
        z + dz * Math.cos(angle) - dx * Math.sin(angle));
      uv.push((left + 512 * u) / 2048, 1 - (top + 128 * v) / 2048);
    }
  }

  function paint(color: number): T.Material {
    let mat = materials.get(color);
    if (!mat) {
      if (EMISSIVE_COLORS.has(color)) {
        mat = markSharedMat(new T.MeshBasicMaterial({ color }));
      } else {
        const isBrightSteel = color === STEEL_BRIGHT;
        const isSteel = color === STEEL;
        const isVoid = color === VOID_BLACK;
        const useSteelPbr = !isVoid && steelPbr !== null;
        mat = markSharedMat(new T.MeshStandardMaterial({
          color,
          map: useSteelPbr ? steelPbr.map : null,
          roughnessMap: useSteelPbr ? steelPbr.roughnessMap : null,
          bumpMap: useSteelPbr ? steelPbr.bumpMap : null,
          bumpScale: isBrightSteel ? 0.016 : 0.02,
          roughness: useSteelPbr ? (isBrightSteel ? 0.92 : 1.0) : (isBrightSteel ? 0.42 : 0.86),
          metalness: isBrightSteel ? 0.62 : isSteel ? 0.44 : isVoid ? 0.12 : 0.3,
        }));
      }
      materials.set(color, mat);
    }
    return mat;
  }

  function boxMat(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    mat: T.Material,
    angle = 0,
    target = batches,
    roll = 0,
  ): void {
    transform.position.set(x, y, z);
    transform.scale.set(w, h, d);
    transform.rotation.set(0, angle, roll);
    transform.updateMatrix();
    let list = target.get(mat);
    if (!list) {
      list = [];
      target.set(mat, list);
    }
    list.push(transform.matrix.clone());
  }

  function box(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: number,
    angle = 0,
    target = batches,
    roll = 0,
  ): void {
    boxMat(x, y, z, w, h, d, paint(color), angle, target, roll);
  }

  function halo(x: number, z: number, size: number, color: number, opacity: number): void {
    transform.position.set(x, 0.096, z);
    transform.rotation.set(-Math.PI / 2, 0, 0);
    transform.scale.set(size, size, 1);
    transform.updateMatrix();
    pools.push({ matrix: transform.matrix.clone(), tint: new T.Color(color).multiplyScalar(opacity) });
  }

  function chevron(x: number, z: number, angle: number): void {
    for (const side of [-1, 1]) {
      // Stagger legs by 1mm in Y so apex tips never z-fight.
      box(x + side * 0.085 * Math.cos(angle), side > 0 ? 0.024 : 0.023, z - side * 0.085 * Math.sin(angle),
        0.22, 0.008, 0.065, AMBER_DIM, angle + side * 0.58);
    }
  }

  function ring(radius: number, thickness: number, color: number, y: number): void {
    const mesh = new T.Mesh(markSharedGeo(new T.RingGeometry(radius - thickness, radius, 96)), paint(color));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = y;
    group.add(mesh);
  }

  const { width, depth, rooms, walls, doors, windows, rails, stations, airlocks } = sector07;

  // =========================================================================
  // 1. Sub-slab foundation & high-contrast brutalist room floor decks
  // =========================================================================
  box(0, -0.23, 0, width, 0.448, depth, VOID_BLACK);
  group.add(buildDeck());
  for (const room of rooms) {
    // Side drainage trenches with PBR diamond/slotted floor grating (2 crisp 0.88m panels per trench)
    for (const side of [-1, 1]) {
      const x = room.x + side * (room.width / 2 - 1.3);
      const z = room.z + 1.4;
      box(x, 0.005, z, 0.46, 0.01, 1.86, STEEL);
      box(x, 0.011, z, 0.4, 0.006, 1.8, VOID_BLACK);
      for (const s of [-0.44, 0.44]) {
        boxMat(x, 0.017, z + s, 0.86, 0.01, 0.39, grateMat, Math.PI / 2);
      }
    }
    const tint = BAY_LIGHT[room.id]!;
    halo(room.x, room.z, 12, tint, 0.18);
    if (room.id === "01") {
      // Warm crimson/amber reactor core lighting contrast
      halo(-16, -15, 7.6, CRIMSON, 0.21);
      halo(-15.75, -11.2, 6.8, AMBER, 0.13);
      // Recessed north-wall cove accent strip (v <= 0.04m, above eye level)
      box(-15.75, 2.24, -18.58, 7.2, 0.032, 0.035, CRIMSON);
    } else if (room.id === "02") {
      // Crisp cool cyan O2 storage bank wash
      halo(-5, -15, 7.6, CYAN, 0.21);
      box(-5.25, 2.24, -18.58, 7.2, 0.032, 0.035, CYAN);
    } else if (room.id === "03") {
      // Industrial warm slate/amber pump bay wash
      halo(5, -15, 7.4, 0xff9b32, 0.19);
      box(5.25, 2.24, -18.58, 7.2, 0.032, 0.035, 0xff9b32);
    } else if (room.id === "04") {
      // Focused golden switchboard bay wash
      halo(16, -15, 7.2, 0xebca75, 0.18);
      box(15.75, 2.24, -18.58, 7.2, 0.032, 0.035, 0xebca75);
    } else if (room.id === "08") {
      // Clear evacuation boarding bay illumination (center pod + flanking approaches)
      halo(0, 15, 8.8, 0x79cde9, 0.21);
      for (const side of [-1, 1]) {
        halo(6.5 * side, 13.4, 7.4, 0x79cde9, 0.15);
        halo(12.5 * side, 13.5, 11.5, tint, 0.21);
        box(side * 10.5, 2.24, 18.58, 6.4, 0.032, 0.035, 0x79cde9);
      }
    }
    const isHub = room.id === "06";
    const accent = "#" + new T.Color(tint).getHexString();
    stencilSign(
      room.label.x,
      room.label.z,
      `${room.id} / ${room.name}`,
      accent,
      isHub ? 5.2 : 4.2,
      isHub ? 0.96 : 0.78,
      Math.PI / 4,
    );
  }

  // Bay sub-labels (rail bays, airlocks, pod bay) — crisp Turkish, O2 only
  stencilSign(-13.8, 3.25, "TB-01 BATI HAT", "#38E8FF", 3.6, 0.65, 0);
  stencilSign(13.8, 3.25, "HA-02 DOĞU HAT", "#FFB000", 3.6, 0.65, 0);
  stencilSign(-12, 8, "KİLİT A", "#FFB000", 2.1, 0.42, 0);
  stencilSign(12, 8, "KİLİT B", "#FFB000", 2.1, 0.42, 0);
  stencilSign(0, 12.6, "O2 TAHLİYE KAPSÜLÜ", "#38E8FF", 4.6, 0.72, 0);

  // =========================================================================
  // 2. Central 6.50m Circular "06 BASINÇ ODASI" Amber Pneumatic Lift Hub
  // =========================================================================
  const hubRadius = rooms.find((r) => r.id === "06")!.radius!;
  // A shallow chamfer keeps the rail crossings and player contact plane flush.
  const platter = new T.Mesh(
    markSharedGeo(new T.CylinderGeometry(hubRadius - 0.09, hubRadius, 0.046, 96)),
    concreteMat(0x505d65, 4, 4, 0.22),
  );
  platter.position.y = -0.015;
  group.add(platter);
  ring(hubRadius, 0.08, STEEL_BRIGHT, 0.012);
  ring(3.92, 0.12, GRAPHITE, 0.013);
  ring(3.66, 0.047, AMBER_DIM, 0.015);

  // Batch the 12 hub deck vent ports & throats into 2 InstancedMeshes (saves 22 draw calls)
  const portMatrices: T.Matrix4[] = [];
  const throatMatrices: T.Matrix4[] = [];
  for (let i = 0; i < 48; i++) {
    const a = i * Math.PI / 24;
    const x = Math.sin(a), z = Math.cos(a);
    box(4.95 * x, 0.011, 4.95 * z, 0.025, 0.005, 2.03, GRAPHITE, a);
    if (i % 4 === 2) halo(5.6 * x, 5.6 * z, 2.75, AMBER, 0.23);
    if (i % 4 !== 0) continue;
    transform.position.set(x * 3.38, 0.028, z * 3.38);
    transform.rotation.set(0, 0, 0);
    transform.scale.set(1, 1, 1);
    transform.updateMatrix();
    portMatrices.push(transform.matrix.clone());

    transform.position.set(x * 3.38, 0.049, z * 3.38);
    transform.rotation.set(-Math.PI / 2, 0, 0);
    transform.scale.set(1, 1, 1);
    transform.updateMatrix();
    throatMatrices.push(transform.matrix.clone());

    for (const t of [-0.07, 0, 0.07])
      box(x * 3.38 + z * t, 0.055, z * 3.38 - x * t, 0.026, 0.012, 0.234, t === 0 ? AMBER_DIM : GRAPHITE, a);
  }
  const portInst = new T.InstancedMesh(
    markSharedGeo(new T.CylinderGeometry(0.192, 0.216, 0.04, 12)),
    paint(STEEL_BRIGHT),
    portMatrices.length,
  );
  portMatrices.forEach((m, i) => portInst.setMatrixAt(i, m));
  group.add(portInst);

  const throatInst = new T.InstancedMesh(
    markSharedGeo(new T.CircleGeometry(0.154, 12)),
    paint(VOID_BLACK),
    throatMatrices.length,
  );
  throatMatrices.forEach((m, i) => throatInst.setMatrixAt(i, m));
  group.add(throatInst);

  // Keep hub bollards flush to solid wall sections at z = ±6.18 with weathered hazard bands.
  for (const side of [-1, 1]) {
    for (const [x, z] of [[side * 2, -6.18], [side * 2.2, 6.18]] as const) {
      box(x, 0.1, z, 0.3, 0.2, 0.3, VOID_BLACK);
      box(x, 0.46, z, 0.22, 0.74, 0.22, STEEL);
      for (const y of [0.55, 0.72]) boxMat(x, y, z, 0.23, 0.08, 0.23, hazardMat);
      box(x, 0.86, z, 0.26, 0.06, 0.26, GRAPHITE);
    }
  }
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12;
    if (Math.abs(Math.cos(a)) < 0.24) continue;
    const x = Math.sin(a) * 5.66;
    const z = Math.cos(a) * 5.66;
    box(x, 0.012, z, 0.64, 0.024, 0.38, STEEL, a);
    box(x, 0.025, z, 0.56, 0.01, 0.3, VOID_BLACK, a);
    boxMat(x, 0.036, z, 0.54, 0.012, 0.29, grateMat, a);
    if (i % 2) chevron(Math.sin(a) * 3.4, Math.cos(a) * 3.4, a);
  }
  ring(hubRadius - 0.08, 0.42, VOID_BLACK, 0.01);
  ring(hubRadius - 0.14, 0.055, AMBER, 0.014);
  ring(hubRadius - 0.46, 0.045, STEEL, 0.013);
  ring(4.92, 0.04, AMBER_DIM, 0.015);
  ring(3.16, 0.54, GRAPHITE, 0.017);
  ring(3.1, 0.065, AMBER, 0.02);
  ring(2.65, 0.07, STEEL_BRIGHT, 0.021);

  // Pneumatic center lift. Keep the crown level with the operator boot offset.
  const liftPad = new T.Mesh(
    markSharedGeo(new T.CylinderGeometry(2.48, 2.6, 0.085, 36)),
    concreteMat(0x5b6972, 2, 2, 0.24),
  );
  liftPad.position.y = 0.039;
  group.add(liftPad);

  ring(2.43, 0.085, AMBER, 0.084);
  ring(2.24, 0.045, VOID_BLACK, 0.085);
  ring(1.26, 0.15, GRAPHITE, 0.085);
  ring(1.2, 0.032, AMBER, 0.087);

  // 120 radial rivets, hazard segments, and cross-bracing
  for (let i = 0; i < 120; i++) {
    const a = (i * Math.PI) / 60;
    const sin = Math.sin(a);
    const cos = Math.cos(a);
    box(sin * 6.18, 0.022, cos * 6.18, 0.055, 0.014, 0.19, i % 5 === 0 ? AMBER : STEEL, a);
    if (i % 2 === 0) {
      box(
        sin * 2.86,
        0.028,
        cos * 2.86,
        0.14,
        0.016,
        0.28,
        i % 4 === 0 ? AMBER : AMBER_DIM,
        a + 0.44,
      );
    }
    if (i % 10 === 0) {
      box(sin * 1.72, 0.086, cos * 1.72, 0.03, 0.008, 0.96, VOID_BLACK, a);
      box(sin * 2.09, 0.088, cos * 2.09, 0.12, 0.014, 0.12, GRAPHITE, a);
    }
  }
  for (const dir of [-1, 1]) {
    box(dir * 0.28, 0.089, 0, 0.34, 0.012, 1.12, AMBER_DIM, Math.PI / 4);
    halo(0, dir * 2.55, 5.4, AMBER, 0.22);
  }
  halo(0, 0, 5.2, AMBER, 0.16);

  // =========================================================================
  // 3. Brutalist Concrete & Armored Steel Walls + FPS Architectural Ceiling
  // =========================================================================
  // Overhead poured-concrete ceiling soffit slab (visible only in FPS via CeilingGroup)
  const ceilingSlab = new T.Mesh(
    markSharedGeo(new T.PlaneGeometry(width, depth)),
    concreteMat(0x2d3840, width / 4, depth / 4, 0.14),
  );
  ceilingSlab.rotation.x = Math.PI / 2;
  ceilingSlab.position.y = 4.24;
  ceilingGroup.add(ceilingSlab);

  // Triangulated brushed-steel roof girders and suspended work lights.
  for (let z = -16; z <= 16; z += 8) {
    for (const y of [3.5, 4.1]) box(0, y, z, width, 0.12, 0.22, STEEL, 0, roof);
    for (let i = 0; i < width; i++) {
      box(i + 0.5 - width / 2, 3.8, z, 1.16, 0.08, 0.1, GRAPHITE, 0, roof, i % 2 ? 0.54 : -0.54);
    }
    for (const x of [-16, -5, 5, 16]) {
      box(x, 3.34, z, 2.2, 0.2, 0.62, GRAPHITE, 0, roof);
      const room = rooms.find(r => Math.abs(r.x - x) <= r.width / 2 && Math.abs(r.z - z) <= r.depth / 2);
      const tint = BAY_LIGHT[room?.id ?? "06"]!;
      box(x, 3.23, z, 1.96, 0.04, 0.38, tint, 0, roof);
      halo(x, z, 8, tint, 0.22);
    }
  }
  for (const x of [-20.8, -10.5, 0, 10.5, 20.8]) box(x, 4.002, 0, 0.2, 0.24, depth, STEEL, 0, roof);

  for (const { x, z, width: w, depth: d } of walls) {
    const alongX = w > d;
    const span = Math.max(w, d);
    const thickness = Math.min(w, d);
    // 2mm vertical separation on N-S walls eliminates all 17 corner & T-junction coplanar top seams.
    const seamEps = alongX ? 0 : 0.002;
    function trim(offset: number, y: number, length: number, h: number, t: number, color: number): void {
      box(x + (alongX ? offset : 0), y + seamEps, z + (alongX ? 0 : offset),
        alongX ? length : t, h, alongX ? t : length, color);
    }
    const h = 2.5;
    trim(0, h / 2, span, h, thickness - 0.06, GRAPHITE);
    trim(0, 0.16, span, 0.32, thickness + 0.15, VOID_BLACK);
    trim(0, 0.34, span, 0.075, thickness + 0.17, STEEL);
    trim(0, h - 0.085, span, 0.13, thickness + 0.08, GRAPHITE);
    box(x, h + 0.035 + seamEps, z, span, 0.11, thickness + 0.16, STEEL_BRIGHT, alongX ? 0 : Math.PI / 2, caps);
    trim(0, h + 0.108, span - 0.04, 0.042, thickness - 0.055, STEEL);
    const count = Math.max(1, Math.round(span / 2.05));
    const pitch = span / count;
    for (let i = 0; i < count; i++) {
      const u = pitch * (i + 0.5) - span / 2;
      trim(u, 1.33, pitch - 0.045, 2.21, thickness, WALL_CONCRETE);
      trim(u, 2.26, pitch - 0.21, 0.065, thickness + 0.02, STEEL);
      if (i % 2 || pitch < 1.18) continue;
      const vent = Math.min(1.22, pitch - 0.4);
      trim(u, 1.46, vent, 0.58, thickness + 0.05, STEEL);
      trim(u, 1.46, vent - 0.085, 0.48, thickness + 0.07, VOID_BLACK);
      for (let j = -2; j <= 2; j++) trim(u, 1.46 + j * 0.085, vent - 0.14, 0.036, thickness + 0.116, GRAPHITE);
      trim(u, 1.73, vent * 0.54, 0.034, thickness + 0.08, Math.abs(z) < 6.5 ? AMBER : CYAN);
    }
    const pillarSpan = Math.max(0, span - 0.24);
    for (let i = 0; i <= count; i++) {
      const u = (i / count - 0.5) * pillarSpan;
      const rx = x + (alongX ? u : 0), rz = z + (alongX ? 0 : u);
      box(rx, 1.27 + seamEps, rz, alongX ? 0.17 : w + 0.23, 2.54, alongX ? d + 0.23 : 0.17, GRAPHITE);
      trim(u, 1.36, 0.07, 1.78, thickness + 0.235, STEEL);
      trim(u, 0.29, 0.23, 0.58, thickness + 0.26, GRAPHITE);
      trim(u, 2.55, 0.21, 0.18, thickness + 0.23, STEEL);
      for (const side of [-1, 1]) {
        const v = side * (thickness / 2 + 0.025);
        box(rx + (alongX ? 0 : v), 2.657 + seamEps, rz + (alongX ? v : 0), 0.066, 0.034, 0.066, STEEL_BRIGHT, Math.PI / 4);
      }
    }
  }

  // =========================================================================
  // Color-coded industrial service pipes along north bays (1 InstancedMesh)
  // =========================================================================
  const pipeColors: Record<string, number> = {
    "01": 0xb82035, "02": 0x139fbf, "03": 0xe58813, "04": 0xeac632,
  };
  const pipeInstances: { matrix: T.Matrix4; tint: T.Color }[] = [];
  for (const room of rooms) {
    const color = pipeColors[room.id];
    if (!color) continue;
    const z = room.z - room.depth / 2 + 0.54;
    const length = room.width - 1.4;
    for (const y of [0.56, 0.84, 1.12]) {
      transform.position.set(room.x, y, z);
      transform.rotation.set(0, 0, Math.PI / 2);
      transform.scale.set(1, length, 1);
      transform.updateMatrix();
      pipeInstances.push({
        matrix: transform.matrix.clone(),
        tint: new T.Color(y === 0.56 ? STEEL_BRIGHT : color),
      });
    }
    for (let j = -2; j <= 2; j++) {
      const x = room.x + j * (length - 0.16) / 4;
      box(x, 0.84, z - 0.06, 0.16, 0.96, 0.2, GRAPHITE);
      box(x, 0.84, z + 0.06, 0.08, 0.88, 0.06, STEEL_BRIGHT);
    }
  }
  const pipeMat = markSharedMat(new T.MeshStandardMaterial({
    color: 0xffffff,
    map: steelPbr?.map ?? null,
    roughnessMap: steelPbr?.roughnessMap ?? null,
    bumpMap: steelPbr?.bumpMap ?? null,
    bumpScale: 0.016,
    roughness: steelPbr ? 0.95 : 0.45,
    metalness: 0.52,
  }));
  const pipeInst = new T.InstancedMesh(
    markSharedGeo(new T.CylinderGeometry(0.082, 0.082, 1, 12)),
    pipeMat,
    pipeInstances.length,
  );
  pipeInstances.forEach(({ matrix, tint }, i) => {
    pipeInst.setMatrixAt(i, matrix);
    pipeInst.setColorAt(i, tint);
  });
  group.add(pipeInst);

  // =========================================================================
  // 4. Cyan Armored Glass Partitions (11 Windows + Curved Clerestory Glazing)
  // =========================================================================
  const glassMat = markSharedMat(new T.MeshStandardMaterial({
    color: CYAN,
    map: glassTex,
    side: T.DoubleSide,
    emissive: 0x0f5f73,
    emissiveIntensity: 0.9,
    roughness: 0.16,
    metalness: 0.24,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
  }));

  // Curved clerestory glazing: the plan has no curved collision walls.
  // Suspend it above head height so all four approaches and the two consoles stay usable.
  const arc = T.MathUtils.degToRad(32);
  for (let q = 0; q < 4; q++) {
    const start = q * Math.PI / 2 + T.MathUtils.degToRad(29);
    const pane = new T.Mesh(
      markSharedGeo(new T.CylinderGeometry(hubRadius, hubRadius, 0.66, 24, 1, true, start, arc)),
      glassMat,
    );
    pane.position.y = 2.49;
    group.add(pane);
    for (let i = 0; i <= 4; i++) {
      const a = start + arc * i / 4;
      box(Math.sin(a) * hubRadius, 2.5, Math.cos(a) * hubRadius, 0.115, 0.91, 0.34, GRAPHITE, a);
      if (i === 0 || i === 4) {
        // Tie the floating end of each glazing rail back to the adjacent wall header.
        const sx = Math.sin(a), sz = Math.cos(a);
        const across = Math.abs(sx) > Math.abs(sz);
        const length = hubRadius * (1 - Math.max(Math.abs(sx), Math.abs(sz)));
        const x = sx * hubRadius + (across ? Math.sign(sx) * length / 2 : 0);
        const z = sz * hubRadius + (across ? 0 : Math.sign(sz) * length / 2);
        box(x, 2.43, z, across ? length : 0.15, 0.16, across ? 0.15 : length, STEEL);
        box(across ? Math.sign(x) * hubRadius : x, 2.22, across ? z : Math.sign(z) * hubRadius,
          0.17, 0.54, 0.17, GRAPHITE);
      }
      if (i === 4) break;
      const angle = a + arc / 8;
      // Shorten chord by 4cm so neighboring chords terminate cleanly inside mullions without overlap
      const chord = 2 * hubRadius * Math.sin(arc / 8) - 0.04;
      const r = hubRadius * Math.cos(arc / 8);
      const x = r * Math.sin(angle), z = r * Math.cos(angle);
      box(x, 2.13, z, chord, 0.11, 0.26, STEEL, angle);
      box(x, 2.81, z, chord, 0.045, 0.22, CYAN, angle);
      box(x, 2.91, z, chord, 0.14, 0.35, STEEL, angle);
      box(x, 0.019, z, chord, 0.015, 0.07, AMBER_DIM, angle);
    }
  }

  // Batch all 11 flat armored glass window panes into 1 InstancedMesh (saves 10 draw calls)
  const windowPaneMatrices: T.Matrix4[] = [];
  for (const { x, z, width: w, depth: d } of windows) {
    const alongX = w > d;
    transform.position.set(x, 1.11, z);
    transform.rotation.set(0, 0, 0);
    transform.scale.set(w, 1.72, d);
    transform.updateMatrix();
    windowPaneMatrices.push(transform.matrix.clone());

    // Heavy armored sill & header
    box(x, 0.12, z, w + 0.14, 0.24, d + 0.14, GRAPHITE);
    box(x, 0.25, z, alongX ? w : 0.05, 0.025, alongX ? 0.05 : d, CYAN);
    box(x, 2.01, z, w + 0.06, 0.14, d + 0.06, STEEL);
    box(x, 2.09, z, alongX ? w : 0.045, 0.028, alongX ? 0.045 : d, CYAN);

    for (const side of [-1, 1]) {
      box(x + (alongX ? side * (w - 0.12) / 2 : 0), 1.1,
        z + (alongX ? 0 : side * (d - 0.12) / 2),
        alongX ? 0.12 : w + 0.12, 1.83, alongX ? d + 0.12 : 0.12, STEEL);
    }
    // Center structural mullion
    box(x, 1.1, z, alongX ? 0.09 : w + 0.08, 1.83, alongX ? d + 0.08 : 0.09, GRAPHITE);
    halo(x, z, 4.2, CYAN, 0.18);
  }
  const cube = markSharedGeo(new T.BoxGeometry());
  const windowInst = new T.InstancedMesh(cube, glassMat, windowPaneMatrices.length);
  windowPaneMatrices.forEach((m, i) => windowInst.setMatrixAt(i, m));
  group.add(windowInst);

  // =========================================================================
  // 5. Industrial Bulkhead Doors (14 Doors) & Airlocks A / B
  // =========================================================================
  for (const { x, z, width: w, depth: d } of doors) {
    const across = w > d;
    const span = across ? w : d;
    // Recessed threshold tread plate + weathered hazard safety sill
    box(x, 0.014, z, w, 0.014, d + 0.2, GRAPHITE);
    const strips = Math.max(2, Math.round((span - 0.18) / 0.65));
    const stripPitch = (span - 0.18) / strips;
    for (let i = 0; i < strips; i++) {
      const u = (i + 0.5) * stripPitch - (span - 0.18) / 2;
      boxMat(
        x + (across ? u : 0),
        0.025,
        z + (across ? 0 : u),
        stripPitch - 0.012,
        0.008,
        0.13,
        hazardMat,
        across ? 0 : Math.PI / 2,
      );
    }

    // Flanking armored door jamb pillars + crimson safety beacons
    // Core height 2.494 avoids coplanar seam with adjacent 2.500 wall core.
    for (const s of [-1, 1]) {
      const px = x + (across ? s * (w / 2 + 0.21) : 0);
      const pz = z + (across ? 0 : s * (d / 2 + 0.21));
      box(px, 1.247, pz, 0.42, 2.494, 0.42, GRAPHITE);
      box(px, 1.24, pz, 0.44, 1.96, 0.44, STEEL);
      box(px, 2.23, pz, 0.45, 0.08, 0.45, AMBER);
      box(px, 2.54, pz, 0.36, 0.09, 0.36, STEEL);
      box(px, 2.62, pz, 0.3, 0.075, 0.3, CRIMSON);
      halo(px, pz, 3.8, CRIMSON, 0.34);
    }
  }

  const airlockDeckMat = concreteMat(0x222f38, 2, 2, 0.22);
  for (const lock of airlocks) {
    boxMat(lock.x, 0.008, lock.z, lock.width - 0.08, 0.012, lock.depth - 0.08, airlockDeckMat);
    for (const s of [-1, 1]) {
      for (let i = -2; i <= 2; i++) chevron(lock.x + s * 1.08, lock.z + i * 0.45, s * Math.PI / 2);
      for (let k = -1; k <= 1; k++) {
        boxMat(lock.x + s * (lock.width / 2 - 0.14), 0.019, lock.z + k * 0.78, 0.76, 0.01, 0.09, hazardMat, Math.PI / 2);
      }
    }
  }

  // =========================================================================
  // 6. Twin East/West Sled Rails (Live sleds are rendered by worldSync.ts!)
  // =========================================================================
  for (const { start, end, side } of rails) {
    const guideColor = side === "west" ? CYAN : AMBER;
    const mid = (start.x + end.x) / 2;
    const length = Math.abs(start.x - end.x);
    const dir = Math.sign(end.x - start.x);

    // Twin wall-flush runway girders, diagonal knees and a full-span travelling hoist.
    // Crane columns strictly preserved at z = ±6.18!
    const sign = -dir;
    const craneX = sign * 14.83;
    halo(craneX, 0, 9.2, guideColor, 0.16);
    for (const s of [-1, 1]) {
      const z = s * 6.18;
      box(sign * 14, 3.84, z, 9.1, 0.31, 0.26, GRAPHITE);
      box(sign * 14, 4.03, z, 9.26, 0.09, 0.3, AMBER_DIM);
      for (const endDir of [-1, 1]) {
        const x = sign * 14 + endDir * 4.35;
        box(x, 1.96, z, 0.34, 3.92, 0.22, STEEL);
        box(x, 0.33, z, 0.48, 0.66, 0.24, GRAPHITE);
        box(x, 1.96, z, 0.12, 2.55, 0.24, AMBER_DIM);
        box(x - endDir * 0.5, 3.43, z, 1.25, 0.21, 0.2, AMBER_DIM, 0, batches, -endDir * 0.64);
        box(x, 2.84, z, 0.38, 0.083, 0.25, guideColor);
      }
      const x = craneX + s * 0.42;
      box(x, 4.29, 0, 0.29, 0.43, 12.68, AMBER_DIM);
      for (const y of [4.08, 4.51]) box(x, y, 0, 0.38, 0.085, 12.7, y === 4.08 ? GRAPHITE : STEEL_BRIGHT);
    }
    for (let i = -6; i <= 6; i++) box(craneX, 4.32, i * 0.96, 0.84, 0.13, 0.15, STEEL);
    box(craneX, 4.69, 0, 1.36, 0.34, 1.26, GRAPHITE);
    box(craneX, 4.93, 0, 1.06, 0.17, 1.04, AMBER_DIM);
    for (const s of [-1, 1]) box(craneX + s * 0.25, 4.05, 0, 0.055, 0.65, 0.055, STEEL_BRIGHT);
    box(craneX, 3.69, 0, 0.92, 0.19, 0.58, AMBER_DIM);
    box(craneX, 3.58, 0, 0.68, 0.046, 0.39, guideColor);

    // Recessed rail bed trench
    box(mid, 0.025, start.z, length + 0.5, 0.045, 1.72, VOID_BLACK);
    // Steel cross-sleepers
    for (let dist = 0; dist < length - 0.2; dist += 0.5) {
      const sx = start.x + dir * (dist + 0.2);
      box(sx, 0.055, start.z, 0.16, 0.04, 1.48, GRAPHITE);
      if (Math.floor(dist) % 2 === 0 && dist % 1 < 0.5) {
        box(sx, 0.078, start.z, 0.14, 0.016, 0.34, guideColor);
      }
    }
    // Twin metallic I-rails + outer energized guide strips
    for (const s of [-1, 1]) {
      for (let i = 0.5; i < length; i += 0.65) chevron(start.x + dir * i, start.z + s * 1.15, dir * Math.PI / 2);
      box(mid - dir * 0.62, 0.08, start.z + s * 0.54, length + 1.24, 0.06, 0.13, STEEL_BRIGHT);
      box(mid, 0.062, start.z + s * 0.88, length, 0.018, 0.045, guideColor);
    }
    // Armored hydraulic end-stop bumper flush against the outer bulkhead + hazard face
    const bumperX = start.x - dir * 2.46;
    box(bumperX, 0.36, start.z, 0.28, 0.72, 1.82, GRAPHITE);
    boxMat(bumperX + dir * 0.145, 0.16, start.z, 0.04, 0.16, 1.72, hazardMat);
    box(bumperX + dir * 0.14, 0.48, start.z, 0.06, 0.36, 1.48, guideColor);
  }

  // =========================================================================
  // 7. Interactive Station Consoles & Mounting Pads
  //    (Hero dynamic machinery for reactor/bank/pump/pod lives in worldSync.ts)
  // =========================================================================
  const heroDynamicIds = new Set(["reactor", "bank", "pump", "pod"]);

  for (const { x, z, id } of stations) {
    if (heroDynamicIds.has(id)) {
      // Flush heavy industrial floor pad so worldSync hero machines seat cleanly
      const padColor = id === "reactor" ? CRIMSON : id === "pump" ? AMBER : CYAN;
      const { width: padW, depth: padD } = solidMachineBarriers.find(barrier => barrier.id === id)!;
      box(x, 0.016, z, padW, 0.024, padD, GRAPHITE);
      for (const s of [-1, 1]) {
        box(x, 0.03, z + s * (padD / 2 - 0.08), padW - 0.16, 0.01, 0.06, padColor);
      }
      continue;
    }

    const accent =
      id === "lever" || id.startsWith("cart-east") || id.startsWith("brake-east")
        ? AMBER
        : id.startsWith("fuse")
          ? CRIMSON
          : CYAN;

    transform.position.set(x, 0.036, z);
    transform.rotation.set(-Math.PI / 2, 0, 0);
    transform.scale.set(id === "bus" ? 3.3 : 1.96, 1.9, 1);
    transform.updateMatrix();
    footprints.push(transform.matrix.clone());

    // Base brutalist terminal pedestal
    box(x, 0.42, z, 0.68, 0.84, 0.64, GRAPHITE);
    box(x, 0.06, z, 0.82, 0.12, 0.78, VOID_BLACK);
    box(x, 0.88, z, 0.74, 0.09, 0.7, STEEL);
    const fuse = id.startsWith("fuse-");
    const air = id.startsWith("air-");
    const label = id === "lever" ? "KOL" : air ? "O2 " + id.slice(-1) : id.toUpperCase();
    stencilSign(x, z + (id.startsWith("brake") ? 0.94 : 0.72), label,
      "#" + accent.toString(16).padStart(6, "0"), 1.52, 0.36);
    box(x, 0.48, z + 0.325, 0.54, 0.56, 0.04, STEEL);
    box(x, 0.48, z + 0.35, 0.46, 0.48, 0.024, VOID_BLACK);
    for (let i = -1; i <= 1; i++) {
      box(x + i * 0.13, 0.68, z + 0.37, 0.08, 0.036, 0.028, i === 0 ? STEEL : accent);
      if (fuse) {
        box(x + i * 0.13, 0.44, z + 0.38, 0.08, 0.3, 0.06, STEEL_BRIGHT);
        box(x + i * 0.13, 0.49, z + 0.42, 0.09, 0.1, 0.05, CRIMSON);
      } else {
        box(x, 0.44 + i * 0.08, z + 0.37, 0.38, 0.03, 0.04, STEEL);
      }
    }
    if (air || fuse) {
      box(x, 1.12, z - 0.24, 0.68, 0.44, 0.16, GRAPHITE);
      box(x, 1.14, z - 0.15, 0.54, 0.24, 0.04, accent);
      box(x, 1.14, z - 0.12, 0.46, 0.16, 0.024, VOID_BLACK);
      for (let j = 0; j < 5; j++) box(x - 0.16 + j * 0.08, 1.14, z - 0.1, 0.045, 0.1, 0.02, j < 3 ? accent : STEEL);
    }
    box(x, 0.94, z, 0.58, 0.03, 0.38, VOID_BLACK);
    // Glowing CRT readout panel
    box(x, 0.952, z, 0.46, 0.032, 0.28, accent);

    if (id === "lever") {
      // Heavy industrial override lever handle
      box(x, 1.18, z, 0.09, 0.48, 0.09, STEEL_BRIGHT);
      box(x, 1.44, z, 0.56, 0.16, 0.16, AMBER);
    } else if (id === "radar") {
      // Sensor dome pedestal
      box(x, 1.14, z, 0.32, 0.36, 0.32, GRAPHITE);
      const scope = new T.Mesh(markSharedGeo(new T.CylinderGeometry(0.39, 0.32, 0.12, 32)), paint(STEEL));
      scope.position.set(x, 1.36, z);
      group.add(scope);
      const face = new T.Mesh(markSharedGeo(new T.CircleGeometry(0.34, 32)), paint(VOID_BLACK));
      face.rotation.x = -Math.PI / 2;
      face.position.set(x, 1.425, z);
      group.add(face);
      box(x + 0.11, 1.435, z - 0.11, 0.32, 0.014, 0.032, CYAN, Math.PI / 4);
    } else if (id === "bus") {
      // High-voltage power bus coils
      for (const s of [-1, 1]) {
        box(x + s * 0.58, 0.72, z - 0.4, 0.34, 1.44, 0.34, GRAPHITE);
        for (let j = 0; j < 6; j++) box(x + s * 0.58, 0.42 + j * 0.15, z - 0.4, 0.43, 0.07, 0.43, AMBER_DIM);
        box(x + s * 0.58, 1.39, z - 0.4, 0.24, 0.12, 0.24, AMBER);
      }
    } else if (id.startsWith("cart-") || id.startsWith("brake-")) {
      if (id.startsWith("brake")) {
        box(x, 1.04, z + 0.21, 0.15, 0.2, 0.15, STEEL_BRIGHT);
        box(x, 1.16, z + 0.21, 0.24, 0.1, 0.24, CRIMSON);
      }
      // Winch / hydraulic brake control stanchion
      box(x, 1.16, z - 0.16, 0.52, 0.4, 0.12, GRAPHITE);
      box(x, 1.2, z - 0.09, 0.38, 0.18, 0.04, accent);
    }

    halo(x, z, 2.5, accent, 0.18);
  }

  // Wall-local coordinates: +Z points into the room, zero is the solid wall face.
  // Batch by profile and lighting, with brushedSteelPbr + per-instance tint for all fittings.
  const barrel = markSharedGeo(new T.CylinderGeometry(1, 1, 1, 16));
  const rim = markSharedGeo(new T.TorusGeometry(1, 0.12, 6, 16));
  const metal = markSharedMat(new T.MeshStandardMaterial({
    map: steelPbr?.map ?? null,
    roughnessMap: steelPbr?.roughnessMap ?? null,
    bumpMap: steelPbr?.bumpMap ?? null,
    bumpScale: 0.015,
    metalness: 0.42,
    roughness: steelPbr ? 1.0 : 0.62,
  }));
  const lit = markSharedMat(new T.MeshBasicMaterial());
  const fluorescent = markSharedMat(new T.MeshBasicMaterial());
  const fittings = new Map<T.Group, Map<T.BufferGeometry, Map<T.Material, typeof pools>>>();
  const shadows: T.Matrix4[] = [];
  const halfPi = Math.PI / 2;
  const north = 0, west = halfPi, east = -halfPi, south = Math.PI;
  function mount(x: number, z: number, yaw: number, span: number, parent = group) {
    const frame = new T.Matrix4().makeRotationY(yaw).setPosition(x, 0, z);
    if (span) {
      transform.position.set(0, 0.008, 0.2);
      transform.rotation.set(-halfPi, 0, 0);
      transform.scale.set(span + 0.65, 0.9, 1);
      transform.updateMatrix();
      shadows.push(transform.matrix.clone().premultiply(frame));
    }
    function part(shape: T.BufferGeometry, u: number, y: number, v: number,
      w: number, h: number, d: number, color: number, roll = 0, pitch = 0,
      material: T.Material = EMISSIVE_COLORS.has(color) ? lit : metal) {
      if (!fittings.has(parent)) fittings.set(parent, new Map());
      const shapes = fittings.get(parent)!;
      if (!shapes.has(shape)) shapes.set(shape, new Map());
      const finishes = shapes.get(shape)!;
      if (!finishes.has(material)) finishes.set(material, []);
      transform.position.set(u, y, v);
      transform.rotation.set(pitch, 0, roll);
      transform.scale.set(w, h, d);
      transform.updateMatrix();
      finishes.get(material)!.push({ matrix: transform.matrix.clone().premultiply(frame), tint: new T.Color(color) });
    }
    const block = part.bind(null, cube);
    const tube = (u: number, y: number, v: number, r: number, length: number, color: number,
      axis: "x" | "y" | "z" = "y", material?: T.Material) =>
      part(barrel, u, y, v, r, length, r, color, axis === "x" ? halfPi : 0, axis === "z" ? halfPi : 0, material);
    function dial(u: number, y: number, v: number) {
      tube(u, y, v, 0.135, 0.1, GRAPHITE, "z");
      tube(u, y, v + 0.055, 0.114, 0.018, 0xd4ceac, "z");
      for (let i = -2; i <= 2; i++) {
        const a = i * 0.65;
        block(u + Math.sin(a) * 0.09, y + Math.cos(a) * 0.09, v + 0.066,
          0.012, 0.024, 0.006, i === 2 ? CRIMSON : GRAPHITE, -a);
      }
      const a = u < 0 ? 0.6 : -0.38;
      block(u - Math.sin(a) * 0.03, y + Math.cos(a) * 0.03, v + 0.074, 0.014, 0.105, 0.012, 0xb82035, a);
    }
    function header(length: number, tint: number) {
      tube(0, 1.94, 0.12, 0.07, length, STEEL_BRIGHT, "x");
      for (const s of [-1, 1]) {
        const u = s * length * 0.32;
        tube(u, 1.94, 0.12, 0.09, 0.16, GRAPHITE, "x");
        tube(u, 1.94, 0.19, 0.04, 0.14, STEEL, "z");
        part(rim, u, 1.94, 0.26, 0.135, 0.135, 0.135, tint);
        for (let i = 0; i < 3; i++) block(u, 1.94, 0.26, 0.25, 0.017, 0.02, tint, i * Math.PI / 3);
      }
    }
    return { block, tube, dial, header };
  }

  type Rack = ReturnType<typeof mount>;
  function consoleBank({ block, tube }: Rack, tint: number) {
    block(0, 0.47, 0.12, 1.48, 0.94, 0.24, GRAPHITE);
    block(0, 0.94, 0.15, 1.56, 0.1, 0.3, STEEL_BRIGHT);
    for (const s of [-1, 1]) {
      const u = s * 0.38;
      block(u, 1.32, 0.13, 0.73, 0.62, 0.21, STEEL, 0, -0.08);
      block(u, 1.32, 0.24, 0.64, 0.48, 0.03, VOID_BLACK, 0, -0.08);
      for (let i = -10; i <= 10; i++) {
        const h = 0.12 * Math.sin(i * 0.56 + s);
        block(u + i * 0.026, 1.32 + h, 0.265 - h * 0.08, 0.021, 0.028 + (s + 1) * 0.03, 0.012, tint);
      }
      for (let i = -2; i <= 2; i++) {
        tube(u + i * 0.115, 1.005, 0.26, 0.026, 0.04, i === 2 ? AMBER : GRAPHITE);
        block(u, 0.48 + i * 0.1, 0.25, 0.55, 0.045, 0.024, STEEL);
      }
    }
  }

  function cage(m: Rack) {
    const { block, tube } = m;
    m.header(1.88, 0xd6453a);
    for (const y of [0.065, 1.63]) block(0, y, 0.15, 1.92, 0.12, 0.3, GRAPHITE);
    for (let i = -2; i <= 2; i++) {
      const u = i * 0.36;
      tube(u, 0.72, 0.15, 0.122, 1.2, STEEL_BRIGHT);
      tube(u, 1.13, 0.15, 0.126, 0.16, 0x2899a8);
      tube(u, 1.36, 0.15, 0.095, 0.1, STEEL);
      tube(u, 1.46, 0.15, 0.042, 0.16, AMBER_DIM);
      block(u, 1.51, 0.15, 0.16, 0.04, 0.05, CYAN);
    }
    for (let i = -5; i <= 5; i++) block(i * 0.184, 0.85, 0.275, 0.032, 1.55, 0.025, STEEL);
    for (const y of [0.32, 0.89, 1.38]) block(0, y, 0.288, 1.9, 0.055, 0.024, STEEL_BRIGHT);
  }

  function junction({ block, tube }: Rack, tint: number) {
    block(0, 0.72, 0.11, 0.78, 1.06, 0.22, GRAPHITE);
    block(0, 0.76, 0.23, 0.67, 0.84, 0.04, STEEL);
    for (const i of [-1, 0, 1]) {
      tube(i * 0.18, 0.16, 0.14, 0.04, 0.32, VOID_BLACK);
      block(i * 0.18, 1.04, 0.26, 0.12, 0.046, 0.024, tint);
      block(0, 0.6 + i * 0.08, 0.265, 0.45, 0.034, 0.024, GRAPHITE);
    }
  }

  // 08 — segmented boarding collar (weathered hazard plates) and three painted approaches.
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    const x = Math.sin(a) * 2.16, z = 15 + Math.cos(a) * 2.16;
    box(x, 0.013, z, 1.74, 0.022, 0.31, VOID_BLACK, a);
    for (const s of [-0.42, 0.42]) {
      boxMat(
        x + s * Math.cos(a),
        0.029,
        z - s * Math.sin(a),
        0.8,
        0.008,
        0.26,
        hazardMat,
        a,
      );
    }
  }
  for (const x of [-0.92, 0, 0.92]) {
    for (const z of [7.55, 8.13, 8.71, 11.35, 11.93]) chevron(x, z, 0);
    for (const s of [-1, 1]) box(x + s * 0.33, 0.009, 9.7, 0.036, 0.012, 4.9, AMBER_DIM);
  }
  stencilSign(-5, 15, "BÖLME 08 // TAHLİYE", "#ffc55c", 4, 0.8, 0, 0.034);
  stencilSign(5, 15, "KAPASİTE: 8 OP", "#a4f4ff", 4, 0.8, 0, 0.034);
  for (const s of [-1, 1]) {
    const tint = s < 0 ? AMBER : CYAN;
    junction(mount(s * 3.31, 6.67, north, 0.8), tint);
    // Flatten the armored sleeves into the deck, leaving the pod pad exposed.
    const path = new T.CatmullRomCurve3([[3.31, 6.96], [4, 8.5], [6.8, 11.5], [3.6, 13.6], [1.48, 14.4]]
      .map(([x, z]) => new T.Vector3(s * x!, 0, z!))).getSpacedPoints(52);
    for (let i = 1; i < path.length; i++) {
      const p = path[i - 1]!, q = path[i]!, mid = p.clone().lerp(q, 0.5);
      const a = Math.atan2(q.x - p.x, q.z - p.z);
      // 1mm alternating stagger eliminates miter top-face overlap along curves.
      const stagger = (i % 2) * 0.001;
      box(mid.x, 0.013 + stagger, mid.z, 0.18, 0.024, p.distanceTo(q) + 0.025, VOID_BLACK, a);
      box(mid.x, 0.029 + stagger, mid.z, i % 5 ? 0.043 : 0.205, 0.01, p.distanceTo(q) - 0.012,
        i % 5 ? (s > 0 ? CYAN : GRAPHITE) : STEEL_BRIGHT, a);
    }
    const piston = mount(s * 2.42, 6.67, north, 0.64);
    piston.tube(0, 1.14, 0.16, 0.08, 2.24, STEEL_BRIGHT);
    piston.tube(0, 0.63, 0.16, 0.12, 1.26, GRAPHITE);
    for (const y of [0.15, 1.17, 2.19]) {
      piston.block(0, y, 0.12, 0.54, 0.21, 0.24, STEEL);
      piston.tube(0, y, 0.16, 0.135, 0.09, AMBER_DIM);
    }
    for (const z of [6.67, 18.6]) {
      const post = mount(s * 16.95, z, z < 10 ? north : south, 0.55);
      post.block(0, 0.14, 0.15, 0.44, 0.28, 0.3, GRAPHITE);
      post.tube(0, 1, 0.15, 0.075, 1.8, STEEL_BRIGHT);
      post.tube(0, 1.95, 0.15, 0.11, 0.23, AMBER);
      for (const y of [1.81, 2.09]) post.tube(0, y, 0.15, 0.13, 0.06, GRAPHITE);
    }
    // 08 NW / NE slim emergency intercom & evacuation procedure panels (v_max = 0.24m)
    const intercom = mount(s * 19.4, 6.67, north, 1.05);
    intercom.block(0, 1.26, 0.08, 1.02, 1.16, 0.16, GRAPHITE);
    intercom.block(0, 1.32, 0.175, 0.86, 0.94, 0.03, STEEL);
    intercom.block(-0.22, 1.48, 0.2, 0.32, 0.38, 0.024, VOID_BLACK);
    for (let j = -2; j <= 2; j++) {
      intercom.block(-0.22, 1.48 + j * 0.055, 0.218, 0.24, 0.022, 0.014, STEEL_BRIGHT);
    }
    intercom.block(0.22, 1.54, 0.205, 0.3, 0.16, 0.02, tint);
    intercom.block(0.22, 1.26, 0.205, 0.12, 0.28, 0.04, AMBER_DIM);
    intercom.block(0, 0.96, 0.2, 0.72, 0.12, 0.02, VOID_BLACK);
    for (let j = -2; j <= 2; j++) {
      intercom.block(j * 0.14, 0.96, 0.218, 0.07, 0.05, 0.016, j === 0 ? CRIMSON : tint);
    }
    for (let i = 0; i < 6; i++) {
      const { block, tube } = mount(s * 20.6, 9 + i * 1.05, s < 0 ? west : east, 1);
      block(0, 1.06, 0.11, 1.02, 2.12, 0.22, STEEL);
      block(0, 1.11, 0.225, 0.85, 1.8, 0.02, VOID_BLACK);
      block(0, 1.94, 0.245, 0.69, 0.04, 0.025, i % 3 ? tint : AMBER);
      tube(0, 1.57, 0.245, 0.19, 0.07, STEEL_BRIGHT, "z");
      block(0, 1.57, 0.285, 0.32, 0.14, 0.03, GRAPHITE);
      block(0, 1.61, 0.302, 0.2, 0.016, 0.008, tint);
      block(0, 1, 0.25, 0.44, 0.57, 0.07, STEEL_BRIGHT);
      for (const j of [-1, 1]) {
        block(j * 0.29, 1, 0.255, 0.13, 0.56, 0.08, STEEL, j * 0.14);
        block(j * 0.12, 0.49, 0.255, 0.19, 0.49, 0.08, STEEL);
        block(j * 0.16, 1.04, 0.295, 0.054, 0.45, 0.02, AMBER_DIM);
      }
    }
  }
  consoleBank(mount(-3.8, 18.6, south, 1.56), CYAN);
  cage(mount(3.8, 18.6, south, 1.92));

  /** Recessed industrial floor trench using crisp tiled PBR diamond/slotted grate panels. */
  function grate(x: number, z: number, length: number, angle: number, tint: number) {
    box(x, 0.009, z, length, 0.016, 0.49, VOID_BLACK, angle);
    box(x, 0.019, z, length, 0.005, 0.08, tint, angle);
    const panels = Math.max(1, Math.round(length / 0.96));
    const pitch = length / panels;
    for (let i = 0; i < panels; i++) {
      const u = (i + 0.5) * pitch - length / 2;
      boxMat(
        x + u * Math.cos(angle),
        0.027,
        z - u * Math.sin(angle),
        pitch - 0.02,
        0.011,
        0.46,
        grateMat,
        angle,
      );
    }
  }

  // 01 — two independent cooling circuits and palletized reserves.
  grate(-16, -17.45, 2.16, halfPi, AMBER);
  grate(-18.95, -15, 3.26, north, AMBER);
  for (const x of [-18, -16.58, -15.16, -13.74]) {
    const { block, tube } = mount(x, -18.6, north, 1.35);
    block(0, 0.92, 0.12, 1.33, 1.84, 0.24, GRAPHITE);
    for (let i = -5; i <= 5; i++)
      block(i * 0.11, 0.96, 0.26, 0.055, 1.32, 0.08, STEEL);
    for (const i of [-1, 0, 1]) {
      tube(i * 0.37, 1.98, 0.14, 0.07, 0.3, STEEL_BRIGHT);
      for (const y of [1.89, 2, 2.11]) tube(i * 0.37, y, 0.14, 0.1, 0.046, AMBER_DIM);
    }
    block(0, 1.72, 0.255, 0.54, 0.042, 0.03, AMBER);
  }
  function manifold(m: Rack) {
    m.header(1.64, AMBER_DIM);
    for (const s of [-1, 1]) {
      m.tube(s * 0.36, 0.96, 0.12, 0.095, 1.92, STEEL);
      for (const y of [0.19, 0.84, 1.61]) m.tube(s * 0.36, y, 0.12, 0.115, 0.1, AMBER_DIM);
      m.dial(s * 0.36, 1.32, 0.22);
    }
  }
  for (const z of [-15, -13.25]) manifold(mount(-20.6, z, west, 1.64));
  consoleBank(mount(-20.6, -10.82, west, 1.56), AMBER);
  for (const z of [-17.21, -8.35]) {
    const { block, tube } = mount(-20.6, z, west, 2.14);
    block(0, 0.075, 0.15, 2.12, 0.15, 0.3, GRAPHITE);
    for (const u of [-0.76, -0.23, 0.3]) {
      tube(u, 0.59, 0.15, 0.135, 0.88, STEEL);
      for (const y of [0.22, 0.49, 0.92]) tube(u, y, 0.15, 0.142, y === 0.49 ? 0.15 : 0.05,
        y === 0.49 ? AMBER_DIM : STEEL_BRIGHT);
      tube(u + 0.08, 1.05, 0.15, 0.035, 0.05, GRAPHITE);
    }
    tube(0.82, 0.65, 0.16, 0.11, 1, GRAPHITE);
    for (const y of [0.64, 0.91, 1.12]) tube(0.82, y, 0.16, 0.115, 0.12, AMBER);
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3;
      block(0.82 + Math.sin(a) * 0.059, 0.91 + Math.cos(a) * 0.059, 0.28, 0.055, 0.05, 0.01, GRAPHITE, -a);
    }
  }

  // 02 — returning banks along the solid ends of the glazed partitions.
  for (const x of [-8.38, -6.35, -4.32, -2.29]) cage(mount(x, -18.6, north, 1.92));
  cage(mount(-10.32, -16.56, west, 1.92));
  cage(mount(-0.18, -16.56, east, 1.92));
  grate(-5.25, -17.58, 7.8, north, CYAN);
  // 02 SW sparse corner: low-profile slim O2 manifold gauge panel under G1 + floor grate (v_max = 0.26m)
  grate(-9.2, -8.2, 1.4, north, CYAN);
  {
    const o2Sw = mount(-8.6, -6.59, south, 1.38);
    o2Sw.block(0, 0.36, 0.09, 1.36, 0.46, 0.18, GRAPHITE);
    o2Sw.block(0, 0.6, 0.11, 1.42, 0.06, 0.22, STEEL);
    o2Sw.tube(0, 0.22, 0.19, 0.038, 1.28, CYAN, "x");
    for (const s of [-1, 1]) {
      o2Sw.dial(s * 0.36, 0.42, 0.18);
      o2Sw.tube(s * 0.58, 0.36, 0.14, 0.04, 0.44, STEEL_BRIGHT);
    }
  }
  for (const x of [-10.32, -0.18]) {
    const { block } = mount(x, -11.02, x < -5 ? west : east, 1.1);
    for (const y of [0.31, 0.94]) {
      block(0, y, 0.14, 1.1, 0.61, 0.28, GRAPHITE);
      block(0, y, 0.285, 0.94, 0.46, 0.02, STEEL);
      for (const s of [-1, 1]) {
        block(s * 0.33, y, 0.145, 0.062, 0.62, 0.29, STEEL_BRIGHT);
        for (const j of [-1, 1]) block(s * 0.44, y + j * 0.19, 0.296, 0.039, 0.039, 0.012, VOID_BLACK);
      }
      block(0, y, 0.298, 0.34, 0.04, 0.012, CYAN);
    }
  }

  // 03 — flanged booster skids, bypass elbows and a shadow board.
  for (const m of [mount(10.32, -16.61, east, 1.96), mount(6.3, -6.67, south, 1.4)]) {
    const { block, tube } = m;
    block(0, 0.09, 0.15, 1.4, 0.18, 0.3, GRAPHITE);
    tube(0, 0.46, 0.15, 0.135, 1.38, STEEL, "x");
    for (let i = -5; i <= 5; i++) tube(i * 0.12, 0.46, 0.15, 0.148, 0.046, GRAPHITE, "x");
    tube(0.36, 0.5, 0.2, 0.17, 0.15, AMBER_DIM, "z");
    tube(0.36, 0.5, 0.278, 0.14, 0.025, GRAPHITE, "z");
    tube(0.36, 0.5, 0.292, 0.065, 0.02, STEEL_BRIGHT, "z");
    for (const s of [-1, 1]) {
      tube(s * 0.59, 0.91, 0.14, 0.07, 0.92, STEEL_BRIGHT);
      for (let i = 0; i < 6; i++) {
        const a = (i + 0.5) * halfPi / 6;
        m.block(s * (0.32 + 0.27 * Math.cos(a)), 1.37 + 0.27 * Math.sin(a), 0.14,
          0.19, 0.115, 0.13, STEEL_BRIGHT, s * a);
      }
      m.dial(s * 0.24, 1.37, 0.22);
    }
    tube(0, 1.64, 0.14, 0.07, 0.64, STEEL_BRIGHT, "x");
    block(0, 1.37, 0.11, 0.92, 0.4, 0.22, GRAPHITE);
  }
  // 03 SW sparse corner: slim hydraulic regulator box + dual dials on solid wall W18 (v_max = 0.26m)
  {
    const reg = mount(1.85, -6.67, south, 0.96);
    reg.block(0, 0.98, 0.09, 0.96, 1.12, 0.18, GRAPHITE);
    reg.block(0, 1.02, 0.19, 0.82, 0.9, 0.028, STEEL);
    reg.tube(0, 0.24, 0.12, 0.05, 0.48, AMBER_DIM);
    for (const s of [-1, 1]) {
      reg.dial(s * 0.22, 1.24, 0.18);
      reg.tube(s * 0.34, 0.56, 0.14, 0.036, 0.72, STEEL_BRIGHT);
    }
    reg.block(0, 0.76, 0.215, 0.56, 0.08, 0.025, AMBER);
  }
  grate(9.32, -16.6, 2.2, halfPi, GRAPHITE);
  grate(6.3, -7.61, 1.4, north, GRAPHITE);
  manifold(mount(7.6, -18.6, north, 1.64));
  const tools = mount(3.7, -18.6, north, 2.6);
  tools.block(0, 1.35, 0.1, 2.6, 1.32, 0.2, GRAPHITE);
  tools.block(0, 0.77, 0.15, 2.6, 0.09, 0.3, STEEL);
  for (let i = -4; i <= 4; i++) {
    tools.block(i * 0.26, 1.39, 0.22, 0.053, 0.61 - i * 0.056, 0.04, STEEL_BRIGHT);
    for (const s of [-1, 1]) tools.block(i * 0.26 + s * 0.055, 1.74 - i * 0.028,
      0.22, 0.05, 0.15, 0.04, STEEL_BRIGHT, -s * 0.48);
  }

  // Map 04 is the switch room. Keep archive/control equipment beside its bus.
  function server({ block }: Rack) {
    block(0, 1.05, 0.125, 1, 2.1, 0.25, GRAPHITE);
    for (let i = 0; i < 11; i++) {
      const y = 0.2 + i * 0.17;
      block(0, y, 0.265, 0.87, 0.14, 0.04, i % 4 ? STEEL : VOID_BLACK);
      block(-0.14, y, 0.288, 0.45, 0.053, 0.012, GRAPHITE);
      for (let j = 0; j < 3; j++) block(0.2 + j * 0.07, y, 0.292, 0.04, 0.035, 0.016,
        (i + j) % 5 === 0 ? AMBER : j === i % 3 ? CYAN : GRAPHITE);
    }
  }
  server(mount(-5.18, 18.6, south, 1));
  for (let i = 0; i < 6; i++) server(mount(12.42 + i * 1.08, -18.6, north, 1));
  // 04 SW sparse corner: high-voltage warning panel + vertical cable tray (v_max = 0.24m)
  {
    const hv = mount(12.6, -6.67, south, 1.1);
    hv.block(-0.18, 1.18, 0.09, 0.72, 1.24, 0.18, GRAPHITE);
    hv.block(-0.18, 1.2, 0.19, 0.58, 1.04, 0.028, STEEL);
    for (let i = 0; i < 4; i++) {
      hv.block(-0.18, 1.52 - i * 0.18, 0.215, 0.46, 0.07, 0.02, i % 2 === 0 ? AMBER : VOID_BLACK);
    }
    hv.block(-0.18, 0.82, 0.215, 0.34, 0.05, 0.024, CRIMSON);
    hv.block(0.36, 1.2, 0.09, 0.24, 2.2, 0.18, GRAPHITE);
    for (const u of [0.3, 0.42]) hv.tube(u, 1.2, 0.16, 0.036, 2.16, AMBER_DIM);
    for (let j = -3; j <= 3; j++) hv.block(0.36, 1.2 + j * 0.28, 0.21, 0.26, 0.04, 0.03, STEEL_BRIGHT);
  }
  for (const z of [-16.51, -14.84]) consoleBank(mount(20.6, z, east, 1.56), CYAN);
  for (const z of [-13.35, -12.28, -11.21]) {
    const { block } = mount(20.6, z, east, 1);
    block(0, 0.87, 0.125, 1, 1.74, 0.25, GRAPHITE);
    for (let i = 0; i < 5; i++) {
      const y = 0.2 + i * 0.33;
      block(0, y, 0.265, 0.91, 0.3, 0.04, STEEL);
      block(0, y, 0.292, 0.33, 0.054, 0.025, STEEL_BRIGHT);
    }
  }
  grate(13, -14.5, 7, halfPi, GRAPHITE);
  grate(16.72, -11.5, 6.94, north, GRAPHITE);

  for (const { start, end } of rails) {
    const s = Math.sign(start.x), tint = s < 0 ? CYAN : AMBER;
    for (const percent of [25, 50, 75])
      stencilSign(start.x + (end.x - start.x) * percent / 100, -1.66, percent + "%",
        s < 0 ? "#76dce8" : "#ffb832", 1.36, 0.44, 0, 0.034);
    const side = s < 0 ? west : east;
    // 05/07 slim horizontal cable channels under armored glass G1/G5 (v_max = 0.20m)
    const underGlass = mount(s * 8.8, -6.41, north, 2.6);
    underGlass.block(0, 0.36, 0.075, 2.56, 0.2, 0.15, GRAPHITE);
    underGlass.tube(0, 0.36, 0.145, 0.032, 2.48, tint, "x");
    for (let i = -2; i <= 2; i++) underGlass.block(i * 0.56, 0.36, 0.175, 0.06, 0.22, 0.04, STEEL_BRIGHT);
    for (const z of [-2.49, 2.19]) {
      const tray = mount(s * 20.6, z, side, 1.72);
      junction(tray, tint);
      for (const y of [1.61, 1.89]) tray.block(0, y, 0.13, 1.72, 0.055, 0.26, STEEL);
      for (const i of [-1, 0, 1]) tray.tube(0, 1.75, 0.14 + i * 0.055, 0.04, 1.7, i ? GRAPHITE : AMBER_DIM, "x");
      for (let i = -2; i <= 2; i++) tray.block(i * 0.4, 1.75, 0.26, 0.056, 0.34, 0.04, STEEL_BRIGHT);
    }
    const spare = mount(s * 20.6, -4.64, side, 2.04);
    spare.block(0, 0.77, 0.1, 2.04, 1.54, 0.2, GRAPHITE);
    for (const y of [0.42, 1.12]) for (const u of [-0.65, 0, 0.65]) {
      spare.tube(u, y, 0.235, 0.29, 0.09, STEEL_BRIGHT, "z");
      spare.tube(u, y, 0.28, 0.22, 0.025, GRAPHITE, "z");
      spare.tube(u, y, 0.29, 0.095, 0.03, AMBER_DIM, "z");
    }
    const hub = mount(s * 2.84, 6.33, south, 1.09);
    hub.block(0, 1.4, 0.1, 1.09, 0.56, 0.2, GRAPHITE);
    for (const j of [-1, 1]) {
      hub.dial(j * 0.23, 1.4, 0.22);
      hub.tube(j * 0.23, 0.77, 0.14, 0.04, 0.82, STEEL_BRIGHT);
      hub.tube(0, 0.48 + j * 0.065, 0.14, 0.045, 1.09, STEEL, "x");
    }
  }

  // Ceiling services are hidden in 45° Isometric and revealed in 1st-Person FPS.
  for (const room of rooms) {
    if (room.id === "06") {
      // Circular overhead brushed-steel ventilation ring, turbine hub & radial tie-beams (min.y >= 2.95m)
      const ventRing = new T.Mesh(
        markSharedGeo(new T.TorusGeometry(3.45, 0.2, 12, 48)),
        paint(STEEL),
      );
      ventRing.rotation.x = halfPi;
      ventRing.position.set(0, 3.25, 0);
      ceilingGroup.add(ventRing);
      const ventTrim = new T.Mesh(
        markSharedGeo(new T.TorusGeometry(3.18, 0.045, 8, 48)),
        paint(AMBER),
      );
      ventTrim.rotation.x = halfPi;
      ventTrim.position.set(0, 3.06, 0);
      ceilingGroup.add(ventTrim);
      const hubDrum = new T.Mesh(
        markSharedGeo(new T.CylinderGeometry(1.12, 1.28, 0.34, 24)),
        paint(GRAPHITE),
      );
      hubDrum.position.set(0, 3.26, 0);
      ceilingGroup.add(hubDrum);
      // Radial steel tie-beams, flange collars & turbine louver blades (0 extra draw calls)
      for (let i = 0; i < 4; i++) {
        const a = i * halfPi + Math.PI / 4;
        box(Math.sin(a) * 3.1, 3.22, Math.cos(a) * 3.1, 0.24, 0.22, 5.4, STEEL, a, roof);
        box(Math.sin(a) * 3.45, 2.98, Math.cos(a) * 3.45, 1.1, 0.06, 0.16, AMBER, a, roof);
        box(Math.sin(a) * 3.45, 3.25, Math.cos(a) * 3.45, 0.34, 0.44, 0.44, STEEL_BRIGHT, a, roof);
      }
      for (let i = 0; i < 6; i++) {
        const a = i * Math.PI / 3;
        box(Math.sin(a) * 0.56, 3.08, Math.cos(a) * 0.56, 0.14, 0.04, 1.02, STEEL_BRIGHT, a, roof, 0.24);
      }
      continue;
    }
    const run = room.width - 1.4;
    const { block, tube } = mount(room.x, room.z, north, 0, ceilingGroup);
    block(0, 3, -1.72, run, 0.32, 0.72, STEEL);
    for (const v of [1.38, 1.74]) tube(0, 3, v, 0.125, run, STEEL_BRIGHT, "x");
    const bays = Math.ceil(run / 3.6);
    for (let i = 0; i < bays; i++) {
      const u = run * ((i + 0.5) / bays - 0.5);
      block(u, 3, -1.72, 0.11, 0.4, 0.79, GRAPHITE);
      block(u, 2.81, 1.56, 0.12, 0.09, 0.85, GRAPHITE);
      for (const v of [-1.72, 1.19, 1.93]) block(u, 3.43, v, 0.065, 1.22, 0.065, STEEL);
      for (const v of [1.38, 1.74]) tube(u, 3, v, 0.152, 0.14, AMBER_DIM, "x");
      block(u, 2.73, -1.72, 1.28, 0.16, 0.49, GRAPHITE);
      tube(u, 2.57, -1.72, 0.087, 1.11, BAY_LIGHT[room.id]!, "x", fluorescent);
      for (let j = -3; j <= 3; j++) {
        block(u + j * 0.18, 2.45, -1.72, 0.028, 0.032, 0.35, STEEL);
        for (const v of [-1.89, -1.55]) block(u + j * 0.18, 2.56, v, 0.028, 0.24, 0.028, STEEL);
      }
    }
  }
  for (const [parent, shapes] of fittings) for (const [shape, finishes] of shapes) {
    for (const [material, instances] of finishes) {
      const mesh = new T.InstancedMesh(shape, material, instances.length);
      instances.forEach(({ matrix, tint }, i) => {
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, tint);
      });
      parent.add(mesh);
    }
  }

  // Commit batched static geometry into InstancedMeshes
  const unitBox = cube;
  function commit(parent: T.Group, source: typeof batches, geometry = unitBox): void {
    for (const [mat, matrices] of source) {
      const mesh = new T.InstancedMesh(geometry, mat, matrices.length);
      matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
      parent.add(mesh);
    }
  }
  // Taper only across the cap so long walls retain their exact end points.
  const cap = markSharedGeo(unitBox.clone());
  const vertices = cap.getAttribute("position");
  for (let i = 0; i < vertices.count; i++) {
    if (vertices.getY(i) > 0) vertices.setZ(i, vertices.getZ(i) * 0.74);
  }
  cap.computeVertexNormals();
  commit(group, caps, cap);
  commit(group, batches);
  commit(ceilingGroup, roof);

  const gradient = createGlowTexture();
  const plane = markSharedGeo(new T.PlaneGeometry());
  const ao = new T.InstancedMesh(plane, markSharedMat(new T.MeshBasicMaterial({
    color: 0x010305, map: gradient, transparent: true, opacity: 0.45, depthWrite: false,
  })), shadows.length);
  shadows.forEach((matrix, i) => ao.setMatrixAt(i, matrix));
  group.add(ao);
  const contacts = new T.InstancedMesh(plane, markSharedMat(new T.MeshBasicMaterial({
    color: 0x010305, map: gradient, transparent: true, opacity: 0.45, depthWrite: false,
  })), footprints.length);
  footprints.forEach((matrix, i) => contacts.setMatrixAt(i, matrix));
  contacts.renderOrder = 1;
  group.add(contacts);

  const lights = new T.InstancedMesh(plane, markSharedMat(new T.MeshBasicMaterial({
    map: gradient, transparent: true, opacity: 0.38, depthWrite: false,
  })), pools.length);
  pools.forEach(({ matrix, tint }, i) => {
    lights.setMatrixAt(i, matrix);
    lights.setColorAt(i, tint);
  });
  lights.name = "DeckLightPools";
  lights.renderOrder = -2;
  group.add(lights);

  const signs = markSharedGeo(new T.BufferGeometry());
  signs.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
  signs.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  const stencilTex = ctx ? surfaceMap(ctx, true) : null;
  group.add(new T.Mesh(
    signs,
    markSharedMat(new T.MeshBasicMaterial({ map: stencilTex, transparent: true, depthWrite: false })),
  ));

  group.userData.setBlackout = (active: boolean) => {
    fluorescent.color.setHex(active ? 0x161b22 : 0xffffff);
    glassMat.emissiveIntensity = active ? 0.35 : 0.9;
  };
  return group;
}
