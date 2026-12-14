import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ClientState, matchMaker, type Client as ServerClient } from "colyseus";
import { Client, type Room } from "colyseus.js";
import {
  ROOM_NAME, generatePriorityDocs, sector07, stepMovement, tickMs,
  type CyclePriorityDoc, type InputPacket, type MatchResultPayload, type SensorLogPayload,
} from "@oksijen/shared";
import { createBunkerServer } from "../src/index";
import { BunkerRoom } from "../src/rooms/BunkerRoom";
import type { BunkerState } from "../src/schema/BunkerState";
import { MatchEngine } from "../src/simulation/matchEngine";

async function until(check: () => boolean, timeout = 4000) {
  const deadline = performance.now() + timeout;
  while (!check()) {
    assert.ok(performance.now() < deadline, `Timed out: ${check}`);
    await delay(10);
  }
}

function observe(room: Room<BunkerState>) {
  const messages: { doc?: CyclePriorityDoc; log?: SensorLogPayload; result?: MatchResultPayload } = {};
  room.onMessage("priorityDoc", doc => messages.doc = doc);
  room.onMessage("sensorLog", log => messages.log = log);
  room.onMessage("matchResult", result => messages.result = result);
  return { room, messages };
}

const idle = { moveX: 0, moveZ: 0, yaw: 0, interact: false };

