import * as T from "three";
import { balance, getOperatorProfile, OP_ROSTER, sector07, type PlayerSnapshot } from "@oksijen/shared";
import { deckHeight } from "./ICameraController";
import type { OperatorVisualHandle } from "./visualTypes";

const O2_CYAN = 0x38e8ff;
const O2_AMBER = 0xffb000;
const O2_CRIMSON = 0xff2a3c;
const O2_OFF = 0x18252b;

const RING_INTERACT = 0x55ff99;
const RING_READY = 0x38e8ff;
const RING_LOCAL = 0xffb000;

const COL_DARK = 0x151c20;
const COL_BLACK = 0x0d1316;
const COL_RUBBER = 0x222c30;
const COL_STEEL = 0x8b9698;
const COL_BRASS = 0xd0883c;

const FLOOR_Y = 0.005;
const HIP_BASE_Y = FLOOR_Y + 0.91;

// Phase 2: 110° Raycasted Glass-Piercing Flashlight constants
// Only opaque concrete walls (blocksSight === true) clip the beam;
// cyan armored glass partitions (sector07.windows, blocksSight === false) transmit light freely!
const OPAQUE_WALLS = sector07.walls.filter((w) => w.blocksSight);
const OPAQUE_WALL_BOUNDS = new Float32Array(OPAQUE_WALLS.length * 4);
for (let i = 0; i < OPAQUE_WALLS.length; i++) {
  const w = OPAQUE_WALLS[i]!;
  const off = i * 4;
  OPAQUE_WALL_BOUNDS[off] = w.x - w.width * 0.5;
  OPAQUE_WALL_BOUNDS[off + 1] = w.x + w.width * 0.5;
  OPAQUE_WALL_BOUNDS[off + 2] = w.z - w.depth * 0.5;
  OPAQUE_WALL_BOUNDS[off + 3] = w.z + w.depth * 0.5;
}
const FLASHLIGHT_RAYS = 512;
const FLASHLIGHT_RANGE = 13;
const FLASHLIGHT_HALF_RAD = T.MathUtils.degToRad(balance.visibility.flashlightDegrees / 2);
const raySin = new Float32Array(FLASHLIGHT_RAYS);
const rayCos = new Float32Array(FLASHLIGHT_RAYS);
for (let i = 0; i < FLASHLIGHT_RAYS; i++) {
  const angle = ((i + 0.5) * 2 / FLASHLIGHT_RAYS - 1) * FLASHLIGHT_HALF_RAD;
  raySin[i] = Math.sin(angle);
  rayCos[i] = Math.cos(angle);
}

let sharedBlackoutLevel = 0;

/** Smoothly sync global emergency blackout factor (0 = normal, 1 = 12% blackout) to all operator flashlights. */
export function setOperatorBlackoutLevel(level: number): void {
  sharedBlackoutLevel = Math.max(0, Math.min(1, level));
}

