import assert from "node:assert/strict";
import { test } from "node:test";
import { ClientState, getMessageBytes, Protocol, type Client } from "colyseus";
import {
  balance, sector07, type HearingClosedPayload, type HearingVoteOption, type InputPacket,
  type MatchResultPayload, type SensorLogPayload, type SledSide,
} from "@oksijen/shared";
import { BunkerRoom } from "../src/rooms/BunkerRoom";
import { BunkerState } from "../src/schema/BunkerState";
import { MatchEngine } from "../src/simulation/matchEngine";

const hz = 20;
const idle = { moveX: 0, moveZ: 0, yaw: 0, interact: false };
const E = { interact: true };
const F = { sabotage: true };
type Controls = Record<number, Partial<InputPacket>>;

function setup(size = 4, seed = 17) {
  const closed: HearingClosedPayload[] = [];
  const engine = new MatchEngine(event => closed.push(event));
  const s = engine.state;
  for (let i = 0; i < size; i++) {
    engine.join(String(i));
    engine.setReady(String(i), true);
  }
  const docs = engine.tryStart(() => seed)!;
  assert.ok(docs);
  const player = (index: number) => s.players.get(String(index))!;
  function place(index: number, x: number, z: number) {
    player(index).x = x;
    player(index).z = z;
  }
  function at(index: number, id: string, dx = 0) {
    const station = sector07.stations.find(st => st.id === id)!;
    place(index, station.x + dx, station.z);
  }
  function run(ticks: number, controls: Controls = {}) {
    for (let i = 0; i < ticks; i++) {
      for (const id of s.players.keys()) {
        engine.input(id, { seq: s.tick, ...idle, ...controls[Number(id)] });
      }
      engine.step();
    }
  }
  function open() {
    at(0, "lever");
    run(1, { 0: E });
    assert.equal(s.hearingRequestRemaining, 15);
    assert.ok(engine.confirmHearing("1"));
    assert.equal(s.phase, "hearing");
    assert.equal(s.hearingRemainingSeconds, 25);
  }
  function decide(option: HearingVoteOption) {
    open();
    for (const id of s.players.keys()) assert.ok(engine.castVote(id, option));
    assert.equal(s.phase, "preparation");
    assert.equal(s.hearingLastOutcome, option);
    assert.equal(s.players.size, size);
    for (const p of s.players.values()) {
      assert.equal(p.hearingVote, "");
      assert.ok(!p.boarded && p.oxygen > 0);
    }
  }
  return { engine, s, docs, closed, at, place, player, run, open, decide };
}

test("only a nearby lever pull and a distinct connected wrist inside 15 s can open", () => {
  const { s, engine, at, run } = setup();
  at(0, "lever", 2.41);
  run(1, { 0: E });
  assert.equal(s.hearingInitiatorId, "");
  assert.equal(engine.confirmHearing("1"), false);
  at(0, "lever", 2.4);
  run(1, { 0: E });
  assert.equal(s.hearingInitiatorId, "0");
  assert.equal(engine.confirmHearing("0"), false);
  assert.equal(engine.confirmHearing("unknown"), false);
  run(1, { 0: E });
  assert.equal(s.hearingRequestRemaining, 14.95);
  run(298);
  assert.equal(s.hearingRequestRemaining, 0.05);
  run(1);
  assert.equal(engine.confirmHearing("1"), false);
  assert.equal(s.hearingsUsed, 0);
  run(1, { 0: E });
  engine.leave("0");
  assert.equal(s.hearingInitiatorId, "");
  assert.equal(engine.confirmHearing("1"), false);
  engine.leave("2");
  engine.leave("3");
  at(1, "lever");
  run(1, { 1: E });
  assert.equal(s.hearingRequestRemaining, 0);
  assert.equal(engine.confirmHearing("1"), false);
});

