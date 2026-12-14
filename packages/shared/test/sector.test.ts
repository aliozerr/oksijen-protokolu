import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  balance, barriers, generatePriorityDocs, hasLineOfSight, moveCircle,
  resolveCircleAABB, roomAt, sector07, stepMovement, type Point,
} from "../src/index";

test("balanced, reproducible and distinct alliances for every supported roster", () => {
  for (let n = 4; n <= 8; n++) {
    const ids = Array.from({ length: n }, (_, i) => String(i));
    for (let seed = 0; seed < 64; seed++) {
      const docs = generatePriorityDocs(ids, seed);
      assert.deepEqual(docs, generatePriorityDocs([...ids].reverse(), seed));
      assert.equal(new Set(docs.map(d => d.priorities.join())).size, n);
      const partitions = new Set<string>();
      for (const cycle of [0, 1, 2]) {
        const west = docs.filter(d => d.priorities[cycle] === "west");
        assert.ok(Math.abs(2 * west.length - n) <= 1);
        partitions.add(docs.filter(d => d.priorities[cycle] === docs[0]!.priorities[cycle])
          .map(d => d.playerId).join());
      }
      assert.equal(partitions.size, 3);
      if (n === 6) assert.ok(docs.every(d => new Set(d.priorities).size === 2));
    }
  }
  assert.throws(() => generatePriorityDocs(["A", "B", "C", "A"]), RangeError);
});

test("glass stops a fast circle but passes the same sight ray", () => {
  const from = { x: 5, z: 4 }, to = { x: 8, z: 4 };
  const hit = moveCircle(from, { x: 3, z: 0 }, balance.movement.radiusM, barriers);
  assert.ok(Math.abs(hit.x - 6.05) < 1e-6);
  assert.ok(hasLineOfSight(from, to, barriers));
  assert.equal(hasLineOfSight({ x: 5, z: 5.8 }, { x: 8, z: 5.8 }, barriers), false);
});

test("input has a speed limit and peers cannot seal a door", () => {
  const initial = { x: 0, z: 0 };
  const twin = { ...initial };
  const peers = [initial, twin];
  const idle = { moveX: 0, moveZ: 0 };
  assert.ok(stepMovement(initial, idle, peers).x < 0 && stepMovement(twin, idle, peers).x > 0);
  const move = stepMovement(initial, { moveX: 1, moveZ: 1 }, []);
  assert.ok(Math.abs(Math.hypot(move.x, move.z) - balance.movement.speedMps / balance.simulation.hz) < 1e-6);
  let p = initial;
  for (let i = 0; i < 50; i++) {
    p = stepMovement(p, { moveX: 1, moveZ: 0 }, [{ x: 6.5, z: 0 }]);
  }
  assert.equal(roomAt(p)?.id, "07");
});

test("all spawns, door centers and stations are reachable from the lift", () => {
  const { radiusM } = balance.movement;
  const open = (p: Point) => barriers.every(box => resolveCircleAABB(p, radiusM, box) === p);
  const queue: Point[] = [{ x: 0, z: 0 }];
  const visited = new Set(["0,0"]);
  const key = (p: Point) => [Math.round(p.x * 4), Math.round(p.z * 4)].join();
  for (const point of queue) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const next = { x: point.x + dx / 4, z: point.z + dz / 4 };
      assert.ok(Math.abs(next.x) <= 21 && Math.abs(next.z) <= 19);
      if (visited.has(key(next)) || !open(next)) continue;
      visited.add(key(next));
      queue.push(next);
    }
  }
  assert.equal(sector07.spawns.length, balance.players.max);
  for (const spawn of sector07.spawns) assert.equal(roomAt(spawn)?.id, "06");
  for (const item of sector07.stations) assert.equal(roomAt(item)?.id, item.roomId);
  for (const p of [...sector07.spawns, ...sector07.doors, ...sector07.stations]) {
    assert.ok(open(p) && visited.has(key(p)), JSON.stringify(p));
  }
});
