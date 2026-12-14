import assert from "node:assert/strict";
import { test } from "node:test";
import {
  balance, barriers, canWitnessAction, rayIntersectsAABB, sector07,
  SLED_RAIL_LENGTH_M, SLED_RECOIL_PROGRESS_DROP, type InputPacket,
} from "@oksijen/shared";
import { BunkerState } from "../src/schema/BunkerState";
import { MatchEngine } from "../src/simulation/matchEngine";

const hz = 20;
const idle = { interact: false, moveX: 0, moveZ: 0, yaw: 0 };
const F = { sabotage: true };
const E = { interact: true };
type Controls = Record<number, Partial<InputPacket>>;
const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

function match(size = 4) {
  const engine = new MatchEngine();
  const s = engine.state;
  for (let i = 0; i < size; i++) {
    engine.join(String(i));
    engine.setReady(String(i), true);
  }
  assert.ok(engine.tryStart(() => 7));
  const player = (index: number) => s.players.get(String(index))!;
  function place(index: number, x: number, z: number) {
    const p = player(index);
    p.x = x;
    p.z = z;
    return p;
  }
  function at(index: number, station: string, offset = 0) {
    const target = sector07.stations.find(item => item.id === station)!;
    return place(index, target.x + offset, target.z);
  }
  function run(ticks: number, controls: Controls = {}) {
    for (let t = 0; t < ticks; t++) {
      for (const id of s.players.keys()) {
        engine.input(id, { ...idle, seq: s.tick, ...controls[Number(id)] });
      }
      engine.step();
    }
  }
  function nextCycle() {
    s.eastSledProgress = 99.9;
    at(3, "cart-east");
    run(1, { 3: E });
    assert.equal(s.phase, "race");
    run(3 * hz);
  }
  function evacuate() {
    for (let i = 0; i < 3; i++) nextCycle();
    assert.equal(s.phase, "evacuation");
    assert.equal(s.phaseRemainingSeconds, 75);
  }
  return { engine, s, player, place, at, run, nextCycle, evacuate };
}

test("3 s warning is rail-specific, an unbraked slide is exactly 2 m and E prevents it", () => {
  const { s, at, player, run } = match();
  s.westSledProgress = s.eastSledProgress = 60;
  at(0, "brake-west");
  at(1, "brake-east");
  at(2, "brake-east", 1);
  run(1, { 0: F, 1: F });
  assert.deepEqual([s.westRecoilWarning, s.eastRecoilWarning, s.activeFaultCount], [3, 3, 2]);
  assert.ok(s.westRecoilUsedThisCycle && s.eastRecoilUsedThisCycle);
  run(59, { 2: E });
  assert.equal(player(2).brakingSide, "east");
  assert.equal(s.westRecoilWarning, 0.05);
  assert.deepEqual([s.westSledProgress, s.eastSledProgress], [60, 60]);
  run(1, { 2: E });
  assert.equal(s.westSledProgress, 60 - SLED_RECOIL_PROGRESS_DROP);
  close((60 - s.westSledProgress) * SLED_RAIL_LENGTH_M / 100, 2);
  assert.equal(s.eastSledProgress, 60);
  assert.equal(s.activeFaultCount, 0);
  run(1);
  assert.equal(player(2).brakingSide, "");
});

test("released brakes cannot prevent recoil, progress cannot go below zero", () => {
  const { s, at, run } = match();
  s.eastSledProgress = 1;
  at(0, "brake-east");
  run(1, { 0: F });
  run(59, { 0: E });
  run(1);
  assert.equal(s.eastSledProgress, 0);
});

