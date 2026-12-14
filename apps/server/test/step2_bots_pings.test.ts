import assert from "node:assert/strict";
import { test } from "node:test";
import { balance, sledCenterX, type QuickPingEvent } from "@oksijen/shared";
import { MatchEngine } from "../src/simulation/matchEngine";

const { hz } = balance.simulation;

test("quick pings use authoritative positions, phase and per-player cooldown", () => {
  const sent: QuickPingEvent[] = [];
  const engine = new MatchEngine(undefined, { onPing: event => sent.push(event) });
  engine.join("a");
  engine.join("b");
  assert.equal(engine.sendPing("a", "help"), null);
  engine.startByHost("a", () => 42);
  assert.equal(engine.sendPing("missing", "help"), null);
  assert.equal(engine.sendPing("a", "unknown"), null);
  const event = engine.sendPing("a", "help");
  assert.equal(event?.roomName, "Merkez Oda");
  assert.equal(event?.x, engine.state.players.get("a")!.x);
  assert.deepEqual(sent, [event]);
  assert.ok(engine.sendPing("b", "sled"));
  for (let i = 1; i < 3 * hz; i++) engine.step();
  assert.equal(engine.sendPing("a", "pod"), null);
  engine.step();
  assert.ok(engine.sendPing("a", "pod"));
  engine.state.phase = "result";
  assert.equal(engine.sendPing("b", "help"), null);
});

test("a bot walks to the reactor and repairs the bypass before expiry", () => {
  const sent: QuickPingEvent[] = [];
  const engine = new MatchEngine(undefined, { onPing: event => sent.push(event) });
  engine.join("a");
  engine.startByHost("a", () => 42);
  const s = engine.state;
  s.reactorBypassRemaining = 10;
  for (let i = 0; i < 9 * hz && s.reactorBypassRemaining; i++) engine.step();
  assert.equal(s.reactorBypassRemaining, 0);
  assert.ok([...s.players.values()].some(p => p.interactingStationId === "reactor"));
  assert.deepEqual(sent.map(event => event.kind), ["fault"]);
  s.reactorBypassRemaining = 10;
  engine.step();
  assert.equal(sent.length, 1);
});

test("bots vote at three seconds then finish evacuation", () => {
  const engine = new MatchEngine();
  engine.join("a");
  engine.join("b");
  engine.startByHost("a", () => 42);
  const s = engine.state;
  Object.assign(s.players.get("a")!, { x: -3.6, z: 2.5 });
  engine.input("a", { seq: 1, moveX: 0, moveZ: 0, yaw: 0, interact: true });
  engine.step();
  assert.ok(engine.confirmHearing("b"));
  for (let i = 0; i < 3 * hz; i++) engine.step();
  const bots = ["bot-1", "bot-2"].map(id => s.players.get(id)!);
  assert.ok(bots.every(p => p.hearingVote === "continue"));
  const { cycles, cycleSeconds, evacuationSeconds } = balance.match;
  const limit = (cycles * cycleSeconds + evacuationSeconds + balance.hearing.durationSeconds) * hz;
  for (let i = 0; i < limit; i++) if (engine.step()) break;
  assert.equal(s.outcome, "evacuated");
  assert.ok(bots.every(p => p.boarded));
});

test("only one bot spends a seal when two encounter a leading rival sled", () => {
  const engine = new MatchEngine();
  engine.join("a");
  const docs = engine.startByHost("a", () => 42)!;
  const s = engine.state;
  const side = docs.find(d => d.playerId === "a")!.priorities[0]!;
  const rivals = docs.filter(d => d.priorities[0] !== side).map(d => s.players.get(d.playerId)!);
  if (side === "west") s.westSledProgress = 25;
  else s.eastSledProgress = 25;
  const x = sledCenterX(side, 25);
  rivals.forEach((p, i) => Object.assign(p, { x: x + i, z: -1.35 }));
  const seals = rivals.reduce((sum, p) => sum + p.overrideSealsLeft, 0);
  s.lineProtectionRemaining = 1 / hz;
  engine.step();
  assert.equal(s.activeFaultCount, 0);
  engine.step();
  assert.equal(rivals.reduce((sum, p) => sum + p.overrideSealsLeft, 0), seals - 1);
  assert.equal(s.activeFaultCount, 1);
  assert.ok(engine.sensorLog.some(e => e.kind === "overrideZone" && e.stationId === `cart-${side}`));
});
