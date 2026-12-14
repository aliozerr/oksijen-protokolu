import data from "./data/map_sector07.json";
import settings from "./data/balance.json";
import { moveCircle, rayIntersectsAABB, resolveCircleAABB, softSeparation } from "./collision";
import {
  PHASE1_INTERACT_RADIUS_M,
  type AABB,
  type BalanceConfig,
  type Barrier,
  type CycleWinner,
  type InputPacket,
  type MapDefinition,
  type Point,
  type SectorRoom,
  type SledSide,
} from "./contracts";

export * from "./contracts";
export * from "./collision";

export const sector07 = data as MapDefinition;
export const balance: BalanceConfig = settings;
export const barriers = [...sector07.walls, ...sector07.windows];
export const tickMs = 1000 / balance.simulation.hz;

function machine(id: string, width: number, depth: number): Barrier {
  const { x, z } = sector07.stations.find(station => station.id === id)!;
  return { id, x, z, width, depth, blocksSight: false };
}

export const solidMachineBarriers: readonly Barrier[] = [
  machine("pod", 3, 3),
  machine("reactor", 2.6, 2.4),
  machine("bank", 2.4, 1.6),
  machine("pump", 2.6, 1.8),
  machine("bus", 2, 1.4),
  machine("lever", 0.85, 0.85),
  machine("radar", 0.85, 0.85),
  machine("brake-west", 0.75, 0.75),
  machine("brake-east", 0.75, 0.75),
  machine("cart-west", 0.85, 0.75),
  machine("cart-east", 0.85, 0.75),
];
export const auxiliaryConsoleBarriers: readonly Barrier[] = [
  machine("air-A", 0.64, 0.64),
  machine("air-B", 0.64, 0.64),
  machine("fuse-01", 0.64, 0.64),
  machine("fuse-02", 0.64, 0.64),
  machine("fuse-03", 0.64, 0.64),
  machine("fuse-04", 0.64, 0.64),
  machine("fuse-05", 0.64, 0.64),
  machine("fuse-06", 0.64, 0.64),
  machine("fuse-07", 0.64, 0.64),
  machine("fuse-08", 0.64, 0.64),
];
const stationBarriers: readonly Barrier[] = [...solidMachineBarriers, ...auxiliaryConsoleBarriers];
export const movementBarriers: readonly Barrier[] = [...barriers, ...stationBarriers];

export function sledCenterX(side: SledSide, progressPercent: number, inCenterLift = false): number {
  if (inCenterLift) return 0;
  const { start, end } = sector07.rails.find(rail => rail.side === side)!;
  const t = Math.max(0, Math.min(100, progressPercent)) / 100;
  return start.x * (1 - t) + end.x * t;
}

export function getSledColliders(westProgress: number, eastProgress: number, raceWinner?: CycleWinner): Barrier[] {
  const sled = (side: SledSide, progress: number): Barrier => ({
    id: `sled-${side}`, x: sledCenterX(side, progress, raceWinner === side),
    z: 0, width: 3.1, depth: 1.55, blocksSight: false,
  });
  return [sled("west", westProgress), sled("east", eastProgress)];
}

export function roomAt(p: Point): SectorRoom | undefined {
  return sector07.rooms.find(room =>
    Math.abs(p.x - room.x) <= room.width / 2 && Math.abs(p.z - room.z) <= room.depth / 2);
}

/** Find the nearest station within `maxDist` that is not blocked by any wall or glass barrier. */
export function findReachableStation<T extends Point = MapDefinition["stations"][number]>(
  p: Point,
  maxDist = PHASE1_INTERACT_RADIUS_M,
  candidates: readonly T[] = sector07.stations as unknown as readonly T[],
  sledProgress?: { west: number; east: number; winner?: CycleWinner },
): T | undefined {
  const sleds = sledProgress && getSledColliders(sledProgress.west, sledProgress.east, sledProgress.winner);
  let nearest: T | undefined;
  let range = maxDist;
  for (const station of candidates) {
    const dist = Math.hypot(station.x - p.x, station.z - p.z);
    if (dist <= range && !barriers.some(box => rayIntersectsAABB(p, station, box))) {
      nearest = station;
      range = dist;
    }
    if (!sleds || !("id" in station)) continue;
    const sled = station.id === "cart-west" ? sleds[0] : station.id === "cart-east" ? sleds[1] : undefined;
    if (!sled) continue;
    const face = {
      x: Math.max(sled.x - sled.width / 2, Math.min(p.x, sled.x + sled.width / 2)),
      z: Math.max(sled.z - sled.depth / 2, Math.min(p.z, sled.z + sled.depth / 2)),
    };
    const gap = Math.hypot(face.x - p.x, face.z - p.z);
    if (gap <= Math.min(range, 1.65) && !barriers.some(box => rayIntersectsAABB(p, face, box))) {
      nearest = station;
      range = gap;
    }
  }
  return nearest;
}

