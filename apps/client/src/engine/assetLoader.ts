import * as T from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

/** Typed registry keys for all Phase 4 Blender `.glb` operator models. */
export type OperatorAssetKey =
  | "op-01"
  | "op-02"
  | "op-03"
  | "op-04"
  | "op-05"
  | "op-06"
  | "op-07"
  | "op-08";

/** Typed registry keys for all Phase 4 Blender `.glb` environment, machine, sled, and operator assets. */
export type AssetKey =
  | "sector07"
  | "pod"
  | "reactor"
  | "pump"
  | "bank"
  | "sled-west"
  | "sled-east"
  | OperatorAssetKey;

export const ASSET_MODELS_BASE_PATH = "/assets/models/" as const;

/** Canonical URL mapping for all production `.glb` assets in `apps/client/public/assets/models/`. */
export const ASSET_REGISTRY: Readonly<Record<AssetKey, string>> = {
  sector07: `${ASSET_MODELS_BASE_PATH}sector07.glb`,
  pod: `${ASSET_MODELS_BASE_PATH}pod.glb`,
  reactor: `${ASSET_MODELS_BASE_PATH}reactor.glb`,
  pump: `${ASSET_MODELS_BASE_PATH}pump.glb`,
  bank: `${ASSET_MODELS_BASE_PATH}bank.glb`,
  "sled-west": `${ASSET_MODELS_BASE_PATH}sled-west.glb`,
  "sled-east": `${ASSET_MODELS_BASE_PATH}sled-east.glb`,
  "op-01": `${ASSET_MODELS_BASE_PATH}op-01.glb`,
  "op-02": `${ASSET_MODELS_BASE_PATH}op-02.glb`,
  "op-03": `${ASSET_MODELS_BASE_PATH}op-03.glb`,
  "op-04": `${ASSET_MODELS_BASE_PATH}op-04.glb`,
  "op-05": `${ASSET_MODELS_BASE_PATH}op-05.glb`,
  "op-06": `${ASSET_MODELS_BASE_PATH}op-06.glb`,
  "op-07": `${ASSET_MODELS_BASE_PATH}op-07.glb`,
  "op-08": `${ASSET_MODELS_BASE_PATH}op-08.glb`,
};

/** Required scene-graph node names preserved for isometric/first-person camera compatibility. */
export const REQUIRED_RIG_NODES: Readonly<Partial<Record<AssetKey, readonly string[]>>> = {
  sector07: ["CeilingGroup"],
  "op-01": ["HeadMesh"],
  "op-02": ["HeadMesh"],
  "op-03": ["HeadMesh"],
  "op-04": ["HeadMesh"],
  "op-05": ["HeadMesh"],
  "op-06": ["HeadMesh"],
  "op-07": ["HeadMesh"],
  "op-08": ["HeadMesh"],
};

const OPERATOR_KEYS: readonly OperatorAssetKey[] = [
  "op-01",
  "op-02",
  "op-03",
  "op-04",
  "op-05",
  "op-06",
  "op-07",
  "op-08",
];

/** Resolve a 0-based operator roster slot (`0..7`) to its `AssetKey` (`op-01..op-08`). */
export function operatorAssetKeyForSlot(slot: number): OperatorAssetKey {
  const index = Math.max(0, Math.min(OPERATOR_KEYS.length - 1, Math.floor(slot)));
  return OPERATOR_KEYS[index]!;
}

export interface RigValidationResult {
  readonly valid: boolean;
  readonly present: readonly string[];
  readonly missing: readonly string[];
}

/**
 * Verify that an imported glTF hierarchy contains all required named nodes
 * (such as `HeadMesh` for operators or `CeilingGroup` for Sector 07 roof trusses).
 */
export function validateRigNodes(
  group: T.Object3D,
  requiredNames: readonly string[],
): RigValidationResult {
  if (requiredNames.length === 0) {
    return { valid: true, present: [], missing: [] };
  }

  const foundNames = new Set<string>();
  group.traverse(child => {
    if (child.name) {
      foundNames.add(child.name);
    }
  });

  const present: string[] = [];
  const missing: string[] = [];
  for (const required of requiredNames) {
    if (foundNames.has(required)) {
      present.push(required);
    } else {
      missing.push(required);
    }
  }

  return {
    valid: missing.length === 0,
    present,
    missing,
  };
}

export interface LoadGlbOptions {
  /** Maximum fetch duration in milliseconds before silently falling back to procedural geometry. */
  timeoutMs?: number;
  /** Override required node names (defaults to `REQUIRED_RIG_NODES[key]`). */
  requiredNodes?: readonly string[];
}

const DEFAULT_LOAD_TIMEOUT_MS = 2500;
/** glTF 2.0 binary container magic header ("glTF" = 0x67, 0x6C, 0x54, 0x46). */
const GLB_MAGIC_BYTES = [0x67, 0x6c, 0x54, 0x46] as const;

