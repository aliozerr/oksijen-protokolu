import assert from "node:assert/strict";
import { test } from "node:test";
import { ClientState, getMessageBytes, Protocol, type Client } from "colyseus";
import {
  balance, generatePriorityDocs, OP_ROSTER, sector07, tickMs,
  type CyclePriorityDoc, type MatchResultPayload,
} from "@oksijen/shared";
import { BunkerRoom } from "../src/rooms/BunkerRoom";
import { BunkerState } from "../src/schema/BunkerState";
import { MatchEngine } from "../src/simulation/matchEngine";

const hz = 20;
const cycleTicks = 165 * hz;
const evacuationTicks = 75 * hz;
const held = { moveX: 0, moveZ: 0, yaw: 0, interact: true };

function start(size = 4, seed = 7) {
  const engine = new MatchEngine();
  const ids = Array.from({ length: size }, (_, i) => String(i));
  for (const id of ids) {
    engine.join(id);
    engine.setReady(id, true);
  }
  const docs = engine.tryStart(() => seed)!;
  assert.deepEqual(docs, generatePriorityDocs(ids, seed));
  assert.equal(engine.state.phase, "preparation");
  assert.equal(engine.state.phaseRemainingSeconds, 165);
  return { engine, s: engine.state, docs, ids };
}

function place(engine: MatchEngine, id: string, station: string, offset = 0) {
  const p = engine.state.players.get(id)!;
  const target = sector07.stations.find(item => item.id === station)!;
  p.x = target.x + offset;
  p.z = target.z;
  return p;
}

function advance(engine: MatchEngine, ticks: number, workers: string[] = []) {
  let result: MatchResultPayload | undefined;
  for (let i = 0; i < ticks; i++) {
    for (const id of workers) engine.input(id, { ...held, seq: engine.state.tick });
    result = engine.step();
    if (result) assert.equal(i, ticks - 1, "premature result");
  }
  return result;
}

function fastEvacuation(engine: MatchEngine) {
  place(engine, "0", "cart-east");
  for (let cycle = 1; cycle <= 3; cycle++) {
    engine.state.eastSledProgress = 99.9;
    advance(engine, 1, ["0"]);
    assert.equal(engine.state.phase, "race");
    advance(engine, 60);
  }
  assert.equal(engine.state.phase, "evacuation");
  assert.equal(engine.state.phaseRemainingSeconds, 75);
}

test("lobby requires a ready quorum, allocates unique slots and locks identities", () => {
  const engine = new MatchEngine();
  const { players } = engine.state;
  for (const id of ["0", "1", "2"]) {
    engine.join(id);
    engine.setReady(id, true);
  }
  assert.equal(engine.tryStart(() => 1), undefined);
  for (const id of ["3", "4", "5", "6", "7"]) engine.join(id);
  assert.throws(() => engine.join("8"));
  engine.leave("1");
  engine.join("new");
  assert.equal(players.get("new")!.slot, 1);
  assert.equal(new Set(Array.from(players.values(), p => p.slot)).size, 8);
  for (const [id, p] of players) {
    const profile = OP_ROSTER[p.slot]!;
    assert.equal(p.name, `${profile.code} ${profile.name}`);
    assert.deepEqual({ x: p.x, z: p.z }, sector07.spawns[p.slot]);
    engine.setReady(id, true);
  }
  engine.setReady("new", false);
  engine.setReady("new", "true");
  assert.equal(engine.tryStart(() => 1), undefined);
  engine.setName("new", "  İpek <>  Şen  ");
  engine.setName("new", "x");
  assert.equal(players.get("new")!.name, "İpek Şen");
  engine.setName("0", "01234567890123456789");
  assert.equal(players.get("0")!.name, "0123456789012345");
  engine.input("new", { ...held, seq: 10, moveX: 1 });
  engine.step();
  const x = players.get("new")!.x;
  engine.setReady("new", true);
  assert.equal(engine.tryStart(() => 1)?.length, 8);
  engine.input("new", { ...held, seq: 9, moveX: -1 });
  engine.step();
  assert.equal(players.get("new")!.x, x);
  engine.setName("new", "Başka");
  engine.setReady("new", false);
  assert.equal(players.get("new")!.name, "İpek Şen");
  assert.equal(players.get("new")!.ready, true);
  assert.equal(engine.tryStart(() => 2), undefined);
  assert.equal(engine.rematch("new"), false);
  engine.leave("0");
  assert.throws(() => engine.join("late"));
});