test("one seal per cycle, one recoil per rail even after cooldown, fresh budgets through evacuation", () => {
  const { s, at, player, run, nextCycle } = match();
  for (let cycle = 1; cycle <= 3; cycle++) {
    assert.equal(s.cycle, cycle);
    assert.equal(s.westRecoilUsedThisCycle, false);
    assert.equal(player(0).overrideSealsLeft, 1);
    at(0, "brake-west");
    run(1, { 0: F });
    assert.equal(player(0).overrideSealsLeft, 0);
    at(0, "bus");
    run(1, { 0: F });
    assert.equal(s.powerBusRerouteRemaining, 0);
    run(25 * hz);
    at(1, "brake-west");
    run(1, { 1: F });
    assert.equal(s.westRecoilWarning, 0);
    assert.equal(player(1).overrideSealsLeft, 1);
    nextCycle();
  }
  assert.equal(s.phase, "evacuation");
  assert.equal(player(0).overrideSealsLeft, 1);
  assert.equal(s.westRecoilUsedThisCycle, false);
  run(1, { 0: F });
  assert.equal(s.powerBusRerouteRemaining, 10);
});

test("machine cooldown survives repair and cycle transition, rejects at 24.95 s and accepts at 25 s", () => {
  const { s, at, run, player, nextCycle } = match();
  at(0, "reactor");
  at(1, "reactor", 1);
  run(1, { 0: F });
  const started = s.tick;
  run(1, { 0: E });
  assert.equal(s.reactorBypassRemaining, 0);
  nextCycle();
  run(25 * hz - (s.tick - started) - 2);
  run(1, { 1: F });
  assert.equal(s.tick - started, 499);
  assert.equal(s.reactorBypassRemaining, 0);
  assert.equal(player(1).overrideSealsLeft, 1);
  run(1, { 1: F });
  assert.equal(s.reactorBypassRemaining, 10);
  assert.equal(player(1).overrideSealsLeft, 0);
});

test("same-tick requests reserve at most two fault slots, repair frees one immediately", () => {
  const { s, at, run, player } = match();
  at(0, "pump");
  at(1, "fuse-02");
  at(2, "brake-west");
  run(1, { 0: F, 1: F, 2: F });
  assert.equal(s.activeFaultCount, 2);
  assert.equal(s.westRecoilUsedThisCycle, false);
  assert.equal(player(2).overrideSealsLeft, 1);
  run(1, { 0: E, 2: F });
  assert.equal(s.westRecoilWarning, 3);
  assert.equal(player(2).overrideSealsLeft, 0);
  assert.equal(s.activeFaultCount, 2);
});

test("reactor triples stability decay and lowers ambient O₂, pump halves boost, both repaired by E", () => {
  const { s, at, run } = match();
  const control = match();
  at(0, "reactor");
  at(1, "pump");
  at(2, "cart-west");
  run(1, { 0: F, 1: F });
  assert.deepEqual([s.reactorBypassRemaining, s.pumpDivertRemaining], [10, 10]);
  const { reactorStability, pumpPressure } = s;
  run(hz);
  close(reactorStability - s.reactorStability, 1.8);
  close(pumpPressure - s.pumpPressure, 1.5);
  run(1, { 2: E });
  close(s.westSledProgress, 8 * (1 + 0.125 * s.pumpPressure / 100) / hz);
  run(6 * hz);
  control.run(s.tick);
  assert.ok(s.oxygenLevel < control.s.oxygenLevel);
  const before = s.westSledProgress;
  run(1, { 0: E, 1: E, 2: E });
  assert.deepEqual([s.reactorBypassRemaining, s.pumpDivertRemaining, s.activeFaultCount], [0, 0, 0]);
  close(s.westSledProgress - before, 8 * (1 + 0.25 * s.pumpPressure / 100) / hz);
});

for (const west of [true, false]) {
  test(`cart ${west ? "west" : "east"} moves at 35% until a continuous second of E`, () => {
    const { s, run, at } = match();
    const timer = west ? "cartWestUnlockRemaining" : "cartEastUnlockRemaining";
    at(0, "cart-west");
    at(1, "cart-east");
    run(1, { [west ? 0 : 1]: F });
    assert.equal(s[timer], 8);
    run(19, { 0: E, 1: E });
    close(west ? s.westSledProgress : s.eastSledProgress, 0.35 * (west ? s.eastSledProgress : s.westSledProgress));
    run(1);
    run(19, { 0: E, 1: E });
    assert.ok(s[timer] > 0);
    run(1, { 0: E, 1: E });
    assert.equal(s[timer], 0);
    const before = s.westSledProgress - s.eastSledProgress;
    run(hz, { 0: E, 1: E });
    close(s.westSledProgress - s.eastSledProgress, before);
  });
}

