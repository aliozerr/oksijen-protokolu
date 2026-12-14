import assert from "node:assert/strict";
import { test } from "node:test";
import { ClientState, Protocol, getMessageBytes, type Client as ServerClient } from "colyseus";
import {
  auxiliaryConsoleBarriers, balance, findReachableStation, getSledColliders, hasLineOfSight,
  movementBarriers, sector07, solidMachineBarriers, stepMovement, tickMs,
  type AABB, type MatchResultPayload, type Point,
} from "@oksijen/shared";
import { BunkerRoom } from "../src/rooms/BunkerRoom";
import { MatchEngine } from "../src/simulation/matchEngine";

const { radiusM, speedMps } = balance.movement;
const { hz } = balance.simulation;
const eps = 1e-7;
const idle = { moveX: 0, moveZ: 0, yaw: 0, interact: false };

function startMatch(): MatchEngine {
  const engine = new MatchEngine();
  for (const id of ["0", "1", "2", "3"]) {
    engine.join(id);
    engine.setReady(id, true);
  }
  assert.ok(engine.tryStart(() => 17));
  return engine;
}

function clear(p: Point, box: AABB): boolean {
  const dx = Math.max(0, Math.abs(p.x - box.x) - box.width / 2);
  const dz = Math.max(0, Math.abs(p.z - box.z) - box.depth / 2);
  return dx * dx + dz * dz >= (radiusM - eps) ** 2;
}

test("P0-3: same-tick interact:false does not clobber a prior interact:true pulse (pod boarding & lever)", () => {
  const engine = startMatch();
  const s = engine.state;
  const p0 = s.players.get("0")!;
  const pod = sector07.stations.find(st => st.id === "pod")!;
  p0.x = pod.x;
  p0.z = pod.z - 2.0;
  s.phase = "evacuation";
  s.podPrepPercent = 100;
  s.podReady = true;

  // Two packets arrive before the server advances its 50ms simulation tick:
  // seq 1 sends the 1-tick interact:true pulse, seq 2 immediately releases interact:false.
  engine.input("0", { ...idle, seq: 1, interact: true });
  engine.input("0", { ...idle, seq: 2, interact: false });
  engine.step();
  assert.equal(p0.boarded, true, "Pod boarding pulse must survive same-tick release packet");

  // Also verify one-shot lever pull survives same-tick release and clears on the next tick.
  const engine2 = startMatch();
  const s2 = engine2.state;
  const p1 = s2.players.get("1")!;
  const lever = sector07.stations.find(st => st.id === "lever")!;
  p1.x = lever.x;
  p1.z = lever.z - 1.1;
  engine2.input("1", { ...idle, seq: 1, interact: true });
  engine2.input("1", { ...idle, seq: 2, interact: false });
  engine2.step();
  assert.equal(s2.hearingInitiatorId, "1", "Lever pull pulse must survive same-tick release");
  assert.ok(s2.hearingRequestRemaining > 0);

  // On a subsequent tick, interact:false properly clears interaction.
  engine2.input("1", { ...idle, seq: 3, interact: false });
  engine2.step();
  assert.equal(p1.interactingStationId, "");
});

test("P0-3: same-tick sabotage:false does not clobber a prior sabotage:true pulse", () => {
  const engine = startMatch();
  const s = engine.state;
  const p0 = s.players.get("0")!;
  const reactor = sector07.stations.find(st => st.id === "reactor")!;
  p0.x = reactor.x;
  p0.z = reactor.z + 1.8;

  engine.input("0", { ...idle, seq: 1, sabotage: true });
  engine.input("0", { ...idle, seq: 2, sabotage: false });
  engine.step();
  assert.ok(s.reactorBypassRemaining > 0, "Sabotage pulse must survive same-tick release packet");
  assert.equal(p0.overrideSealsLeft, 0);
});

