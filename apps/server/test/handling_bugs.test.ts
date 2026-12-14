import assert from "node:assert/strict";
import { test } from "node:test";
import { balance, findReachableStation, sector07 } from "@oksijen/shared";
import { MatchEngine } from "../src/simulation/matchEngine";

const hz = balance.simulation.hz;

function setupMatch() {
  const engine = new MatchEngine();
  for (const id of ["0", "1", "2", "3"]) {
    engine.join(id);
    engine.setReady(id, true);
  }
  const docs = engine.tryStart(() => 42);
  assert.ok(docs);
  return engine;
}

test("H2: float32 Math.fround(Math.PI) and -Math.fround(Math.PI) yaws are accepted for [E] and [F]", () => {
  const engine = setupMatch();
  const p0 = engine.state.players.get("0")!;
  const reactor = sector07.stations.find(s => s.id === "reactor")!;
  p0.x = reactor.x;
  p0.z = reactor.z;

  const plusPiF32 = Math.fround(Math.PI);
  const minusPiF32 = -Math.fround(Math.PI);
  assert.ok(plusPiF32 > Math.PI, "sanity check: float32 PI rounds above double Math.PI");

  // [F] sabotage with +Math.fround(Math.PI) must be accepted and normalized
  engine.input("0", { seq: 1, moveX: 0, moveZ: 0, yaw: plusPiF32, interact: false, sabotage: true });
  engine.step();
  assert.ok(engine.state.reactorBypassRemaining > 0, "reactor sabotage should fire with float32 +PI yaw");
  assert.ok(Math.abs(p0.yaw) <= Math.PI, "stored yaw should be clamped to [-PI, PI]");

  // [E] repair with -Math.fround(Math.PI) must be accepted and clear the fault
  engine.input("0", { seq: 2, moveX: 0, moveZ: 0, yaw: minusPiF32, interact: true, sabotage: false });
  engine.step();
  assert.equal(engine.state.reactorBypassRemaining, 0, "reactor repair should work with float32 -PI yaw");
  assert.equal(p0.interactingStationId, "reactor");
  assert.ok(Math.abs(p0.yaw) <= Math.PI, "stored negative yaw should be clamped to [-PI, PI]");
});

test("M1: findReachableStation rejects closer stations behind walls/glass and selects reachable station", () => {
  // Room 06 near glass G3: fuse-05 is 2.15m away through glass, lever is 2.31m away and reachable
  const nearLever = findReachableStation({ x: -5.8, z: 4.3 });
  assert.equal(nearLever?.id, "lever");

  // Room 06 near solid wall W4: fuse-02 is 1.90m away through wall -> must return undefined
  assert.equal(findReachableStation({ x: -1.2, z: -5.8 }), undefined);

  // Room 06 near solid wall W11: brake-west is 1.94m away through wall -> must return undefined
  assert.equal(findReachableStation({ x: -6.0, z: 2.2 }), undefined);

  // Inside Airlock A near solid wall W16: air-A is 2.22m away through wall -> must return undefined
  assert.equal(findReachableStation({ x: -12.8, z: 8.5 }), undefined);

  // Standing directly inside Room 01 next to fuse-01 is reachable
  const atFuse01 = findReachableStation({ x: -11.7, z: -8.2 });
  assert.equal(atFuse01?.id, "fuse-01");
});

test("M3: cooldownStations lists active 25s machine cooldowns and clears at exact 25.0s expiry", () => {
  const engine = setupMatch();
  const s = engine.state;
  const p0 = s.players.get("0")!;
  const reactor = sector07.stations.find(st => st.id === "reactor")!;
  p0.x = reactor.x;
  p0.z = reactor.z;

  assert.equal(s.cooldownStations, "");

  // Trigger reactor sabotage -> enters 25s cooldown
  engine.input("0", { seq: 1, moveX: 0, moveZ: 0, yaw: 0, interact: false, sabotage: true });
  engine.step();
  assert.equal(s.cooldownStations, "reactor");

  // Advance 24.95s (499 ticks): still on cooldown
  for (let i = 0; i < balance.guardrails.machineCooldownSeconds * hz - 1; i++) {
    engine.step();
  }
  assert.equal(s.cooldownStations, "reactor");

  // Advance final tick (25.00s): cooldown expires and clears from cooldownStations
  engine.step();
  assert.equal(s.cooldownStations, "");
});