test("bus reroute reduces charging by 35%, switching it back restores bank and pod rates", () => {
  const { s, run, at } = match();
  at(0, "bus");
  at(1, "bank");
  at(2, "pod");
  run(1, { 0: F });
  assert.equal(s.powerBusRerouteRemaining, 10);
  run(hz, { 1: E, 2: E });
  close(s.bankChargePercent, 14 * 0.65);
  close(s.podPrepPercent, 12 * 0.65);
  run(hz, { 0: E, 1: E, 2: E });
  assert.equal(s.powerBusRerouteRemaining, 0);
  close(s.bankChargePercent, 14 * 1.65);
  close(s.podPrepPercent, 12 * 1.65);
});

test("sealed O₂ banks survive F in the current and following cycles without spending seals", () => {
  const { s, at, run, nextCycle, player } = match();
  at(0, "bank");
  for (let i = 1; i <= 2; i++) {
    run(143, { 0: E });
    run(1, { 0: F });
    assert.equal(s.bankChargePercent, 100);
    assert.equal(s.banksCompleted, i);
    assert.equal(s.westBankSealed, true);
    assert.equal(s.eastBankSealed, i === 2);
    assert.equal(s.activeFaultCount, 0);
    assert.equal(player(0).overrideSealsLeft, 1);
    nextCycle();
  }
});

for (const lock of sector07.airlocks) {
  test(`airlock ${lock.id} holds both directions, leaves D08 and the other passage open, E equalizes`, () => {
    for (const direction of [1, -1]) {
      const { s, at, place, run } = match();
      at(0, "air-" + lock.id);
      const start = lock.z - direction * 3;
      const delayed = place(1, lock.x, start);
      const other = place(2, -lock.x, start);
      const center = place(3, 0, start);
      run(1, { 0: F });
      const timer = lock.id === "A" ? "airlockADelayRemaining" : "airlockBDelayRemaining";
      assert.equal(s[timer], 6);
      const walk = { moveZ: direction };
      run(30, { 1: walk, 2: walk, 3: walk });
      assert.ok((delayed.z - lock.z) * direction <= 0);
      assert.ok((other.z - lock.z) * direction > 3);
      assert.ok((center.z - lock.z) * direction > 3);
      run(1, { 0: E });
      run(10, { 1: walk });
      assert.equal(s[timer], 0);
      assert.ok((delayed.z - lock.z) * direction > 2);
    }
  });
}

test("airlock cannot be extended, clears on tick 120, never exceeds the 12 s limit", () => {
  const { s, run, at, player } = match();
  at(0, "air-A");
  at(1, "air-A", -1);
  run(1, { 0: F });
  assert.ok(s.airlockADelayRemaining <= 12);
  for (let i = 1; i <= 120; i++) {
    run(1, { 1: F });
    assert.equal(s.airlockADelayRemaining, (120 - i) / hz);
    assert.equal(player(1).overrideSealsLeft, 1);
  }
  assert.equal(s.activeFaultCount, 0);
});

function valvePair() {
  const game = match();
  const target = game.place(1, 0, 0);
  const actor = game.place(0, 0, -1.2);
  return { ...game, target, actor };
}