test("P0-6: BunkerRoom reconnect() resends matchResult when match finished during disconnect, and clears on rematch", async t => {
  const room = new BunkerRoom();
  room.autoDispose = false;
  room.roomId = "qa-p06";
  room.listing = { updateOne: async () => {} } as unknown as typeof room.listing;
  let step!: () => void;
  room.setSimulationInterval = callback => { step = () => callback!(tickMs); };
  room.onCreate({ reconnectSeconds: 15 });
  room.setPatchRate(null);
  t.after(() => room.clock.stop());

  const engine = room["engine"];
  for (let i = 0; i < 4; i++) {
    engine.join(String(i));
    engine.setReady(String(i), true);
  }
  room["startIfReady"]();
  assert.equal(room.state.phase, "preparation");

  // Player "0" disconnects mid-match; defer allowReconnection until after the match finishes.
  let resolveReconnect!: (client: ServerClient) => void;
  const reconnectGate = new Promise<ServerClient>(resolve => { resolveReconnect = resolve; });
  t.mock.method(room, "allowReconnection", () => reconnectGate, { times: 1 });

  const disconnected = { sessionId: "0", state: ClientState.JOINED } as ServerClient;
  const leavePromise = room.onLeave(disconnected, false);
  assert.ok(leavePromise, "Mid-match unconsented leave should enter reconnect flow");

  // Match collapses while player "0" is disconnected.
  room.state.oxygenLevel = 0;
  step();
  assert.equal(room.state.phase, "result");

  // Now player "0" finishes reconnecting during phase === "result".
  const sent = new Map<string, unknown>();
  const resumed = {
    sessionId: "0",
    state: ClientState.JOINED,
    send(type: string, payload: unknown) { sent.set(type, payload); },
  } as unknown as ServerClient;
  resolveReconnect(resumed);
  await leavePromise;

  const matchResult = sent.get("matchResult") as MatchResultPayload | undefined;
  assert.ok(matchResult, "Reconnected client in result phase must receive matchResult");
  assert.equal(matchResult.outcome, "collapsed");
  assert.equal(matchResult.players.length, 4);
  assert.deepEqual(sent.get("priorityDoc"), room["docs"].get("0"));

  // Trigger rematch and verify lastMatchResult is cleared.
  const hostClient = { sessionId: "1", state: ClientState.JOINED, send() {} } as unknown as ServerClient;
  room["_onMessage"](hostClient, getMessageBytes.raw(Protocol.ROOM_DATA, "rematch", undefined));
  assert.equal(room.state.phase, "lobby");
  assert.equal(room["lastMatchResult"], undefined, "rematch() must clear cached lastMatchResult");
});

test("P0-4: auxiliaryConsoleBarriers blocks walk-through for air-A/B & fuse-01..08 while preserving solidMachineBarriers=11 and 100% reachability", () => {
  assert.equal(solidMachineBarriers.length, 11, "solidMachineBarriers contract length must remain 11");
  const expectedIds = [
    "air-A", "air-B",
    "fuse-01", "fuse-02", "fuse-03", "fuse-04", "fuse-05", "fuse-06", "fuse-07", "fuse-08",
  ];
  assert.deepEqual(auxiliaryConsoleBarriers.map(b => b.id), expectedIds);

  for (const box of auxiliaryConsoleBarriers) {
    assert.equal(box.blocksSight, false, `${box.id} must not block line of sight`);
    assert.ok(movementBarriers.includes(box), `${box.id} must be merged into movementBarriers`);

    // Attempt to walk straight into the console from an open walkable side (north = -Z -> move +1).
    let p: Point = { x: box.x, z: box.z - (box.depth / 2 + 1.0) };
    assert.ok(movementBarriers.every(b => clear(p, b)), `Start point blocked for ${box.id}`);
    for (let i = 0; i < 30; i++) {
      p = stepMovement(p, { moveX: 0, moveZ: 1 }, []);
      assert.ok(clear(p, box), `Walked into ${box.id} at (${p.x}, ${p.z})`);
    }
    assert.ok(Math.abs((box.z - p.z) - (box.depth / 2 + radiusM)) < 1e-6, `${box.id} face stop`);
    assert.equal(findReachableStation(p)?.id, box.id, `${box.id} must remain interactable from its face`);
    assert.ok(hasLineOfSight(p, box, movementBarriers), `${box.id} must not block sight`);
  }

  // Verify BFS reachability from (0, 0) lift to all 8 spawns, 14 doors, and 21 station interaction circles.
  const sleds = getSledColliders(0, 0);
  const boxes = [...movementBarriers, ...sleds];
  const queue: Point[] = [{ x: 0, z: 0 }];
  const key = (p: Point) => `${Math.round(p.x * 5)},${Math.round(p.z * 5)}`;
  const visited = new Set<string>([key(queue[0]!)]);
  const step = speedMps / hz;
  for (const p of queue) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const next = { x: p.x + dx / 5, z: p.z + dz / 5 };
      if (visited.has(key(next)) || !boxes.every(box => clear(next, box))) continue;
      const reached = stepMovement(p, { moveX: dx / (5 * step), moveZ: dz / (5 * step) }, [], sleds);
      if (Math.hypot(reached.x - next.x, reached.z - next.z) > eps) continue;
      visited.add(key(next));
      queue.push(next);
    }
  }
  for (const spawn of sector07.spawns) {
    assert.ok(visited.has(key(spawn)), `Spawn unreachable: ${JSON.stringify(spawn)}`);
  }
  for (const door of sector07.doors) {
    assert.ok(visited.has(key(door)), `Door unreachable: ${door.id}`);
  }
  for (const st of sector07.stations) {
    assert.ok(
      queue.some(p => Math.hypot(p.x - st.x, p.z - st.z) <= 2.4 && findReachableStation(p)?.id === st.id),
      `Station interaction circle unreachable: ${st.id}`,
    );
  }
});