test("Gate 5 live server", async t => {
  const { game, server } = createBunkerServer(1);
  t.after(async () => {
    await game.gracefullyShutdown(false);
    assert.equal(server.listening, false);
  });
  await game.listen(0, "127.0.0.1");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const host = `127.0.0.1:${address.port}`;
  const client = () => new Client(`ws://${host}`);
  async function health(count: number) {
    const res = await fetch(`http://${host}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.simulationHz, 20);
    assert.equal(body.activeRooms, count);
    assert.ok(Number.isInteger(body.uptimeSeconds) && body.uptimeSeconds >= 0);
  }
  async function start(count: number) {
    const first = observe(await client().create<BunkerState>(ROOM_NAME));
    const id = first.room.roomId;
    const peers = [first, ...await Promise.all(Array.from({ length: count - 1 },
      async () => observe(await client().joinById<BunkerState>(id))))];
    for (const { room } of peers) room.send("setReady", { ready: true });
    await until(() => peers.every(p => p.messages.doc && p.room.state.phase === "preparation"));
    return { peers, bunker: matchMaker.getRoomById(id) as BunkerRoom };
  }

  await t.test("eight clients share one 20 Hz simulation under input load", async () => {
    await health(0);
    const { peers, bunker } = await start(8);
    await health(1);
    const initial = bunker.state.tick;
    const startTime = performance.now();
    for (let seq = 1; seq <= 30; seq++) {
      peers.forEach(({ room }, i) => room.send("input", {
        ...idle, seq, moveX: i % 2 ? 1 : -1, interact: seq % 2 === 0, yaw: i / 8,
      }));
      await delay(tickMs);
    }
    const rate = (bunker.state.tick - initial) * 1000 / (performance.now() - startTime);
    assert.ok(rate >= 18 && rate <= 22, `measured ${rate} Hz`);
    assert.equal(bunker.clients.length, 8);
    for (const [i, { room }] of peers.entries()) {
      assert.ok(room.connection.isOpen);
      assert.equal(room.state.roomCode, bunker.roomId);
      assert.equal(room.state.players.size, 8);
      assert.equal(room.state.players.get(room.sessionId)!.yaw, i / 8);
      assert.ok(Math.abs(room.state.tick - bunker.state.tick) <= 3);
    }
    await Promise.all(peers.map(p => p.room.leave()));
    await until(() => !matchMaker.getRoomById(bunker.roomId));
    await health(0);
  });

  await t.test("reconnect restores private data, timeout returns fuse and five survivors evacuate", async () => {
    const { peers, bunker } = await start(6);
    const s = bunker.state;
    const original = peers.shift()!;
    const { sessionId, reconnectionToken } = original.room;
    const place = (id: string, station: string, angle?: number) => {
      const p = s.players.get(id)!;
      const target = sector07.stations.find(item => item.id === station)!;
      p.x = target.x + (angle === undefined ? 0 : 1.5 * Math.cos(angle));
      p.z = target.z + (angle === undefined ? 0 : 1.5 * Math.sin(angle));
    };
    place(sessionId, "fuse-04");
    original.room.send("input", { ...idle, seq: 1, sabotage: true });
    await until(() => s.blackoutActive && !!original.messages.log?.entries.length);
    const log = original.messages.log;
    await original.room.leave(false);
    await until(() => bunker.clients.length === 5);
    const resumed = observe(await client().reconnect<BunkerState>(reconnectionToken));
    await until(() => !!resumed.messages.doc && !!resumed.messages.log);
    assert.equal(resumed.room.sessionId, sessionId);
    assert.deepEqual(resumed.messages.doc, original.messages.doc);
    assert.deepEqual(resumed.messages.log, log);
    assert.equal(s.players.get(sessionId)!.carryingFuseStationId, "fuse-04");
    await resumed.room.leave(false);
    assert.ok(s.blackoutActive);
    await until(() => s.players.size === 5);
    assert.equal(s.blackoutActive, false);
    assert.equal(s.missingFuseStationId, "");

    const worker = peers[0]!.room;
    for (let cycle = 1; cycle <= 3; cycle++) {
      place(worker.sessionId, "cart-east");
      s.eastSledProgress = 99.9;
      worker.send("input", { ...idle, seq: cycle, interact: true });
      await until(() => s.phase === "race");
      await until(() => s.phase !== "race", 6000);
    }
    assert.equal(s.phase, "evacuation");
    peers.forEach(({ room }, i) => place(room.sessionId, "pod", i * 2 * Math.PI / 5));
    for (let seq = 4; seq < 80 && !bunker.lastReplay; seq++) {
      for (const { room } of peers) room.send("input", { ...idle, seq, interact: true });
      await delay(tickMs);
    }
    await until(() => peers.every(p => !!p.messages.result));
    const result = peers[0]!.messages.result!;
    assert.equal(result.outcome, "evacuated");
    assert.equal(result.players.filter(p => p.boarded).length, 5);
    assert.ok([...s.players.values()].every(p => p.boarded));
    const replay = bunker.lastReplay!;
    assert.equal(replay.startedAtTick, 0);
    assert.equal(replay.finishedAtTick, s.tick);
    assert.equal(replay.outcome, result.outcome);
    assert.deepEqual(replay.cycleWinners, result.cycleWinners);
    assert.deepEqual(generatePriorityDocs(replay.roster, replay.matchSeed).find(d => d.playerId === sessionId),
      original.messages.doc);
    await Promise.all(peers.map(p => p.room.leave()));
  });
});

test("identical seeds and packets reproduce poses, winners and full result", () => {
  const packets: InputPacket[] = Array.from({ length: 240 }, (_, seq) => ({
    seq, moveX: Math.sin(seq / 12), moveZ: Math.cos(seq / 12), yaw: seq / 100, interact: seq % 4 === 0,
  }));
  function play() {
    const engine = new MatchEngine();
    const ids = ["a", "b", "c", "d", "e", "f"];
    for (const id of ids) {
      engine.join(id);
      engine.setReady(id, true);
    }
    assert.ok(engine.tryStart(() => 731));
    for (const packet of packets) {
      for (const id of ids) engine.input(id, packet);
      engine.step();
    }
    let result: MatchResultPayload | undefined;
    for (let i = 0; i < 12000 && !result; i++) result = engine.step();
    assert.ok(result);
    const poses = [...engine.state.players.values()].map(({ x, z, yaw }) => [x, z, yaw]);
    return { poses, winners: result.cycleWinners, result };
  }
  assert.deepEqual(play(), play());
});

test("isometric and FPS world inputs move equally despite different camera yaw", () => {
  const spawn = sector07.spawns[0]!;
  let iso = { x: spawn.x, z: spawn.z };
  let fps = { ...iso };
  for (let seq = 0; seq < 100; seq++) {
    const angle = seq / 30;
    const forward = Math.cos(angle);
    const right = Math.sin(angle);
    const a: InputPacket = { ...idle, seq, yaw: 0, moveX: right, moveZ: -forward };
    const b: InputPacket = { ...idle, seq, yaw: angle, moveX: Math.sin(angle), moveZ: -Math.cos(angle) };
    iso = stepMovement(iso, a, []);
    fps = stepMovement(fps, b, []);
    assert.deepEqual(iso, fps);
  }
  assert.ok(iso.x !== spawn.x || iso.z !== spawn.z);
});

for (const mode of ["consented", "disabled", "timeout"] as const) {
  test(`fuse recovery and evacuation with five of six operators: ${mode}`, async t => {
    const room = new BunkerRoom();
    room.autoDispose = false;
    room.roomId = "gate5";
    room.listing = { updateOne: async () => {} } as unknown as typeof room.listing;
    let step!: () => void;
    room.setSimulationInterval = callback => { step = () => callback!(tickMs); };
    room.onCreate({ reconnectSeconds: mode === "disabled" ? 0 : 0.03 });
    room.setPatchRate(null);
    t.after(() => room.clock.stop());
    const engine = room["engine"];
    const s = room.state;
    const carrier = { sessionId: "0", state: ClientState.JOINED } as ServerClient;
    for (let i = 0; i < 6; i++) {
      engine.join(String(i));
      engine.setReady(String(i), true);
    }
    room["startIfReady"]();
    function place(id: string, station: string, radius = 0) {
      const target = sector07.stations.find(st => st.id === station)!;
      const player = s.players.get(id)!;
      const angle = Number(id) * 2 * Math.PI / 5;
      player.x = target.x + radius * Math.cos(angle);
      player.z = target.z + radius * Math.sin(angle);
    }
    place("0", "fuse-04");
    engine.input("0", { ...idle, seq: 1, sabotage: true });
    step();
    assert.ok(s.blackoutActive);
    if (mode === "timeout") {
      const received = new Map<string, unknown>();
      const resumed = { ...carrier, send: (key: string, data: unknown) => received.set(key, data) };
      t.mock.method(room, "allowReconnection", async () => resumed, { times: 1 });
      await room.onLeave(carrier, false);
      assert.deepEqual(received.get("priorityDoc"), room["docs"].get("0"));
      assert.deepEqual(received.get("sensorLog"), { entries: engine.sensorLog });
      assert.ok(s.blackoutActive);
    }
    const pending = room.onLeave(carrier, mode === "consented");
    if (mode === "timeout") {
      assert.ok(s.blackoutActive);
      await pending;
    } else {
      assert.equal(pending, undefined);
    }
    assert.equal(s.blackoutActive, false);
    assert.equal(s.players.size, 5);
    place("1", "cart-east");
    for (let cycle = 1; cycle <= 3; cycle++) {
      s.eastSledProgress = 99.9;
      engine.input("1", { ...idle, seq: s.tick, interact: true });
      for (let i = 0; i <= 60; i++) step();
    }
    assert.equal(s.phase, "evacuation");
    for (const id of s.players.keys()) place(id, "pod", 1.5);
    for (let i = 0; i < 50 && !room.lastReplay; i++) {
      for (const id of s.players.keys()) engine.input(id, { ...idle, seq: s.tick, interact: true });
      step();
    }
    assert.equal(room.lastReplay?.outcome, "evacuated");
    assert.equal(room.lastReplay.roster.length, 6);
    assert.equal(room.lastReplay.finishedAtTick, s.tick);
    assert.ok([...s.players.values()].every(p => p.boarded));
  });
}