test("25 s freeze covers motion, O₂, active faults, cooldowns and new inputs, including the last packet", () => {
  const { s, engine, at, open, run, closed, player } = setup();
  at(1, "reactor");
  at(2, "pump");
  at(3, "cart-west");
  run(1, { 1: F });
  open();
  assert.equal(s.hearingInitiatorId, "");
  assert.equal(s.hearingRequestRemaining, 0);
  assert.equal(engine.confirmHearing("2"), false);
  const frozen = () => [s.phaseRemainingSeconds, s.oxygenLevel, s.reactorStability, s.reactorBypassRemaining,
    s.pumpPressure, s.westSledProgress, s.sensorLogCount, ...Array.from(s.players.values(), p => p.toJSON())];
  const snapshot = frozen();
  const controls = { 0: { moveX: 1 }, 1: E, 2: F, 3: E };
  run(499, controls);
  assert.equal(s.hearingRemainingSeconds, 0.05);
  assert.equal(s.phase, "hearing");
  run(1, controls);
  assert.deepEqual(frozen(), snapshot);
  assert.equal(s.phase, "preparation");
  assert.deepEqual(closed, [{ outcome: "continue", counts: { dualApproval: 0, lineProtection: 0, continue: 0 }, durationSeconds: 0 }]);
  engine.step();
  assert.equal(s.westSledProgress, 0);
  assert.equal(player(0).x, -3.6);
  assert.equal(s.reactorBypassRemaining, 9.9);
  at(2, "reactor", 1);
  run(1, { 1: E, 2: F });
  assert.equal(s.reactorBypassRemaining, 0);
  assert.equal(player(2).overrideSealsLeft, 1);
  assert.equal(closed.length, 1);
});

test("90 s gap starts on closure, accepts at 90.00 only, and a third request fails across cycles", () => {
  const { s, engine, run, decide } = setup();
  decide("continue");
  assert.equal(s.hearingCooldownRemaining, 90);
  run(1798);
  run(1, { 0: E });
  assert.equal(s.hearingCooldownRemaining, 0.05);
  assert.equal(s.hearingInitiatorId, "");
  assert.equal(engine.confirmHearing("1"), false);
  run(1, { 0: E });
  assert.equal(s.hearingCooldownRemaining, 0);
  assert.ok(engine.confirmHearing("1"));
  run(500);
  assert.equal(s.hearingsUsed, 2);
  run(1800);
  assert.equal(s.cycle, 2);
  assert.equal(s.hearingCooldownRemaining, 0);
  run(1, { 0: E });
  assert.equal(s.hearingRequestRemaining, 0);
  assert.equal(engine.confirmHearing("1"), false);
});

test("lobby, lift race, evacuation and result reject hearings and cancel pending requests", () => {
  const lobby = new MatchEngine();
  for (const id of ["a", "b"]) lobby.join(id);
  Object.assign(lobby.state.players.get("a")!, { x: -3.6, z: 3.6 });
  lobby.input("a", { ...idle, seq: 0, ...E });
  lobby.step();
  assert.equal(lobby.state.hearingRequestRemaining, 0);
  assert.equal(lobby.confirmHearing("b"), false);
  const { s, engine, at, run } = setup();
  at(0, "lever");
  at(1, "cart-west");
  for (let i = 1; i <= 3; i++) {
    run(1, { 0: E });
    assert.equal(s.hearingInitiatorId, "0");
    s.westSledProgress = 99.9;
    run(1, { 1: E });
    assert.equal(s.phase, "race");
    assert.equal(s.hearingRequestRemaining, 0);
    run(1, { 0: E });
    assert.equal(s.hearingInitiatorId, "");
    assert.equal(engine.confirmHearing("1"), false);
    run(59);
  }
  assert.equal(s.phase, "evacuation");
  run(1, { 0: E });
  assert.equal(s.hearingRequestRemaining, 0);
  assert.equal(engine.confirmHearing("1"), false);
  run(1499);
  assert.equal(s.phase, "result");
  assert.equal(engine.confirmHearing("1"), false);
  assert.equal(s.hearingsUsed, 0);
});