test("valve requires 30 consecutive rear ticks, within 1.2 m and ±45°, on one target", () => {
  const { actor, target, place, run } = valvePair();
  for (const [x, z] of [[0, 1], [1, 0], [0.8, -0.7], [0, -1.201]] as const) {
    place(0, x, z);
    run(30, { 0: F });
    assert.equal(actor.valveLoosenProgress, 0);
    assert.equal(actor.overrideSealsLeft, 1);
  }
  place(0, 0.8, -0.8);
  run(15, { 0: F });
  assert.equal(actor.valveLoosenProgress, 0.5);
  run(1);
  assert.equal(actor.valveLoosenProgress, 0);
  run(15, { 0: F });
  run(1, { 0: F, 1: { yaw: Math.PI } });
  assert.equal(actor.valveLoosenProgress, 0);
  place(0, 0, -1.2);
  run(29, { 0: F });
  place(1, 5, 0);
  place(2, 0, 0);
  run(1, { 0: F });
  assert.equal(actor.valveLoosenProgress, 0);
  assert.equal(actor.overrideSealsLeft, 1);
  place(2, 4, 0);
  place(1, 0, 0);
  run(29, { 0: F });
  close(actor.valveLoosenProgress, 29 / 30);
  assert.equal(target.valveHissRemaining, 0);
  assert.equal(actor.overrideSealsLeft, 1);
  run(1, { 0: F });
  assert.equal(actor.overrideSealsLeft, 0);
  assert.equal(target.valveHissRemaining, 12);
  assert.equal(actor.valveLoosenProgress, 0);
});

test("stale, expired and invalid sabotage packets cannot keep a valve action alive", () => {
  const { engine, actor, target, run } = valvePair();
  run(12, { 0: F });
  engine.input("0", { ...idle, seq: 12, sabotage: "yes", moveX: 1 });
  engine.input("0", { ...idle, seq: 11, moveX: -1 });
  for (let i = 0; i < 6; i++) engine.step();
  assert.equal(actor.x, 0);
  assert.equal(actor.valveLoosenProgress, 0);
  assert.equal(actor.overrideSealsLeft, 1);
  assert.equal(target.valveHissRemaining, 0);
});

test("valve drains exactly 8 points/s for 12 s even in refill zone, cannot be extended or eliminate", () => {
  for (const initial of [100, 10]) {
    const { actor, target, place, run, s } = valvePair();
    run(30, { 0: F });
    target.oxygen = initial;
    place(0, -4, 0);
    const second = place(2, 0, -1);
    for (let secondIndex = 1; secondIndex <= 12; secondIndex++) {
      run(hz, { 2: F });
      assert.equal(target.oxygen, Math.max(1, initial - 8 * secondIndex));
      assert.equal(target.valveHissRemaining, 12 - secondIndex);
      assert.equal(second.overrideSealsLeft, 1);
    }
    assert.equal(actor.overrideSealsLeft, 0);
    assert.equal(s.phase, "preparation");
    assert.equal(s.players.size, 4);
    assert.equal(s.activeFaultCount, 0);
    run(hz);
    assert.ok(target.oxygen > Math.max(1, initial - 96));
  }
});

for (const helper of [false, true]) {
  test(`valve tightening by ${helper ? "nearby helper" : "target"} takes 60 continuous ticks`, () => {
    const { target, place, run } = valvePair();
    run(30, { 0: F });
    place(2, 1, 0);
    const hold = { [helper ? 2 : 1]: E };
    run(30, hold);
    assert.equal(target.valveTightenProgress, 0.5);
    run(1);
    assert.equal(target.valveTightenProgress, 0);
    run(59, hold);
    assert.ok(target.valveHissRemaining > 0);
    close(target.valveTightenProgress, 59 / 60);
    run(1, hold);
    assert.equal(target.valveHissRemaining, 0);
    assert.equal(target.valveTightenProgress, 0);
    const oxygen = target.oxygen;
    run(hz);
    assert.ok(target.oxygen > oxygen);
  });
}

test("valve completion rechecks fault slots, then requires an unspent seal", () => {
  const { actor, target, at, run, s } = valvePair();
  at(2, "pump");
  at(3, "bus");
  run(28, { 0: F });
  run(1, { 0: F, 2: F, 3: F });
  run(1, { 0: F });
  assert.equal(target.valveHissRemaining, 0);
  assert.equal(actor.overrideSealsLeft, 1);
  run(30, { 0: F, 2: E });
  assert.equal(target.valveHissRemaining, 12);
  assert.equal(s.activeFaultCount, 2);
  run(12 * hz);
  run(30, { 0: F });
  assert.equal(target.valveHissRemaining, 0);
});

