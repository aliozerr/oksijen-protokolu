import assert from "node:assert/strict";
import { test } from "node:test";
import { ClientState, getMessageBytes, Protocol, type Client } from "colyseus";
import {
  balance, getOperatorProfile, OP_ROSTER, PHASE1_INTERACT_RADIUS_M, sector07,
  type InputPacket,
} from "@oksijen/shared";
import { BunkerRoom } from "../src/rooms/BunkerRoom";
import { BunkerState } from "../src/schema/BunkerState";
import { MatchEngine } from "../src/simulation/matchEngine";

const hz = balance.simulation.hz;
const idle: Omit<InputPacket, "seq"> = { moveX: 0, moveZ: 0, yaw: 0, interact: false };
const E: Partial<InputPacket> = { interact: true };
const F: Partial<InputPacket> = { sabotage: true };
const close = (actual: number, expected: number, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) < eps, `${actual} != ${expected}`);

function startWithSlots(slots: readonly number[], operatorPerks = true) {
  const engine = new MatchEngine(undefined, { operatorPerks });
  const ids = slots.map((_, i) => `p${i}`);
  for (const id of ids) engine.join(id);
  // Assign requested slots without colliding with auto-assigned initial slots.
  const desired = new Map(ids.map((id, i) => [id, slots[i]!]));
  for (let pass = 0; pass < 3; pass++) {
    for (const [id, targetSlot] of desired) {
      if (engine.state.players.get(id)!.slot === targetSlot) continue;
      if (!engine.selectSlot(id, targetSlot)) {
        // Move occupant out to any free slot first if needed.
        const free = OP_ROSTER.find(p =>
          !Array.from(engine.state.players.values()).some(pl => pl.slot === p.slot));
        if (free) {
          const occupant = Array.from(engine.state.players.entries())
            .find(([, pl]) => pl.slot === targetSlot)?.[0];
          if (occupant) engine.selectSlot(occupant, free.slot);
          engine.selectSlot(id, targetSlot);
        }
      }
    }
  }
  for (const [id, targetSlot] of desired) {
    assert.equal(engine.state.players.get(id)!.slot, targetSlot);
    engine.setReady(id, true);
  }
  assert.ok(engine.tryStart(() => 19));
  const player = (id: string) => engine.state.players.get(id)!;
  const at = (id: string, stationId: string, dx = 0, dz = 0) => {
    const st = sector07.stations.find(item => item.id === stationId)!;
    const p = player(id);
    p.x = st.x + dx;
    p.z = st.z + dz;
    return p;
  };
  const run = (ticks: number, controls: Record<string, Partial<InputPacket>> = {}) => {
    for (let i = 0; i < ticks; i++) {
      for (const id of engine.state.players.keys()) {
        engine.input(id, { ...idle, seq: engine.state.tick, ...controls[id] });
      }
      engine.step();
    }
  };
  return { engine, s: engine.state, ids, player, at, run };
}