test("votes are validated, replaceable and counted only for connected players, including a decisive leave", () => {
  const { engine, s, player, open, closed, run } = setup();
  assert.equal(engine.castVote("0", "dualApproval"), false);
  open();
  for (const invalid of [null, {}, "constructor", "kick", 1]) assert.equal(engine.castVote("0", invalid), false);
  assert.equal(engine.castVote("absent", "continue"), false);
  engine.castVote("0", "lineProtection");
  engine.castVote("0", "dualApproval");
  assert.equal(player(0).hearingVote, "dualApproval");
  engine.castVote("1", "lineProtection");
  engine.leave("1");
  engine.castVote("2", "dualApproval");
  run(1);
  assert.equal(s.phase, "hearing");
  engine.leave("3");
  assert.equal(s.phase, "preparation");
  assert.equal(s.players.size, 2);
  assert.deepEqual(closed, [{ outcome: "dualApproval", counts: { dualApproval: 2, lineProtection: 0, continue: 0 }, durationSeconds: 75 }]);
  assert.equal(engine.castVote("0", "continue"), false);
});

test("an early tie continues without restrictions and a partial plurality counts at timeout", () => {
  const { engine, s, open, run, at } = setup();
  open();
  for (const id of s.players.keys()) engine.castVote(id, Number(id) < 2 ? "dualApproval" : "lineProtection");
  assert.equal(s.hearingLastOutcome, "continue");
  assert.equal(s.phaseRemainingSeconds, 164.95);
  assert.equal(s.dualApprovalRemaining + s.lineProtectionRemaining, 0);
  at(2, "brake-east");
  run(1, { 2: F });
  assert.equal(s.eastRecoilWarning, 3);
  run(1799);
  open();
  engine.castVote("0", "lineProtection");
  engine.castVote("1", "lineProtection");
  engine.castVote("2", "continue");
  run(500);
  assert.equal(s.lineProtectionRemaining, 45);
  assert.equal(s.players.size, 4);
});

test("dual approval checks the station radius for machines and fuses and expires at exactly 75 s", () => {
  const { s, decide, at, player, run, engine } = setup();
  decide("dualApproval");
  assert.equal(s.dualApprovalRemaining, 75);
  at(0, "reactor", 1);
  at(1, "reactor", 3.51);
  at(2, "fuse-07");
  run(1, { 0: F, 2: F });
  assert.equal(s.activeFaultCount, 0);
  assert.equal(s.sensorLogCount, 0);
  assert.equal(player(0).overrideSealsLeft, 1);
  assert.equal(player(2).overrideSealsLeft, 1);
  at(1, "reactor", 3.5);
  run(1, { 0: F });
  assert.equal(s.reactorBypassRemaining, 10);
  assert.equal(player(0).overrideSealsLeft, 0);
  at(3, "fuse-07", -2);
  run(1, { 2: F });
  assert.equal(s.blackoutActive, true);
  assert.equal(player(2).overrideSealsLeft, 0);
  engine.leave("3");
  at(1, "pump");
  run(1495);
  run(1, { 1: F });
  assert.equal(s.dualApprovalRemaining, 0.05);
  assert.equal(player(1).overrideSealsLeft, 1);
  run(1, { 1: F });
  assert.equal(s.dualApprovalRemaining, 0);
  assert.equal(s.pumpDivertRemaining, 10);
});

test("line protection cancels active rail faults, blocks both brakes and carts for exactly 45 s", () => {
  const { s, at, run, decide, player } = setup(6);
  at(4, "cart-east");
  at(5, "brake-west");
  run(1, { 4: F, 5: F });
  assert.equal(s.activeFaultCount, 2);
  decide("lineProtection");
  assert.equal(s.activeFaultCount, 0);
  assert.equal(s.cartEastUnlockRemaining + s.westRecoilWarning, 0);
  assert.equal(s.lineProtectionRemaining, 45);
  ["cart-west", "cart-east", "brake-west", "brake-east"].forEach((station, i) => at(i, station));
  const attacks = { 0: F, 1: F, 2: F, 3: F };
  run(1, attacks);
  run(897);
  run(1, attacks);
  assert.equal(s.lineProtectionRemaining, 0.05);
  assert.equal(s.activeFaultCount, 0);
  for (let i = 0; i < 4; i++) assert.equal(player(i).overrideSealsLeft, 1);
  run(1, { 0: F, 3: F });
  assert.equal(s.lineProtectionRemaining, 0);
  assert.equal(s.cartWestUnlockRemaining, 8);
  assert.equal(s.eastRecoilWarning, 3);
  assert.equal(s.players.size, 6);
});