test("a glass pane passes light but blocks physical valve access", () => {
  const { actor, target, place, run } = valvePair();
  place(0, -0.55, -13.6);
  place(1, 0.55, -13.6);
  run(30, { 0: { ...F, yaw: Math.PI / 2 }, 1: { yaw: Math.PI / 2 } });
  assert.equal(canWitnessAction(actor, target, barriers), true);
  assert.equal(target.valveHissRemaining, 0);
  assert.equal(actor.overrideSealsLeft, 1);
});

function assertReturned(s: BunkerState) {
  assert.equal(s.blackoutActive, false);
  assert.equal(s.missingFuseStationId, "");
  assert.equal(s.missingFuseElapsed, 0);
  assert.equal(s.missingFuseRadarVisible, false);
  assert.deepEqual([s.missingFuseRadarX, s.missingFuseRadarZ], [0, 0]);
  for (const p of s.players.values()) assert.equal(p.carryingFuseStationId, "");
}

test("blackout leaves interactions usable, radar follows carrier at 30 s and clears at 60 s", () => {
  const { s, at, run } = match();
  const carrier = at(0, "fuse-04");
  at(1, "bank");
  run(1, { 0: F });
  assert.equal(s.blackoutActive, true);
  assert.equal(s.missingFuseStationId, "fuse-04");
  assert.equal(carrier.carryingFuseStationId, "fuse-04");
  assert.equal(s.missingFuseElapsed, 0);
  const replica = new BunkerState();
  replica.decode(s.encodeAll());
  assert.equal(replica.blackoutActive, true);
  assert.equal(replica.activeFaultCount, 1);
  assert.equal(replica.players.get("0")!.carryingFuseStationId, "fuse-04");
  assert.equal(replica.players.get("0")!.overrideSealsLeft, 0);
  run(599, { 1: E });
  assert.equal(s.westBankSealed, true);
  assert.equal(s.missingFuseElapsed, 29.95);
  assert.equal(s.missingFuseRadarVisible, false);
  assert.deepEqual([s.missingFuseRadarX, s.missingFuseRadarZ], [0, 0]);
  run(1);
  assert.equal(s.missingFuseElapsed, 30);
  assert.equal(s.missingFuseRadarVisible, true);
  assert.deepEqual([s.missingFuseRadarX, s.missingFuseRadarZ], [carrier.x, carrier.z]);
  const x = carrier.x;
  run(5, { 0: { moveX: -1 } });
  assert.ok(carrier.x < x);
  assert.deepEqual([s.missingFuseRadarX, s.missingFuseRadarZ], [carrier.x, carrier.z]);
  run(594);
  assert.equal(s.missingFuseElapsed, 59.95);
  assert.equal(s.blackoutActive, true);
  run(1);
  assertReturned(s);
  assert.equal(s.activeFaultCount, 0);
});

test("all eight fuse sockets enforce single blackout, matching carrier and socket, and cooldown", () => {
  for (let i = 1; i <= 8; i++) {
    const { s, at, run } = match();
    const socket = "fuse-0" + i, other = i === 1 ? "fuse-02" : "fuse-01";
    at(0, socket);
    const second = at(1, other);
    run(1, { 0: F });
    assert.equal(s.missingFuseStationId, socket);
    run(1, { 1: F });
    assert.equal(second.overrideSealsLeft, 1);
    at(0, other);
    at(1, socket);
    run(1, { 0: E, 1: E });
    assert.equal(s.missingFuseStationId, socket);
    at(0, socket);
    run(1, { 0: E });
    assertReturned(s);
    run(1, { 1: F });
    assert.equal(second.overrideSealsLeft, 1);
    assertReturned(s);
  }
});

test("carrier disconnect immediately restores the fuse without clearing unrelated faults", () => {
  const { engine, s, run, at } = match();
  const carrier = at(0, "fuse-08");
  at(1, "pump");
  run(1, { 0: F, 1: F });
  assert.equal(s.activeFaultCount, 2);
  engine.leave("0");
  assert.equal(carrier.carryingFuseStationId, "");
  assertReturned(s);
  assert.equal(s.activeFaultCount, 1);
  assert.equal(s.pumpDivertRemaining, 10);
});