for (const size of [4, 5, 6, 7, 8]) {
  test(`${size} players: distinct alliances, exclusive lift, simultaneous evacuation and scoring`, () => {
    const { engine, s, docs, ids } = start(size);
    assert.equal(new Set(docs.map(d => d.priorities.join())).size, size);
    const alliances = new Set<string>();
    place(engine, "0", "cart-west");
    place(engine, "1", "cart-east");
    const winners = ["west", "east", "west"];
    for (let cycle = 0; cycle < 3; cycle++) {
      const west = docs.filter(d => d.priorities[cycle] === "west").length;
      assert.ok(Math.abs(2 * west - size) <= 1);
      alliances.add(docs.filter(d => d.priorities[cycle] === docs[0]!.priorities[cycle])
        .map(d => d.playerId).sort().join());
      assert.equal(s.cycle, cycle + 1);
      assert.equal(s.phase, "preparation");
      assert.equal(s.westSledProgress + s.eastSledProgress, 0);
      // Equal arrivals in cycle three use (7 + 3) % 2.
      const workers = [["0"], ["1"], ["0", "1"]][cycle]!;
      for (let i = 0; i < 260 && s.phase === "preparation"; i++) advance(engine, 1, workers);
      assert.equal(s.phase, "race");
      assert.equal(s.phaseRemainingSeconds, 3);
      const recorded = [s.cycleWinner1, s.cycleWinner2, s.cycleWinner3];
      assert.deepEqual(recorded, winners.map((winner, i) => i <= cycle ? winner : "none"));
      const progress = [s.westSledProgress, s.eastSledProgress];
      assert.equal(Math.max(...progress), 100);
      advance(engine, 59, ["0", "1"]);
      assert.deepEqual([s.westSledProgress, s.eastSledProgress], progress);
      assert.equal(s.cycle, cycle + 1);
      advance(engine, 1);
    }
    assert.equal(alliances.size, 3);
    assert.equal(s.phase, "evacuation");
    for (const id of ids) {
      const angle = Number(id) * 2 * Math.PI / size;
      const p = place(engine, id, "pod", Math.cos(angle) * 1.5);
      p.z += Math.sin(angle) * 1.5;
    }
    const ticks = Math.ceil(100 * hz / (12 * size));
    const result = advance(engine, ticks, ids)!;
    assert.equal(result.outcome, "evacuated");
    assert.deepEqual(result.cycleWinners, winners);
    assert.equal(result.players.length, size);
    assert.ok(result.players.every(p => p.boarded));
    for (const row of result.players) {
      const doc = docs.find(d => d.playerId === row.playerId)!;
      assert.deepEqual(row.priorities, doc.priorities);
      assert.equal(row.matchedCycles, winners.filter((w, i) => w === doc.priorities[i]).length);
    }
    assert.equal(engine.step(), undefined);
  });
}