/** Avoid duplicating `OP-01` when server default names already start with the operator code. */
export function formatOperatorName(code: string, name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return code;
  const prefix = `${code} `;
  if (trimmed.toUpperCase().startsWith(prefix.toUpperCase())) {
    const rest = trimmed.slice(prefix.length).trim();
    return rest || trimmed;
  }
  return trimmed;
}

// Ignore roundoff at tangent contacts when checking for unresolved overlaps.
function overlaps(point: Point, box: AABB): boolean {
  return resolveCircleAABB(point, balance.movement.radiusM - 1e-8, box) !== point;
}

/** A closing gap can leave the iterative solver alternating between two contacts. */
function escapePinch(p: Point, box: AABB, boxes: readonly AABB[]): Point {
  const { radiusM } = balance.movement;
  const free = (candidate: Point) => !boxes.some(b => overlaps(candidate, b));
  if (free(p)) return { x: p.x, z: p.z };

  // If a rounded sled corner slides under a brake, keep the operator on
  // the same side of the brake and push only as far as the corner advances.
  const dz = Math.abs(p.z - box.z) - box.depth / 2;
  if (dz > 0 && dz < radiusM) {
    const dx = box.width / 2 + Math.sqrt(radiusM ** 2 - dz ** 2);
    const along = { x: box.x + (p.x < box.x ? -dx : dx), z: p.z };
    if (free(along)) return along;
  }

  // A lift transfer or recoil can close the whole gap in a single tick.
  const side = p.z < box.z ? -1 : 1;
  for (const sign of [side, -side]) {
    const edge = { x: p.x, z: box.z + sign * (box.depth / 2 + radiusM) };
    const obstacle = boxes.find(b => overlaps(edge, b));
    if (!obstacle) return edge;
    edge.x = obstacle.x + (p.x < obstacle.x ? -1 : 1) * (obstacle.width / 2 + radiusM);
    if (free(edge)) return edge;
  }
  return { x: p.x, z: p.z };
}

/** One authoritative step, also used by the offline preview. */
export function stepMovement(
  p: Point, input: Pick<InputPacket, "moveX" | "moveZ">, peers: readonly Point[], extraBarriers: readonly AABB[] = [],
): Point {
  const { radiusM, speedMps, separationStrength } = balance.movement;
  const scale = speedMps / balance.simulation.hz / Math.max(1, Math.hypot(input.moveX, input.moveZ));
  const push = softSeparation(p, peers, radiusM, separationStrength);
  const boxes = extraBarriers.length ? [...extraBarriers, ...movementBarriers] : movementBarriers;
  // A restored pose exactly at a machine's center has no contact normal.
  // Prefer the nearer face toward the lift if that side is free, then fall back to any clear face.
  const center = stationBarriers.find(box => p.x === box.x && p.z === box.z);
  let start = p;
  if (center) {
    const signZ = Math.sign(p.z) || 1;
    const signX = Math.sign(p.x) || 1;
    const dz = center.depth / 2 + radiusM;
    const dx = center.width / 2 + radiusM;
    const diagR = (radiusM + 1e-4) * Math.SQRT1_2;
    const isAux = auxiliaryConsoleBarriers.includes(center);
    const candidates: Point[] = isAux
      ? [
          { x: p.x - signX * (center.width / 2 + diagR), z: p.z - signZ * (center.depth / 2 + diagR) },
          { x: p.x, z: p.z - signZ * dz },
          { x: p.x, z: p.z + signZ * dz },
          { x: p.x - signX * dx, z: p.z },
          { x: p.x + signX * dx, z: p.z },
        ]
      : [
          { x: p.x, z: p.z - signZ * dz },
          { x: p.x, z: p.z + signZ * dz },
          { x: p.x - signX * dx, z: p.z },
          { x: p.x + signX * dx, z: p.z },
        ];
    const clearEdge = candidates.find(edge => !boxes.some(box => overlaps(edge, box)));
    if (clearEdge) start = clearEdge;
  }
  const next = moveCircle(start, {
    x: input.moveX * scale + push.x, z: input.moveZ * scale + push.z,
  }, radiusM, boxes);
  // A brake or the second sled can push us back into the first contact.
  const pinned = extraBarriers.find(box => overlaps(next, box));
  return pinned ? escapePinch(p, pinned, boxes) : next;
}