test("Session 2: lobby selectSlot handles free switching, default/custom names, collisions, ready & phase locks", () => {
  const engine = new MatchEngine(undefined, { operatorPerks: true });
  const { players } = engine.state;
  engine.join("a"); // auto slot 0
  engine.join("b"); // auto slot 1
  engine.join("c"); // auto slot 2
  engine.join("d"); // auto slot 3

  const pA = players.get("a")!;
  const pB = players.get("b")!;
  assert.equal(pA.slot, 0);
  assert.equal(pA.name, "OP-01 KAYNAKÇI");

  // Same slot is a clean no-op while unready.
  assert.equal(engine.selectSlot("a", 0), true);
  assert.equal(pA.slot, 0);

  // Switch to an empty slot (slot 5 = OP-06 DENETÇİ): updates slot, default name & spawn preview.
  assert.equal(engine.selectSlot("a", 5), true);
  assert.equal(pA.slot, 5);
  assert.equal(pA.name, "OP-06 DENETÇİ");
  assert.deepEqual({ x: pA.x, z: pA.z }, sector07.spawns[5]);

  // Custom name is preserved when switching slots.
  engine.setName("a", "Kaptan Ali");
  assert.equal(pA.name, "Kaptan Ali");
  assert.equal(engine.selectSlot("a", 7), true);
  assert.equal(pA.slot, 7);
  assert.equal(pA.name, "Kaptan Ali");
  assert.deepEqual({ x: pA.x, z: pA.z }, sector07.spawns[7]);

  // Joining a new player allocates the freed slot 0 and never collides with slot 7.
  engine.join("e");
  assert.equal(players.get("e")!.slot, 0);

  // Occupied slot is rejected cleanly.
  assert.equal(engine.selectSlot("b", 7), false);
  assert.equal(pB.slot, 1);
  assert.equal(pB.name, "OP-02 KİMYAGER");

  // Invalid slots and unknown players are rejected.
  for (const invalid of [-1, 8, 1.5, NaN, Infinity, "4", null, undefined]) {
    assert.equal(engine.selectSlot("b", invalid), false);
  }
  assert.equal(engine.selectSlot("missing", 4), false);

  // Ready players cannot switch slots until unready.
  engine.setReady("b", true);
  assert.equal(engine.selectSlot("b", 4), false);
  assert.equal(pB.slot, 1);
  engine.setReady("b", false);
  assert.equal(engine.selectSlot("b", 4), true);
  assert.equal(pB.slot, 4);
  assert.equal(pB.name, "OP-05 PİLOT");
  assert.deepEqual({ x: pB.x, z: pB.z }, sector07.spawns[4]);

  // Leaving clears custom name tracking so a later rejoin gets fresh default name updates.
  engine.leave("a");
  engine.join("a");
  assert.equal(players.get("a")!.slot, 1);
  assert.equal(engine.selectSlot("a", 6), true);
  assert.equal(players.get("a")!.name, "OP-07 POMPACI");

  // tryStart() preserves every player's chosen slot & spawn and locks selectSlot once started.
  for (const id of players.keys()) engine.setReady(id, true);
  const docs = engine.tryStart(() => 77);
  assert.ok(docs);
  assert.equal(engine.state.phase, "preparation");
  assert.equal(players.get("a")!.slot, 6);
  assert.deepEqual({ x: players.get("a")!.x, z: players.get("a")!.z }, sector07.spawns[6]);
  assert.equal(players.get("b")!.slot, 4);
  assert.deepEqual({ x: players.get("b")!.x, z: players.get("b")!.z }, sector07.spawns[4]);
  assert.equal(engine.selectSlot("b", 7), false);
});

test("Session 2: OP-01 (slot 0) cartFixMult (+25%) unlocks cart in 16 continuous ticks vs 20 baseline", () => {
  // Slot 0 = OP-01 (cartFixMult 1.25), Slot 3 = OP-04 (neutral 1.0)
  const { s, at, run } = startWithSlots([0, 3, 4, 6]);
  at("p0", "cart-west");
  at("p1", "cart-east");
  run(1, { p0: F, p1: F });
  assert.equal(s.cartWestUnlockRemaining, 8);
  assert.equal(s.cartEastUnlockRemaining, 8);

  // Interrupt after 10 ticks -> continuous hold resets.
  run(10, { p0: E, p1: E });
  assert.ok(s.cartWestUnlockRemaining > 0);
  run(1);

  // Hold 15 continuous ticks: OP-01 is at 18.75/20 (still locked), neutral is at 15/20.
  run(15, { p0: E, p1: E });
  assert.ok(s.cartWestUnlockRemaining > 0);
  assert.ok(s.cartEastUnlockRemaining > 0);

  // Tick 16: OP-01 reaches 20.0 -> cart-west unlocks; neutral is still locked on cart-east.
  run(1, { p0: E, p1: E });
  assert.equal(s.cartWestUnlockRemaining, 0);
  assert.ok(s.cartEastUnlockRemaining > 0);

  // Ticks 17..20: neutral finishes at tick 20.
  run(3, { p1: E });
  assert.ok(s.cartEastUnlockRemaining > 0);
  run(1, { p1: E });
  assert.equal(s.cartEastUnlockRemaining, 0);
});

test("Session 2: OP-02 (slot 1) bankChargeMult (+20%) & o2DrainMult (0.85x outside room 06)", () => {
  const op2 = startWithSlots([1, 3, 4, 5]);
  const base = startWithSlots([3, 0, 4, 5]);

  // Bank charge: 1 second (20 ticks)
  op2.at("p0", "bank");
  base.at("p0", "bank");
  op2.run(hz, { p0: E });
  base.run(hz, { p0: E });
  close(base.s.bankChargePercent, 14);
  close(op2.s.bankChargePercent, 14 * getOperatorProfile(1).perk.bankChargeMult);
  close(op2.s.bankChargePercent, 16.8);

  // Personal O2 drain outside Room 06 (in Room 07 at x=16, z=0)
  const chem = op2.player("p0");
  const neutral = op2.player("p1");
  chem.x = 16; chem.z = 0; chem.oxygen = 50;
  neutral.x = -16; neutral.z = 0; neutral.oxygen = 50;

  // Baseline drops 50 -> 49 on tick 58 (0.35 / 20 * 58 = 1.015), OP-02 is still 50 (0.2975 / 20 * 58 = 0.86275).
  op2.run(58);
  assert.equal(neutral.oxygen, 49);
  assert.equal(chem.oxygen, 50);

  // After 10 more ticks (tick 68 total): OP-02 drops 50 -> 49 (0.2975 / 20 * 68 = 1.0115).
  op2.run(10);
  assert.equal(chem.oxygen, 49);
});