test("six operators play 11,400 uninterrupted ticks from spawn to a 570 s evacuation", () => {
  const { engine, s } = start(6, 42);
  assert.equal(tickMs, 50);
  assert.equal(balance.match.podSeats, balance.players.max);
  const total = 3 * cycleTicks + evacuationTicks;
  // Walk through D08, D02 and D07 using only input packets. No state shortcuts.
  const routes = [
    [[0, 1.5], [0, 13.0]],
    [[-4, -1.5], [-4, -13.6], [-5, -13.6]],
    [[1.5, 0], [15.5, 0], [16.0, 2.5]],
  ] as [number, number][][];
  let result: MatchResultPayload | undefined;
  for (let tick = 0; tick < total; tick++) {
    const cycle = Math.floor(tick / cycleTicks);
    const elapsed = tick % cycleTicks;
    assert.equal(s.phase, cycle < 3 ? "preparation" : "evacuation");
    assert.equal(s.cycle, Math.min(3, cycle + 1));
    assert.equal(s.phaseRemainingSeconds, ((cycle < 3 ? cycleTicks : evacuationTicks) - elapsed) / hz);
    routes.forEach((route, index) => {
      const id = String(index);
      const p = s.players.get(id)!;
      const target = route[0];
      let moveX = 0, moveZ = 0;
      if (target) {
        const dx = target[0] - p.x, dz = target[1] - p.z;
        const distance = Math.hypot(dx, dz);
        if (distance < 0.15) route.shift();
        else { moveX = dx / distance; moveZ = dz / distance; }
      }
      const interact = !target && (index === 0 || (cycle < 3 && elapsed >= 300 && elapsed < (index === 1 ? 500 : 340)));
      engine.input(id, { seq: tick, moveX, moveZ, yaw: 0, interact });
    });
    result = engine.step();
    assert.equal(s.players.size, 6);
    for (const p of s.players.values()) assert.ok(p.oxygen >= 1 && p.oxygen <= 100);
    if (tick < total - 1) assert.equal(result, undefined);
  }
  assert.equal(s.tick, 11400);
  assert.equal(result!.totalSeconds, 570);
  assert.equal(result!.outcome, "evacuated");
  assert.deepEqual(result!.cycleWinners, ["east", "east", "east"]);
  assert.equal(result!.banksCompleted, 3);
  assert.equal(result!.players.filter(p => p.boarded).length, 1);
  assert.equal(s.players.get("2")!.oxygen, 1);
  assert.ok(s.oxygenLevel > 0);
  assert.equal(s.reactorStability, 20);
  assert.equal(s.pumpPressure, 20);
});

test("room routes private docs only to owners, patches result before broadcast and resets in place", t => {
  const room = new BunkerRoom();
  room.autoDispose = false;
  room.roomId = "gate1";
  room.listing = { updateOne: async () => {} } as unknown as typeof room.listing;
  let step: () => void;
  room.setSimulationInterval = (callback, delay) => {
    assert.equal(delay, 50);
    step = () => callback!(50);
  };
  room.onCreate();
  assert.equal(room.patchRate, 50);
  room.setPatchRate(null);
  t.after(() => room.clock.stop());
  const messages: { broadcast(type: string, payload: MatchResultPayload): void } = room;
  const broadcast = t.mock.method(messages, "broadcast");
  const clients = Array.from({ length: 6 }, (_, i) => {
    const sessionId = String(i);
    const received: CyclePriorityDoc[] = [];
    const replica = new BunkerState();
    let results = 0;
    const client = {
      sessionId, state: ClientState.JOINED,
      send(type: string, doc: CyclePriorityDoc) {
        assert.equal(type, "priorityDoc");
        assert.equal(doc.playerId, sessionId);
        assert.deepEqual(Object.keys(doc).sort(), ["playerId", "priorities"]);
        received.push(doc);
      },
      raw(bytes: number[]) {
        assert.equal(bytes[0], Protocol.ROOM_STATE_PATCH);
        replica.decode(bytes.slice(1));
        assert.doesNotMatch(JSON.stringify(replica), /priorities|priorityDoc|matchSeed/i);
      },
      enqueueRaw() {
        assert.equal(replica.phase, "result");
        results++;
      },
    } as unknown as Client;
    room.clients.push(client);
    room.onJoin(client);
    return {
      client, replica, received, resultCount: () => results,
      send(type: string, payload?: unknown) {
        room["_onMessage"](client, getMessageBytes.raw(Protocol.ROOM_DATA, type, payload));
      },
    };
  });
  const first = clients[0]!;
  first.send("setName", { name: "Deniz" });
  for (const c of clients) c.send("setReady", { ready: true });
  assert.ok(room.locked);
  assert.equal(room.state.phase, "preparation");
  first.send("setReady", { ready: true });
  first.send("rematch");
  first.send("input", { ...held, seq: 0, moveX: 1 });
  step!();
  room.broadcastPatch();
  assert.equal(broadcast.mock.callCount(), 0);
  const full = new BunkerState();
  full.decode(room.state.encodeAll());
  assert.doesNotMatch(JSON.stringify(full), /priorities|priorityDoc|matchSeed/i);
  assert.equal(full.players.size, 6);
  assert.equal(full.players.get("0")!.name, "Deniz");
  assert.ok(full.players.get("0")!.x > sector07.spawns[0]!.x);
  for (const c of clients) {
    assert.equal(c.replica.phase, "preparation");
    assert.equal(c.received.length, 1);
  }

  room.state.oxygenLevel = 0;
  step!();
  step!();
  assert.equal(broadcast.mock.callCount(), 1);
  const [type, result] = broadcast.mock.calls[0]!.arguments;
  assert.equal(type, "matchResult");
  assert.equal(result.outcome, "collapsed");
  assert.equal(result.players.length, 6);
  assert.doesNotMatch(JSON.stringify(result), /matchSeed/);
  for (const c of clients) {
    assert.equal(c.resultCount(), 1);
    assert.deepEqual(result.players.find(row => row.playerId === c.client.sessionId)!.priorities,
      c.received[0]!.priorities);
  }
  first.send("rematch");
  room.broadcastPatch();
  assert.equal(room.locked, false);
  assert.equal(first.replica.roomCode, "gate1");
  assert.equal(first.replica.phase, "lobby");
  assert.equal(first.replica.oxygenLevel, 100);
  assert.equal(first.replica.players.get("0")!.name, "Deniz");
  assert.ok(Array.from(first.replica.players.values()).every(p => !p.ready && !p.boarded));
  for (const c of clients.slice(0, 5)) c.send("setReady", { ready: true });
  assert.equal(room.state.phase, "lobby");
  const last = clients[5]!.client;
  room.clients.delete(last);
  room.onLeave(last);
  assert.equal(room.state.phase, "preparation");
  assert.equal(first.received.length, 2);
  assert.equal(clients[5]!.received.length, 1);
});

