import type * as T from "three";
import type { PlayerSnapshot, PublicMatchSnapshot } from "@oksijen/shared";

/** Locked interface between Neon-1 (3D World & Operators) and Neon-2 (Scene & HUD). */
export interface OperatorVisualHandle {
  readonly root: T.Group;
  readonly slot: number;
  update(state: PlayerSnapshot, dt: number, firstPerson: boolean): void;
}

export interface WorldVisualsHandle {
  readonly root: T.Group;
  update(state: PublicMatchSnapshot, nearestStationId: string, dt: number): void;
}