test("both rails independently reject fresh recoil and unlock requests without consuming seals", () => {
  const { s, at, run, decide, engine } = setup();
  decide("lineProtection");
  ["cart-west", "cart-east", "brake-west", "brake-east"].forEach((station, i) => at(i, station));
  run(1, { 0: F, 1: F, 2: F, 3: F });
  assert.equal(s.activeFaultCount, 0);
  assert.equal(s.westRecoilUsedThisCycle || s.eastRecoilUsedThisCycle, false);
  assert.deepEqual(engine.sensorLog, []);
  for (const player of s.players.values()) assert.equal(player.overrideSealsLeft, 1);
});

test("real crossings roll over in tick order, retaining exactly the latest 40", () => {
  const { engine, s, place, run } = setup();
  place(0, -6.4, 0);
  run(1);
  assert.deepEqual(engine.sensorLog, []);
  for (let i = 0; i < 43; i++) run(1, { 0: { moveX: i % 2 ? 1 : -1 } });
  assert.equal(s.sensorLogCount, 40);
  assert.deepEqual(engine.sensorLog, Array.from({ length: 40 }, (_, i) => ({
    tick: 5 + i, roomId: i % 2 ? "05" : "06", kind: "doorTransition", doorId: "D05", playerId: "0",
  })));
  place(0, -12, 6.4);
  run(1, { 0: { moveZ: 1 } });
  assert.deepEqual(engine.sensorLog.at(-1), { tick: 45, roomId: "08", kind: "doorTransition", doorId: "A1", playerId: "0" });
});

test("only accepted overrides produce anonymous zone evidence and station-specific pressure events", () => {
  const { engine, at, run } = setup();
  at(0, "brake-east");
  at(1, "air-A");
  at(2, "fuse-01");
  run(1, { 0: F, 1: F, 2: F });
  run(1, { 1: E, 2: F });
  assert.deepEqual(engine.sensorLog, [
    { tick: 1, roomId: "07", kind: "overrideZone", stationId: "brake-east" },
    { tick: 1, roomId: "07", kind: "pressureDrop", deltaKpa: -18 },
    { tick: 1, roomId: "08", kind: "overrideZone", stationId: "air-A" },
    { tick: 1, roomId: "08", kind: "pressureDrop", deltaKpa: -14 },
    { tick: 2, roomId: "01", kind: "overrideZone", stationId: "fuse-01" },
  ]);
});

test("rear valve completion records the stressed target, and tightening takes precedence over the lever", () => {
  const { place, run, s, engine } = setup();
  place(0, -3.6, 2.6);
  place(1, -3.6, 3.6);
  run(29, { 0: F });
  assert.equal(s.sensorLogCount, 0);
  run(1, { 0: F });
  assert.deepEqual(engine.sensorLog, [
    { tick: 30, roomId: "06", kind: "pressureDrop", deltaKpa: -12 },
    { tick: 30, roomId: "06", kind: "biometricStress", playerId: "1", pulseBpm: 146 },
  ]);
  run(60, { 0: E, 1: E });
  assert.equal(s.hearingRequestRemaining, 0);
  run(1, { 1: E });
  assert.equal(s.hearingRequestRemaining, 15);
});

test("personal oxygen stress readings throttle separately at ten-second intervals", () => {
  const { place, player, run, engine } = setup();
  for (const i of [0, 1]) {
    place(i, i ? 16 : -16, 0);
    player(i).oxygen = 50;
  }
  run(57);
  assert.equal(engine.sensorLog.length, 0);
  run(200);
  assert.equal(engine.sensorLog.length, 2);
  run(1);
  assert.deepEqual(engine.sensorLog.map(e => e.kind === "biometricStress" && [e.tick, e.roomId, e.playerId]),
    [[58, "05", "0"], [58, "07", "1"], [258, "05", "0"], [258, "07", "1"]]);
});