test("Session 2: OP-03 (slot 2) lowO2SpeedFloor keeps 0.84x movement speed at oxygen <= 15", () => {
  const { player, run } = startWithSlots([2, 3, 4, 5]);
  const rad = player("p0");
  const neutral = player("p1");
  rad.x = -2; rad.z = 0; rad.oxygen = 15;
  neutral.x = 2; neutral.z = 0; neutral.oxygen = 15;

  const beforeRad = { x: rad.x, z: rad.z };
  const beforeNeutral = { x: neutral.x, z: neutral.z };
  run(1, {
    p0: { moveX: 1, moveZ: 1 },
    p1: { moveX: 1, moveZ: 1 },
  });
  const distRad = Math.hypot(rad.x - beforeRad.x, rad.z - beforeRad.z);
  const distNeutral = Math.hypot(neutral.x - beforeNeutral.x, neutral.z - beforeNeutral.z);
  close(distRad, 0.84 * balance.movement.speedMps / hz);
  close(distNeutral, 0.72 * balance.movement.speedMps / hz);
  assert.ok(distRad > distNeutral);
});

test("Session 2: OP-05 (slot 4) podPrepMult (+25%) accelerates evacuation pod preparation", () => {
  const pilot = startWithSlots([4, 3, 0, 2]);
  const base = startWithSlots([3, 0, 2, 1]);
  pilot.at("p0", "pod");
  base.at("p0", "pod");
  pilot.run(hz, { p0: E });
  base.run(hz, { p0: E });
  close(base.s.podPrepPercent, 12);
  close(pilot.s.podPrepPercent, 12 * 1.25);
  close(pilot.s.podPrepPercent, 15);
});

test("Session 2: OP-06 (slot 5) interactRangeBonusM (+0.35m) & valveTightenMult (+20%)", () => {
  const { s, at, player, run } = startWithSlots([5, 3, 0, 1]);
  const inspector = player("p0");
  const neutral = player("p1");

  // 2.65m from bank (between 2.40m baseline and 2.75m OP-06 reach), clear line of sight inside Room 02.
  at("p0", "bank", 2.65, 0);
  at("p1", "bank", 2.65, 0);
  run(1, { p0: E, p1: E });
  assert.equal(inspector.interactingStationId, "bank");
  assert.equal(neutral.interactingStationId, "");

  // Beyond 2.75m (2.76m) is rejected even for OP-06.
  at("p0", "bank", PHASE1_INTERACT_RADIUS_M + 0.36, 0);
  run(1, { p0: E });
  assert.equal(inspector.interactingStationId, "");

  // Lever also benefits from +0.35m reach.
  at("p0", "lever", 2.65, 0);
  run(1, { p0: E });
  assert.equal(s.hearingInitiatorId, "p0");

  // Valve tighten: OP-06 clears hiss in exactly 50 ticks (60 / 1.2) vs 60 baseline.
  inspector.x = 0; inspector.z = 0; inspector.yaw = 0;
  neutral.x = 0; neutral.z = -1.1; neutral.yaw = 0;
  run(30, { p1: F });
  assert.equal(inspector.valveHissRemaining, 12);
  run(49, { p0: E });
  assert.ok(inspector.valveHissRemaining > 0);
  run(1, { p0: E });
  assert.equal(inspector.valveHissRemaining, 0);
  assert.equal(inspector.valveTightenProgress, 0);
});

test("Session 2: OP-07 (slot 6) pumpRateMult (+20%) & valveTightenMult (+25%)", () => {
  const op7 = startWithSlots([6, 3, 0, 1]);
  const base = startWithSlots([3, 0, 1, 2]);
  op7.s.pumpPressure = base.s.pumpPressure = 50;
  op7.at("p0", "pump");
  base.at("p0", "pump");
  op7.run(hz, { p0: E });
  base.run(hz, { p0: E });
  close(base.s.pumpPressure, 50 + (16 - 0.5));
  close(op7.s.pumpPressure, 50 + (16 * 1.2 - 0.5));

  // Valve tighten: OP-07 helper clears teammate's hiss in exactly 48 ticks (60 / 1.25).
  const helper = op7.player("p0");
  const victim = op7.player("p1");
  const attacker = op7.player("p2");
  victim.x = 0; victim.z = 0; victim.yaw = 0;
  attacker.x = 0; attacker.z = -1.1; attacker.yaw = 0;
  helper.x = 1.0; helper.z = 0; helper.yaw = 0;
  op7.run(30, { p2: F });
  assert.equal(victim.valveHissRemaining, 12);
  op7.run(47, { p0: E });
  assert.ok(victim.valveHissRemaining > 0);
  op7.run(1, { p0: E });
  assert.equal(victim.valveHissRemaining, 0);
  assert.equal(victim.valveTightenProgress, 0);
});