function castRayOpaqueWalls(ox: number, oz: number, dx: number, dz: number, maxRange: number): number {
  let bestT = maxRange;
  const len = OPAQUE_WALL_BOUNDS.length;
  const dxZero = Math.abs(dx) < 1e-8;
  const dzZero = Math.abs(dz) < 1e-8;
  const invX = dxZero ? 0 : 1 / dx;
  const invZ = dzZero ? 0 : 1 / dz;

  for (let off = 0; off < len; off += 4) {
    const minX = OPAQUE_WALL_BOUNDS[off]!;
    const maxX = OPAQUE_WALL_BOUNDS[off + 1]!;
    const minZ = OPAQUE_WALL_BOUNDS[off + 2]!;
    const maxZ = OPAQUE_WALL_BOUNDS[off + 3]!;

    let tmin = 0;
    let tmax = bestT;

    if (dxZero) {
      if (ox < minX || ox > maxX) continue;
    } else {
      let t1 = (minX - ox) * invX;
      let t2 = (maxX - ox) * invX;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    if (dzZero) {
      if (oz < minZ || oz > maxZ) continue;
    } else {
      let t1 = (minZ - oz) * invZ;
      let t2 = (maxZ - oz) * invZ;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    if (tmin >= 0 && tmin < bestT) {
      bestT = tmin;
    }
  }
  return bestT;
}

// Compare distances before filtering. Interpolating the distances themselves
// would let the beam bleed through the corners of a doorway.
const beamGLSL = `
  uniform highp sampler2D lampDepth;
  uniform float halfAngle, emergency;
  float lampVisibility(vec2 uv, float d) {
    float hit = texture2D(lampDepth, uv).r;
    return smoothstep(-0.012, min(0.52, hit * 0.22), hit - d);
  }
  float beam(vec2 p, float row, float bias, float range) {
    float d = length(p);
    if (p.y <= 0.0 || d >= range) return 0.0;
    float u = atan(p.x, p.y) / halfAngle;
    if (abs(u) >= 1.0) return 0.0;
    vec2 uv = vec2(0.5 + 0.5 * u, row);
    vec2 du = vec2(1.0 / ${FLASHLIGHT_RAYS}.0, 0.0);
    float r = max(0.0, d - bias);
    float v = lampVisibility(uv, r);
    // A soft penumbra on the lit side only. Never average light into shadow.
    float inner = lampVisibility(uv-du,r) + lampVisibility(uv+du,r);
    float outer = lampVisibility(uv-3.0*du,r) + lampVisibility(uv+3.0*du,r);
    v *= smoothstep(1.8, 4.0, (inner + outer) / max(v, 0.001));
    float cosTheta = p.y / d;
    float spill = smoothstep(cos(halfAngle), 0.90, cosTheta);
    float hotspot = smoothstep(0.84, 0.992, cosTheta) * 0.22;
    float angular = spill * (0.94 + hotspot);
    float dNorm = d * (${FLASHLIGHT_RANGE}.0 / range);
    float radial = (1.0 - smoothstep(0.52 * range, range, d)) / (1.0 + 0.052*dNorm*dNorm);
    return v * angular * radial * smoothstep(0.0, 0.30, d);
  }
`;

/** One row per visible operator. Both the mist and the actual lit surfaces use the same occlusion. */
export function createFlashlightField() {
  const capacity = OP_ROSTER.length;
  const depths = new Float32Array(FLASHLIGHT_RAYS * capacity);
  const atlas = new T.DataTexture(depths, FLASHLIGHT_RAYS, capacity, T.RedFormat, T.FloatType);
  atlas.userData.shared = true;
  const poses = Array.from({ length: capacity }, () => new T.Vector4(NaN, NaN, 0, 0));
  const elevations = Array.from({ length: capacity }, () => new T.Vector2());
  const ranges = new Float32Array(capacity).fill(FLASHLIGHT_RANGE);
  atlas.needsUpdate = true;
  const uniforms = {
    lampDepth: { value: atlas }, lampRanges: { value: ranges },
    halfAngle: { value: FLASHLIGHT_HALF_RAD }, emergency: { value: 0 },
    lampElevation: { value: elevations }, lampPose: { value: poses }, lampCount: { value: 0 },
  };
  function write(origin: T.Vector3, yaw: number, pitch?: number, rangeMult = 1): number {
    const i = uniforms.lampCount.value;
    if (i >= capacity) return -1;
    uniforms.lampCount.value++;
    uniforms.emergency.value = sharedBlackoutLevel;
    // Zero altitude selects the original isometric lighting profile.
    elevations[i]!.set(pitch === undefined ? 0 : origin.y, Math.tan(pitch ?? 0));
    const pose = poses[i]!;
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const range = FLASHLIGHT_RANGE * (rangeMult > 0 && Number.isFinite(rangeMult) ? rangeMult : 1);
    if (
      Math.abs(pose.x - origin.x) > 1e-4 ||
      Math.abs(pose.y - origin.z) > 1e-4 ||
      Math.abs(pose.z - sin) > 1e-4 ||
      Math.abs(pose.w - cos) > 1e-4 ||
      Math.abs(ranges[i]! - range) > 1e-4 ||
      Number.isNaN(pose.x)
    ) {
      pose.set(origin.x, origin.z, sin, cos);
      ranges[i] = range;
      const rowOffset = i * FLASHLIGHT_RAYS;
      for (let j = 0; j < FLASHLIGHT_RAYS; j++) {
        const rs = raySin[j]!;
        const rc = rayCos[j]!;
        depths[rowOffset + j] = castRayOpaqueWalls(
          origin.x,
          origin.z,
          rs * cos + rc * sin,
          rc * cos - rs * sin,
          range,
        );
      }
      atlas.needsUpdate = true;
    }
    return (i + 0.5) / capacity;
  }

  // Apply bounce in linear space before ACES so it follows grates, rails and
  // wall relief. Saturate the combined exposure instead of adding white fans.
  function illuminate(root: T.Object3D): void {
    root.traverse(node => {
      if (!(node instanceof T.Mesh) || !(node.material instanceof T.MeshStandardMaterial)) return;
      const mat = node.material;
      mat.onBeforeCompile = shader => {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = "varying vec3 bunkerPos;\n" + shader.vertexShader.replace(
          "#include <project_vertex>", `
          #include <project_vertex>
          vec4 localPoint = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            localPoint = instanceMatrix * localPoint;
          #endif
          bunkerPos = (modelMatrix * localPoint).xyz;`);
        shader.fragmentShader = `
          varying vec3 bunkerPos;
          uniform vec2 lampElevation[${capacity}];
          uniform vec4 lampPose[${capacity}];
          uniform float lampRanges[${capacity}];
          uniform int lampCount;
          ${beamGLSL}
        ` + shader.fragmentShader.replace("#include <opaque_fragment>", `
          float exposureSum = 0.0;
          vec3 surfaceNormal = inverseTransformDirection(normal, viewMatrix);
          for (int i = 0; i < ${capacity}; ++i) {
            if (i >= lampCount) break;
            vec4 pose = lampPose[i];
            float range = lampRanges[i];
            vec2 delta = bunkerPos.xz - pose.xy;
            vec2 p = vec2(dot(delta, vec2(pose.w,-pose.z)), dot(delta, pose.zw));
            if (p.y <= 0.0 || dot(p,p) >= range*range) continue;
            vec2 elevation = lampElevation[i];
            float lampY = elevation.x > 0.0 ? elevation.x : 1.42;
            vec3 toLamp = vec3(-delta.x, lampY - bunkerPos.y, -delta.y);
            float facing = max(0.0, dot(surfaceNormal, normalize(toLamp)));
            float wall = 1.0 - abs(surfaceNormal.y);
            float strength = beam(p, (float(i)+0.5)/${capacity}.0, wall * 0.34 * facing, range);
            float offAxis = abs(toLamp.y + elevation.y * p.y);
            float height = elevation.x > 0.0
              ? 1.0 - smoothstep(0.4 + 0.23*p.y, 1.2 + 0.55*p.y, offAxis)
              : 1.0 - smoothstep(1.55, 2.65, bunkerPos.y);
            float bounce = exp(-0.32 * dot(p-vec2(0.0,2.7), p-vec2(0.0,2.7)));
            exposureSum += strength * height * (0.24 + 0.7*facing + 0.38*bounce);
          }
          outgoingLight += (diffuseColor.rgb + 0.047) * vec3(0.66,0.86,1.0)
            * (1.0 - exp(-exposureSum)) * (0.68 + emergency * 2.8);
          #include <opaque_fragment>`);
      };
    });
  }
  return {
    uniforms, illuminate, write,
    beginFrame: () => { uniforms.lampCount.value = 0; },
    dispose: () => atlas.dispose(),
  };
}

function createMist(field: ReturnType<typeof createFlashlightField>, rangeMult: number) {
  // Nested conical sheets approximate the vertical integral of suspended dust.
  // Curving the sheets down and fading them into the deck avoids a level stripe in FPS.
  const geo = cachedGeo("lampMist", () => {
    const vertices: number[] = [], indices: number[] = [];
    for (const slope of [0.055, 0.115, 0.19, 0.29, 0.41]) {
      const base = vertices.length / 3;
      for (let i = 0; i <= 32; i++) {
        const a = (i / 16 - 1) * FLASHLIGHT_HALF_RAD;
        const r = Math.min(FLASHLIGHT_RANGE, 1.6 / slope);
        vertices.push(0, 0, 0, Math.sin(a) * r, -r * slope, Math.cos(a) * r);
        const n = base + i * 2;
        if (i > 0) indices.push(n - 2, n - 1, n + 1);
      }
    }
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
    geometry.setIndex(indices);
    return geometry;
  });
  const safeMult = rangeMult > 0 && Number.isFinite(rangeMult) ? rangeMult : 1;
  const row = { value: 0 }, time = { value: 0 }, density = { value: 1 };
  const mistRange = { value: FLASHLIGHT_RANGE * safeMult };
  const mistScale = { value: safeMult };
  const material = new T.ShaderMaterial({
    uniforms: { ...field.uniforms, row, time, density, mistRange, mistScale },
    side: T.DoubleSide, transparent: true, depthWrite: false, blending: T.NormalBlending,
    vertexShader: `
      uniform float mistScale;
      varying vec3 point;
      varying float altitude;
      void main(){
        point = vec3(position.x * mistScale, position.y, position.z * mistScale);
        altitude = (modelMatrix * vec4(position,1.0)).y;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
      }`,
    fragmentShader: `
      ${beamGLSL}
      varying vec3 point;
      varying float altitude;
      uniform float row, time, density, mistRange;
      void main(){
        float dist = length(point.xz);
        float deckFade = smoothstep(0.08, 0.58, altitude);
        float originFade = smoothstep(0.16, 0.68, dist);
        float fog = beam(point.xz, row, 0.0, mistRange) * deckFade * originFade;
        float dust = sin(dot(point,vec3(3.1,5.7,1.4))+time*0.53) * sin(point.z*3.7-time*0.34);
        float alpha = fog * (0.91 + dust*0.09) * density * (0.018 + emergency*0.052);
        gl_FragColor = vec4(0.32,0.56,0.72,alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  material.forceSinglePass = true;
  const mesh = new T.Mesh(geo, material);
  mesh.scale.set(safeMult, 1, safeMult);
  mesh.renderOrder = 3;
  return { mesh, row, time, density };
}

// =============================================================================
// Phase 4: Sculpted Astra Brutalist Low-Poly Geometry, Procedural PBR Suit Maps
// =============================================================================

type MatKind = "paint" | "metal" | "fabric" | "glass" | "light";
type Vec3Tuple = [number, number, number];
type ShellRow = [height: number, width: number, depth: number, zOffset?: number];

interface OperatorPbrMaps {
  fabricBump: T.CanvasTexture | null;
  fabricRoughness: T.CanvasTexture | null;
  armorBump: T.CanvasTexture | null;
  armorRoughness: T.CanvasTexture | null;
  visorRoughness: T.CanvasTexture | null;
}

const geoCache = new Map<string, T.BufferGeometry>();
const matCache = new Map<string, T.Material>();
const mergedMatCache = new Map<MatKind, T.Material>();
let operatorPbrMapsCache: OperatorPbrMaps | null = null;

function makeSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function createSharedCanvasPbrTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, size: number) => void,
): T.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  draw(ctx, size);
  const tex = new T.CanvasTexture(canvas);
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.anisotropy = 4;
  tex.userData.shared = true;
  tex.needsUpdate = true;
  return tex;
}

function getOperatorPbrMaps(): OperatorPbrMaps {
  if (operatorPbrMapsCache) return operatorPbrMapsCache;

  // 1. Ribbed kevlar / hazmat suit fabric (matte woven grain + horizontal pressure-suit ribbing)
  const fabricBump = createSharedCanvasPbrTexture(128, (ctx, s) => {
    const rand = makeSeededRandom(0x4b455631);
    ctx.fillStyle = "#7a7a7a";
    ctx.fillRect(0, 0, s, s);

    // Subtle horizontal pressure-suit ribs
    for (let y = 0; y < s; y += 8) {
      const grad = ctx.createLinearGradient(0, y, 0, y + 8);
      grad.addColorStop(0, "#5c5c5c");
      grad.addColorStop(0.28, "#a6a6a6");
      grad.addColorStop(0.62, "#8f8f8f");
      grad.addColorStop(1, "#585858");
      ctx.fillStyle = grad;
      ctx.fillRect(0, y, s, 8);
    }

    // Fine diagonal kevlar twill weave
    for (let y = 0; y < s; y += 2) {
      for (let x = 0; x < s; x += 2) {
        const twill = ((x + y) >> 1) & 1;
        const jitter = Math.floor((rand() - 0.5) * 20);
        const v = Math.max(0, Math.min(255, (twill ? 148 : 108) + jitter));
        ctx.fillStyle = `rgba(${v},${v},${v},0.48)`;
        ctx.fillRect(x, y, 2, 2);
      }
    }

    // Ripstop cross-reinforcement grid
    ctx.fillStyle = "rgba(210,210,210,0.22)";
    for (let i = 0; i < s; i += 16) {
      ctx.fillRect(i, 0, 1, s);
      ctx.fillRect(0, i, s, 1);
    }
  });

  const fabricRoughness = createSharedCanvasPbrTexture(128, (ctx, s) => {
    const rand = makeSeededRandom(0x4b455632);
    // High roughness matte textile base (0.86 - 0.96)
    ctx.fillStyle = "#e4e4e4";
    ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 8) {
      ctx.fillStyle = "rgba(250,250,250,0.28)";
      ctx.fillRect(0, y, s, 2);
      ctx.fillStyle = "rgba(196,196,196,0.26)";
      ctx.fillRect(0, y + 3, s, 3);
    }
    for (let i = 0; i < 1600; i++) {
      const v = 208 + Math.floor(rand() * 42);
      ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
      ctx.fillRect(rand() * s, rand() * s, 2, 2);
    }
  });

  // 2. Brushed painted armor metal (micro-brushed grain + recessed industrial panel seams + rivets)
  const armorBump = createSharedCanvasPbrTexture(128, (ctx, s) => {
    const rand = makeSeededRandom(0x41524d31);
    ctx.fillStyle = "#848484";
    ctx.fillRect(0, 0, s, s);

    // Fine directional horizontal micro-brush strokes
    for (let i = 0; i < 640; i++) {
      const y = Math.floor(rand() * s);
      const x = Math.floor(rand() * s);
      const len = 8 + Math.floor(rand() * 34);
      const bright = rand() > 0.5;
      ctx.fillStyle = bright ? "rgba(176,176,176,0.22)" : "rgba(92,92,92,0.22)";
      ctx.fillRect(x, y, len, 1);
    }

    // Crisp recessed industrial armor panel seams
    ctx.fillStyle = "#3a3a3a";
    ctx.fillRect(0, 0, s, 2);
    ctx.fillRect(0, 0, 2, s);
    ctx.fillRect(0, 64, s, 2);
    ctx.fillRect(64, 0, 2, s);
    ctx.fillStyle = "#a8a8a8";
    ctx.fillRect(0, 2, s, 1);
    ctx.fillRect(2, 0, 1, s);
    ctx.fillRect(0, 66, s, 1);
    ctx.fillRect(66, 0, 1, s);

    // Subtle corner fastener dimples
    for (const px of [9, 55, 73, 119]) {
      for (const py of [9, 55, 73, 119]) {
        ctx.fillStyle = "#4c4c4c";
        ctx.fillRect(px - 1, py - 1, 3, 3);
        ctx.fillStyle = "#b8b8b8";
        ctx.fillRect(px, py, 1, 1);
      }
    }
  });

  const armorRoughness = createSharedCanvasPbrTexture(128, (ctx, s) => {
    const rand = makeSeededRandom(0x41524d32);
    // Satin brushed metal base with subtle brushed wear bands
    ctx.fillStyle = "#b4b4b4";
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 520; i++) {
      const y = Math.floor(rand() * s);
      const x = Math.floor(rand() * s);
      const len = 10 + Math.floor(rand() * 44);
      const v = 136 + Math.floor(rand() * 76);
      ctx.fillStyle = `rgba(${v},${v},${v},0.34)`;
      ctx.fillRect(x, y, len, 1);
    }
    // Rougher matte dirt inside panel seams, slightly polished edge wear next to seams
    ctx.fillStyle = "#e8e8e8";
    ctx.fillRect(0, 0, s, 2);
    ctx.fillRect(0, 0, 2, s);
    ctx.fillRect(0, 64, s, 2);
    ctx.fillRect(64, 0, 2, s);
    ctx.fillStyle = "#7e7e7e";
    ctx.fillRect(2, 2, s - 4, 2);
    ctx.fillRect(2, 66, s - 4, 2);
  });

  // 3. Crisp reflective armored visor sheen (low-roughness optical center + subtle anti-glare bezel rim)
  const visorRoughness = createSharedCanvasPbrTexture(128, (ctx, s) => {
    const grad = ctx.createLinearGradient(0, 0, s, s);
    grad.addColorStop(0, "#323232");
    grad.addColorStop(0.32, "#1c1c1c");
    grad.addColorStop(0.55, "#2b2b2b");
    grad.addColorStop(0.8, "#1e1e1e");
    grad.addColorStop(1, "#3c3c3c");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, s, s);
    // Diagonal crisp specular coating streak
    ctx.strokeStyle = "rgba(18,18,18,0.55)";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(14, s - 8);
    ctx.lineTo(s - 8, 14);
    ctx.stroke();
  });

  operatorPbrMapsCache = {
    fabricBump,
    fabricRoughness,
    armorBump,
    armorRoughness,
    visorRoughness,
  };
  return operatorPbrMapsCache;
}

function cachedGeo(key: string, build: () => T.BufferGeometry): T.BufferGeometry {
  let g = geoCache.get(key);
  if (!g) {
    g = build();
    g.userData.shared = true;
    geoCache.set(key, g);
  }
  return g;
}

function buildStandardMat(color: number, kind: MatKind, vertexColors: boolean): T.Material {
  if (kind === "light") {
    const m = new T.MeshBasicMaterial({ color, vertexColors });
    m.userData.kind = kind;
    m.userData.shared = true;
    return m;
  }
  const pbr = getOperatorPbrMaps();
  const params: T.MeshStandardMaterialParameters = {
    color,
    vertexColors,
    flatShading: true,
    metalness: kind === "metal" ? 0.72 : kind === "glass" ? 0.78 : kind === "fabric" ? 0.06 : 0.34,
    roughness: kind === "metal" ? 0.36 : kind === "glass" ? 0.14 : kind === "fabric" ? 0.92 : 0.54,
  };
  if (kind === "fabric") {
    if (pbr.fabricBump) {
      params.bumpMap = pbr.fabricBump;
      params.bumpScale = 0.015;
    }
    if (pbr.fabricRoughness) {
      params.roughnessMap = pbr.fabricRoughness;
    }
  } else if (kind === "paint" || kind === "metal") {
    if (pbr.armorBump) {
      params.bumpMap = pbr.armorBump;
      params.bumpScale = kind === "metal" ? 0.007 : 0.0085;
    }
    if (pbr.armorRoughness) {
      params.roughnessMap = pbr.armorRoughness;
    }
  } else if (kind === "glass") {
    if (pbr.visorRoughness) {
      params.roughnessMap = pbr.visorRoughness;
    }
    params.emissive = new T.Color(0x0d2630);
    params.emissiveIntensity = 0.28;
  }
  const m = new T.MeshStandardMaterial(params);
  m.userData.kind = kind;
  m.userData.shared = true;
  return m;
}

function getMat(colorOrMat: number | T.Material, kind: MatKind = "paint"): T.Material {
  if (typeof colorOrMat !== "number") return colorOrMat;
  const key = `${colorOrMat}/${kind}`;
  let m = matCache.get(key);
  if (!m) {
    m = buildStandardMat(colorOrMat, kind, false);
    matCache.set(key, m);
  }
  return m;
}

function getMergedMat(kind: MatKind): T.Material {
  let m = mergedMatCache.get(kind);
  if (!m) {
    m = buildStandardMat(0xffffff, kind, true);
    mergedMatCache.set(kind, m);
  }
  return m;
}

const metal = (c: number): T.Material => getMat(c, "metal");
const fabric = (c: number): T.Material => getMat(c, "fabric");
const lit = (c: number): T.Material => getMat(c, "light");
const glass = (c: number): T.Material => getMat(c, "glass");

function computeBoxProjectedUvs(positions: number[], scale: number): Float32Array {
  const vertCount = Math.floor(positions.length / 3);
  const uvs = new Float32Array(vertCount * 2);
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const x0 = positions[i]!;
    const y0 = positions[i + 1]!;
    const z0 = positions[i + 2]!;
    const x1 = positions[i + 3]!;
    const y1 = positions[i + 4]!;
    const z1 = positions[i + 5]!;
    const x2 = positions[i + 6]!;
    const y2 = positions[i + 7]!;
    const z2 = positions[i + 8]!;

    const ax = x1 - x0;
    const ay = y1 - y0;
    const az = z1 - z0;
    const bx = x2 - x0;
    const by = y2 - y0;
    const bz = z2 - z0;
    const nx = Math.abs(ay * bz - az * by);
    const ny = Math.abs(az * bx - ax * bz);
    const nz = Math.abs(ax * by - ay * bx);

    const uvOff = (i / 3) * 2;
    if (nx >= ny && nx >= nz) {
      uvs[uvOff] = z0 * scale;
      uvs[uvOff + 1] = y0 * scale;
      uvs[uvOff + 2] = z1 * scale;
      uvs[uvOff + 3] = y1 * scale;
      uvs[uvOff + 4] = z2 * scale;
      uvs[uvOff + 5] = y2 * scale;
    } else if (ny >= nz) {
      uvs[uvOff] = x0 * scale;
      uvs[uvOff + 1] = z0 * scale;
      uvs[uvOff + 2] = x1 * scale;
      uvs[uvOff + 3] = z1 * scale;
      uvs[uvOff + 4] = x2 * scale;
      uvs[uvOff + 5] = z2 * scale;
    } else {
      uvs[uvOff] = x0 * scale;
      uvs[uvOff + 1] = y0 * scale;
      uvs[uvOff + 2] = x1 * scale;
      uvs[uvOff + 3] = y1 * scale;
      uvs[uvOff + 4] = x2 * scale;
      uvs[uvOff + 5] = y2 * scale;
    }
  }
  return uvs;
}

function buildGeom(positions: number[]): T.BufferGeometry {
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
  g.computeVertexNormals();
  return g;
}

function pushFace(out: number[], a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, d?: Vec3Tuple): void {
  out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  if (d) {
    out.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  }
}

function bevelGeo(w: number, h: number, d: number, b: number): T.BufferGeometry {
  return cachedGeo(`b:${w},${h},${d},${b}`, () => {
    const e: Vec3Tuple = [w * 0.5, h * 0.5, d * 0.5];
    const u = Math.min(b, e[0] * 0.8, e[1] * 0.8, e[2] * 0.8);
    const out: number[] = [];

    const point = (s: Vec3Tuple, k: number): Vec3Tuple => [
      s[0] * (e[0] - (k === 0 ? 0 : u)),
      s[1] * (e[1] - (k === 1 ? 0 : u)),
      s[2] * (e[2] - (k === 2 ? 0 : u)),
    ];

    const poly = (pts: Vec3Tuple[], normal: Vec3Tuple): void => {
      const p0 = pts[0]!;
      const p1 = pts[1]!;
      const p2 = pts[2]!;
      const ax = p1[0] - p0[0];
      const ay = p1[1] - p0[1];
      const az = p1[2] - p0[2];
      const bx = p2[0] - p0[0];
      const by = p2[1] - p0[1];
      const bz = p2[2] - p0[2];
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      const ordered = cx * normal[0] + cy * normal[1] + cz * normal[2] < 0 ? [...pts].reverse() : pts;
      pushFace(out, ordered[0]!, ordered[1]!, ordered[2]!, ordered[3]);
    };

    const quad: [number, number][] = [
      [1, 1],
      [-1, 1],
      [-1, -1],
      [1, -1],
    ];
    for (let k = 0; k < 3; k++) {
      for (const sign of [-1, 1]) {
        const s: Vec3Tuple = [1, 1, 1];
        s[k] = sign;
        const n: Vec3Tuple = [0, 0, 0];
        n[k] = sign;
        const ring = quad.map(([qa, qb]) => {
          const t: Vec3Tuple = [s[0], s[1], s[2]];
          t[(k + 1) % 3] = qa;
          t[(k + 2) % 3] = qb;
          return point(t, k);
        });
        poly(ring, n);
      }
    }
    for (let k = 0; k < 3; k++) {
      const i = (k + 1) % 3;
      const j = (k + 2) % 3;
      for (const a of [-1, 1]) {
        for (const bv of [-1, 1]) {
          const s: Vec3Tuple = [0, 0, 0];
          s[i] = a;
          s[j] = bv;
          const t: Vec3Tuple = [s[0], s[1], s[2]];
          const v: Vec3Tuple = [s[0], s[1], s[2]];
          t[k] = 1;
          v[k] = -1;
          poly([point(t, i), point(t, j), point(v, j), point(v, i)], s);
        }
      }
    }
    for (const a of [-1, 1]) {
      for (const bv of [-1, 1]) {
        for (const c of [-1, 1]) {
          const s: Vec3Tuple = [a, bv, c];
          poly([point(s, 0), point(s, 1), point(s, 2)], s);
        }
      }
    }
    return buildGeom(out);
  });
}

function makeGroup(parent: T.Object3D, x = 0, y = 0, z = 0, joint = false): T.Group {
  const g = new T.Group();
  g.position.set(x, y, z);
  if (joint) g.userData.joint = true;
  parent.add(g);
  return g;
}

function addPart(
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
  const m = new T.Mesh(geometry, material);
  m.position.set(x, y, z);
  if (rx || ry || rz) m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

function addBox(
  parent: T.Object3D,
  colorOrMat: number | T.Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  bevel = 0.008,
  rx = 0,
  ry = 0,
  rz = 0,
): T.Mesh {
  const mat = getMat(colorOrMat);
  if (d <= 0.012 && d < Math.min(w, h) * 0.85 && Math.abs(ry) < 0.5 && Math.abs(rx) < 0.65) {
    const geo = cachedGeo(`plane:${w},${h}`, () => new T.PlaneGeometry(w, h));
    const panel = addPart(parent, geo, mat, x, y, z, rx, ry, rz);
    panel.translateZ(d * 0.5);
    return panel;
  }
  const useBevel = bevel >= 0.02 || (bevel >= 0.016 && z > 0.08);
  const geo = useBevel
    ? bevelGeo(w, h, d, bevel)
    : cachedGeo(`box:${w},${h},${d}`, () => new T.BoxGeometry(w, h, d));
  return addPart(parent, geo, mat, x, y, z, rx, ry, rz);
}

function addCyl(
  parent: T.Object3D,
  colorOrMat: number | T.Material,
  x: number,
  y: number,
  z: number,
  rt: number,
  rb: number,
  h: number,
  n = 10,
  rx = 0,
  ry = 0,
  rz = 0,
): T.Mesh {
  const segs = n < 24 ? Math.min(n, rt < 0.03 ? 6 : rt < 0.09 ? 8 : 12) : n;
  const geo = cachedGeo(`cyl:${rt},${rb},${h},${segs}`, () => new T.CylinderGeometry(rt, rb, h, segs, 1));
  return addPart(parent, geo, getMat(colorOrMat), x, y, z, rx, ry, rz);
}

function addBall(
  parent: T.Object3D,
  colorOrMat: number | T.Material,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  n = 12,
  r = 8,
): T.Mesh {
  const segW = Math.min(n, w > 0.28 ? 14 : 8);
  const segH = Math.min(r, w > 0.28 ? 9 : 6);
  const geo = cachedGeo(`sph:${segW},${segH}`, () => new T.SphereGeometry(1, segW, segH));
  const m = addPart(parent, geo, getMat(colorOrMat), x, y, z);
  m.scale.set(w * 0.5, h * 0.5, d * 0.5);
  return m;
}

function addTor(
  parent: T.Object3D,
  colorOrMat: number | T.Material,
  x: number,
  y: number,
  z: number,
  radius: number,
  tube: number,
  rx = 0,
  ry = 0,
  rz = 0,
  n = 14,
): T.Mesh {
  const segs = Math.min(n, radius > 0.12 ? 12 : 8);
  const geo = cachedGeo(`tor:${radius},${tube},${segs}`, () => new T.TorusGeometry(radius, tube, 4, segs));
  return addPart(parent, geo, getMat(colorOrMat), x, y, z, rx, ry, rz);
}

function addShell(
  parent: T.Object3D,
  colorOrMat: number | T.Material,
  x: number,
  y: number,
  z: number,
  rows: ShellRow[],
  n = 8,
): T.Mesh {
  const segs = rows[0] && rows[0][1] < 0.22 ? 6 : n;
  const key = `sh:${segs}:${JSON.stringify(rows)}`;
  const geo = cachedGeo(key, () => {
    const out: number[] = [];
    const cosStep = Math.cos(Math.PI / segs);
    const rings: Vec3Tuple[][] = rows.map(([ht, w, d, off = 0]) =>
      Array.from({ length: segs }, (_, k) => {
        const a = (Math.PI * 2 * (k + 0.5)) / segs;
        return [(Math.sin(a) * w * 0.5) / cosStep, ht, (Math.cos(a) * d * 0.5) / cosStep + off];
      }),
    );
    for (let q = 0; q < rings.length - 1; q++) {
      const r0 = rings[q]!;
      const r1 = rings[q + 1]!;
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        pushFace(out, r0[i]!, r0[j]!, r1[j]!, r1[i]!);
      }
    }
    const firstRing = rings[0]!;
    const lastRing = rings[rings.length - 1]!;
    for (let i = 1; i < segs - 1; i++) {
      pushFace(out, firstRing[0]!, firstRing[i + 1]!, firstRing[i]!);
      pushFace(out, lastRing[0]!, lastRing[i]!, lastRing[i + 1]!);
    }
    return buildGeom(out);
  });
  return addPart(parent, geo, getMat(colorOrMat), x, y, z);
}

function addPipe(
  parent: T.Object3D,
  colorOrMat: number | T.Material,
  pts: Vec3Tuple[],
  r = 0.013,
  n = 10,
): T.Mesh {
  const path = new T.CatmullRomCurve3(pts.map(([px, py, pz]) => new T.Vector3(px, py, pz)));
  const tubular = Math.min(n, pts.length > 20 ? 36 : 8);
  const radial = pts.length > 20 ? 4 : 5;
  const geo = new T.TubeGeometry(path, tubular, r, radial, false);
  return addPart(parent, geo, getMat(colorOrMat), 0, 0, 0);
}

function addRod(
  parent: T.Object3D,
  colorOrMat: number | T.Material,
  a: Vec3Tuple,
  b: Vec3Tuple,
  r: number,
  n = 6,
): T.Mesh {
  const va = new T.Vector3(a[0], a[1], a[2]);
  const vb = new T.Vector3(b[0], b[1], b[2]);
  const dir = vb.clone().sub(va);
  const len = Math.max(0.001, dir.length());
  const mid = va.clone().addScaledVector(dir, 0.5);
  const mesh = addCyl(parent, colorOrMat, mid.x, mid.y, mid.z, r, r, len, n);
  mesh.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), dir.normalize());
  return mesh;
}

function addRibHose(parent: T.Object3D, pts: Vec3Tuple[], r = 0.03, count = 18): T.Mesh {
  const path = new T.CatmullRomCurve3(pts.map(([px, py, pz]) => new T.Vector3(px, py, pz)));
  const radial = 5;
  const geo = new T.TubeGeometry(path, count, r, radial, false);
  const v = geo.attributes.position as T.BufferAttribute;
  const tmp = new T.Vector3();
  const stride = radial + 1;
  for (let i = 1; i < count; i += 2) {
    const center = path.getPointAt(i / count);
    for (let k = i * stride; k < i * stride + stride; k++) {
      tmp.fromBufferAttribute(v, k).lerp(center, 0.28);
      v.setXYZ(k, tmp.x, tmp.y, tmp.z);
    }
  }
  geo.computeVertexNormals();
  return addPart(parent, geo, getMat(COL_RUBBER, "paint"), 0, 0, 0);
}

function addScrew(parent: T.Object3D, x: number, y: number, z: number, r = 0.009, col = COL_STEEL): T.Mesh {
  const geo = cachedGeo(`bolt:${r}`, () => new T.CircleGeometry(r, 6));
  return addPart(parent, geo, metal(col), x, y, z + 0.0045);
}

function addStripe(
  parent: T.Object3D,
  col: number,
  x: number,
  y: number,
  z: number,
  w = 0.045,
  h = 0.012,
  angle = -0.28,
): T.Mesh {
  return addBox(parent, col, x, y, z, w, h, 0.005, 0, 0, 0, angle);
}

function foldedO2LensGeo(): T.BufferGeometry {
  return cachedGeo("foldedO2Lens", () => {
    const profile: [number, number][] = [
      [-0.275, -0.055],
      [-0.275, -0.195],
      [-0.168, -0.228],
      [0.168, -0.228],
      [0.275, -0.195],
      [0.275, -0.055],
    ];
    const out: number[] = [];
    for (let j = 1; j < profile.length; j++) {
      const [x0, z0] = profile[j - 1]!;
      const [x1, z1] = profile[j]!;
      pushFace(out, [x0, -0.027, z0], [x0, 0.027, z0], [x1, 0.027, z1], [x1, -0.027, z1]);
    }
    return buildGeom(out);
  });
}

/**
 * Merge static meshes inside each articulated joint into flat-shaded vertex-colored
 * batches per material kind. Keeps draw calls low while preserving crisp sculpted facets.
 */
function combineJointHierarchy(root: T.Object3D): void {
  const batches = new Map<MatKind, { pos: number[]; col: number[] }>();
  const toRemove: T.Mesh[] = [];
  root.updateWorldMatrix(true, true);
  const invRoot = new T.Matrix4().copy(root.matrixWorld).invert();
  const transform = new T.Matrix4();
  const vert = new T.Vector3();

  const visit = (node: T.Object3D): void => {
    if (node !== root && node.userData.joint) {
      combineJointHierarchy(node);
      return;
    }
    if (node instanceof T.Mesh && !node.userData.keep) {
      const mat = node.material;
      if (!Array.isArray(mat) && mat.userData.kind) {
        const kind = mat.userData.kind as MatKind;
        let batch = batches.get(kind);
        if (!batch) {
          batch = { pos: [], col: [] };
          batches.set(kind, batch);
        }
        const geo = node.geometry;
        const att = geo.attributes.position as T.BufferAttribute | undefined;
        if (att) {
          const index = geo.index;
          transform.multiplyMatrices(invRoot, node.matrixWorld);
          const col = (mat as T.MeshStandardMaterial | T.MeshBasicMaterial).color;
          const count = index ? index.count : att.count;
          for (let k = 0; k < count; k++) {
            const idx = index ? index.getX(k) : k;
            vert.fromBufferAttribute(att, idx).applyMatrix4(transform);
            batch.pos.push(vert.x, vert.y, vert.z);
            batch.col.push(col.r, col.g, col.b);
          }
          toRemove.push(node);
        }
      }
    }
    for (const child of node.children.slice()) {
      visit(child);
    }
  };

  visit(root);
  for (const m of toRemove) {
    m.removeFromParent();
    if (m.geometry.userData?.shared !== true) {
      m.geometry.dispose();
    }
  }

  for (const [kind, b] of batches) {
    const g = buildGeom(b.pos);
    g.setAttribute("color", new T.Float32BufferAttribute(b.col, 3));
    if (kind !== "light") {
      const uvScale = kind === "fabric" ? 3.2 : kind === "glass" ? 2.0 : 2.5;
      g.setAttribute("uv", new T.BufferAttribute(computeBoxProjectedUvs(b.pos, uvScale), 2));
    }
    const merged = addPart(root, g, getMergedMat(kind), 0, 0, 0);
    merged.castShadow = kind !== "light";
    merged.receiveShadow = true;
  }
}

interface ArmRig {
  upper: T.Group;
  fore: T.Group;
  hand: T.Group;
  side: -1 | 1;
}

interface LegRig {
  thigh: T.Group;
  shin: T.Group;
  foot: T.Group;
  side: -1 | 1;
}

export function createOperator(
  local: boolean, slot = 0, sceneField?: ReturnType<typeof createFlashlightField>,
  getCamera?: () => T.Camera,
): OperatorVisualHandle {
  const normalizedSlot =
    ((Math.floor(slot) % OP_ROSTER.length) + OP_ROSTER.length) % OP_ROSTER.length;
  const profile = getOperatorProfile(normalizedSlot);
  const flashlightRangeMult = profile.perk.flashlightRangeMult;

  const A = profile.accentHex;
  const P = profile.armorHex;
  const F = profile.clothHex;
  const V = profile.visorHex;
  const L = lit(V);
  const G = glass(0x172a32);
  const heavy = normalizedSlot === 0 || normalizedSlot === 6;

  const root = new T.Group();
  root.name = `${profile.code}_${profile.name}`;

  // Articulated operator rig (~1.85m tall above the deck)
  const hip = makeGroup(root, 0, HIP_BASE_Y, 0, true);
  hip.scale.set(1.04, 1.0, 1.04);

  const upperBody = makeGroup(hip, 0, 0, 0, true);

  const head = makeGroup(upperBody, 0, 0.62, 0, true);
  head.name = "HeadMesh";

  // Dynamic O2 materials (MeshBasicMaterial keeps gauge vivid even during 12% blackout)
  const o2CyanMat = new T.MeshBasicMaterial({ color: O2_CYAN });
  const o2AmberMat = new T.MeshBasicMaterial({ color: O2_AMBER });
  const o2RedMat = new T.MeshBasicMaterial({ color: O2_CRIMSON });
  const o2OffMat = new T.MeshBasicMaterial({ color: O2_OFF });

  const shadow = addPart(root, cachedGeo("groundShadow", () => new T.PlaneGeometry(1.36, 1.08)),
    new T.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: `
        varying vec2 v;
        void main(){ v = uv*2.0-1.0; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        varying vec2 v;
        void main(){
          vec2 boot = (vec2(abs(v.x),v.y)-vec2(0.21,-0.09))*vec2(4.5,2.2);
          float ao = 0.6*exp(-4.4*dot(v,v)) + 0.34*exp(-dot(boot,boot));
          gl_FragColor = vec4(0.004,0.008,0.013,ao*(1.0-smoothstep(0.74,1.0,length(v))));
        }`,
    }), 0, FLOOR_Y, 0, -Math.PI / 2);
  shadow.renderOrder = 1;

  // Dynamic status ground ring (y = 0.122)
  const ringMat = new T.MeshBasicMaterial({
    color: local ? RING_LOCAL : profile.accentHex,
    transparent: true,
    opacity: local ? 0.8 : 0.24,
    depthWrite: false,
  });
  const statusRing = addPart(
    root,
    cachedGeo("statusRing", () => new T.RingGeometry(0.58, 0.67, 40)),
    ringMat,
    0,
    0.122,
    0,
    -Math.PI / 2,
  );
  statusRing.renderOrder = 2;

  // Local player outer tactical locator + facing chevron
  let localOuterRing: T.Mesh | undefined;
  let localOuterMat: T.MeshBasicMaterial | undefined;
  if (local) {
    localOuterMat = new T.MeshBasicMaterial({
      color: RING_LOCAL,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    localOuterRing = addPart(
      root,
      cachedGeo("localOuterRing", () => new T.RingGeometry(0.73, 0.775, 40)),
      localOuterMat,
      0,
      0.125,
      0,
      -Math.PI / 2,
    );
    localOuterRing.renderOrder = 3;

    const chevronGeo = cachedGeo("localChevron", () => {
      const shape = new T.Shape();
      shape.moveTo(0, 0.16);
      shape.lineTo(0.11, -0.04);
      shape.lineTo(0, 0.02);
      shape.lineTo(-0.11, -0.04);
      shape.closePath();
      return new T.ShapeGeometry(shape);
    });
    const chevron = addPart(
      root,
      chevronGeo,
      new T.MeshBasicMaterial({
        color: RING_LOCAL,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
      0,
      0.127,
      0.86,
      Math.PI / 2,
    );
    chevron.renderOrder = 3;
  }

  // =========================================================================
  // 1. Sculpted Pelvis & Multi-Segment Torso Carapace
  // =========================================================================
  addBox(hip, fabric(F), 0, 0.002, 0, 0.39, 0.185, 0.29, 0.035);
  addBox(hip, COL_DARK, 0, 0.004, 0.082, 0.315, 0.14, 0.19, 0.024);

  // Lofted undersuit & outer armored torso shell
  addShell(upperBody, fabric(F), 0, 0, 0, [
    [0.018, 0.36, 0.28],
    [0.145, 0.415, 0.305],
    [0.33, 0.485, 0.35],
    [0.46, 0.52, 0.335],
    [0.522, 0.37, 0.27],
  ]);
  addShell(upperBody, P, 0, 0.007, 0.008, [
    [0.119, 0.385, 0.298],
    [0.264, 0.468, 0.356],
    [0.405, 0.528, 0.376],
    [0.474, 0.484, 0.328],
    [0.514, 0.352, 0.284],
  ]);

  // Twin beveled chest armor plates, shoulder straps & rib guards
  for (const s of [-1, 1] as const) {
    const chest = makeGroup(upperBody, s * 0.115, 0.348, 0.178);
    chest.rotation.set(0, s * 0.16, s * 0.043);
    addBox(chest, COL_DARK, 0, 0, 0, 0.214, 0.228, 0.084, 0.025);
    addBox(chest, P, 0, 0.008, 0.026, 0.198, 0.21, 0.072, 0.023);
    addBox(chest, metal(0x697477), 0, 0.084, 0.064, 0.158, 0.022, 0.012, 0.004);
    addBox(chest, A, 0, 0.055, 0.065, 0.158, 0.022, 0.012, 0.002);
    for (let k = 0; k < 2; k++) {
      addScrew(chest, (k - 0.5) * 0.128, -0.069, 0.064, 0.0065);
    }

    const strap = makeGroup(upperBody, s * 0.18, 0.455, 0.108);
    strap.rotation.set(-0.37, 0, -s * 0.17);
    addBox(strap, COL_RUBBER, 0, 0, 0, 0.07, 0.21, 0.068, 0.011);
    addBox(strap, metal(COL_STEEL), 0, -0.037, 0.035, 0.077, 0.05, 0.019, 0.004);
    addBox(strap, COL_BLACK, 0, -0.037, 0.047, 0.052, 0.026, 0.008, 0.002);

    // Side rib armor & buckle
    addBox(upperBody, fabric(0x252f33), s * 0.206, 0.218, 0.038, 0.054, 0.128, 0.195, 0.009, 0, 0, -s * 0.08);
    for (let k = 0; k < 3; k++) {
      addBox(upperBody, COL_RUBBER, s * 0.214, 0.181 + k * 0.039, 0.087, 0.07, 0.018, 0.156, 0.004);
    }
    addBox(upperBody, metal(COL_STEEL), s * 0.188, 0.105, 0.138, 0.045, 0.05, 0.03, 0.004);
  }

  // Sternum rib spine + 3 tiered abdomen plates
  addBox(upperBody, COL_DARK, 0, 0.313, 0.202, 0.045, 0.265, 0.038, 0.007);
  for (let j = 0; j < 6; j++) {
    addBox(upperBody, metal(COL_STEEL), 0, 0.22 + j * 0.033, 0.224, 0.023, 0.012, 0.012, 0.002);
  }
  for (let j = 0; j < 3; j++) {
    const w = 0.356 - j * 0.016;
    addBox(upperBody, j === 1 ? P : COL_RUBBER, 0, 0.197 - j * 0.046, 0.156, w, 0.053, 0.06, 0.01);
    addBox(upperBody, metal(0x687274), 0, 0.208 - j * 0.046, 0.187, w * 0.8, 0.009, 0.007, 0.001);
  }

  // Heavy sealed waist belt, buckle & front utility pouches
  addBox(upperBody, COL_DARK, 0, 0.079, 0, 0.445, 0.105, 0.342, 0.018);
  addBox(upperBody, metal(COL_STEEL), 0, 0.083, 0.184, 0.124, 0.075, 0.042, 0.008);
  addBox(upperBody, COL_BLACK, 0, 0.083, 0.21, 0.09, 0.042, 0.012, 0.003);
  addBox(upperBody, A, 0, 0.083, 0.218, 0.056, 0.018, 0.007, 0.001);
  for (const s of [-1, 1] as const) {
    addBox(upperBody, fabric(F), s * 0.148, 0.066, 0.174, 0.106, 0.118, 0.082, 0.012, 0, s * 0.13);
    addBox(upperBody, COL_RUBBER, s * 0.148, 0.094, 0.208, 0.108, 0.054, 0.03, 0.006, 0, s * 0.13);
    addBox(upperBody, metal(COL_STEEL), s * 0.148, 0.08, 0.226, 0.026, 0.028, 0.009, 0.002);
  }

  // Hazard chest stripe accents
  if (normalizedSlot !== 4) {
    for (let k = 0; k < 3; k++) {
      addStripe(upperBody, A, 0.074 + k * 0.03, 0.322, 0.252, 0.024, 0.032, -0.34);
    }
  }
  if (heavy) {
    for (const s of [-1, 1] as const) {
      addBox(upperBody, metal(0x3d474a), s * 0.16, 0.222, 0.21, 0.092, 0.086, 0.044, 0.007, 0, s * 0.17);
      for (let j = 0; j < 3; j++) {
        addStripe(upperBody, A, s * 0.16 + (j - 1) * 0.022, 0.221, 0.236, 0.014, 0.056, -0.28);
      }
    }
  }

  // Chest flashlight lamp housing (emissive lens pip kept dynamic)
  const lampGroup = makeGroup(upperBody, 0.192, 0.455, 0.19);
  addBox(lampGroup, COL_BLACK, 0, 0, 0, 0.104, 0.08, 0.078, 0.012);
  addCyl(lampGroup, metal(COL_STEEL), 0, 0, 0.043, 0.036, 0.039, 0.026, 10, Math.PI / 2);
  addCyl(lampGroup, COL_BLACK, 0, 0, 0.057, 0.03, 0.03, 0.012, 10, Math.PI / 2);
  const lampLensMat = new T.MeshBasicMaterial({ color: 0xcff7ff });
  const lampLens = addCyl(lampGroup, lampLensMat, 0, 0, 0.066, 0.025, 0.026, 0.01, 10, Math.PI / 2);
  lampLens.userData.keep = true;

  // Class-specific sealed collars
  if (normalizedSlot === 1) {
    // OP-02 KİMYAGER — high olive CBRN hooded collar
    addShell(upperBody, fabric(P), 0, 0.012, -0.042, [
      [0.422, 0.488, 0.354],
      [0.494, 0.518, 0.428],
      [0.562, 0.485, 0.42],
      [0.626, 0.442, 0.398],
    ]);
    addTor(upperBody, A, 0, 0.582, -0.02, 0.222, 0.017, Math.PI / 2, 0, 0, 12).scale.y = 0.88;
    for (const s of [-1, 1] as const) {
      addBox(upperBody, A, s * 0.21, 0.468, 0.14, 0.05, 0.16, 0.052, 0.01, 0, 0, -s * 0.29);
    }
  } else if (normalizedSlot === 6) {
    // OP-07 POMPACI — heavy bolted bronze diver collar
    addCyl(upperBody, metal(0x513c31), 0, 0.51, 0, 0.28, 0.24, 0.095, 12);
    addCyl(upperBody, metal(A), 0, 0.562, 0, 0.26, 0.284, 0.052, 12);
    addTor(upperBody, metal(COL_STEEL), 0, 0.584, 0, 0.232, 0.022, Math.PI / 2, 0, 0, 12);
    for (let j = 0; j < 10; j++) {
      const ang = (j * Math.PI) / 5;
      const bolt = addScrew(upperBody, Math.sin(ang) * 0.252, 0.59, Math.cos(ang) * 0.252, 0.015);
      bolt.rotation.x = -Math.PI / 2;
    }
  } else {
    addCyl(upperBody, COL_DARK, 0, 0.508, 0, 0.205, 0.228, 0.08, 10);
    addCyl(upperBody, normalizedSlot === 4 ? P : metal(COL_STEEL), 0, 0.544, 0, 0.206, 0.206, 0.038, 12);
    addTor(upperBody, A, 0, 0.554, 0, 0.196, 0.011, Math.PI / 2, 0, 0, 12);
  }

  // =========================================================================
  // 2. Articulated Sculpted Arms & Legs
  // =========================================================================
  const arms: ArmRig[] = [];
  const legs: LegRig[] = [];

  for (const s of [-1, 1] as const) {
    const upper = makeGroup(upperBody, s * (heavy ? 0.332 : 0.294), 0.425, 0.01, true);
    const fore = makeGroup(upper, 0, -0.294, 0, true);
    const hand = makeGroup(fore, 0, -0.269, 0, true);
    arms.push({ upper, fore, hand, side: s });

    // Lofted upper sleeve
    addShell(upper, fabric(F), 0, 0, 0, [
      [-0.285, 0.144, 0.15],
      [-0.218, 0.175, 0.174],
      [-0.11, 0.186, 0.186],
      [-0.036, 0.174, 0.186],
    ]);

    // Layered beveled shoulder pauldron
    const cap = makeGroup(upper, s * 0.014, -0.036, 0);
    cap.rotation.z = s * 0.11;
    const cw = heavy ? 0.275 : normalizedSlot === 5 ? 0.238 : 0.218;
    addBox(cap, COL_DARK, 0, 0, 0, cw, 0.18, 0.276, 0.036);
    addBox(cap, P, 0, 0.034, 0, cw + 0.014, 0.16, 0.288, 0.037);
    addBox(cap, A, 0, -0.014, 0, cw + 0.02, 0.04, 0.292, 0.009);
    addBox(cap, L, s * (cw * 0.5 + 0.022), 0.012, 0, 0.01, 0.016, 0.118, 0);
    addBox(cap, P, 0, -0.049, 0, cw + 0.008, 0.048, 0.284, 0.012);
    addBox(cap, metal(0x788285), s * (cw * 0.5 + 0.005), 0.022, 0, 0.028, 0.104, 0.174, 0.008);
    if (heavy) {
      // Broad layered heavy welding / diver shoulder armor
      addBox(cap, P, s * 0.016, 0.088, -0.004, cw + 0.04, 0.088, 0.308, 0.024);
      addBox(cap, A, s * 0.024, 0.098, 0.024, cw * 0.8, 0.076, 0.266, 0.016);
      addBox(cap, metal(0x495257), s * 0.02, 0.12, 0.036, cw * 0.62, 0.055, 0.226, 0.012);
      for (let k = 0; k < 3; k++) {
        addStripe(cap, A, (k - 1) * 0.045, 0.028, 0.15, 0.025, 0.054, -0.33);
      }
    } else {
      addBox(cap, A, s * 0.006, 0.053, 0.136, cw * 0.56, 0.039, 0.019, 0.004);
      addScrew(cap, s * 0.07, 0.052, 0.148, 0.0075);
    }
    for (const zOff of [-0.07, 0.07]) {
      const bolt = addScrew(cap, s * (cw * 0.5 + 0.022), 0.022, zOff);
      bolt.rotation.y = (s * Math.PI) / 2;
    }

    // Bicep armor + elbow strap
    addBox(upper, P, s * 0.026, -0.181, 0.026, 0.158, 0.13, 0.164, 0.017, 0, 0, s * 0.042);
    addBox(upper, COL_RUBBER, s * 0.014, -0.248, 0, 0.172, 0.035, 0.168, 0.007);

    // Elbow joint + sculpted forearm vambrace + accent wrist cuff
    addBall(fore, COL_RUBBER, 0, 0.002, 0, 0.155, 0.164, 0.165, 8, 6);
    addShell(fore, fabric(F), 0, 0, 0, [
      [-0.252, 0.126, 0.128],
      [-0.184, 0.152, 0.15],
      [-0.056, 0.168, 0.174],
      [-0.015, 0.15, 0.152],
    ]);
    addBox(fore, P, s * 0.02, -0.124, 0.039, 0.162, 0.194, 0.146, 0.022, -0.072);
    addBox(fore, metal(0x454f54), s * 0.027, -0.119, 0.106, 0.12, 0.146, 0.032, 0.009, -0.072);
    addBox(fore, A, s * 0.026, -0.178, 0.124, 0.115, 0.03, 0.013, 0.002, -0.072);
    for (let j = 0; j < 3; j++) {
      addBox(fore, COL_BLACK, s * 0.026, -0.076 - j * 0.02, 0.126, 0.082, 0.008, 0.008, 0.001);
    }
    addCyl(fore, COL_DARK, 0, -0.23, 0, 0.089, 0.087, 0.056, 8);
    addCyl(fore, A, 0, -0.246, 0, 0.09, 0.087, 0.022, 8);

    // Armored industrial gauntlet (palm, knuckles, 4 fingers + thumb)
    addBox(hand, fabric(0x20282a), 0, -0.044, 0.012, 0.142, 0.154, 0.14, 0.025);
    addBox(hand, COL_RUBBER, s * 0.029, -0.042, -0.017, 0.112, 0.118, 0.118, 0.017);
    for (let k = 0; k < 4; k++) {
      const fx = (k - 1.5) * 0.029;
      addBox(hand, 0x30383a, fx, -0.088, 0.056, 0.026, 0.084, 0.07, 0.009, -0.17);
      addBox(hand, metal(0x60696a), fx, -0.063, 0.089, 0.022, 0.03, 0.012, 0.003);
    }
    addBox(hand, 0x242b2c, -s * 0.062, -0.036, 0.066, 0.054, 0.094, 0.064, 0.013, 0.2, 0, -s * 0.35);

    // Articulated leg (hip -> thigh -> shin -> heavy industrial boot resting at y = FLOOR_Y = 0.12)
    const thigh = makeGroup(hip, s * 0.126, 0, 0, true);
    const shin = makeGroup(thigh, 0, -0.39, 0, true);
    const foot = makeGroup(shin, 0, -0.39, 0, true);
    legs.push({ thigh, shin, foot, side: s });

    // Lofted thigh + beveled thigh armor + side cargo pouch
    addShell(thigh, fabric(F), 0, 0, 0, [
      [-0.372, 0.174, 0.184],
      [-0.272, 0.2, 0.214],
      [-0.142, 0.224, 0.24],
      [-0.039, 0.208, 0.228],
    ]);
    addBox(thigh, P, 0, -0.214, 0.066, 0.196, 0.256, 0.158, 0.025, -0.08);
    addBox(thigh, metal(0x485257), 0, -0.206, 0.144, 0.15, 0.186, 0.026, 0.009, -0.08);
    addBox(thigh, A, 0, -0.136, 0.163, 0.118, 0.026, 0.01, 0.002, -0.08);
    addBox(thigh, COL_DARK, s * 0.094, -0.188, -0.022, 0.085, 0.176, 0.198, 0.016);
    addBox(thigh, fabric(F), s * 0.121, -0.19, -0.019, 0.076, 0.148, 0.17, 0.012);
    addBox(thigh, COL_RUBBER, s * 0.145, -0.152, -0.019, 0.039, 0.055, 0.172, 0.006);
    addBox(thigh, metal(COL_STEEL), s * 0.162, -0.163, -0.015, 0.012, 0.04, 0.04, 0.003);
    addCyl(thigh, COL_RUBBER, 0, -0.324, 0, 0.112, 0.11, 0.038, 8);

    // Knee joint + heavy ribbed beveled knee pad with steel cap & bolts
    addBall(shin, COL_BLACK, 0, 0.005, 0, 0.192, 0.182, 0.194, 8, 6);
    addShell(shin, fabric(F), 0, 0, 0, [
      [-0.344, 0.148, 0.158],
      [-0.246, 0.172, 0.184],
      [-0.113, 0.196, 0.196],
      [-0.037, 0.18, 0.18],
    ]);
    addBox(shin, COL_RUBBER, 0, -0.013, 0.082, 0.195, 0.178, 0.128, 0.022, -0.07);
    addBox(shin, P, 0, -0.012, 0.132, 0.178, 0.156, 0.08, 0.019, -0.07);
    addBox(shin, metal(0x687476), 0, -0.013, 0.174, 0.128, 0.096, 0.019, 0.007, -0.07);
    for (const ks of [-1, 1] as const) {
      addScrew(shin, ks * 0.065, -0.014, 0.175, 0.0075);
    }

    // Shin greave + ribbed horizontal straps + accent cuff
    addBox(shin, P, 0, -0.206, 0.072, 0.175, 0.238, 0.126, 0.018, 0.06);
    addBox(shin, metal(0x465156), 0, -0.205, 0.135, 0.128, 0.172, 0.022, 0.008, 0.06);
    for (let j = 0; j < 3; j++) {
      addBox(shin, COL_RUBBER, 0, -0.158 - j * 0.033, 0.149, 0.106, 0.015, 0.01, 0.002);
    }
    addBox(shin, A, 0, -0.29, 0.143, 0.138, 0.027, 0.01, 0.002);
    addCyl(shin, COL_BLACK, 0, -0.333, 0, 0.098, 0.093, 0.062, 8);

    // Heavy industrial boot (sole bottom at y = -0.13 => world y = 1.03 - 0.39 - 0.39 - 0.13 = 0.12)
    const bootScale = normalizedSlot === 6 ? 1.09 : 1.0;
    addBox(foot, COL_RUBBER, 0, -0.028, 0.048, 0.198 * bootScale, 0.168, 0.312 * bootScale, 0.036);
    addBox(foot, COL_BLACK, 0, -0.092, 0.056, 0.214 * bootScale, 0.068, 0.352 * bootScale, 0.015);
    addBox(foot, 0x424c4e, 0, -0.03, 0.126, 0.2 * bootScale, 0.108, 0.202 * bootScale, 0.02, 0.09);
    addBox(foot, metal(0x657074), 0, -0.036, 0.192, 0.196 * bootScale, 0.074, 0.088 * bootScale, 0.014, 0.12);
    addBox(foot, COL_DARK, 0, 0.016, 0.022, 0.186 * bootScale, 0.104, 0.192 * bootScale, 0.015);
    for (let j = 0; j < 3; j++) {
      addBox(foot, 0x636b69, 0, 0.046 - j * 0.022, 0.125 + j * 0.012, 0.144 * bootScale, 0.011, 0.029, 0.003, 0.45);
    }
    for (let j = 0; j < 3; j++) {
      addBox(foot, 0x1a2022, 0, -0.121, -0.064 + j * 0.114, 0.204 * bootScale, 0.018, 0.08, 0);
    }
  }

  // =========================================================================
  // 3. Armored 5-Segment Glowing Rear O2 Backpack Cage + Brass Top Valve Wheel
  // =========================================================================
  const pack = makeGroup(upperBody, 0, 0.326, -0.214, true);
  addBox(pack, COL_BLACK, 0, 0, 0.008, 0.474, 0.576, 0.192, 0.04);
  addBox(pack, P, 0, 0.018, -0.046, 0.456, 0.556, 0.18, 0.032);
  addBox(pack, metal(0x4c595c), 0, 0.016, -0.118, 0.39, 0.508, 0.106, 0.019);
  addBox(pack, COL_DARK, 0, 0.016, -0.168, 0.35, 0.456, 0.046, 0.015);

  for (const s of [-1, 1] as const) {
    // Twin pressure tanks with accent collars
    addCyl(pack, metal(COL_STEEL), s * 0.212, 0.02, -0.096, 0.064, 0.064, 0.47, 8);
    addCyl(pack, COL_DARK, s * 0.212, 0.25, -0.096, 0.054, 0.066, 0.05, 8);
    addCyl(pack, A, s * 0.212, -0.215, -0.096, 0.065, 0.062, 0.04, 8);
    // Side protective armor shrouds
    addBox(pack, COL_BLACK, s * 0.225, 0.016, -0.148, 0.092, 0.456, 0.095, 0.013);
    addBox(pack, P, s * 0.198, 0.238, -0.184, 0.092, 0.064, 0.048, 0.008);
    addBox(pack, metal(COL_STEEL), s * 0.2, -0.228, -0.172, 0.082, 0.056, 0.056, 0.009);
    // Curved shoulder feed hoses
    addPipe(
      pack,
      COL_RUBBER,
      [
        [s * 0.175, 0.244, -0.064],
        [s * 0.166, 0.33, -0.048],
        [s * 0.088, 0.352, 0.006],
        [s * 0.085, 0.258, 0.056],
      ],
      0.018,
      6,
    );
    // Vertical steel cage rails framing the 5 O2 segments
    addBox(pack, metal(COL_STEEL), s * 0.178, 0.012, -0.228, 0.018, 0.435, 0.028, 0.003);
    addBox(pack, A, s * 0.1, 0.242, -0.208, 0.106, 0.016, 0.012, 0.002);
  }
  // Top & bottom manifold headers
  addBox(pack, COL_BLACK, 0, 0.278, -0.078, 0.274, 0.08, 0.148, 0.017);
  addBox(pack, A, 0, 0.308, -0.073, 0.188, 0.028, 0.124, 0.006);
  addBox(pack, metal(COL_STEEL), 0, -0.252, -0.178, 0.288, 0.056, 0.038, 0.007);

  // Brass top valve wheel (rotates/jitters during valve hiss/tighten/loosen)
  const valvePivot = makeGroup(pack, 0.148, 0.382, -0.124, true);
  addCyl(valvePivot, metal(COL_STEEL), 0, -0.044, 0, 0.028, 0.028, 0.094, 6);
  addTor(valvePivot, metal(COL_BRASS), 0, 0, 0, 0.058, 0.013, Math.PI / 2, 0, 0, 8);
  for (let j = 0; j < 2; j++) {
    addBox(valvePivot, metal(COL_BRASS), 0, 0, 0, 0.114, 0.014, 0.015, 0, 0, (j * Math.PI) / 2);
  }
  addCyl(valvePivot, metal(COL_STEEL), 0, 0.008, 0, 0.018, 0.018, 0.016, 6);

  // 5-segment folded glowing rear O2 gauge (readable from rear AND both flanks!)
  const gaugeCount = balance.oxygen.gaugeSegments;
  const lensGeo = foldedO2LensGeo();
  const gaugeBars: T.Mesh[] = Array.from({ length: gaugeCount }, (_, i) => {
    const barY = -0.156 + (i * 0.335) / Math.max(1, gaugeCount - 1);
    const bar = addPart(pack, lensGeo, o2CyanMat, 0, barY, 0);
    bar.userData.keep = true;
    return bar;
  });

  // Top-of-pack O2 beacon pip (unmistakable from steep isometric overhead angles)
  const topO2Beacon = addPart(
    pack,
    cachedGeo("topO2Beacon", () => new T.BoxGeometry(0.23, 0.052, 0.09)),
    o2CyanMat,
    -0.04,
    0.348,
    -0.09,
  );
  topO2Beacon.userData.keep = true;

  // =========================================================================
  // 4. Class-Specific Torso/Arm Gear + 8 Unmistakable 200ms-Readable Helmets
  // =========================================================================
  const headBase = makeGroup(head, 0, 0.145, 0);
  // Sealed rubber neck gaiter bridging turning head and collar
  addShell(head, fabric(COL_RUBBER), 0, 0, 0, [
    [-0.108, 0.244, 0.24],
    [-0.052, 0.266, 0.256],
    [-0.032, 0.248, 0.244],
    [0.043, 0.27, 0.256],
  ]);

  if (
    normalizedSlot === 0 ||
    normalizedSlot === 1 ||
    normalizedSlot === 3 ||
    normalizedSlot === 5 ||
    normalizedSlot === 7
  ) {
    addShell(headBase, fabric(F), 0, 0, 0, [
      [-0.155, 0.252, 0.246],
      [-0.1, 0.316, 0.308],
      [0.028, 0.338, 0.326],
      [0.092, 0.268, 0.272],
    ]);
  }

  const addEarCup = (side: -1 | 1, capColor = P): void => {
    addCyl(headBase, COL_DARK, side * 0.168, 0, -0.015, 0.078, 0.078, 0.046, 10, 0, 0, Math.PI / 2);
    addCyl(headBase, capColor, side * 0.196, 0, -0.015, 0.062, 0.068, 0.02, 8, 0, 0, Math.PI / 2);
    addCyl(headBase, metal(COL_STEEL), side * 0.209, 0, -0.015, 0.024, 0.024, 0.01, 6, 0, 0, Math.PI / 2);
  };

  const addAngledGoggles = (): void => {
    addBox(headBase, COL_DARK, 0, 0.018, 0.142, 0.312, 0.12, 0.074, 0.025);
    for (const s of [-1, 1] as const) {
      addBox(headBase, metal(COL_STEEL), s * 0.074, 0.027, 0.179, 0.132, 0.074, 0.024, 0.018, 0, s * 0.14, s * 0.1);
      addBox(headBase, G, s * 0.074, 0.027, 0.195, 0.114, 0.058, 0.021, 0.012, 0, s * 0.14, s * 0.1);
      addBox(headBase, L, s * 0.074, 0.028, 0.207, 0.092, 0.026, 0.006, 0.001, 0, s * 0.14, s * 0.1);
    }
  };

  const addRespiratorSnout = (): void => {
    addShell(headBase, COL_DARK, 0, -0.064, 0.142, [
      [-0.075, 0.095, 0.07],
      [-0.026, 0.174, 0.128],
      [0.022, 0.15, 0.126],
      [0.058, 0.068, 0.078],
    ]);
    addCyl(headBase, metal(COL_STEEL), 0, -0.079, 0.21, 0.043, 0.047, 0.021, 8, Math.PI / 2);
    addCyl(headBase, COL_BLACK, 0, -0.079, 0.224, 0.034, 0.034, 0.014, 8, Math.PI / 2);
    for (let j = -1; j <= 1; j++) {
      addBox(headBase, COL_RUBBER, 0, -0.079 + j * 0.013, 0.234, 0.05, 0.005, 0.005, 0);
    }
  };

  switch (normalizedSlot) {
    case 0: {
      // OP-01 KAYNAKÇI — flat steel welding faceplate, glowing amber horizontal eye-slit, broad heavy shoulders
      addShell(headBase, P, 0, 0, -0.015, [
        [-0.07, 0.354, 0.32],
        [0.072, 0.376, 0.346],
        [0.132, 0.308, 0.284],
        [0.16, 0.224, 0.214],
      ]);
      addBox(headBase, A, 0, 0.144, -0.008, 0.08, 0.028, 0.27, 0.008);
      for (const s of [-1, 1] as const) {
        addEarCup(s, A);
        addBox(headBase, metal(COL_STEEL), s * 0.166, 0.054, 0.052, 0.026, 0.05, 0.174, 0.007, 0.17);
        addBox(headBase, COL_DARK, s * 0.162, -0.032, 0.136, 0.049, 0.228, 0.064, 0.011, -0.1, 0, s * 0.08);
        addBox(headBase, A, s * 0.172, -0.048, 0.166, 0.018, 0.095, 0.026, 0.004, -0.11);
      }
      const mask = makeGroup(headBase, 0, -0.004, 0.156);
      mask.rotation.x = -0.095;
      addBox(mask, COL_BLACK, 0, 0, 0, 0.362, 0.306, 0.076, 0.037);
      addBox(mask, P, 0, 0, 0.028, 0.352, 0.292, 0.058, 0.032);
      addBox(mask, metal(0x343f44), 0, 0.018, 0.053, 0.324, 0.236, 0.044, 0.023);
      addBox(mask, A, 0, 0.054, 0.076, 0.308, 0.098, 0.024, 0.021);
      addBox(mask, COL_BLACK, 0, 0.054, 0.091, 0.292, 0.078, 0.022, 0.009);
      addBox(mask, glass(0x3f2b1c), 0, 0.054, 0.104, 0.264, 0.054, 0.009, 0.004);
      // Glowing amber welding slit + hot core line
      addBox(mask, L, 0, 0.054, 0.111, 0.258, 0.028, 0.008, 0.002);
      addBox(mask, lit(0xffe9ad), 0, 0.057, 0.116, 0.238, 0.009, 0.004, 0);
      // Lower chin vent grille & bolts
      addBox(mask, metal(0x485257), 0, -0.075, 0.069, 0.246, 0.084, 0.03, 0.012);
      for (let j = -3; j <= 3; j++) {
        addBox(mask, COL_BLACK, j * 0.026, -0.076, 0.087, 0.012, 0.044, 0.006, 0.001, 0, 0, -0.18);
      }
      for (const s of [-1, 1] as const) {
        addScrew(mask, s * 0.142, 0.118, 0.061);
        addScrew(mask, s * 0.138, -0.108, 0.059);
        addBox(mask, A, s * 0.14, -0.064, 0.075, 0.013, 0.06, 0.01, 0.002);
      }
      addStripe(mask, A, -0.078, -0.132, 0.058, 0.06, 0.01, 0);
      addStripe(mask, A, -0.005, -0.132, 0.058, 0.042, 0.01, 0);
      break;
    }

    case 1: {
      // OP-02 KİMYAGER — high olive CBRN hood, angled glowing lime goggles, twin side respirator canisters
      addShell(headBase, fabric(P), 0, 0, -0.038, [
        [-0.152, 0.372, 0.326],
        [-0.056, 0.396, 0.364],
        [0.088, 0.38, 0.344],
        [0.152, 0.28, 0.262],
        [0.174, 0.134, 0.162],
      ]);
      addTor(headBase, A, 0, 0.01, 0.104, 0.158, 0.018, 0, 0, 0, 10).scale.y = 0.94;
      addAngledGoggles();
      addRespiratorSnout();
      for (const s of [-1, 1] as const) {
        const canister = makeGroup(headBase, s * 0.132, -0.084, 0.158);
        canister.rotation.set(0.24, s * 0.59, 0);
        addCyl(canister, COL_DARK, 0, 0, 0, 0.068, 0.062, 0.094, 10, Math.PI / 2);
        addCyl(canister, A, 0, 0, 0.04, 0.066, 0.066, 0.038, 10, Math.PI / 2);
        addCyl(canister, metal(COL_STEEL), 0, 0, 0.062, 0.058, 0.056, 0.018, 10, Math.PI / 2);
        addCyl(canister, COL_BLACK, 0, 0, 0.074, 0.046, 0.046, 0.013, 10, Math.PI / 2);
        for (let k = -2; k <= 2; k++) {
          addBox(canister, COL_STEEL, 0, k * 0.013, 0.084, 0.06, 0.005, 0.005, 0);
        }
        addBox(headBase, A, s * 0.134, 0.116, 0.098, 0.026, 0.08, 0.025, 0.004, 0, 0, s * 0.63);
      }
      addBox(headBase, COL_DARK, 0, 0.125, 0.122, 0.072, 0.036, 0.024, 0.006);
      addBox(headBase, A, 0, 0.125, 0.138, 0.044, 0.015, 0.008, 0.001);
      break;
    }

    case 2: {
      // OP-03 RADYOLOG — full burnt-orange dome helmet, glowing cracked orange visor, yellow-and-black chest dosimeter
      addBall(headBase, P, 0, 0.01, -0.012, 0.42, 0.392, 0.404, 14, 9);
      addBall(headBase, glass(0x392c29), 0, 0.014, 0.096, 0.372, 0.306, 0.308, 14, 9);
      const rim = addTor(headBase, A, 0, 0.014, 0.172, 0.152, 0.016, 0, 0, 0, 14);
      rim.scale.set(1.12, 0.92, 1);
      for (const s of [-1, 1] as const) {
        addEarCup(s, P);
        addBox(headBase, A, s * 0.11, 0.132, 0.108, 0.06, 0.028, 0.096, 0.008, 0.21, 0, s * 0.18);
      }
      // Glowing branching cracked orange visor filaments
      const zAt = (x: number, y: number): number =>
        0.096 + 0.155 * Math.sqrt(Math.max(0.03, 1 - (x / 0.186) ** 2 - ((y - 0.014) / 0.156) ** 2)) + 0.006;
      const addCrack = (pts: [number, number][]): void => {
        for (let k = 0; k < pts.length - 1; k++) {
          const a = pts[k]!;
          const b = pts[k + 1]!;
          addRod(headBase, L, [a[0], a[1], zAt(a[0], a[1])], [b[0], b[1], zAt(b[0], b[1])], 0.0055, 5);
        }
      };
      addCrack([
        [-0.095, 0.116],
        [-0.068, 0.079],
        [-0.076, 0.048],
        [-0.028, 0.029],
        [-0.045, -0.014],
        [0.004, -0.044],
        [0.015, -0.106],
      ]);
      addCrack([
        [-0.076, 0.048],
        [-0.115, 0.032],
        [-0.138, 0.048],
      ]);
      addCrack([
        [-0.028, 0.029],
        [0.014, 0.056],
        [0.044, 0.042],
        [0.098, 0.07],
      ]);
      addCrack([
        [0.004, -0.044],
        [0.055, -0.026],
        [0.089, -0.06],
      ]);
      // Chin vent housing
      addBox(headBase, A, 0, -0.136, 0.13, 0.168, 0.045, 0.072, 0.012);
      for (let k = -2; k <= 2; k++) {
        addBox(headBase, COL_BLACK, k * 0.025, -0.136, 0.169, 0.011, 0.022, 0.008, 0);
      }
      // Yellow-and-black chest dosimeter unit with glowing readout bars
      const meter = makeGroup(upperBody, -0.105, 0.335, 0.24);
      meter.rotation.y = -0.1;
      addBox(meter, COL_BLACK, 0, 0, 0, 0.175, 0.194, 0.07, 0.014);
      addBox(meter, 0xe8c732, 0, 0.005, 0.036, 0.154, 0.17, 0.022, 0.006);
      addBox(meter, COL_BLACK, 0, 0.028, 0.052, 0.122, 0.076, 0.02, 0.003);
      addBox(meter, lit(0xc7ff7a), 0, 0.028, 0.064, 0.095, 0.026, 0.005, 0);
      for (let j = 0; j < 3; j++) {
        addCyl(meter, j === 2 ? lit(0xff5346) : COL_RUBBER, (j - 1) * 0.038, -0.046, 0.054, 0.013, 0.013, 0.016, 8, Math.PI / 2);
      }
      break;
    }

    case 3: {
      // OP-04 HATÇI — peaked steel hard-hat, tall cyan-tipped radio whip antenna, ear defenders & boom mic
      addAngledGoggles();
      addRespiratorSnout();
      addShell(headBase, P, 0, 0, -0.01, [
        [0.048, 0.358, 0.348],
        [0.092, 0.352, 0.344],
        [0.148, 0.286, 0.27],
        [0.17, 0.152, 0.18],
      ]);
      // Central cyan crest rib + side steel ribs
      addBox(headBase, A, 0, 0.166, -0.018, 0.074, 0.028, 0.252, 0.009);
      for (const s of [-1, 1] as const) {
        addBox(headBase, metal(COL_STEEL), s * 0.098, 0.132, -0.005, 0.026, 0.035, 0.244, 0.006, 0, 0, -s * 0.24);
        // Chunky industrial ear defenders
        addBox(headBase, COL_DARK, s * 0.18, -0.013, -0.015, 0.072, 0.172, 0.118, 0.02);
        addBox(headBase, A, s * 0.214, -0.011, -0.013, 0.026, 0.124, 0.092, 0.009);
        addBox(headBase, metal(COL_STEEL), s * 0.23, -0.012, -0.013, 0.014, 0.076, 0.064, 0.004);
        addBox(headBase, COL_DARK, s * 0.184, 0.072, -0.015, 0.02, 0.092, 0.038, 0.003);
      }
      // Prominent peaked hard-hat front brim with cyan lip
      addBox(headBase, P, 0, 0.077, 0.084, 0.398, 0.036, 0.324, 0.013, 0.055);
      addBox(headBase, A, 0, 0.064, 0.236, 0.34, 0.02, 0.032, 0.006);
      // Tall cyan-tipped radio whip antenna (bold silhouette for 200ms recognition)
      addCyl(headBase, COL_DARK, -0.18, 0.12, -0.095, 0.026, 0.028, 0.11, 8);
      addRod(headBase, metal(COL_STEEL), [-0.18, 0.165, -0.095], [-0.228, 0.56, -0.142], 0.011, 6);
      addBall(headBase, L, -0.228, 0.568, -0.142, 0.055, 0.065, 0.055, 8, 6);
      // Curved steel boom mic wrapping around to mouth
      addPipe(
        headBase,
        metal(COL_STEEL),
        [
          [0.208, -0.028, 0.02],
          [0.216, -0.086, 0.114],
          [0.122, -0.125, 0.214],
          [0.048, -0.108, 0.236],
        ],
        0.0085,
        8,
      );
      addBox(headBase, COL_DARK, 0.036, -0.108, 0.238, 0.068, 0.032, 0.032, 0.009);
      // Left-chest comms transceiver
      addBox(upperBody, COL_DARK, -0.115, 0.34, 0.242, 0.12, 0.165, 0.055, 0.01);
      addBox(upperBody, L, -0.115, 0.388, 0.272, 0.075, 0.022, 0.008, 0);
      break;
    }

    case 4: {
      // OP-05 PİLOT — bone-white spherical pressure helmet, gold-tinted bubble visor, locking neck ring, corrugated front oxygen hose
      addBall(headBase, P, 0, 0.008, -0.006, 0.422, 0.402, 0.418, 16, 10);
      // Gold-tinted bubble visor with metallic + amber double bezel
      addBall(headBase, glass(0xc48b35), 0, 0.017, 0.072, 0.382, 0.33, 0.354, 16, 10);
      const outerBezel = addTor(headBase, metal(0xbebcae), 0, 0.013, 0.153, 0.17, 0.016, 0, 0, 0, 16);
      outerBezel.scale.set(1.04, 0.94, 1);
      const innerBezel = addTor(headBase, A, 0, 0.013, 0.163, 0.159, 0.006, 0, 0, 0, 16);
      innerBezel.scale.set(1.045, 0.94, 1);
      for (const s of [-1, 1] as const) {
        addEarCup(s, P);
        addCyl(headBase, A, s * 0.218, 0.001, -0.016, 0.036, 0.036, 0.014, 10, 0, 0, Math.PI / 2);
        addBox(headBase, P, s * 0.136, 0.122, 0.066, 0.048, 0.06, 0.095, 0.012, 0, 0, -s * 0.48);
      }
      // Top helmet stabilizer crest + glowing visor glint arcs
      addBox(headBase, P, 0, 0.158, 0.02, 0.148, 0.042, 0.256, 0.014);
      addBox(headBase, A, 0, 0.188, -0.005, 0.052, 0.014, 0.138, 0.003);
      addPipe(
        headBase,
        L,
        [
          [-0.106, 0.102, 0.178],
          [-0.06, 0.128, 0.184],
          [0.012, 0.14, 0.181],
          [0.055, 0.131, 0.181],
        ],
        0.006,
        8,
      );
      addPipe(
        headBase,
        lit(0xffe7a8),
        [
          [-0.128, 0.064, 0.195],
          [-0.094, 0.09, 0.21],
          [-0.052, 0.107, 0.215],
          [0, 0.114, 0.218],
        ],
        0.008,
        8,
      );
      // Mechanical locking neck ring clamps
      for (const a of [0.65, 2.5, -0.65, -2.5]) {
        addBox(head, A, Math.sin(a) * 0.215, 0.005, Math.cos(a) * 0.215, 0.046, 0.065, 0.052, 0.006, 0, a, 0);
      }
      // Chin hose port + corrugated front oxygen hose curving into chest regulator
      addCyl(headBase, COL_DARK, -0.086, -0.124, 0.154, 0.045, 0.045, 0.068, 10, Math.PI / 2);
      addCyl(headBase, A, -0.086, -0.124, 0.19, 0.038, 0.038, 0.022, 10, Math.PI / 2);
      addRibHose(
        upperBody,
        [
          [-0.086, 0.596, 0.19],
          [-0.112, 0.52, 0.282],
          [-0.138, 0.375, 0.306],
          [-0.092, 0.24, 0.306],
          [0.072, 0.21, 0.272],
          [0.182, 0.276, 0.198],
        ],
        0.033,
        19,
      );
      addCyl(upperBody, A, 0.18, 0.278, 0.214, 0.048, 0.048, 0.068, 10, Math.PI / 2);
      break;
    }

    case 5: {
      // OP-06 DENETÇİ — graphite armored cap with crimson trim, asymmetric face plate, glowing crimson monocular optical scanner
      addShell(headBase, P, 0, 0, -0.009, [
        [-0.11, 0.296, 0.284],
        [0.076, 0.356, 0.338],
        [0.115, 0.34, 0.312],
        [0.148, 0.24, 0.23],
      ]);
      // Asymmetric dark tactical face shroud + grilled jaw guard
      addBox(headBase, COL_BLACK, 0, 0.012, 0.15, 0.32, 0.116, 0.052, 0.02);
      addBox(headBase, glass(0x253238), 0, 0.026, 0.178, 0.294, 0.05, 0.02, 0.006);
      addBox(headBase, metal(0x3f474c), 0, -0.076, 0.142, 0.248, 0.148, 0.096, 0.019, -0.16);
      addBox(headBase, COL_DARK, 0, -0.084, 0.191, 0.152, 0.078, 0.032, 0.008, -0.16);
      for (let j = -2; j <= 2; j++) {
        addBox(headBase, COL_BLACK, j * 0.025, -0.084, 0.209, 0.01, 0.046, 0.008, 0);
      }
      for (const s of [-1, 1] as const) addEarCup(s, P);
      // Armored officer cap crown + crimson band + peaked visor + diamond insignia
      addShell(
        headBase,
        P,
        0,
        0,
        -0.026,
        [
          [0.075, 0.362, 0.35],
          [0.112, 0.418, 0.384],
          [0.174, 0.39, 0.358],
          [0.196, 0.298, 0.24],
        ],
        8,
      );
      addBox(headBase, A, 0, 0.098, 0.016, 0.392, 0.032, 0.33, 0.008);
      addBox(headBase, COL_BLACK, 0, 0.081, 0.138, 0.36, 0.026, 0.232, 0.009, 0.12);
      addBox(headBase, metal(COL_STEEL), 0, 0.139, 0.166, 0.062, 0.06, 0.018, 0.007, 0, 0, Math.PI / 4);
      addBox(headBase, A, 0, 0.139, 0.179, 0.032, 0.032, 0.009, 0.003, 0, 0, Math.PI / 4);
      // Prominent right-eye glowing crimson monocular optical scanner
      const scanner = makeGroup(headBase, 0.086, 0.026, 0.184);
      addCyl(scanner, COL_DARK, 0, 0, 0, 0.072, 0.078, 0.058, 10, Math.PI / 2);
      addCyl(scanner, metal(COL_STEEL), 0, 0, 0.035, 0.06, 0.064, 0.024, 10, Math.PI / 2);
      addCyl(scanner, COL_BLACK, 0, 0, 0.05, 0.05, 0.05, 0.016, 12, Math.PI / 2);
      addTor(scanner, L, 0, 0, 0.06, 0.038, 0.007, 0, 0, 0, 12);
      addCyl(scanner, L, 0, 0, 0.063, 0.022, 0.022, 0.01, 10, Math.PI / 2);
      // Asymmetric thin crimson slit on left side
      addBox(headBase, L, -0.082, 0.028, 0.19, 0.088, 0.014, 0.006, 0.001);
      // Tactical authority chest insignia bars
      addBox(upperBody, A, -0.11, 0.396, 0.248, 0.156, 0.035, 0.016, 0.003, 0, -0.12);
      for (let j = 0; j < 3; j++) {
        addBox(upperBody, metal(COL_STEEL), 0.112, 0.27 + j * 0.016, 0.246, 0.106, 0.007, 0.008, 0.001, 0, 0.16);
      }
      break;
    }

    case 6: {
      // OP-07 POMPACI — classic copper/bronze deep-bunker diver helmet with front cage grille, shoulder brass pressure gauge & valve wheel
      const copperShell = 0xa96238;
      const bronzeTrim = 0xd68542;
      addShell(
        headBase,
        metal(copperShell),
        0,
        0,
        -0.01,
        [
          [-0.148, 0.388, 0.358],
          [-0.08, 0.402, 0.384],
          [0.07, 0.396, 0.376],
          [0.146, 0.316, 0.308],
          [0.18, 0.182, 0.184],
        ],
        12,
      );
      // Front porthole bezel, glass lens, bolts & protective copper cage grille
      addTor(headBase, metal(bronzeTrim), 0, -0.01, 0.15, 0.164, 0.03, 0, 0, 0, 12);
      addCyl(headBase, metal(0x594b40), 0, -0.01, 0.142, 0.16, 0.16, 0.106, 12, Math.PI / 2);
      addCyl(headBase, glass(0x23363a), 0, -0.01, 0.201, 0.134, 0.135, 0.025, 12, Math.PI / 2);
      // Warm glowing amber inner viewport core behind grille
      addCyl(headBase, L, 0, -0.01, 0.21, 0.105, 0.105, 0.012, 12, Math.PI / 2);
      addTor(headBase, metal(bronzeTrim), 0, -0.01, 0.224, 0.144, 0.012, 0, 0, 0, 12);
      for (let j = 0; j < 10; j++) {
        const ang = (Math.PI * 2 * j) / 10;
        addScrew(headBase, Math.sin(ang) * 0.16, -0.01 + Math.cos(ang) * 0.16, 0.202, 0.01);
      }
      // Protective cage grille bars
      for (let j = -1; j <= 1; j++) {
        addBox(headBase, metal(bronzeTrim), j * 0.06, -0.01, 0.228, 0.012, 0.236 - Math.abs(j) * 0.024, 0.014, 0.002);
      }
      addBox(headBase, metal(bronzeTrim), 0, 0.026, 0.229, 0.256, 0.013, 0.013, 0.002);
      addBox(headBase, metal(bronzeTrim), 0, -0.044, 0.229, 0.244, 0.012, 0.013, 0.002);
      // Side bronze pressure valves & top crown cap
      for (const s of [-1, 1] as const) {
        addCyl(headBase, metal(bronzeTrim), s * 0.198, -0.016, 0, 0.086, 0.086, 0.05, 10, 0, 0, Math.PI / 2);
        addCyl(headBase, COL_DARK, s * 0.225, -0.016, 0, 0.064, 0.064, 0.015, 10, 0, 0, Math.PI / 2);
        addCyl(headBase, metal(COL_STEEL), s * 0.238, -0.016, 0, 0.042, 0.042, 0.013, 8, 0, 0, Math.PI / 2);
      }
      addCyl(headBase, metal(bronzeTrim), 0, 0.172, -0.018, 0.08, 0.1, 0.028, 10);
      // Left-shoulder brass pressure gauge dial
      const gauge = makeGroup(upperBody, -0.292, 0.556, 0.032);
      gauge.rotation.y = -0.26;
      addRod(gauge, metal(bronzeTrim), [0, -0.115, 0], [0, 0.05, 0], 0.026, 8);
      addCyl(gauge, metal(bronzeTrim), 0, 0.044, 0, 0.092, 0.092, 0.068, 12, Math.PI / 2);
      addCyl(gauge, COL_BLACK, 0, 0.044, 0.036, 0.08, 0.08, 0.022, 12, Math.PI / 2);
      addCyl(gauge, lit(0xede6be), 0, 0.044, 0.051, 0.068, 0.068, 0.013, 12, Math.PI / 2);
      for (let j = -4; j <= 4; j++) {
        const a = j * 0.42;
        addBox(gauge, COL_BLACK, Math.sin(a) * 0.053, 0.044 + Math.cos(a) * 0.053, 0.061, 0.006, 0.013, 0.004, 0, 0, 0, -a);
      }
      addRod(gauge, lit(0xd93526), [0, 0.044, 0.065], [0.038, 0.078, 0.065], 0.005, 5);
      addScrew(gauge, 0, 0.044, 0.065, 0.009);
      // Right-shoulder heavy rust-brass valve wheel
      const shoulderWheel = makeGroup(upperBody, 0.286, 0.572, 0.016);
      shoulderWheel.rotation.x = -0.27;
      addCyl(shoulderWheel, metal(COL_STEEL), 0, -0.042, 0, 0.024, 0.024, 0.145, 8);
      addTor(shoulderWheel, metal(0xb74a31), 0, 0.042, 0, 0.086, 0.014, Math.PI / 2, 0, 0, 10);
      for (let j = 0; j < 3; j++) {
        addBox(shoulderWheel, metal(0xb74a31), 0, 0.042, 0, 0.17, 0.014, 0.014, 0.003, 0, (j * Math.PI) / 3);
      }
      break;
    }

    case 7:
    default: {
      // OP-08 TEKNİSYEN — twin bright green-white headlamps on steel brow band, spiral shoulder cable, modular utility tool belt
      addAngledGoggles();
      addRespiratorSnout();
      addShell(headBase, P, 0, 0, -0.016, [
        [0.04, 0.36, 0.336],
        [0.114, 0.352, 0.324],
        [0.155, 0.282, 0.278],
        [0.175, 0.152, 0.184],
      ]);
      for (const s of [-1, 1] as const) {
        addEarCup(s, P);
        addBox(headBase, A, s * 0.108, 0.144, -0.002, 0.028, 0.028, 0.262, 0.006, 0, 0, -s * 0.19);
      }
      // Steel-accented brow band + twin bright green-white headlamps
      addBox(headBase, metal(COL_STEEL), 0, 0.074, 0.044, 0.378, 0.032, 0.342, 0.009, 0.04);
      addBox(headBase, COL_DARK, 0, 0.108, 0.156, 0.294, 0.092, 0.076, 0.011);
      for (const s of [-1, 1] as const) {
        const lx = s * 0.074;
        addCyl(headBase, metal(COL_STEEL), lx, 0.11, 0.198, 0.056, 0.059, 0.042, 10, Math.PI / 2);
        addCyl(headBase, COL_BLACK, lx, 0.11, 0.222, 0.047, 0.047, 0.018, 10, Math.PI / 2);
        addCyl(headBase, lit(0xe8ffbf), lx, 0.11, 0.234, 0.04, 0.041, 0.012, 10, Math.PI / 2);
      }
      addBox(headBase, A, 0, -0.142, 0.156, 0.1, 0.02, 0.062, 0.005);

      // Spiral shoulder cable wrapping cleanly over left shoulder
      const spiralPts: Vec3Tuple[] = [];
      for (let k = 0; k <= 64; k++) {
        const t = k / 64;
        const a = t * Math.PI * 2 * 6.5;
        spiralPts.push([
          -0.24 - 0.042 * Math.sin(Math.PI * t) + 0.024 * Math.cos(a),
          0.335 + 0.24 * t + 0.022 * Math.sin(a),
          0.156 - 0.272 * t + 0.084 * Math.sin(Math.PI * t),
        ]);
      }
      addPipe(upperBody, A, spiralPts, 0.0095, 42);

      // Modular waist utility tool belt with 4 holstered pouches & tools
      for (let j = 0; j < 4; j++) {
        const tx = (j - 1.5) * 0.118;
        addBox(upperBody, 0x544a36, tx, 0.044, 0.21, 0.104, 0.136, 0.066, 0.01);
        addBox(upperBody, 0x282c28, tx, 0.088, 0.24, 0.105, 0.045, 0.024, 0.005);
        addBox(upperBody, A, tx, 0.08, 0.254, 0.024, 0.024, 0.009, 0.002);
        if (j % 2 === 0) {
          addCyl(upperBody, metal(COL_STEEL), tx, 0.16, 0.218, 0.009, 0.009, 0.134, 6);
          addCyl(upperBody, A, tx, 0.21, 0.218, 0.019, 0.019, 0.064, 8);
        }
      }
      // Left forearm diagnostic wrist unit
      const leftFore = arms[0]!.fore;
      addBox(leftFore, COL_DARK, -0.055, -0.15, 0.115, 0.095, 0.11, 0.05, 0.008);
      addBox(leftFore, L, -0.055, -0.15, 0.143, 0.062, 0.056, 0.008, 0);
      break;
    }
  }

  // Rear helmet optics signal strip (distinct class readability even when facing away)
  const rearZList = [-0.19, -0.22, -0.21, -0.18, -0.21, -0.18, -0.2, -0.18];
  const rearMarks = [1, 2, 3, 1, 2, 1, 3, 2];
  const rearSteps = [0, 0.108, 0.045, 0, 0.08, 0, 0.06, 0.112];
  const rearWidths = [0.15, 0.048, 0.014, 0.016, 0.074, 0.036, 0.03, 0.04];
  const rearHeights = [0.02, 0.026, 0.042, 0.05, 0.016, 0.038, 0.026, 0.036];
  const rz = rearZList[normalizedSlot] ?? -0.19;
  const rCount = rearMarks[normalizedSlot] ?? 1;
  const rStep = rearSteps[normalizedSlot] ?? 0;
  const rW = rearWidths[normalizedSlot] ?? 0.06;
  const rH = rearHeights[normalizedSlot] ?? 0.026;
  addBox(headBase, COL_DARK, 0, 0.014, rz + 0.014, 0.186, 0.066, 0.036, 0.006);
  for (let j = 0; j < rCount; j++) {
    const rx = (j - (rCount - 1) * 0.5) * rStep;
    addBox(
      headBase,
      L,
      rx,
      0.014,
      rz - 0.014,
      rW,
      rH,
      0.008,
      0,
      0,
      Math.PI,
      normalizedSlot === 2 ? -0.36 : 0,
    );
  }

  // Merge static sculpted meshes inside each articulated joint for crisp low-draw-call rendering
  combineJointHierarchy(hip);

  // =========================================================================
  const field = sceneField ?? createFlashlightField();
  const mist = createMist(field, flashlightRangeMult);
  root.add(mist.mesh);
  if (!sceneField) mist.mesh.material.addEventListener("dispose", field.dispose);
  const lensWorld = new T.Vector3();
  const forward = new T.Vector3();

  // =========================================================================
  // Phase 2: Rear Tank Valve Hiss — 3D White Steam Plumes + Crimson/Amber Alert Ring
  // =========================================================================
  const valveSteamGroup = new T.Group();
  valveSteamGroup.position.set(0.148, 0.382, -0.15);
  valveSteamGroup.visible = false;
  pack.add(valveSteamGroup);

  const steamPuffGeo = cachedGeo("steamPuff", () => new T.SphereGeometry(0.115, 7, 6));
  const steamPuffs: { mesh: T.Mesh; mat: T.MeshBasicMaterial }[] = [];
  for (let i = 0; i < 14; i++) {
    const mat = new T.MeshBasicMaterial({
      color: i % 3 === 0 ? 0xdff6ff : 0xf7fcff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const mesh = new T.Mesh(steamPuffGeo, mat);
    mesh.renderOrder = 6;
    valveSteamGroup.add(mesh);
    steamPuffs.push({ mesh, mat });
  }

  const valveDangerMat = new T.MeshBasicMaterial({
    color: O2_CRIMSON,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const valveDangerRing = addPart(
    root,
    cachedGeo("valveDangerRing", () => new T.RingGeometry(0.7, 0.86, 40)),
    valveDangerMat,
    0,
    0.132,
    0,
    -Math.PI / 2,
  );
  valveDangerRing.visible = false;
  valveDangerRing.renderOrder = 5;

  let first = true;
  let stride = 0;
  let animTime = normalizedSlot * 0.9;
  let moveWeight = 0;
  let interactWeight = 0;
  let brakeWeight = 0;
  let turnRate = 0;

  function update(state: PlayerSnapshot, dt: number, firstPerson: boolean): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    animTime += safeDt;

    // Hide cleanly when boarded inside Escape Pod
    root.visible = !state.boarded && !(local && firstPerson);
    if (state.boarded) {
      root.position.set(state.x, 0, state.z);
      first = true;
      turnRate = 0;
      return;
    }

    if (local && firstPerson) {
      // The field lights surfaces independently of the rig. Hide even the
      // mist sheets, locator and valve effects inside the player's view.
      const camera = getCamera?.();
      if (camera) {
        camera.getWorldPosition(lensWorld);
        camera.getWorldDirection(forward);
      } else {
        lensWorld.set(state.x, 1.54 + deckHeight(state.x, state.z), state.z);
        forward.set(Math.sin(state.yaw), 0, Math.cos(state.yaw));
      }
      const yaw = Math.atan2(forward.x, forward.z);
      const horizontal = Math.max(0.001, Math.hypot(forward.x, forward.z));
      const clear = castRayOpaqueWalls(lensWorld.x, lensWorld.z, Math.sin(yaw), Math.cos(yaw), 0.36);
      lensWorld.addScaledVector(forward, Math.min(0.35, Math.max(0, clear - 0.01) / horizontal));
      if (!sceneField) field.beginFrame();
      field.write(lensWorld, yaw, Math.atan2(forward.y, horizontal), flashlightRangeMult);
      root.position.set(state.x, 0, state.z);
      root.rotation.y = state.yaw;
      first = true;
      turnRate = 0;
      return;
    }

    const dx = state.x - root.position.x;
    const dz = state.z - root.position.z;
    const distance = Math.hypot(dx, dz);

    let stepDistance = 0;
    if (local) {
      // Local pose is already sub-tick interpolated at 60-120 Hz in IsometricScene:
      // lock position directly for zero lag and zero post-stop coasting.
      stepDistance = first || distance > 1.8 ? 0 : distance;
      root.position.x = state.x;
      root.position.z = state.z;
    } else {
      const posBlend = first || distance > 2.2 || distance < 0.0004 ? 1 : 1 - Math.exp(-16 * safeDt);
      stepDistance = first || distance > 2.2 ? 0 : distance * posBlend;
      root.position.x += dx * posBlend;
      root.position.z += dz * posBlend;
    }

    const rawTurn = state.yaw - root.rotation.y;
    const wrappedTurn = Math.atan2(Math.sin(rawTurn), Math.cos(rawTurn));
    const yawBlend = first ? 1 : 1 - Math.exp(-20 * safeDt);
    const appliedTurn = wrappedTurn * yawBlend;
    root.rotation.y += appliedTurn;

    // Smooth angular velocity for natural torso lean and head anticipation into turns
    const targetTurnRate = first || safeDt <= 0.0001
      ? 0
      : Math.max(-6, Math.min(6, appliedTurn / safeDt));
    turnRate += (targetTurnRate - turnRate) * (1 - Math.exp(-10 * safeDt));

    // Match the boot soles to the raised lift and rail beds, independent of the status ring.
    const radius = Math.hypot(root.position.x, root.position.z);
    const deck = deckHeight(root.position.x, root.position.z);
    shadow.position.y = FLOOR_Y + deck + (radius < 2.5 ? 0.012 : 0);

    // Phase 2 states (defensive defaults for partial snapshots)
    const oxygen = state.oxygen;
    const valveHiss = (state.valveHissRemaining ?? 0) > 0;
    const valveLoosen = (state.valveLoosenProgress ?? 0) > 0;
    const valveTighten = (state.valveTightenProgress ?? 0) > 0;
    const braking = (state.brakingSide ?? "") !== "";
    const interacting = state.interactingStationId !== "" || valveLoosen || valveTighten || braking;

    // Smooth walking locomotion + idle breathing
    const instantSpeed = safeDt > 0.0001 ? stepDistance / safeDt : 0;
    const targetMove = Math.min(1, instantSpeed / 2.25);
    moveWeight += (targetMove - moveWeight) * (1 - Math.exp(-15 * safeDt));
    stride += stepDistance * 5.25;

    const targetInteract = interacting ? 1 : 0;
    interactWeight += (targetInteract - interactWeight) * (1 - Math.exp(-11 * safeDt));
    const targetBrake = braking ? 1 : 0;
    brakeWeight += (targetBrake - brakeWeight) * (1 - Math.exp(-12 * safeDt));

    const idleFactor = Math.max(0, 1 - moveWeight) * Math.max(0, 1 - interactWeight);
    const breathFreq = oxygen <= 25 ? 3.6 : 2.1;
    const breath = Math.sin(animTime * breathFreq);
    const breathChest = (0.5 + 0.5 * breath) * (0.012 + (oxygen <= 25 ? 0.008 : 0));
    const strideBob = Math.abs(Math.sin(stride)) * 0.05 * moveWeight;
    const hipSway = Math.cos(stride) * 0.02 * moveWeight;
    hip.position.set(
      hipSway,
      HIP_BASE_Y + deck + strideBob + breath * (0.007 + 0.004 * idleFactor) - interactWeight * 0.024,
      0,
    );
    hip.rotation.y = Math.sin(stride) * 0.058 * moveWeight;

    // Articulated leg stride (thigh + knee bend + heel-strike/toe-off foot roll)
    for (let j = 0; j < 2; j++) {
      const leg = legs[j]!;
      const q = stride + (j === 1 ? Math.PI : 0);
      const legSwing = Math.sin(q) * moveWeight;
      const kneeLift = Math.max(0, Math.cos(q)) * moveWeight;
      const pushOff = Math.max(0, -Math.cos(q)) * moveWeight;
      const thighPitch = legSwing * 0.52 - kneeLift * 0.16;
      const kneeBend = Math.max(0.04, kneeLift * 0.70 + Math.max(0, -legSwing) * 0.24 + interactWeight * 0.13);
      const ankleRoll = -thighPitch - kneeBend * 0.84 + pushOff * 0.12;
      leg.thigh.rotation.set(thighPitch, 0, leg.side * 0.032);
      leg.shin.rotation.x = kneeBend;
      leg.foot.rotation.set(ankleRoll, leg.side * 0.06, -leg.side * 0.032);
    }

    // Natural torso lean into turns, forward gait momentum & calm idle breathing
    const lowO2Lean = oxygen <= 20 ? 0.08 + Math.cos(animTime * 3.4) * 0.03 : 0;
    const turnBank = Math.max(-0.14, Math.min(0.14, -turnRate * 0.042 * (0.35 + 0.65 * moveWeight)));
    const headAnticipate = Math.max(-0.22, Math.min(0.22, turnRate * 0.058));
    upperBody.rotation.set(
      interactWeight * 0.22 + moveWeight * 0.075 + lowO2Lean + breath * 0.016 * (0.5 + 0.5 * idleFactor),
      -Math.sin(stride) * 0.095 * moveWeight + turnRate * 0.025,
      -hipSway * 0.65 + turnBank,
    );
    head.rotation.set(
      -interactWeight * 0.07 + lowO2Lean * 0.45 + breath * 0.014,
      Math.sin(animTime * 0.8 + normalizedSlot) * 0.07 * idleFactor + headAnticipate * (1 - interactWeight * 0.6),
      turnBank * 0.35,
    );

    // Articulated arms:
    // - Walking: natural opposing swing with slight elbow flex
    // - Idle: relaxed breathing shoulder rise & subtle weight shift
    // - Interacting: left hand steadies console/valve while right hand performs tool/wrench work
    // - Braking: both arms brace forward rigidly against rail recoil vibration
    const toolWave = Math.sin(animTime * 10.5);
    const toolPulse = Math.cos(animTime * 10.5);
    const brakeJitter = Math.sin(animTime * 34) * 0.018 * brakeWeight;

    const steadyLeftUpper = -0.66 + toolWave * 0.035;
    const steadyLeftFore = -0.58 + toolPulse * 0.04;
    const toolRightUpper = -0.76 + toolPulse * 0.13;
    const toolRightFore = -0.46 + toolWave * 0.19;

    const brakeUpper = -0.82 + brakeJitter;
    const brakeFore = -0.34 - brakeJitter;

    const workLeftUpper = steadyLeftUpper * (1 - brakeWeight) + brakeUpper * brakeWeight;
    const workRightUpper = toolRightUpper * (1 - brakeWeight) + brakeUpper * brakeWeight;
    const workLeftFore = steadyLeftFore * (1 - brakeWeight) + brakeFore * brakeWeight;
    const workRightFore = toolRightFore * (1 - brakeWeight) + brakeFore * brakeWeight;
    const shoulderBreathY = 0.425 + breathChest * idleFactor;

    for (let j = 0; j < 2; j++) {
      const arm = arms[j]!;
      const q = stride + (j === 1 ? Math.PI : 0);
      const idleSwing = Math.sin(animTime * 1.45 + j * 0.9) * 0.022 * idleFactor;
      const walkUpper = -Math.sin(q) * 0.44 * moveWeight - 0.04 + idleSwing;
      const walkFore = -0.20 - Math.max(0, Math.sin(q)) * 0.25 * moveWeight;
      const workUpper = j === 0 ? workLeftUpper : workRightUpper;
      const workFore = j === 0 ? workLeftFore : workRightFore;

      arm.upper.position.y = shoulderBreathY;
      arm.upper.rotation.set(
        walkUpper * (1 - interactWeight) + workUpper * interactWeight,
        j === 1 ? -0.14 * interactWeight * (1 - brakeWeight) : 0.08 * interactWeight * (1 - brakeWeight),
        arm.side * (0.095 - interactWeight * 0.045 + breathChest * 0.6 * idleFactor),
      );
      arm.fore.rotation.set(
        walkFore * (1 - interactWeight) + workFore * interactWeight,
        j === 1 ? toolWave * 0.24 * interactWeight * (1 - brakeWeight) : 0,
        0,
      );
      arm.hand.rotation.set(
        -0.04 - interactWeight * (j === 1 ? 0.16 + toolPulse * 0.14 * (1 - brakeWeight) : 0.10),
        0,
        j === 1 ? toolWave * 0.12 * interactWeight * (1 - brakeWeight) : 0,
      );
    }

    // Rear brass valve wheel motion during valve sabotage / emergency hiss
    if (valveHiss || valveTighten || valveLoosen) {
      valvePivot.rotation.y += safeDt * (valveTighten ? -9.5 : 11.5);
    }

    // 5-segment rear O2 gauge (cyan -> amber <= 40% -> flashing crimson <= 20% or valveHiss)
    const criticalBlink = oxygen <= 20 || valveHiss ? Math.sin(animTime * 14) > -0.35 : true;
    const activeMat = oxygen <= 20 || valveHiss ? o2RedMat : oxygen <= 40 ? o2AmberMat : o2CyanMat;
    for (let i = 0; i < gaugeBars.length; i++) {
      const litBar = oxygen > (i * 100) / gaugeCount && criticalBlink;
      gaugeBars[i]!.material = litBar ? activeMat : o2OffMat;
    }
    topO2Beacon.material = criticalBlink ? activeMat : o2OffMat;

    // Phase 2: 3D White Steam Plumes from Rear Tank Valve + Pulsing Crimson/Amber Danger Ring
    if (valveHiss) {
      valveSteamGroup.visible = true;
      for (let i = 0; i < steamPuffs.length; i++) {
        const puff = steamPuffs[i]!;
        const p = (animTime * 2.35 + i / steamPuffs.length) % 1;
        const swirl = Math.sin(p * 6.5 + i * 2.15) * (0.08 + p * 0.28);
        puff.mesh.position.set(swirl, 0.04 + p * 1.18, -0.04 - p * 0.94);
        const s = 0.48 + p * 1.85;
        puff.mesh.scale.setScalar(s);
        const alpha = p < 0.14 ? (p / 0.14) * 0.88 : (1 - (p - 0.14) / 0.86) * 0.88;
        puff.mat.opacity = Math.max(0, alpha);
      }

      valveDangerRing.visible = true;
      valveDangerMat.color.setHex(valveTighten ? O2_AMBER : O2_CRIMSON);
      const dangerPulse = 0.5 + 0.5 * Math.sin(animTime * 15);
      valveDangerMat.opacity = 0.42 + dangerPulse * 0.52;
      const dangerScale = 0.96 + dangerPulse * 0.16;
      valveDangerRing.scale.set(dangerScale, dangerScale, 1);
    } else {
      valveSteamGroup.visible = false;
      valveDangerRing.visible = false;
    }

    // Subtle ground ring marker
    if (valveHiss) {
      ringMat.color.setHex(valveTighten ? O2_AMBER : O2_CRIMSON);
      ringMat.opacity = 0.72 + Math.sin(animTime * 15) * 0.24;
      const pulse = 1 + Math.sin(animTime * 15) * 0.08;
      statusRing.scale.set(pulse, pulse, 1);
    } else if (braking) {
      ringMat.color.setHex(RING_READY);
      ringMat.opacity = 0.78 + Math.sin(animTime * 10) * 0.2;
      const pulse = 1.04 + Math.sin(animTime * 10) * 0.06;
      statusRing.scale.set(pulse, pulse, 1);
    } else if (interacting) {
      ringMat.color.setHex(valveLoosen ? O2_CRIMSON : RING_INTERACT);
      ringMat.opacity = 0.72 + Math.sin(animTime * 7) * 0.22;
      const pulse = 1 + Math.sin(animTime * 7) * 0.06;
      statusRing.scale.set(pulse, pulse, 1);
    } else if (state.ready) {
      ringMat.color.setHex(RING_READY);
      ringMat.opacity = 0.76 + Math.sin(animTime * 3.5) * 0.1;
      statusRing.scale.set(1, 1, 1);
    } else if (local) {
      ringMat.color.setHex(RING_LOCAL);
      ringMat.opacity = 0.74;
      statusRing.scale.set(1, 1, 1);
    } else {
      ringMat.color.setHex(profile.accentHex);
      ringMat.opacity = 0.24;
      statusRing.scale.set(0.95, 0.95, 1);
    }

    if (localOuterRing && localOuterMat) {
      localOuterMat.opacity = 0.45 + Math.sin(animTime * 3.2) * 0.16;
    }

    // Follow the animated lens while keeping the 110-degree axis on the player's yaw.
    lampLens.getWorldPosition(lensWorld);
    const reach = Math.hypot(lensWorld.x - root.position.x, lensWorld.z - root.position.z);
    if (reach > 0) {
      const ldx = (lensWorld.x - root.position.x) / reach;
      const ldz = (lensWorld.z - root.position.z) / reach;
      const safe = Math.max(0, castRayOpaqueWalls(root.position.x, root.position.z, ldx, ldz, reach + 0.015) - 0.015);
      lensWorld.x = root.position.x + safe * ldx;
      lensWorld.z = root.position.z + safe * ldz;
    }
    if (!sceneField) field.beginFrame();
    mist.row.value = field.write(lensWorld, root.rotation.y, undefined, flashlightRangeMult);
    mist.mesh.visible = mist.row.value >= 0;
    mist.mesh.position.copy(root.worldToLocal(lensWorld));
    mist.time.value = animTime;
    mist.density.value = local ? 1 : 0.7;
    first = false;
  }

  return { root, slot: normalizedSlot, update };
}
