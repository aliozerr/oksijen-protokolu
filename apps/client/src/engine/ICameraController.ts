import { MathUtils, OrthographicCamera, PerspectiveCamera, Vector3, type Camera } from "three";
import { movementBarriers, moveCircle, type AABB, type ICameraMode, type PlayerPose, type Point } from "@oksijen/shared";

export interface ICameraController {
  readonly mode: ICameraMode;
  readonly camera: Camera;
  resize(width: number, height: number): void;
  update(target: PlayerPose, dt: number): void;
  worldMovement(right: number, forward: number): Point;
}

export class IsometricCameraController implements ICameraController {
  readonly mode = "isometric";
  readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 120);
  private readonly focus = new Vector3();
  private readonly desired = new Vector3();
  private readonly offset = new Vector3(24, 24 * Math.SQRT2, 24);
  private readonly moveOut: Point = { x: 0, z: 0 };
  private initialized = false;

  resize(width: number, height: number): void {
    const aspect = width / Math.max(1, height);
    const half = Math.max(7.6, 5.4 / aspect);
    this.camera.left = -half * aspect;
    this.camera.right = half * aspect;
    this.camera.top = half;
    this.camera.bottom = -half;
    this.camera.updateProjectionMatrix();
  }

  update(target: PlayerPose, dt: number): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    this.desired.set(target.x, 0.65, target.z);
    const dx = this.desired.x - this.focus.x;
    const dz = this.desired.z - this.focus.z;
    const distSq = dx * dx + dz * dz;
    if (!this.initialized || safeDt === 0 || distSq > 9 || distSq < 1e-8) {
      this.focus.copy(this.desired);
    } else {
      const factor = 1 - Math.exp(-11 * safeDt);
      this.focus.lerp(this.desired, factor);
    }
    this.camera.position.copy(this.focus).add(this.offset);
    this.camera.lookAt(this.focus);
    this.initialized = true;
  }

  worldMovement(right: number, forward: number): Point {
    const scale = Math.SQRT1_2 / Math.max(1, Math.hypot(right, forward));
    this.moveOut.x = (right - forward) * scale;
    this.moveOut.z = (-right - forward) * scale;
    return this.moveOut;
  }
}

/** Shared by the operator soles and the first-person eye. */
export function deckHeight(x: number, z: number): number {
  const radius = Math.hypot(x, z);
  const absX = Math.abs(x);
  const absZ = Math.abs(z);
  const lift = 0.082 * (1 - MathUtils.smoothstep(radius, 2.48, 2.62));
  const trackX = MathUtils.smoothstep(absX, 2.25, 2.55)
    * (1 - MathUtils.smoothstep(absX, 18.55, 18.8));
  const trackProfile = MathUtils.lerp(0.075, 0.105, MathUtils.smoothstep(absZ, 0.4, 0.46))
    * (1 - MathUtils.smoothstep(absZ, 0.72, 0.93));
  const track = trackProfile * trackX;
  return Math.max(lift, track, radius < 6.5 ? 0.008 : 0);
}

export class FirstPersonCameraController implements ICameraController {
  readonly mode = "firstPerson" as const;
  readonly camera = new PerspectiveCamera(68, 16 / 9, 0.12, 85);
  private lookYaw = 0;
  private lookPitch = -0.04;
  private hasYaw = false;
  private initialized = false;
  private prevEyeX = 0;
  private prevEyeZ = 0;
  private stride = 0;
  private bobWeight = 0;
  private readonly zeroDelta: Point = { x: 0, z: 0 };
  private readonly interpPoint: Point = { x: 0, z: 0 };
  private readonly moveOut: Point = { x: 0, z: 0 };
  private readonly barrierScratch: AABB[] = [...movementBarriers];

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  syncYaw(yaw: number): void {
    this.lookYaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    this.hasYaw = true;
  }

  getYaw(): number {
    return this.lookYaw;
  }

  rotate(deltaYaw: number, deltaPitch: number): void {
    this.syncYaw(this.lookYaw + deltaYaw);
    this.lookPitch = Math.max(-0.65, Math.min(0.55, this.lookPitch + deltaPitch));
  }

  update(target: PlayerPose, dt: number, walking = false, extraBarriers?: readonly AABB[]): void {
    if (!this.hasYaw) this.syncYaw(target.yaw);
    const safeDt = Math.max(0, Math.min(0.1, dt));
    const eye = this.camera.position;

    this.interpPoint.x = target.x;
    this.interpPoint.z = target.z;
    let barriers: readonly AABB[] = movementBarriers;
    if (extraBarriers && extraBarriers.length > 0) {
      this.barrierScratch.length = movementBarriers.length;
      for (let i = 0; i < extraBarriers.length; i++) {
        this.barrierScratch.push(extraBarriers[i]!);
      }
      barriers = this.barrierScratch;
    }
    const safe = moveCircle(this.interpPoint, this.zeroDelta, 0.22, barriers);
    const rawDist = this.initialized ? Math.hypot(safe.x - this.prevEyeX, safe.z - this.prevEyeZ) : 0;
    const snap = !this.initialized || safeDt === 0 || rawDist > 1.2;
    const distance = snap ? 0 : rawDist;

    this.stride += distance * 3.5;
    const targetBob = !snap && walking && distance > 0.0001 ? 1 : 0;
    this.bobWeight = snap
      ? 0
      : this.bobWeight + (targetBob - this.bobWeight) * (1 - Math.exp(-14 * safeDt));
    const bob = this.bobWeight > 0.001 ? 0.014 * Math.sin(this.stride) * this.bobWeight : 0;

    eye.set(safe.x, 1.54 + deckHeight(safe.x, safe.z) + bob, safe.z);
    this.prevEyeX = safe.x;
    this.prevEyeZ = safe.z;
    this.initialized = true;
    // Three cameras face -Z at zero rotation.
    this.camera.rotation.set(this.lookPitch, this.lookYaw + Math.PI, 0, "YXZ");
  }

  worldMovement(right: number, forward: number): Point {
    const length = Math.max(1, Math.hypot(right, forward));
    const sin = Math.sin(this.lookYaw);
    const cos = Math.cos(this.lookYaw);
    this.moveOut.x = (forward * sin - right * cos) / length;
    this.moveOut.z = (forward * cos + right * sin) / length;
    return this.moveOut;
  }
}