test("only the newest valid input applies, including range, timeout and low-O₂ diagonal speed", () => {
  const { engine, s } = start();
  const p = place(engine, "0", "bank", 2.41);
  p.z += 1.2;
  engine.input("0", { ...held, seq: 0, station: "bank", x: -5 });
  engine.step();
  assert.equal(s.bankChargePercent, 0);
  engine.input("0", { ...held, seq: 1, moveX: 1 });
  engine.input("0", { ...held, seq: 2, moveX: -1 });
  engine.input("0", { ...held, seq: 1, moveX: 1 });
  for (const invalid of [{ moveX: 1.01 }, { moveZ: NaN }, { yaw: Infinity }, { interact: 1 }, { seq: 8.1 }]) {
    engine.input("0", { ...held, seq: 8, ...invalid });
  }
  const x = p.x;
  advance(engine, 6);
  assert.equal(p.interactingStationId, "bank");
  assert.ok(Math.abs(x - p.x - 6 * 4.4 / hz) < 1e-8);
  const charge = s.bankChargePercent;
  engine.input("0", { ...held, seq: 2 });
  engine.step();
  assert.equal(p.interactingStationId, "");
  assert.equal(s.bankChargePercent, charge);
  p.oxygen = 15;
  const before = { x: p.x, z: p.z };
  engine.input("0", { ...held, seq: 3, moveX: 1, moveZ: 1, interact: false });
  engine.step();
  assert.ok(Math.abs(Math.hypot(p.x - before.x, p.z - before.z) - 0.72 * 4.4 / hz) < 1e-8);
  p.x = p.z = 0;
  advance(engine, 2 * hz);
  assert.ok(p.oxygen > 15);
});

