import assert from "node:assert/strict";
import { test } from "node:test";
import { balance } from "@oksijen/shared";
import { MatchEngine } from "../src/simulation/matchEngine";

const seed = () => 42;

test("only the first human can start, and authority passes in join order", () => {
  const engine = new MatchEngine();
  const s = engine.state;
  const rejectSeed = () => assert.fail("rejected requests must not draw a seed");
  assert.equal(engine.startByHost("", rejectSeed), null);
  for (const id of ["a", "b", "c"]) engine.join(id);
  assert.equal(s.hostId, "a");
  assert.equal(engine.startByHost("b", rejectSeed), null);
  assert.equal(s.players.size, 3);
  engine.leave("a");
  assert.equal(s.hostId, "b");
  assert.ok(engine.startByHost("b", seed));
  assert.equal(engine.startByHost("b", rejectSeed), null);
  engine.leave("b");
  assert.equal(s.hostId, "c");
  engine.leave("c");
  assert.equal(s.hostId, "");
  assert.equal(s.players.size, 0);
});

for (const humans of [1, 2, 3]) {
  test(`host starts with ${humans} human(s), bots work, evacuate and leave on rematch`, () => {
    const engine = new MatchEngine(undefined, { operatorPerks: true });
    const s = engine.state;
    const ids = Array.from({ length: humans }, (_, i) => String(i));
    for (const id of ids) engine.join(id);
    assert.ok(engine.selectSlot("0", 7));
    const docs = engine.startByHost("0", seed);
    assert.ok(docs);
    assert.equal(s.phase, "preparation");
    const bots = ["bot-1", "bot-2", "bot-3"].slice(0, 4 - humans);
    assert.deepEqual([...s.players.keys()], [...ids, ...bots]);
    assert.equal(new Set([...s.players.values()].map(p => p.slot)).size, 4);
    assert.equal(docs.length, 4);
    for (let i = 0; i < 3; i++) {
      assert.equal(docs.filter(doc => doc.priorities[i] === "west").length, 2);
    }

    const starts = bots.map(id => s.players.get(id)!.z);
    for (let i = 0; i < 10; i++) engine.step();
    bots.forEach((id, i) => assert.notEqual(s.players.get(id)!.z, starts[i]));
    let pushed = false;
    const { cycles, cycleSeconds, evacuationSeconds } = balance.match;
    const limit = (cycles * cycleSeconds + evacuationSeconds) * balance.simulation.hz;
    for (let i = 0; i < limit; i++) {
      if (engine.step()) break;
      if (s.westSledProgress || s.eastSledProgress) pushed = true;
    }
    assert.ok(pushed);
    assert.equal(s.outcome, "evacuated");
    for (const id of bots) assert.ok(s.players.get(id)!.boarded);
    assert.equal(engine.rematch("bot-1"), false);
    assert.ok(engine.rematch("0"));
    assert.equal(s.phase, "lobby");
    assert.equal(s.hostId, "0");
    assert.equal(s.players.get("0")!.slot, 7);
    assert.deepEqual([...s.players.keys()], ids);
  });
}

test("bots vote after three seconds of a hearing", () => {
  const engine = new MatchEngine();
  engine.join("a");
  engine.join("b");
  engine.startByHost("a", seed);
  const s = engine.state;
  Object.assign(s.players.get("a")!, { x: -3.6, z: 2.5 });
  engine.input("a", { seq: 1, moveX: 0, moveZ: 0, yaw: 0, interact: true });
  engine.step();
  assert.ok(engine.confirmHearing("b"));
  for (let i = 1; i < 3 * balance.simulation.hz; i++) engine.step();
  assert.equal(s.players.get("bot-1")!.hearingVote, "");
  engine.step();
  for (const id of ["bot-1", "bot-2"]) assert.equal(s.players.get(id)!.hearingVote, "continue");
});

test("host starts four to eight humans immediately without ready checks or bots", () => {
  for (let count = 4; count <= 8; count++) {
    const engine = new MatchEngine();
    for (let i = 0; i < count; i++) engine.join(String(i));
    assert.equal(engine.tryStart(seed), undefined);
    assert.equal(engine.startByHost("0", seed)?.length, count);
    assert.equal(engine.state.phase, "preparation");
    assert.equal(engine.state.players.size, count);
  }
});