const gltfLoader = new GLTFLoader();
const templateCache = new Map<AssetKey, T.Group | null>();
const inflightLoads = new Map<AssetKey, Promise<T.Group | null>>();

function hasGlbMagicHeader(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 12) return false;
  const header = new Uint8Array(buffer, 0, 4);
  return (
    header[0] === GLB_MAGIC_BYTES[0] &&
    header[1] === GLB_MAGIC_BYTES[1] &&
    header[2] === GLB_MAGIC_BYTES[2] &&
    header[3] === GLB_MAGIC_BYTES[3]
  );
}

async function fetchGlbBuffer(url: string, timeoutMs: number): Promise<ArrayBuffer | null> {
  if (typeof fetch !== "function") return null;

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer =
    controller !== null
      ? globalThis.setTimeout(() => controller.abort(), Math.max(100, timeoutMs))
      : null;

  try {
    const response = await fetch(url, {
      method: "GET",
      signal: controller?.signal,
      headers: { Accept: "model/gltf-binary,application/octet-stream;q=0.9,*/*;q=0.1" },
    });

    if (!response.ok) return null;

    // Guard against Vite / SPA dev-server HTML fallbacks returning 200 OK for missing static files
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("text/html")) return null;

    const buffer = await response.arrayBuffer();
    if (!hasGlbMagicHeader(buffer)) return null;
    return buffer;
  } catch {
    return null;
  } finally {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
    }
  }
}

function normalizeImportedGroup(scene: T.Group, key: AssetKey): T.Group {
  const root = new T.Group();
  root.name = `GlbAsset_${key}`;
  root.userData.assetKey = key;

  // Preserve exact Blender node names (`HeadMesh`, `CeilingGroup`, etc.) on the imported subtree
  while (scene.children.length > 0) {
    const child = scene.children[0]!;
    root.add(child);
  }

  root.traverse(node => {
    if (!(node instanceof T.Mesh)) return;
    node.frustumCulled = true;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const mat of materials) {
      if (mat instanceof T.MeshStandardMaterial) {
        if (mat.map) mat.map.colorSpace = T.SRGBColorSpace;
        if (mat.emissiveMap) mat.emissiveMap.colorSpace = T.SRGBColorSpace;
      }
    }
  });

  return root;
}

/**
 * Attempt to load a Phase 4 Blender `.glb` asset from `/assets/models/<key>.glb`.
 *
 * - Caches loaded templates and missing-asset results in memory so repeated spawns incur zero network overhead.
 * - Enforces a strict timeout and binary glTF header check; NEVER throws or logs console errors when a `.glb`
 *   file is absent, returning `null` so callers fall back seamlessly to procedural Three.js geometry.
 * - Verifies required rig nodes (`HeadMesh` / `CeilingGroup`) via `validateRigNodes` before accepting the asset.
 */
export async function tryLoadGlbAsset(
  key: AssetKey,
  options: LoadGlbOptions = {},
): Promise<T.Group | null> {
  const requiredNodes = options.requiredNodes ?? REQUIRED_RIG_NODES[key] ?? [];

  if (templateCache.has(key)) {
    const cached = templateCache.get(key) ?? null;
    if (!cached) return null;
    if (requiredNodes.length > 0 && !validateRigNodes(cached, requiredNodes).valid) {
      return null;
    }
    return cached.clone(true);
  }

  let pending = inflightLoads.get(key);
  if (!pending) {
    const url = ASSET_REGISTRY[key];
    const timeoutMs = options.timeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS;

    pending = (async (): Promise<T.Group | null> => {
      try {
        const buffer = await fetchGlbBuffer(url, timeoutMs);
        if (!buffer) {
          templateCache.set(key, null);
          return null;
        }

        const gltf = await gltfLoader.parseAsync(buffer, ASSET_MODELS_BASE_PATH);
        if (!gltf?.scene) {
          templateCache.set(key, null);
          return null;
        }

        const normalized = normalizeImportedGroup(gltf.scene, key);
        const defaultRequired = REQUIRED_RIG_NODES[key] ?? [];
        if (defaultRequired.length > 0 && !validateRigNodes(normalized, defaultRequired).valid) {
          templateCache.set(key, null);
          return null;
        }

        templateCache.set(key, normalized);
        return normalized;
      } catch {
        templateCache.set(key, null);
        return null;
      } finally {
        inflightLoads.delete(key);
      }
    })();

    inflightLoads.set(key, pending);
  }

  const template = await pending;
  if (!template) return null;
  if (requiredNodes.length > 0 && !validateRigNodes(template, requiredNodes).valid) {
    return null;
  }
  return template.clone(true);
}

/** Clear the in-memory glTF template cache (useful for hot-swapping assets or automated tests). */
export function clearAssetCache(): void {
  templateCache.clear();
  inflightLoads.clear();
}