test("station rates, single bank seal and pod bonus per cycle, no premature boarding", () => {
  const { engine, s } = start(5);
  const operator = place(engine, "0", "bank");
  place(engine, "1", "pump");
  place(engine, "2", "reactor");
  place(engine, "3", "cart-west");
  place(engine, "4", "pod");
  s.pumpPressure = s.reactorStability = s.oxygenLevel = 50;
  operator.oxygen = 1;
  advance(engine, hz, ["0", "1", "2", "3"]);
  assert.ok(Math.abs(s.pumpPressure - 65.5) < 1e-7);
  assert.ok(Math.abs(s.reactorStability - 65.4) < 1e-7);
  assert.ok(s.westSledProgress > 9 && s.westSledProgress < 10);
  assert.equal(s.eastSledProgress, 0);
  assert.equal(operator.oxygen, 23);
  assert.equal(s.oxygenLevel, 52);
  assert.ok(Math.abs(s.bankChargePercent - 14) < 1e-7);
  advance(engine, 122, ["0"]);
  assert.equal(s.banksCompleted, 0);
  const oxygen = s.oxygenLevel;
  advance(engine, 1, ["0"]);
  assert.ok(s.oxygenLevel >= oxygen + 10);
  assert.equal(s.westBankSealed, true);
  assert.equal(s.eastBankSealed, false);
  advance(engine, 180, ["0"]);
  assert.equal(s.banksCompleted, 1);
  assert.equal(s.bankChargePercent, 100);
  assert.equal(s.podPrepPercent, 15);
  s.westSledProgress = 99.9;
  advance(engine, 1, ["3"]);
  advance(engine, 60);
  assert.equal(s.bankChargePercent, 0);
  advance(engine, 143, ["0"]);
  assert.equal(s.banksCompleted, 2);
  assert.equal(s.eastBankSealed, true);
  assert.equal(s.podPrepPercent, 30);
  advance(engine, 120, ["4"]);
  assert.ok(s.podReady);
  assert.equal(s.players.get("4")!.boarded, false);
});

test("timeout ties are seeded, and a late lift cannot extend a cycle", () => {
  const { engine, s } = start(4, 2);
  advance(engine, cycleTicks);
  assert.equal(s.cycleWinner1, "east");
  advance(engine, cycleTicks - 2);
  place(engine, "0", "cart-west");
  s.westSledProgress = 99.9;
  advance(engine, 1, ["0"]);
  assert.equal(s.cycleWinner2, "west");
  assert.equal(s.phaseRemainingSeconds, 0.05);
  engine.step();
  assert.equal(s.cycle, 3);
  assert.equal(s.tick, 2 * cycleTicks);
});

test("ambient oxygen exhaustion ends once, without eliminating an operator or inventing winners", () => {
  const { engine, s } = start();
  s.oxygenLevel = 1;
  advance(engine, 9 * hz);
  assert.equal(s.phase, "preparation");
  for (let i = 0; i < hz; i++) engine.step();
  assert.equal(s.phase, "result");
  assert.equal(s.outcome, "collapsed");
  assert.equal(s.oxygenLevel, 0);
  assert.equal(s.players.size, 4);
  assert.deepEqual([s.cycleWinner1, s.cycleWinner2, s.cycleWinner3], ["none", "none", "none"]);
  const snapshot = s.toJSON();
  assert.equal(engine.step(), undefined);
  assert.deepEqual(s.toJSON(), snapshot);
});

for (const prepared of [false, true]) {
  test(`evacuation timeout without passengers collapses (ready = ${prepared})`, () => {
    const { engine, s } = start();
    if (prepared) {
      place(engine, "1", "pod");
      advance(engine, 170, ["1"]);
    }
    fastEvacuation(engine);
    assert.equal(s.podReady, prepared);
    const result = advance(engine, evacuationTicks)!;
    assert.equal(result.outcome, "collapsed");
    assert.ok(result.oxygenLevel > 0);
  });
}

test("disconnects do not block launch or remove original documents, rematch clears progress", () => {
  const { engine, s, docs } = start();
  fastEvacuation(engine);
  place(engine, "1", "pod");
  place(engine, "2", "pod", 1);
  advance(engine, 90, ["1", "2"]);
  assert.equal(s.players.get("1")!.boarded, true);
  engine.leave("0");
  engine.leave("3");
  const result = engine.step()!;
  assert.equal(result.outcome, "evacuated");
  assert.equal(result.players.length, docs.length);
  assert.equal(engine.rematch("3"), false);
  assert.equal(engine.rematch("1"), true);
  assert.equal(s.tick, 0);
  assert.equal(s.players.size, 2);
  assert.equal(s.podReady, false);
  assert.equal(s.podPrepPercent, 0);
  assert.equal(s.cycleWinner3, "none");
  assert.equal(s.outcome, "none");
  assert.equal(s.players.get("1")!.boarded, false);
  assert.equal(s.players.get("1")!.z, sector07.spawns[1]!.z);
});
