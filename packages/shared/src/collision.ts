import type { AABB, Barrier, PlayerPose, Point } from "./contracts";

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/** Project a circle out of a centered box, including an embedded center. */
export function resolveCircleAABB(p: Point, radius: number, box: AABB): Point {
  const x = p.x - box.x, z = p.z - box.z;
  const w = box.width / 2, d = box.depth / 2;
  const dx = x - clamp(x, -w, w), dz = z - clamp(z, -d, d);
  const dist2 = dx * dx + dz * dz;
  if (dist2 >= radius * radius) return p;
  if (dist2 === 0) {
    return w - Math.abs(x) < d - Math.abs(z)
      ? { x: box.x + (x < 0 ? -1 : 1) * (w + radius), z: p.z }
      : { x: p.x, z: box.z + (z < 0 ? -1 : 1) * (d + radius) };
  }
  const correction = radius / Math.sqrt(dist2) - 1;
  return { x: p.x + dx * correction, z: p.z + dz * correction };
}

/** Small substeps keep thin panes solid. Repeat contacts at inside corners. */
export function moveCircle(start: Point, delta: Point, radius: number, boxes: readonly AABB[]): Point {
  const count = Math.max(1, Math.ceil(Math.hypot(delta.x, delta.z) / (radius * 0.5)));
  let p = start;
  for (let i = 0; i < count; i++) {
    p = { x: p.x + delta.x / count, z: p.z + delta.z / count };
    for (let pass = 0; pass < 3; pass++) {
      const before = p;
      for (const box of boxes) p = resolveCircleAABB(p, radius, box);
      if (p === before) break;
    }
  }
  return p;
}

/** A bounded nudge per tick allows an operator to push through a crowd. */
export function softSeparation(p: Point, others: readonly Point[], radius: number, strength: number): Point {
  let x = 0, z = 0;
  for (const [index, other] of others.entries()) {
    if (other === p) continue;
    const dx = p.x - other.x, dz = p.z - other.z;
    const distance = Math.hypot(dx, dz);
    if (distance >= 2 * radius) continue;
    const overlap = 2 * radius - distance;
    const direction = distance ? dx / distance : (others.indexOf(p) < index ? -1 : 1);
    x += direction * overlap;
    z += distance ? dz / distance * overlap : 0;
  }
  const scale = strength * Math.min(1, radius / (Math.hypot(x, z) || 1));
  return { x: x * scale, z: z * scale };
}

/** Slab test, limited to the segment from eye to target. */
export function rayIntersectsAABB(from: Point, to: Point, box: AABB): boolean {
  let near = 0, far = 1;
  for (const axis of ["x", "z"] as const) {
    const half = (axis === "x" ? box.width : box.depth) / 2;
    const delta = to[axis] - from[axis], center = box[axis] - from[axis];
    if (delta === 0) {
      if (Math.abs(center) > half) return false;
      continue;
    }
    const a = (center - half) / delta, b = (center + half) / delta;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    if (near > far) return false;
  }
  return true;
}

export function hasLineOfSight(from: Point, to: Point, barriers: readonly Barrier[]): boolean {
  return !barriers.some(box => box.blocksSight && rayIntersectsAABB(from, to, box));
}

/**
 * Phase 2: Check if `actor` stands within `reachM` and inside `target`'s rear arc (`rearArcDegrees`),
 * facing toward `target` (uses yaw = atan2(x, z), so forward = (sin(yaw), cos(yaw))).
 */
export function isBehindTarget(
  actor: PlayerPose,
  target: PlayerPose,
  reachM: number,
  rearArcDegrees: number,
): boolean {
  const dx = actor.x - target.x;
  const dz = actor.z - target.z;
  const dist = Math.hypot(dx, dz);
  if (dist === 0 || dist > reachM) return false;
  // Target rear direction = (-sin(target.yaw), -cos(target.yaw))
  const rearX = -Math.sin(target.yaw);
  const rearZ = -Math.cos(target.yaw);
  const dotRear = (dx * rearX + dz * rearZ) / dist;
  const minCos = Math.cos(((rearArcDegrees / 2) * Math.PI) / 180);
  return dotRear >= minCos - 1e-6;
}

/**
 * Phase 2: Witness check — armored glass (`blocksSight: false`) transmits the 110° flashlight cone,
 * while opaque bunker walls (`blocksSight: true`) block it.
 */
export function canWitnessAction(
  viewer: PlayerPose,
  target: Point,
  barriers: readonly Barrier[],
  fovDegrees = 110,
  maxRangeM = 14,
): boolean {
  const dx = target.x - viewer.x;
  const dz = target.z - viewer.z;
  const dist = Math.hypot(dx, dz);
  if (dist > maxRangeM) return false;
  if (dist > 1e-4) {
    const fwdX = Math.sin(viewer.yaw);
    const fwdZ = Math.cos(viewer.yaw);
    const dot = (dx * fwdX + dz * fwdZ) / dist;
    const minCos = Math.cos(((fovDegrees / 2) * Math.PI) / 180);
    if (dot < minCos - 1e-6) return false;
  }
  return hasLineOfSight(viewer, target, barriers);
}