for (const fuse of [false, true]) {
  test(`110° cone witnesses a real ${fuse ? "fuse pull" : "valve action"} through glass but not a wall`, () => {
    const { at, place, run } = match();
    const actor = fuse ? at(0, "fuse-05") : place(0, -9, -4);
    if (!fuse) place(1, -9, -3);
    const throughGlass = fuse ? place(2, -5.3, 2.7) : place(2, -9, -9);
    const throughWall = fuse ? place(3, -5.3, -0.6) : place(3, -15, -9);
    const face = (viewer: typeof actor) => Math.atan2(actor.x - viewer.x, actor.z - viewer.z);
    run(1, { 0: F, 2: { yaw: face(throughGlass) }, 3: { yaw: face(throughWall) } });
    if (fuse) assert.equal(actor.carryingFuseStationId, "fuse-05");
    else assert.ok(actor.valveLoosenProgress > 0);
    assert.ok(sector07.windows.some(box => rayIntersectsAABB(throughGlass, actor, box)));
    assert.ok(sector07.walls.some(box => rayIntersectsAABB(throughWall, actor, box)));
    assert.equal(balance.visibility.flashlightDegrees, 110);
    assert.ok(canWitnessAction(throughGlass, actor, barriers));
    assert.ok(canWitnessAction(throughWall, actor, []));
    assert.equal(canWitnessAction(throughWall, actor, barriers), false);
    const offAxis = (degrees: number) => ({
      x: throughGlass.x, z: throughGlass.z, yaw: throughGlass.yaw + degrees * Math.PI / 180,
    });
    assert.equal(canWitnessAction(offAxis(55), actor, barriers), true);
    assert.equal(canWitnessAction(offAxis(56), actor, barriers), false);
    assert.equal(throughGlass.overrideSealsLeft, 1);
  });
}

test("final 20 s clear both airlocks, reject every station and rear valve, and allow boarding", () => {
  const { s, at, place, run, evacuate, player } = match(6);
  evacuate();
  run(55 * hz - 2);
  at(0, "air-A");
  at(1, "air-B");
  run(1, { 0: F, 1: F });
  assert.equal(s.phaseRemainingSeconds, 20.05);
  assert.equal(s.evacuationImmunityActive, false);
  assert.deepEqual([s.airlockADelayRemaining, s.airlockBDelayRemaining], [6, 6]);
  at(2, "pump");
  run(1, { 2: F });
  assert.equal(s.phaseRemainingSeconds, 20);
  assert.equal(s.evacuationImmunityActive, true);
  assert.deepEqual([s.airlockADelayRemaining, s.airlockBDelayRemaining], [0, 0]);
  for (const station of sector07.stations) {
    at(2, station.id);
    run(1, { 2: F });
    assert.equal(s.activeFaultCount, 0);
    assert.equal(player(2).overrideSealsLeft, 1);
  }
  place(2, 0, -1);
  place(3, 0, 0);
  at(4, "pod");
  run(30, { 2: F, 4: E });
  assert.equal(player(2).overrideSealsLeft, 1);
  assert.equal(player(2).valveLoosenProgress, 0);
  assert.equal(player(3).valveHissRemaining, 0);
  run(140, { 4: E });
  assert.equal(player(4).boarded, true);
});

test("immunity ends ongoing hiss and blackout at the boundary, without another oxygen loss", () => {
  const { s, at, place, run, evacuate } = match();
  evacuate();
  run(55 * hz - 31);
  place(0, 0, -1);
  const target = place(1, 0, 0);
  at(2, "fuse-08");
  run(30, { 0: F, 2: F });
  assert.equal(target.valveHissRemaining, 12);
  assert.equal(s.blackoutActive, true);
  const oxygen = target.oxygen;
  run(1);
  assert.equal(s.phaseRemainingSeconds, 20);
  assert.equal(s.activeFaultCount, 0);
  assertReturned(s);
  assert.equal(target.valveHissRemaining, 0);
  assert.equal(target.oxygen, oxygen);
});

