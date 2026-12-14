import assert from "node:assert/strict";
import { test } from "node:test";
import {
  balance, barriers, findReachableStation, getSledColliders, hasLineOfSight, movementBarriers,
  sector07, sledCenterX, solidMachineBarriers, stepMovement, type AABB, type Point,
} from "@oksijen/shared";
import { MatchEngine } from "../src/simulation/matchEngine";

const { radiusM, speedMps } = balance.movement;
const { hz } = balance.simulation;
const eps = 1e-7;
const idle = { moveX: 0, moveZ: 0, yaw: 0, interact: false };

function match() {
  const engine = new MatchEngine();
  for (const id of ["0", "1", "2", "3"]) {
    engine.join(id);
    engine.setReady(id, true);
  }
  assert.ok(engine.tryStart(() => 7));
  return engine;
}

// Measure clearance independently of the production contact solver.
function clear(p: Point, box: AABB): boolean {
  const dx = Math.max(0, Math.abs(p.x - box.x) - box.width / 2);
  const dz = Math.max(0, Math.abs(p.z - box.z) - box.depth / 2);
  return dx * dx + dz * dz >= (radiusM - eps) ** 2;
}

function assertOutside(p: Point, sleds: readonly AABB[]): void {
  for (const box of [...movementBarriers, ...sleds]) {
    assert.ok(clear(p, box), `(${p.x}, ${p.z}) inside ${JSON.stringify(box)}`);
  }
}

test("all eleven solid machines stop movement at their faces without blocking interaction or sight", () => {
  const sizes = {
    pod: [3, 3], reactor: [2.6, 2.4], bank: [2.4, 1.6], pump: [2.6, 1.8], bus: [2, 1.4],
    lever: [0.85, 0.85], radar: [0.85, 0.85], "brake-west": [0.75, 0.75], "brake-east": [0.75, 0.75],
    "cart-west": [0.85, 0.75], "cart-east": [0.85, 0.75],
  } as const;
  assert.deepEqual(barriers, [...sector07.walls, ...sector07.windows]);
  assert.equal(solidMachineBarriers.length, Object.keys(sizes).length);
  for (const [id, [width, depth]] of Object.entries(sizes)) {
    const { x, z } = sector07.stations.find(st => st.id === id)!;
    const box = solidMachineBarriers.find(b => b.id === id)!;
    assert.deepEqual(box, { id, x, z, width, depth, blocksSight: false });
    for (const moveZ of [-1, 1]) {
      let p = { x, z: z - moveZ * (depth / 2 + 1) };
      for (let i = 0; i < 30; i++) {
        p = stepMovement(p, { moveX: 0, moveZ }, []);
        assert.ok((z - p.z) * moveZ >= depth / 2 + radiusM - eps, id);
      }
      assert.ok(Math.abs(Math.abs(z - p.z) - depth / 2 - radiusM) < eps, id);
      assert.equal(findReachableStation(p)?.id, id);
      assert.ok(hasLineOfSight(p, box, movementBarriers), id);
    }
  }
});

test("walking into the pod stops at 1.86 m and E prepares and boards from outside", () => {
  const engine = match();
  const s = engine.state;
  const p = s.players.get("0")!;
  p.x = 0;
  p.z = 10;
  for (let i = 0; i < 30; i++) {
    engine.input("0", { ...idle, seq: s.tick, moveZ: 1 });
    engine.step();
    assert.ok(15 - p.z >= 1.86 - eps);
  }
  assert.ok(Math.abs(15 - p.z - 1.86) < eps);
  for (let i = 0; i < 9 * hz; i++) {
    engine.input("0", { ...idle, seq: s.tick, interact: true });
    engine.step();
  }
  assert.ok(s.podReady && !p.boarded);
  s.phase = "evacuation";
  engine.input("0", { ...idle, seq: s.tick, interact: true });
  engine.step();
  assert.ok(p.boarded);
  assert.ok(15 - p.z >= 1.86 - eps);
});