test("Session 2: OP-08 (slot 7) reactorRateMult (+18%) & sledPushMult (+12%)", () => {
  const op8 = startWithSlots([7, 3, 0, 1]);
  const base = startWithSlots([3, 0, 1, 2]);
  op8.s.reactorStability = base.s.reactorStability = 50;
  op8.at("p0", "reactor");
  base.at("p0", "reactor");
  op8.run(hz, { p0: E });
  base.run(hz, { p0: E });
  close(base.s.reactorStability, 50 + (16 - 0.6));
  close(op8.s.reactorStability, 50 + (16 * 1.18 - 0.6));

  // Sled push: OP-08 on cart-west vs neutral OP-04 on cart-east at equal pumpPressure.
  op8.at("p0", "cart-west");
  op8.at("p1", "cart-east");
  op8.run(hz, { p0: E, p1: E });
  close(op8.s.westSledProgress, op8.s.eastSledProgress * 1.12);
});

test("Session 2: BunkerRoom handles selectSlot message and enables authoritative perks in live rooms", t => {
  const room = new BunkerRoom();
  room.autoDispose = false;
  room.roomId = "session2-room";
  room.listing = { updateOne: async () => {} } as unknown as typeof room.listing;
  let step!: () => void;
  room.setSimulationInterval = callback => { step = () => callback!(50); };
  room.onCreate();
  room.setPatchRate(null);
  t.after(() => room.clock.stop());

  const clients = Array.from({ length: 4 }, (_, i) => {
    const sessionId = `c${i}`;
    const replica = new BunkerState();
    const client = {
      sessionId,
      state: ClientState.JOINED,
      send() {},
      raw(bytes: number[]) {
        if (bytes[0] === Protocol.ROOM_STATE_PATCH) replica.decode(bytes.slice(1));
      },
      enqueueRaw() {},
    } as unknown as Client;
    room.clients.push(client);
    room.onJoin(client);
    return {
      sessionId,
      replica,
      player: room.state.players.get(sessionId)!,
      send(type: string, payload?: unknown) {
        room["_onMessage"](client, getMessageBytes.raw(Protocol.ROOM_DATA, type, payload));
      },
    };
  });

  // c0 switches from slot 0 to slot 7 (OP-08 TEKNİSYEN), c1 tries occupied slot 7 (rejected), then picks slot 3 (OP-04).
  clients[0]!.send("selectSlot", { slot: 7 });
  clients[1]!.send("selectSlot", { slot: 7 });
  clients[1]!.send("selectSlot", { slot: 3 });
  assert.equal(clients[0]!.player.slot, 7);
  assert.equal(clients[0]!.player.name, "OP-08 TEKNİSYEN");
  assert.deepEqual({ x: clients[0]!.player.x, z: clients[0]!.player.z }, sector07.spawns[7]);
  // c1 could not take slot 7 or slot 3 (held by c3), so remains on slot 1.
  assert.equal(clients[1]!.player.slot, 1);

  for (const c of clients) c.send("setReady", { ready: true });
  assert.equal(room.state.phase, "preparation");
  assert.equal(clients[0]!.player.slot, 7);

  // Verify BunkerRoom runs with operatorPerks enabled: c0 (OP-08) pushes cart-west 12% faster than c3 (OP-04) on cart-east.
  const cartWest = sector07.stations.find(st => st.id === "cart-west")!;
  const cartEast = sector07.stations.find(st => st.id === "cart-east")!;
  Object.assign(clients[0]!.player, { x: cartWest.x, z: cartWest.z });
  Object.assign(clients[3]!.player, { x: cartEast.x, z: cartEast.z });
  for (let i = 0; i < hz; i++) {
    clients[0]!.send("input", { ...idle, seq: room.state.tick, interact: true });
    clients[3]!.send("input", { ...idle, seq: room.state.tick, interact: true });
    step();
  }
  close(room.state.westSledProgress, room.state.eastSledProgress * 1.12);
});