test("no overrides during lift, no stale machine cooldowns or effects on rematch", () => {
  const { engine, s, run, at, player } = match();
  at(0, "pump");
  at(1, "bus");
  at(2, "cart-west");
  s.westSledProgress = 99.9;
  run(1, { 0: F, 2: E });
  assert.equal(s.phase, "race");
  run(20, { 1: F });
  assert.equal(player(1).overrideSealsLeft, 1);
  assert.equal(s.powerBusRerouteRemaining, 0);
  s.oxygenLevel = 0;
  engine.step();
  assert.ok(engine.rematch("0"));
  assert.equal(s.pumpDivertRemaining, 0);
  assert.equal(s.activeFaultCount, 0);
  for (const id of s.players.keys()) engine.setReady(id, true);
  assert.ok(engine.tryStart(() => 8));
  at(0, "pump");
  run(1, { 0: F });
  assert.equal(s.pumpDivertRemaining, 10);
});

test("a rejected press is not retried during the 300 ms input lifetime when cooldown ends", () => {
  const { engine, s, at, run } = match();
  at(0, "pump");
  const other = at(1, "pump", 1);
  run(1, { 0: F });
  run(498);
  run(1, { 1: F });
  assert.equal(other.overrideSealsLeft, 1);
  for (let tick = 0; tick < 6; tick++) engine.step();
  assert.equal(other.overrideSealsLeft, 1);
  assert.equal(s.pumpDivertRemaining, 0);
  run(1, { 1: F });
  assert.equal(other.overrideSealsLeft, 0);
  assert.equal(s.pumpDivertRemaining, 10);
});

test("machine timers expire on their exact server tick, independently of the input timeout", () => {
  for (const [station, timer, seconds] of [
    ["cart-east", "cartEastUnlockRemaining", 8],
    ["cart-west", "cartWestUnlockRemaining", 8],
    ["bus", "powerBusRerouteRemaining", 10],
    ["reactor", "reactorBypassRemaining", 10],
    ["pump", "pumpDivertRemaining", 10],
  ] as const) {
    const { s, at, run } = match();
    at(0, station);
    run(1, { 0: F });
    assert.equal(s[timer], seconds);
    run(seconds * hz - 1);
    assert.equal(s[timer], 0.05);
    run(1);
    assert.equal(s[timer], 0);
    assert.equal(s.activeFaultCount, 0);
  }
});

test("server rejects forged and out-of-range station requests and ignores invalid sabotage types", () => {
  const { s, engine, at, run } = match();
  const actor = at(0, "reactor", 2.41);
  engine.input("0", { ...idle, seq: 0, sabotage: true, station: "reactor", x: -16, z: -15 });
  engine.step();
  assert.equal(actor.overrideSealsLeft, 1);
  at(0, "reactor");
  for (const sabotage of [null, 1, "true", {}]) {
    engine.input("0", { ...idle, seq: 100, sabotage, moveX: 1 });
    engine.step();
    assert.equal(actor.x, -16);
    assert.equal(actor.overrideSealsLeft, 1);
  }
  run(1, { 0: F });
  assert.equal(s.reactorBypassRemaining, 10);
});

test("a boarded player cannot sabotage, and boarding with a fuse restores power", () => {
  const { s, run, at, evacuate } = match();
  evacuate();
  const carrier = at(0, "fuse-08");
  run(1, { 0: F });
  assert.equal(s.blackoutActive, true);
  at(0, "pod");
  const passenger = at(1, "pod", 1);
  run(85, { 0: E, 1: E });
  assert.ok(carrier.boarded && passenger.boarded);
  assertReturned(s);
  at(1, "bus");
  run(1, { 1: F });
  assert.equal(passenger.overrideSealsLeft, 1);
  assert.equal(s.powerBusRerouteRemaining, 0);
});