test("rematch clears log, pending votes, counters and policy timers", () => {
  const { engine, s, run, at, decide } = setup();
  at(2, "pump");
  run(1, { 2: F });
  decide("dualApproval");
  s.oxygenLevel = 0;
  run(1);
  assert.ok(engine.rematch("0"));
  assert.deepEqual(engine.sensorLog, []);
  assert.equal(engine.sensorLogRevision, 0);
  assert.equal(s.phase, "lobby");
  assert.equal(s.hearingInitiatorId + s.hearingLastOutcome, "");
  for (const value of [s.hearingsUsed, s.hearingCooldownRemaining, s.hearingRequestRemaining,
    s.hearingRemainingSeconds, s.dualApprovalRemaining, s.lineProtectionRemaining, s.sensorLogCount]) assert.equal(value, 0);
  for (const p of s.players.values()) assert.equal(p.hearingVote, "");
  for (const id of s.players.keys()) engine.setReady(id, true);
  assert.ok(engine.tryStart(() => 18));
  at(2, "pump");
  run(1, { 2: F });
  assert.deepEqual(engine.sensorLog, [{ tick: 1, roomId: "03", kind: "overrideZone", stationId: "pump" }]);
  decide("continue");
  assert.equal(s.hearingsUsed, 1);
});

test("Colyseus routes join and request snapshots, changed logs past capacity, wrist, ballots and one closure", t => {
  const room = new BunkerRoom();
  room.autoDispose = false;
  room.roomId = "gate3";
  room.listing = { updateOne: async () => {} } as unknown as typeof room.listing;
  let step!: () => void;
  room.setSimulationInterval = callback => { step = () => callback!(50); };
  room.onCreate();
  room.setPatchRate(null);
  t.after(() => room.clock.stop());
  const logs: SensorLogPayload[] = [];
  const closed: HearingClosedPayload[] = [];
  t.mock.method(room, "broadcast", (type: string, data: unknown) => {
    if (type === "sensorLog") logs.push(data as SensorLogPayload);
    if (type === "hearingClosed") closed.push(data as HearingClosedPayload);
  });
  const clients = Array.from({ length: 4 }, (_, i) => {
    const sessionId = String(i);
    const received: SensorLogPayload[] = [];
    const replica = new BunkerState();
    const client = {
      sessionId, state: ClientState.JOINING,
      raw(bytes: number[]) {
        assert.equal(bytes[0], Protocol.ROOM_STATE_PATCH);
        replica.decode(bytes.slice(1));
      },
      send(type: string, data: SensorLogPayload) {
        if (type === "sensorLog") received.push(data);
      },
    } as unknown as Client;
    room.clients.push(client);
    room.onJoin(client);
    assert.deepEqual(received, [{ entries: [] }]);
    client.state = ClientState.JOINED;
    return {
      received, replica, player: room.state.players.get(sessionId)!,
      send(type: string, data?: unknown) {
        room["_onMessage"](client, getMessageBytes.raw(Protocol.ROOM_DATA, type, data));
      },
    };
  });
  for (const c of clients) c.send("setReady", { ready: true });
  const first = clients[0]!, second = clients[1]!;
  Object.assign(first.player, { x: 6.4, z: 0 });
  for (let seq = 0; seq < 41; seq++) {
    first.send("input", { seq, ...idle, moveX: seq % 2 ? -1 : 1 });
    step();
  }
  assert.equal(logs.length, 41);
  assert.equal(logs[40]!.entries.length, 40);
  assert.equal(logs[40]!.entries[0]!.tick, 2);
  Object.assign(first.player, { x: -3.6, z: 3.6 });
  first.send("input", { seq: 41, ...idle, ...E });
  step();
  first.send("confirmHearing", { playerId: "1" });
  assert.equal(room.state.phase, "preparation");
  second.send("confirmHearing");
  assert.equal(room.state.phase, "hearing");
  assert.equal(logs.length, 42);
  second.send("requestSensorLog");
  assert.deepEqual(second.received[1], logs[41]);
  assert.equal(first.received.length, 1);
  first.send("castVote", { option: "invalid" });
  assert.equal(first.player.hearingVote, "");
  first.send("castVote", { option: "continue" });
  room.broadcastPatch();
  assert.equal(second.replica.phase, "hearing");
  assert.equal(second.replica.hearingRemainingSeconds, 25);
  assert.equal(second.replica.sensorLogCount, 40);
  assert.equal(second.replica.players.get("0")!.hearingVote, "continue");
  for (const c of clients) c.send("castVote", { option: "lineProtection" });
  room.broadcastPatch();
  assert.equal(first.replica.hearingLastOutcome, "lineProtection");
  assert.equal(first.replica.lineProtectionRemaining, 45);
  step();
  assert.deepEqual(closed, [{ outcome: "lineProtection", counts: { dualApproval: 0, lineProtection: 4, continue: 0 }, durationSeconds: 45 }]);
  assert.equal(room.state.phase, "preparation");
  assert.equal(logs.length, 42);
  second.send("confirmHearing");
  step();
  assert.equal(closed.length, 1);
  room.state.oxygenLevel = 0;
  step();
  first.send("rematch");
  assert.equal(room.state.phase, "lobby");
  assert.deepEqual(logs.at(-1), { entries: [] });
});

