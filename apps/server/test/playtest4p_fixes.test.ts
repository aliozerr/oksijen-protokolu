import assert from "node:assert/strict";
import { test } from "node:test";
import { barriers, findReachableStation, getOperatorProfile, OP_ROSTER, sector07, sledCenterX } from "@oksijen/shared";
import { MatchEngine } from "../src/simulation/matchEngine";

function startMatch() {
  const engine = new MatchEngine();
  for (const id of ["0", "1", "2", "3"]) {
    engine.join(id);
    engine.setReady(id, true);
  }
  assert.ok(engine.tryStart(() => 42));
  return engine;
}

for (const [side, label] of [["west", "TB-01"], ["east", "HA-02"]] as const) {
  const cart = `cart-${side}`;
  const key = side === "west" ? "westSledProgress" : "eastSledProgress";
  test(`${label} carries the pushing operator from the PT3 contact point to 100%`, () => {
    const engine = startMatch();
    const player = engine.state.players.get("0")!;
    player.x = side === "west" ? -16.09 : 16.09;
    player.z = 0.13;
    for (let seq = 1; seq <= 500 && engine.state[key] < 100; seq++) {
      const before = engine.state[key];
      engine.input("0", { seq, moveX: 0, moveZ: 0, yaw: 0, interact: true });
      engine.step();
      assert.ok(engine.state[key] > before, `push stopped at ${before}%`);
    }
    assert.equal(engine.state[key], 100);
  });

  test(`${label} stays reachable along the rail and from its fixed console`, () => {
    const engine = startMatch();
    const player = engine.state.players.get("0")!;
    for (const progress of [0, 4, 50, 90]) {
      engine.state[key] = progress;
      player.x = sledCenterX(side, progress);
      player.z = -1.4;
      const sleds = { west: engine.state.westSledProgress, east: engine.state.eastSledProgress };
      assert.equal(findReachableStation(player, 2.4, sector07.stations, sleds)?.id, cart);
      for (let i = 0; i < 5; i++) {
        const before = engine.state[key];
        engine.input("0", { seq: engine.state.tick + 1, moveX: 0, moveZ: 0, yaw: 0, interact: true });
        engine.step();
        assert.equal(player.interactingStationId, cart);
        assert.ok(engine.state[key] > before);
      }
    }
    const consolePoint = { x: side === "west" ? -17 : 17, z: 3.5 };
    assert.equal(findReachableStation(consolePoint, 2.4, sector07.stations, { west: 100, east: 100 })?.id, cart);
  });

  test(`${label} requires a clear path within 1.65 m of the hull`, () => {
    const engine = startMatch();
    const player = engine.state.players.get("0")!;
    engine.state[key] = 50;
    const x = sledCenterX(side, 50);
    const sleds = { west: 50, east: 50 };
    const carts = sector07.stations.filter(s => s.id === cart);
    assert.equal(findReachableStation({ x, z: -2.43 }, 2.4, carts, sleds), undefined);
    player.x = x;
    player.z = -2;
    assert.equal(findReachableStation(player, 2.4, carts, sleds)?.id, cart);
    // The rail is normally open. Insert a wall between the operator and the closest face.
    barriers.push({ id: "test-wall", x, z: -1.3, width: 1, depth: 0.2, blocksSight: true });
    try {
      assert.equal(findReachableStation(player, 2.4, carts, sleds), undefined);
      engine.input("0", { seq: 1, moveX: 0, moveZ: 0, yaw: 0, interact: true });
      engine.step();
      assert.equal(engine.state[key], 50);
      assert.notEqual(player.interactingStationId, cart);
    } finally {
      barriers.pop();
    }
  });
}

test("Operator descriptions use plain Turkish room names", () => {
  assert.ok(getOperatorProfile(1).perk.description.includes("Oksijen Deposu"));
  for (const { perk } of OP_ROSTER) assert.doesNotMatch(perk.description, /0[1-8]/);
});