for (const side of ["west", "east"] as const) {
  const sign = side === "west" ? -1 : 1;
  test(`${side} sled blocks a crossing at 0%, 50%, 100% and on the lift`, () => {
    for (const [progress, offset, lift] of [[0, 18, false], [50, 10.225, false], [100, 2.45, false], [100, 0, true]] as const) {
      const sleds = getSledColliders(progress, progress, lift ? side : "none");
      const sled = sleds.find(box => box.id === "sled-" + side)!;
      assert.ok(Math.abs(sled.x - sign * offset) < eps);
      assert.deepEqual([sled.width, sled.depth, sled.z, sled.blocksSight], [3.1, 1.55, 0, false]);
      let p = { x: sled.x, z: -2 };
      for (let i = 0; i < 30; i++) {
        p = stepMovement(p, { moveX: 0, moveZ: 1 }, [], sleds);
        assert.ok(p.z <= -1.135 + eps);
      }
      assert.ok(Math.abs(p.z + 1.135) < eps);
      assert.ok(hasLineOfSight(p, sled, sleds));
    }
  });

  test(`${side} sled gently pushes an idle operator every tick through the rail door`, () => {
    const engine = match();
    const s = engine.state;
    const p = s.players.get("0")!;
    p.x = sign * 12;
    p.z = 0;
    const worker = s.players.get("1")!;
    worker.x = sign * 17;
    worker.z = 3.5;
    for (let i = 0; i < 9 * hz; i++) {
      const x = p.x;
      engine.input("1", { ...idle, seq: s.tick, interact: true });
      engine.step();
      assertOutside(p, getSledColliders(s.westSledProgress, s.eastSledProgress));
      assert.ok(Math.hypot(p.x - x, p.z) <= 0.078);
    }
    assert.ok(Math.abs(p.x) < 4);
    assert.ok(engine.sensorLog.some(entry => entry.kind === "doorTransition"
      && entry.playerId === "0" && entry.doorId === (side === "west" ? "D05" : "D07")));
  });

  test(`server holds against the ${side} sled even with sustained input and peer pressure`, () => {
    const engine = match();
    const s = engine.state;
    s[side === "west" ? "westSledProgress" : "eastSledProgress"] = 50;
    const p = s.players.get("0")!;
    const peer = s.players.get("1")!;
    peer.x = p.x = sign * 10.225;
    p.z = -2;
    peer.z = -2.6;
    for (let i = 0; i < 2 * hz; i++) {
      for (const id of ["0", "1"]) engine.input(id, { ...idle, seq: s.tick, moveZ: 1 });
      engine.step();
      assert.ok(p.z <= -1.135 + eps && peer.z <= -1.135 + eps);
    }
    assert.ok(Math.abs(p.z + 1.135) < eps);
  });

  test(`${side} recoil ejects an operator on the same tick without trapping them at the outer wall`, () => {
    const engine = match();
    const s = engine.state;
    const p = s.players.get("0")!;
    p.x = sign * 18;
    p.z = 0;
    s[side === "west" ? "westSledProgress" : "eastSledProgress"] = 12.8;
    s[side === "west" ? "westRecoilWarning" : "eastRecoilWarning"] = 1 / hz;
    engine.step();
    assert.equal(s.westSledProgress + s.eastSledProgress, 0);
    assertOutside(p, getSledColliders(0, 0));
    engine.input("0", { ...idle, seq: s.tick, moveZ: Math.sign(p.z) });
    engine.step();
    assert.ok(Math.abs(p.z) > 1.2);
  });
}

test("a sled cannot wedge an operator under a brake or between both sleds at lift entry", () => {
  const engine = match();
  const s = engine.state;
  const p = s.players.get("0")!;
  p.x = -7.9;
  p.z = 1.065;
  const worker = s.players.get("1")!;
  worker.x = -17;
  worker.z = 3.5;
  s.westSledProgress = 53.4;
  assertOutside(p, getSledColliders(s.westSledProgress, 0));
  for (let i = 0; i < 40; i++) {
    const { x, z } = p;
    engine.input("1", { ...idle, seq: s.tick, interact: true });
    engine.step();
    assertOutside(p, getSledColliders(s.westSledProgress, 0));
    assert.ok(Math.hypot(p.x - x, p.z - z) <= 0.078);
  }
  assert.ok(sledCenterX("west", s.westSledProgress) > -7.9);
  s.westSledProgress = s.eastSledProgress = 99.9;
  p.x = 0.4;
  p.z = 0;
  engine.input("1", { ...idle, seq: s.tick, interact: true });
  engine.step();
  assert.equal(s.phase, "race");
  assert.equal(s.cycleWinner1, "west");
  assertOutside(p, getSledColliders(100, 99.9, "west"));
  p.x = -18;
  p.z = 0;
  for (let i = 0; i < 3 * hz; i++) engine.step();
  assert.equal(s.cycle, 2);
  assertOutside(p, getSledColliders(0, 0));
});

test("from the lift all 8 spawns, 14 door centers and 21 interaction zones are reachable with parked sleds", () => {
  const sleds = getSledColliders(0, 0);
  const boxes = [...movementBarriers, ...sleds];
  const queue = [{ x: 0, z: 0 }];
  const key = (p: Point) => `${Math.round(p.x * 5)},${Math.round(p.z * 5)}`;
  const visited = new Set([key(queue[0]!)]);
  const step = speedMps / hz;
  assertOutside(queue[0]!, sleds);
  for (const p of queue) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const next = { x: p.x + dx / 5, z: p.z + dz / 5 };
      if (visited.has(key(next)) || !boxes.every(box => clear(next, box))) continue;
      const reached = stepMovement(p, { moveX: dx / (5 * step), moveZ: dz / (5 * step) }, [], sleds);
      if (Math.hypot(reached.x - next.x, reached.z - next.z) > eps) continue;
      assert.ok(Math.abs(next.x) < sector07.width / 2 && Math.abs(next.z) < sector07.depth / 2);
      visited.add(key(next));
      queue.push(next);
    }
  }
  assert.deepEqual([sector07.spawns.length, sector07.doors.length, sector07.stations.length], [8, 14, 21]);
  for (const target of [...sector07.spawns, ...sector07.doors]) {
    const start = queue.find(p => key(p) === key(target));
    assert.ok(start, JSON.stringify(target));
    const end = stepMovement(start, { moveX: (target.x - start.x) / step, moveZ: (target.z - start.z) / step }, [], sleds);
    assert.ok(Math.hypot(end.x - target.x, end.z - target.z) < eps, JSON.stringify(target));
  }
  for (const st of sector07.stations) {
    assert.ok(queue.some(p => Math.hypot(p.x - st.x, p.z - st.z) <= 2.4
      && findReachableStation(p)?.id === st.id), st.id);
  }
});