type Waypoint = [number, number];
const scenarios: { seed: number; policies: HearingVoteOption[] }[] = [
  { seed: 31, policies: ["dualApproval"] },
  { seed: 56, policies: ["lineProtection", "continue"] },
  { seed: 93, policies: ["continue", "dualApproval"] },
];

for (const { seed, policies } of scenarios) {
  test(`six-operator greybox from spawn through boarding, seed ${seed}`, t => {
    const { engine, s, docs, closed } = setup(6, seed);
    const routes = new Map<string, Waypoint[]>();
    const alliances = new Set<string>();
    const winners: SledSide[] = [];
    const defenders: string[] = [];
    let result: MatchResultPayload | undefined;

    // From here on only send ordinary player inputs, wrist confirmations and votes.
    function advance(seconds: number, actions: Record<string, Partial<InputPacket>> = {}) {
      for (let i = 0; i < Math.round(seconds * hz); i++) {
        assert.ok(!result && s.tick < 720 * hz, "premature finish or stalled match");
        for (const [id, p] of s.players) {
          const path = routes.get(id);
          const target = path?.[0];
          let moveX = 0, moveZ = 0;
          if (target && s.phase !== "hearing") {
            const dx = target[0] - p.x, dz = target[1] - p.z;
            const range = Math.hypot(dx, dz);
            if (range < 0.2) path!.shift();
            else { moveX = dx / range; moveZ = dz / range; }
          }
          engine.input(id, { ...idle, seq: s.tick, moveX, moveZ, yaw: Math.atan2(moveX, moveZ), ...actions[id] });
        }
        result = engine.step();
        assert.equal(s.players.size, 6);
        for (const p of s.players.values()) assert.ok(p.oxygen >= 1);
      }
    }

    function regroup() {
      for (const [id, p] of s.players) {
        const path: Waypoint[] = [];
        if (Math.abs(p.x) > 6.5) path.push([9 * Math.sign(p.x), -1.5], [5 * Math.sign(p.x), -1.5]);
        if (p.z < -6.5) path.push([-4, -9], [-4, -4]);
        const spawn = sector07.spawns[p.slot]!;
        path.push([spawn.x, spawn.z]);
        routes.set(id, path);
      }
      advance(10);
      for (const path of routes.values()) assert.equal(path.length, 0);
    }

    for (let cycle = 0; cycle < 3; cycle++) {
      assert.equal(s.cycle, cycle + 1);
      assert.equal(s.phase, "preparation");
      if (cycle > 0) regroup();
      const team = (side: SledSide) => docs.filter(d => d.priorities[cycle] === side).map(d => d.playerId).sort();
      const west = team("west"), east = team("east");
      assert.equal(west.length, 3);
      assert.equal(east.length, 3);
      alliances.add([west.join(""), east.join("")].sort().join("/"));
      const side = (cycle + seed) % 2 ? "east" : "west";
      const sign = side === "west" ? -1 : 1;
      const [leader, defender, banker] = team(side) as [string, string, string];
      const [rival, attacker, caller] = team(side === "west" ? "east" : "west") as [string, string, string];
      winners.push(side);
      routes.set(leader, [[5 * sign, 0], [10 * sign, 0], [16.0 * sign, 2.5]]);
      routes.set(rival, [[-5 * sign, 0], [-10 * sign, 0], [-16.0 * sign, 2.5]]);
      routes.set(defender, [[5 * sign, 0], [8 * sign, 0], [8.8 * sign, 1.8]]);
      routes.set(attacker, [[5 * sign, 0], [9 * sign, 0], [9.1 * sign, 1.8]]);
      routes.set(banker, [[-4, -4], [-4, -10], [-5, -13.6]]);
      routes.set(caller, [[-2.7, 3.6]]);
      advance(10);
      for (const path of routes.values()) assert.equal(path.length, 0);
      advance(8, { [banker]: E });
      assert.equal(s.banksCompleted, cycle + 1);
      advance(3, { [leader]: E, [rival]: E });
      const progress = () => side === "west" ? s.westSledProgress : s.eastSledProgress;
      const before = progress();
      assert.ok(before > 20 && before < 31);
      advance(0.05, { [attacker]: F });
      assert.equal(s.players.get(attacker)!.overrideSealsLeft, 0);
      assert.equal(side === "west" ? s.westRecoilWarning : s.eastRecoilWarning, 3);
      advance(3, { [defender]: E });
      assert.equal(s.players.get(defender)!.brakingSide, side);
      assert.equal(s.activeFaultCount, 0);
      assert.equal(progress(), before);
      defenders.push(defender);

      const policy = policies[cycle];
      if (policy) {
        advance(0.05, { [caller]: E });
        assert.equal(s.hearingInitiatorId, caller);
        assert.ok(engine.confirmHearing(banker));
        const saved = s.phaseRemainingSeconds;
        advance(5);
        for (const id of s.players.keys()) {
          if (cycle === 0 && id === rival) continue; // first vote runs to timeout
          assert.ok(engine.castVote(id, id === attacker ? "continue" : policy));
        }
        if (cycle === 0) advance(20);
        assert.equal(s.phase, "preparation");
        assert.equal(s.phaseRemainingSeconds, saved);
        assert.equal(s.hearingLastOutcome, policy);
      }
      // Hold the final sprint until late in preparation, then finish via the lift.
      advance(s.phaseRemainingSeconds - 19, { [banker]: E });
      advance(3, { [leader]: E, [rival]: E });
      while (s.phase === "preparation" && s.cycle === cycle + 1) advance(0.05, { [leader]: E });
      assert.equal(s.phase, "race");
      advance(3);
    }

    assert.equal(alliances.size, 3);
    assert.equal(s.phase, "evacuation");
    assert.deepEqual(closed.map(event => event.outcome), policies);
    regroup();
    const podSpots: Waypoint[] = [[-1.1, 13.0], [-0.4, 13.0], [0.4, 13.0], [1.1, 13.0], [-1.95, 14.4], [1.95, 14.4]];
    [...s.players.keys()].forEach((id, i) => routes.set(id, [[0, 4], [0, 9], podSpots[i]!]));
    advance(8);
    const board = Object.fromEntries([...s.players.keys()].map(id => [id, E]));
    while (!result) advance(0.05, board);
    assert.equal(result.outcome, "evacuated");
    assert.deepEqual(result.cycleWinners, winners);
    assert.equal(result.players.length, 6);
    assert.ok(result.players.every(p => p.boarded && new Set(p.priorities).size === 2));
    assert.equal(result.totalSeconds, s.tick / balance.simulation.hz);
    assert.ok(result.totalSeconds >= 480 && result.totalSeconds <= 720);
    assert.equal(engine.step(), undefined);
    t.diagnostic(`${result.totalSeconds}s, alliances ${[...alliances].join(" → ")}, brakes ${defenders.join(", ")}, hearings ${policies.join(", ")}, 6/6 boarded`);
  });
}
