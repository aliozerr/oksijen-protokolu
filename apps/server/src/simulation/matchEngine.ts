import {
  QUICK_PING_PRESETS, formatRoomName, type QuickPingEvent,
  balance, barriers, findReachableStation, generatePriorityDocs, getOperatorProfile, getSledColliders,
  HEARING_REQUEST_SECONDS, isBehindTarget, OP_ROSTER, PHASE1_INTERACT_RADIUS_M, rayIntersectsAABB, resolveCircleAABB,
  roomAt, sector07, sledCenterX, SLED_RECOIL_PROGRESS_DROP, stepMovement, tickMs,
  type AABB, type CyclePriorityDoc, type HearingClosedPayload, type HearingVoteOption, type InputPacket,
  type MatchResultPayload, type OperatorPerk, type Point, type SensorLogEntry, type SledSide,
} from "@oksijen/shared";
import { BunkerState, PlayerSchema } from "../schema/BunkerState";

const { hz, inputTimeoutMs } = balance.simulation;
const dt = 1 / hz;
const inputLifetimeTicks = Math.ceil(inputTimeoutMs / tickMs);
const liftTicks = 3 * hz;
const winnerKeys = ["cycleWinner1", "cycleWinner2", "cycleWinner3"] as const;
const { guardrails, sabotage, hearing } = balance;
const requestSeconds = HEARING_REQUEST_SECONDS;
const maxValidYaw = Math.fround(Math.PI) + 1e-4;
const approvalRadius = 3.5;
const sensorCapacity = 40;
const voteOptions = ["dualApproval", "lineProtection", "continue"] as const;
const lever = sector07.stations.find(station => station.id === "lever")!;
const valve = sabotage.tankValveHiss;
const machines = {
  "brake-west": ["westRecoilWarning", sabotage.sledRecoil.warningSeconds],
  "brake-east": ["eastRecoilWarning", sabotage.sledRecoil.warningSeconds],
  reactor: ["reactorBypassRemaining", sabotage.reactorCoolingBypass.seconds],
  pump: ["pumpDivertRemaining", sabotage.pumpPressureDivert.seconds],
  "cart-west": ["cartWestUnlockRemaining", sabotage.cartSteeringUnlock.seconds],
  "cart-east": ["cartEastUnlockRemaining", sabotage.cartSteeringUnlock.seconds],
  "air-A": ["airlockADelayRemaining", sabotage.airlockPressureDelay.seconds],
  "air-B": ["airlockBDelayRemaining", sabotage.airlockPressureDelay.seconds],
  bus: ["powerBusRerouteRemaining", sabotage.powerBusReroute.seconds],
} as const;
const machineTimers = Object.values(machines).map(([timer]) => timer);
const stations = sector07.stations.filter(({ id }) => id in machines || id.startsWith("fuse-")
  || id === "bank" || id === "pod");

// Keep published seconds on the tick grid, including the exact expiry edge.
const countdown = (seconds: number) => Math.max(0, Math.round(seconds * hz) - 1) / hz;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const reachable = (a: Point, b: Point) => !barriers.some(box => rayIntersectsAABB(a, b, box));

type Station = typeof stations[number];
type WorkerPerkKey = "reactorRateMult" | "pumpRateMult" | "bankChargeMult" | "podPrepMult" | "sledPushMult";

function defaultOperatorName(slot: number): string {
  const profile = getOperatorProfile(slot);
  return `${profile.code} ${profile.name}`;
}

export interface MatchEngineOptions {
  /** Enable authoritative OP_ROSTER specialty perks (true in live BunkerRoom matches; false by default for baseline unit tests). */
  operatorPerks?: boolean;
  onPing?: (event: QuickPingEvent) => void;
}

function isInput(value: unknown): value is InputPacket {
  if (typeof value !== "object" || value === null) return false;
  const packet = value as Partial<InputPacket>;
  return typeof packet.seq === "number" && Number.isSafeInteger(packet.seq) && packet.seq >= 0
    && typeof packet.moveX === "number" && Math.abs(packet.moveX) <= 1
    && typeof packet.moveZ === "number" && Math.abs(packet.moveZ) <= 1
    && typeof packet.yaw === "number" && Number.isFinite(packet.yaw) && Math.abs(packet.yaw) <= maxValidYaw
    && typeof packet.interact === "boolean"
    && (packet.sabotage === undefined || typeof packet.sabotage === "boolean");
}

// The wire format is uint8. Carry fractions privately so a positive supply never reads zero.
class OxygenGauge {
  private fraction = 0;

  change(current: number, delta: number, floor: number): number {
    const amount = Math.min(100, Math.max(floor, current + this.fraction + delta));
    // Ignore sub-tick rounding noise after repeated 0.4% valve drains.
    const visible = Math.max(floor, Math.ceil(amount - 1e-10));
    this.fraction = amount - visible;
    return visible;
  }
}

interface Participant {
  doc: CyclePriorityDoc;
  player: PlayerSchema;
  oxygen: OxygenGauge;
  lastStressTick: number;
}

/** Fixed-step simulation. Only state is replicated. The room supplies entropy at kickoff. */
export class MatchEngine {
  readonly state = new BunkerState();
  private readonly inputs = new Map<string, { packet: InputPacket; receivedAt: number }>();
  // Keep the original roster for scoring, even when a client disconnects.
  private readonly roster = new Map<string, Participant>();
  private readonly cooldownUntil = new Map<string, number>();
  private readonly loosening = new Map<PlayerSchema, PlayerSchema>();
  private readonly relockTicks = new Map<string, number>();
  private readonly valveTightenTicks = new Map<PlayerSchema, number>();
  private readonly bots = new Set<string>();
  private readonly customNames = new Set<string>();
  private readonly operatorPerksEnabled: boolean;
  private bunker = new OxygenGauge();
  private matchSeed = 0;
  private remainingTicks = 0;
  // Match time includes hearings. World time drives machinery and stress sampling.
  private worldTick = 0;
  private readonly entries: SensorLogEntry[] = [];
  private sensorWrites = 0;

  private readonly pingTicks = new Map<string, number>();
  private pingSeq = 0;
  private nextBotPing = 0;
  private botPingContext = "";
  private sabotageCycle = 0;
  private sabotageCandidate = "";
  private readonly refilling = new Set<string>();
  private readonly upkeep = new Set<string>();

  constructor(
    private readonly onHearingClosed?: (result: HearingClosedPayload) => void,
    private readonly options: MatchEngineOptions = {},
  ) {
    this.operatorPerksEnabled = Boolean(options.operatorPerks);
  }

  sendPing(id: string, kind: unknown): QuickPingEvent | null {
    const s = this.state;
    const player = s.players.get(id);
    const preset = QUICK_PING_PRESETS.find(item => item.kind === kind);
    if (!player || !preset || s.phase === "lobby" || s.phase === "result"
      || s.tick - (this.pingTicks.get(id) ?? -Infinity) < 3 * hz) return null;
    const room = roomAt(player);
    const event: QuickPingEvent = {
      id: `${s.tick}-${id}-${++this.pingSeq}`, playerId: id, slot: player.slot,
      senderName: player.name, kind: preset.kind, roomId: room?.id ?? "corridor",
      roomName: room ? formatRoomName(room.id) : "Koridor", x: player.x, z: player.z, tick: s.tick,
    };
    this.pingTicks.set(id, s.tick);
    this.options.onPing?.(event);
    return event;
  }

  private perkFor(player: PlayerSchema): OperatorPerk | undefined {
    return this.operatorPerksEnabled ? getOperatorProfile(player.slot).perk : undefined;
  }

  private stationAt(player: PlayerSchema): Station | undefined {
    const bonus = this.perkFor(player)?.interactRangeBonusM ?? 0;
    const s = this.state;
    return findReachableStation(player, PHASE1_INTERACT_RADIUS_M + bonus, stations, s.phase === "evacuation" ? undefined : {
      west: s.westSledProgress, east: s.eastSledProgress,
      winner: s.phase === "race" ? s[winnerKeys[s.cycle - 1]!] : undefined,
    });
  }

  get sensorLogRevision(): number {
    return this.sensorWrites;
  }

  /** Snapshot in chronological order, independent of the ring's write position. */
  get sensorLog(): SensorLogEntry[] {
    if (this.entries.length < sensorCapacity) return this.entries.slice();
    const oldest = this.sensorWrites % sensorCapacity;
    return this.entries.slice(oldest).concat(this.entries.slice(0, oldest));
  }

  private record(event: SensorLogEntry): void {
    this.entries[this.sensorWrites % sensorCapacity] = event;
    this.sensorWrites++;
    this.state.sensorLogCount = this.entries.length;
  }

  join(id: string): void {
    const { phase, players } = this.state;
    if (phase !== "lobby" || !id || players.has(id) || players.size >= balance.players.max) {
      throw new Error("Roster unavailable");
    }
    const used = new Set(Array.from(players.values(), p => p.slot));
    const slot = OP_ROSTER.findIndex(p => !used.has(p.slot));
    players.set(id, new PlayerSchema(slot));
    if (!this.state.hostId) this.state.hostId = id;
  }

  leave(id: string): void {
    const player = this.state.players.get(id);
    if (!player) return;
    if (player.carryingFuseStationId) this.returnFuse();
    for (const [actor, target] of this.loosening) {
      if (actor === player || target === player) this.resetLoosening(actor);
    }
    this.inputs.delete(id);
    this.customNames.delete(id);
    this.valveTightenTicks.delete(player);
    this.state.players.delete(id);
    this.bots.delete(id);
    if (id === this.state.hostId) {
      this.state.hostId = [...this.state.players.keys()].find(key => !this.bots.has(key)) ?? "";
      if (!this.state.hostId) this.removeBots();
    }
    this.countFaults();
    if (id === this.state.hearingInitiatorId || this.state.players.size < hearing.operatorsRequired) {
      this.clearRequest();
    }
    if (this.state.phase === "hearing") this.checkVotes();
  }

  setName(id: string, name: unknown): void {
    const player = this.state.players.get(id);
    if (!player || this.state.phase !== "lobby" || typeof name !== "string") return;
    const clean = name.normalize("NFC").replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ +/g, " ").trim();
    const chars = Array.from(clean).slice(0, 16);
    if (chars.length >= 2) {
      player.name = chars.join("").trim();
      this.customNames.add(id);
    }
  }

  selectSlot(id: string, requestedSlot: unknown): boolean {
    if (this.state.phase !== "lobby") return false;
    if (typeof requestedSlot !== "number" || !Number.isInteger(requestedSlot)
      || requestedSlot < 0 || requestedSlot >= balance.players.max) return false;
    const player = this.state.players.get(id);
    if (!player || player.ready) return false;
    if (player.slot === requestedSlot) return true;
    for (const [otherId, other] of this.state.players) {
      if (otherId !== id && other.slot === requestedSlot) return false;
    }
    const oldSlot = player.slot;
    const oldProfile = getOperatorProfile(oldSlot);
    if (!this.customNames.has(id)
      || player.name === defaultOperatorName(oldSlot)
      || player.name === oldProfile.name) {
      player.name = defaultOperatorName(requestedSlot);
    }
    const spawn = sector07.spawns[requestedSlot]!;
    player.slot = requestedSlot;
    player.x = spawn.x;
    player.z = spawn.z;
    return true;
  }

  setReady(id: string, ready: unknown): void {
    const player = this.state.players.get(id);
    if (player && this.state.phase === "lobby" && typeof ready === "boolean") player.ready = ready;
  }

  tryStart(nextSeed: () => number): CyclePriorityDoc[] | undefined {
    const { players, phase } = this.state;
    if (phase !== "lobby" || players.size < balance.players.min
      || !Array.from(players.values()).every(p => p.ready)) return;

    return this.start(nextSeed());
  }

  startByHost(requesterId: string, nextSeed: () => number): CyclePriorityDoc[] | null {
    const { phase, hostId, players } = this.state;
    if (phase !== "lobby" || requesterId !== hostId || !players.has(requesterId)) return null;

    const seed = nextSeed();
    for (let i = 1; players.size < balance.players.min; i++) {
      const id = `bot-${i}`;
      if (players.has(id)) continue;
      this.join(id);
      this.bots.add(id);
    }
    return this.start(seed);
  }

  private removeBots(): void {
    for (const id of this.bots) {
      this.leave(id);
      this.roster.delete(id);
    }
  }

  private start(seed: number): CyclePriorityDoc[] {
    const { players } = this.state;
    this.matchSeed = seed;
    const docs = generatePriorityDocs([...players.keys()], this.matchSeed);
    for (const doc of docs) {
      const player = players.get(doc.playerId)!;
      this.roster.set(doc.playerId, { doc, player, oxygen: new OxygenGauge(), lastStressTick: -Infinity });
    }
    // Invalidate held lobby controls without accepting their sequence numbers again.
    for (const input of this.inputs.values()) input.receivedAt = -inputLifetimeTicks;
    this.pingTicks.clear();
    this.nextBotPing = this.sabotageCycle = 0;
    this.botPingContext = "";
    this.refilling.clear();
    this.upkeep.clear();
    this.state.tick = 0;
    this.beginCycle(1);
    return docs;
  }

  rematch(id: string): boolean {
    const s = this.state;
    if (s.phase !== "result" || !s.players.has(id) || this.bots.has(id)) return false;
    this.removeBots();
    this.roster.clear();
    this.inputs.clear();
    this.cooldownUntil.clear();
    this.loosening.clear();
    this.relockTicks.clear();
    this.valveTightenTicks.clear();
    this.bunker = new OxygenGauge();
    this.matchSeed = this.remainingTicks = this.worldTick = 0;
    this.entries.length = this.sensorWrites = 0;
    // Preserve Colyseus object identities and each connected operator's slot and name.
    const { players, roomCode, hostId, ...defaults } = new BunkerState().toJSON();
    s.assign(defaults);
    for (const player of s.players.values()) {
      player.assign({ ...new PlayerSchema(player.slot).toJSON(), name: player.name });
    }
    return true;
  }

  input(id: string, packet: unknown): void {
    if (this.state.phase === "result" || !this.state.players.has(id) || !isInput(packet)) return;
    const previous = this.inputs.get(id);
    if (previous && previous.packet.seq >= packet.seq) return;
    // Keep sequence protection but never queue controls for after the hearing.
    const receivedAt = this.state.phase === "hearing" ? -inputLifetimeTicks : this.state.tick;
    const normalizedYaw = Math.max(-Math.PI, Math.min(Math.PI, packet.yaw));
    // Preserve one-shot interact/sabotage pulses if a follow-up release packet lands in the same tick.
    const sameTick = Boolean(previous && receivedAt === this.state.tick && previous.receivedAt === this.state.tick);
    const interact = packet.interact || (sameTick && previous!.packet.interact);
    const sabotage = Boolean(packet.sabotage) || (sameTick && Boolean(previous!.packet.sabotage));
    this.inputs.set(id, {
      packet: {
        ...packet,
        yaw: normalizedYaw,
        interact,
        ...(packet.sabotage !== undefined || sabotage ? { sabotage } : {}),
      },
      receivedAt,
    });
  }

  private syncCooldownStations(): void {
    const active: string[] = [];
    for (const [stationId, until] of this.cooldownUntil) {
      if (until > this.worldTick) active.push(stationId);
      else this.cooldownUntil.delete(stationId);
    }
    active.sort();
    this.state.cooldownStations = active.join(",");
  }

  private hearingAvailable(): boolean {
    const s = this.state;
    return s.phase === "preparation" && s.players.size >= hearing.operatorsRequired
      && s.hearingsUsed < hearing.maxPerMatch && !s.hearingCooldownRemaining;
  }

  private clearRequest(): void {
    this.state.hearingInitiatorId = "";
    this.state.hearingRequestRemaining = 0;
  }

  private pullLever(id: string, player: PlayerSchema): void {
    const s = this.state;
    const interactRadius = PHASE1_INTERACT_RADIUS_M + (this.perkFor(player)?.interactRangeBonusM ?? 0);
    if (!this.hearingAvailable() || s.hearingRequestRemaining
      || this.inputs.get(id)?.receivedAt !== s.tick - 1
      || distance(player, lever) > interactRadius || !reachable(player, lever)) return;
    for (const target of s.players.values()) {
      if (target.valveHissRemaining && distance(player, target) <= valve.reachM && reachable(player, target)) return;
    }
    player.interactingStationId = lever.id;
    s.hearingInitiatorId = id;
    s.hearingRequestRemaining = requestSeconds;
  }

  confirmHearing(id: string): boolean {
    const s = this.state;
    if (!this.hearingAvailable() || !s.hearingRequestRemaining || id === s.hearingInitiatorId
      || !s.players.has(id) || !s.players.has(s.hearingInitiatorId)) return false;
    this.clearRequest();
    s.phase = "hearing";
    s.hearingsUsed++;
    s.hearingRemainingSeconds = hearing.durationSeconds;
    for (const player of s.players.values()) player.hearingVote = "";
    for (const input of this.inputs.values()) input.receivedAt = -inputLifetimeTicks;
    return true;
  }

  castVote(id: string, option: unknown): boolean {
    const player = this.state.players.get(id);
    if (this.state.phase !== "hearing" || !player
      || (option !== "dualApproval" && option !== "lineProtection" && option !== "continue")) return false;
    player.hearingVote = option;
    this.checkVotes();
    return true;
  }

  private checkVotes(): void {
    const s = this.state;
    const counts = { dualApproval: 0, lineProtection: 0, continue: 0 };
    for (const { hearingVote } of s.players.values()) {
      if (hearingVote) counts[hearingVote]++;
      else if (s.hearingRemainingSeconds) return;
    }
    const highest = Math.max(...Object.values(counts));
    const winners = voteOptions.filter(option => counts[option] === highest);
    const outcome = winners.length === 1 ? winners[0]! : "continue";
    let durationSeconds = 0;
    if (outcome === "dualApproval") {
      durationSeconds = s.dualApprovalRemaining = hearing.dualApprovalSeconds;
    } else if (outcome === "lineProtection") {
      durationSeconds = s.lineProtectionRemaining = hearing.lineProtectionSeconds;
      s.cartWestUnlockRemaining = s.cartEastUnlockRemaining = 0;
      s.westRecoilWarning = s.eastRecoilWarning = 0;
      this.relockTicks.clear();
      this.countFaults();
    }
    s.hearingLastOutcome = outcome;
    s.hearingRemainingSeconds = 0;
    s.hearingCooldownRemaining = hearing.gapSeconds;
    for (const player of s.players.values()) player.hearingVote = "";
    s.phase = "preparation";
    this.onHearingClosed?.({ outcome, counts, durationSeconds });
  }

  /** Advance exactly one 50 ms step. A result is returned only on the terminal edge. */
  step(): MatchResultPayload | undefined {
    const s = this.state;
    if (s.phase === "result") return;
    if (s.phase === "hearing") {
      s.tick++;
      s.hearingRemainingSeconds = countdown(s.hearingRemainingSeconds);
      if (!s.hearingRemainingSeconds) this.checkVotes();
      else if (s.hearingRemainingSeconds <= hearing.durationSeconds - 3) {
        for (const id of this.bots) {
          if (!s.players.get(id)!.hearingVote) this.castVote(id, "continue");
        }
      }
      return;
    }
    if (this.bots.size) this.driveBots();
    const sleds = this.liveSleds();
    const result = this.stepWorld(sleds);
    // Recoil, lift entry/exit and cycle resets can all move a hull in one tick.
    const updated = this.liveSleds();
    if (updated.some((box, i) => box.x !== sleds[i]!.x)) {
      for (const [id, player] of s.players) {
        if (player.boarded) continue;
        if (!updated.some(box => resolveCircleAABB(player, balance.movement.radiusM, box) !== player)) continue;
        const next = stepMovement(player, { moveX: 0, moveZ: 0 }, [], updated);
        this.recordTransition(id, player, next);
        player.x = next.x;
        player.z = next.z;
      }
    }
    return result;
  }

  private botTarget(id: string): Point {
    const s = this.state;
    if (id === "cart-west") return { x: sledCenterX("west", s.westSledProgress), z: -1.35 };
    if (id === "cart-east") return { x: sledCenterX("east", s.eastSledProgress), z: -1.35 };
    return stations.find(station => station.id === id)!;
  }

  // Route through the open rail lane, north doorways and the central pod entrance.
  private waypoint(p: Point, goal: Point): Point {
    const lane = -1.35;
    const door = (x: number) => Math.sign(x) * (Math.abs(x) > 10.5 ? 16 : 4.8);
    if (p.z < -5.4) {
      if (goal.z < -6 && Math.abs(door(p.x) - door(goal.x)) < 1) return goal;
      return { x: door(p.x), z: lane };
    }
    // Clear the window jambs before turning across a rail.
    if (p.z < -1.55 && (goal.z >= -6 || Math.abs(p.x - door(goal.x)) >= 0.35)) {
      return { x: p.x, z: lane };
    }
    if (p.z > 5 || goal.z > 5) {
      if (p.z > 10.6 && goal.z > 5) {
        return Math.abs(goal.x - p.x) > 1 ? { x: goal.x, z: 11.6 } : goal;
      }
      if (p.z > 5 && Math.abs(p.x) > 1) return { x: 0, z: 11.6 };
      if (p.z > 2 && goal.z <= 5) return { x: 0, z: lane };
      if (goal.z > 5 && Math.abs(p.x) < 0.6) return { x: 0, z: 11.6 };
      if (goal.z > 5) return { x: 0, z: lane };
    }
    if (goal.z < -6) {
      const x = door(goal.x);
      if (Math.abs(p.x - x) < 0.35) return { x, z: goal.z };
      return { x, z: lane };
    }
    return goal;
  }

  private driveBots(): void {
    const s = this.state;
    const jobs = new Map<string, string>();
    const assign = (target: string) => {
      const goal = this.botTarget(target);
      let best = Infinity, chosen = "";
      for (const id of this.bots) {
        const p = s.players.get(id)!;
        if (p.boarded || jobs.has(id)) continue;
        // Airlock consoles are approached from the south, beyond the delayed gate.
        const cost = goal.z > 5 && p.z < 10.5
          ? distance(p, { x: 0, z: 10.5 }) + Math.abs(goal.x) : distance(p, goal);
        if (cost < best) { best = cost; chosen = id; }
      }
      if (chosen) jobs.set(chosen, target);
      return chosen;
    };
    const evacuating = s.phase === "evacuation";
    for (const id of this.bots) {
      const p = s.players.get(id)!;
      if (p.oxygen <= 35) this.refilling.add(id);
      if (p.oxygen >= 85) this.refilling.delete(id);
      if (evacuating) jobs.set(id, "pod");
      else if (p.valveHissRemaining) jobs.set(id, "valve");
      else if (this.refilling.has(id)) jobs.set(id, "bank");
    }
    let reporter = "";
    if (!evacuating) {
      for (const target of ["reactor", "pump", "bus", "cart-west", "cart-east", "air-A", "air-B"] as const) {
        if (s[machines[target][0]] > 0) {
          const worker = assign(target);
          reporter ||= worker;
        }
      }
      // Finish a maintenance visit before returning to the sled.
      for (const [target, value, threshold] of [
        ["reactor", s.reactorStability, 70], ["bank", s.oxygenLevel, 55], ["pump", s.pumpPressure, 70],
      ] as const) {
        if (value < threshold) this.upkeep.add(target);
        if (value >= threshold + 18) this.upkeep.delete(target);
        if (!this.upkeep.has(target) || [...jobs.values()].includes(target)) continue;
        if (target !== "bank" || s.bankChargePercent < 100 || s.oxygenLevel < 55) assign(target);
      }
    }
    const context = evacuating ? "pod" : s.reactorBypassRemaining || s.blackoutActive ? "fault" : "";
    if (context && context !== this.botPingContext && s.tick >= this.nextBotPing) {
      const sender = reporter || this.bots.values().next().value;
      if (sender && this.sendPing(sender, context)) this.nextBotPing = s.tick + 18 * hz;
    }
    this.botPingContext = context;

    for (const id of this.bots) {
      const { player, doc } = this.roster.get(id)!;
      if (player.boarded) continue;
      const side = doc.priorities[s.cycle - 1]!;
      const lead = (s.westSledProgress - s.eastSledProgress) * (side === "west" ? 1 : -1);
      const station = this.stationAt(player)?.id;
      const rival = side === "west" ? "cart-east" : "cart-west";
      const opportunity = !jobs.has(id) && s.phase === "preparation" && this.sabotageCycle !== s.cycle
        && lead <= -20 && player.overrideSealsLeft > 0 && s.oxygenLevel >= 65
        && !s.activeFaultCount && !s.lineProtectionRemaining && !s.dualApprovalRemaining
        && (this.cooldownUntil.get(rival) ?? 0) <= this.worldTick;
      // A bot leaving the pump must actually reach the rival cart before spending a seal.
      if (opportunity && station === "pump" && !this.sabotageCandidate) this.sabotageCandidate = id;
      if (!opportunity && this.sabotageCandidate === id) this.sabotageCandidate = "";
      const sabotage = opportunity && station === rival;
      if (sabotage) {
        this.sabotageCycle = s.cycle;
        this.sabotageCandidate = "";
      }
      const target = jobs.get(id) ?? (this.sabotageCandidate === id ? rival
        : lead > 0 && s.podPrepPercent < 100 ? "pod" : `cart-${side}`);
      const interact = !sabotage && (target === "valve" || station === target);
      const next = interact || sabotage ? player : this.waypoint(player, this.botTarget(target));
      const dx = next.x - player.x, dz = next.z - player.z;
      const scale = Math.max(balance.movement.speedMps * dt, Math.hypot(dx, dz));
      this.input(id, { seq: s.tick, moveX: dx / scale, moveZ: dz / scale,
        yaw: Math.atan2(dx, dz), interact, sabotage });
    }
  }

  private liveSleds(): AABB[] {
    const s = this.state;
    const winner = s.phase === "race" ? s[winnerKeys[s.cycle - 1]!] : undefined;
    return getSledColliders(s.westSledProgress, s.eastSledProgress, winner);
  }

  private stepWorld(sleds: readonly AABB[]): MatchResultPayload | undefined {
    const s = this.state;
    if (s.phase !== "lobby" && s.oxygenLevel <= 0) return this.finish("collapsed");
    if (s.phase === "evacuation" && !s.evacuationImmunityActive
      && this.remainingTicks - 1 <= guardrails.evacuationImmunitySeconds * hz) {
      s.evacuationImmunityActive = true;
      this.clearFaults();
    }
    s.tick++;
    if (s.phase !== "lobby") {
      this.worldTick++;
      this.syncCooldownStations();
      s.hearingCooldownRemaining = countdown(s.hearingCooldownRemaining);
      s.dualApprovalRemaining = countdown(s.dualApprovalRemaining);
      s.lineProtectionRemaining = countdown(s.lineProtectionRemaining);
      if (s.hearingRequestRemaining) {
        s.hearingRequestRemaining = countdown(s.hearingRequestRemaining);
        if (!s.hearingRequestRemaining) this.clearRequest();
      }
    }
    this.move(sleds);
    if (s.phase === "lobby") return;

    this.countermeasures();
    this.updateSystems();
    this.advanceFaults();
    this.setTimer(this.remainingTicks - 1);
    if (s.oxygenLevel <= 0) return this.finish("collapsed");
    if ((s.phase === "preparation" || s.phase === "evacuation") && !s.evacuationImmunityActive) {
      this.applyOverrides();
    }

    if (s.phase === "evacuation") {
      const boarded = Array.from(s.players.values()).filter(p => p.boarded).length;
      const canLaunch = s.podReady && boarded > 0;
      if (canLaunch && boarded === s.players.size) return this.finish("evacuated");
      if (!this.remainingTicks) return this.finish(canLaunch ? "evacuated" : "collapsed");
      return;
    }

    if (s.phase === "preparation") this.advanceSleds();
    if (!this.remainingTicks) {
      if (s.cycle < balance.match.cycles) this.beginCycle(s.cycle + 1);
      else {
        s.phase = "evacuation";
        this.resetOverrides();
        this.setTimer(balance.match.evacuationSeconds * hz);
      }
      this.clearInteractions();
    }
  }

  private beginCycle(cycle: number): void {
    const s = this.state;
    s.phase = "preparation";
    this.sabotageCandidate = "";
    s.cycle = cycle;
    s.westSledProgress = s.eastSledProgress = s.bankChargePercent = 0;
    this.resetOverrides();
    this.setTimer(balance.match.cycleSeconds * hz);
  }

  private setTimer(ticks: number): void {
    this.remainingTicks = ticks;
    this.state.phaseRemainingSeconds = ticks / hz;
  }

  private clearInteractions(): void {
    for (const p of this.state.players.values()) {
      p.interactingStationId = p.brakingSide = "";
      this.resetLoosening(p);
    }
  }

  private resetOverrides(): void {
    const s = this.state;
    s.westRecoilWarning = s.eastRecoilWarning = 0;
    s.westRecoilUsedThisCycle = s.eastRecoilUsedThisCycle = false;
    for (const p of s.players.values()) p.overrideSealsLeft = guardrails.overrideSealsPerPlayerPerCycle;
    this.countFaults();
  }

  private currentInput(id: string): InputPacket | undefined {
    const pending = this.inputs.get(id);
    return pending && this.state.tick - pending.receivedAt <= inputLifetimeTicks ? pending.packet : undefined;
  }

  private move(sleds: readonly AABB[]): void {
    const { players, phase } = this.state;
    const locks = sector07.airlocks.filter(lock => lock.id === "A"
      ? this.state.airlockADelayRemaining : this.state.airlockBDelayRemaining);
    const peers = Array.from(players.values()).filter(p => !p.boarded);
    // Evaluate every push against the same positions before committing any movement.
    const moves = Array.from(players.entries(), ([id, player]) => {
      if (player.boarded) return;
      const input = this.currentInput(id);
      let { moveX, moveZ } = input ?? { moveX: 0, moveZ: 0 };
      if (player.oxygen <= 15) {
        const floor = this.perkFor(player)?.lowO2SpeedFloor ?? 0.72;
        const scale = floor / Math.max(1, Math.hypot(moveX, moveZ));
        moveX *= scale;
        moveZ *= scale;
      }
      // Offset the pressure gate by one radius so the operator's center stops
      // at the threshold from either side, even if the lock just activated.
      const extras = locks.length ? [...sleds, ...locks.map(lock => ({
        x: lock.x, width: lock.width, depth: 0.002,
        z: lock.z + (player.z < lock.z ? 1 : -1) * balance.movement.radiusM,
      }))] : sleds;
      const next = stepMovement(player, { moveX, moveZ }, peers, extras);
      return { id, player, next, input };
    });
    for (const move of moves) {
      if (!move) continue;
      const { player, next, input } = move;
      if (phase !== "lobby") this.recordTransition(move.id, player, next);
      player.x = next.x;
      player.z = next.z;
      player.yaw = input?.yaw ?? player.yaw;
      player.interactingStationId = player.brakingSide = "";
      if (!input?.interact || phase === "lobby") continue;
      const id = this.stationAt(player)?.id;
      if (!id) {
        this.pullLever(move.id, player);
        continue;
      }
      if ((id.startsWith("cart-") || id === "pod") && phase === "race") continue;
      player.interactingStationId = id;
      if (id === "brake-west") player.brakingSide = "west";
      if (id === "brake-east") player.brakingSide = "east";
    }
  }

  private recordTransition(playerId: string, from: Point, to: Point): void {
    const previous = roomAt(from)?.id;
    const roomId = roomAt(to)?.id;
    if (!previous || !roomId || previous === roomId) return;
    const links = sector07.doors.filter(d => d.rooms.includes(previous) && d.rooms.includes(roomId));
    const doors = links.length ? links : sector07.doors;
    const nearest = doors.reduce((a, b) => distance(a, to) <= distance(b, to) ? a : b);
    this.record({ tick: this.state.tick, roomId, kind: "doorTransition", doorId: nearest.id, playerId });
  }

  private workers(id: string): number {
    let count = 0;
    for (const p of this.state.players.values()) if (p.interactingStationId === id) count++;
    return count;
  }

  private workerPower(id: string, multKey: WorkerPerkKey): number {
    let total = 0;
    for (const p of this.state.players.values()) {
      if (p.interactingStationId !== id) continue;
      total += this.perkFor(p)?.[multKey] ?? 1;
    }
    return total;
  }

  private countFaults(): void {
    const s = this.state;
    let count = Number(s.blackoutActive);
    for (const timer of machineTimers) if (s[timer] > 0) count++;
    for (const p of s.players.values()) if (p.valveHissRemaining > 0) count++;
    s.activeFaultCount = count;
  }

  private clearFaults(): void {
    const s = this.state;
    for (const timer of machineTimers) s[timer] = 0;
    this.relockTicks.clear();
    this.valveTightenTicks.clear();
    this.returnFuse();
    for (const p of s.players.values()) {
      this.resetLoosening(p);
      p.valveTightenProgress = p.valveHissRemaining = 0;
    }
    s.activeFaultCount = 0;
  }

  private returnFuse(): void {
    const s = this.state;
    for (const p of s.players.values()) p.carryingFuseStationId = "";
    s.blackoutActive = s.missingFuseRadarVisible = false;
    s.missingFuseStationId = "";
    s.missingFuseElapsed = s.missingFuseRadarX = s.missingFuseRadarZ = 0;
  }

  private advanceFaults(): void {
    const s = this.state;
    for (const timer of machineTimers) {
      if (!s[timer]) continue;
      s[timer] = countdown(s[timer]);
      if (s[timer] || s.phase === "race") continue;
      if (timer === "westRecoilWarning" && !this.workers("brake-west")) {
        s.westSledProgress = Math.max(0, s.westSledProgress - SLED_RECOIL_PROGRESS_DROP);
      }
      if (timer === "eastRecoilWarning" && !this.workers("brake-east")) {
        s.eastSledProgress = Math.max(0, s.eastSledProgress - SLED_RECOIL_PROGRESS_DROP);
      }
    }
    if (s.blackoutActive) {
      const fuse = sabotage.fusePull;
      const carrier = Array.from(s.players.values()).find(p => p.carryingFuseStationId);
      s.missingFuseElapsed = (Math.round(s.missingFuseElapsed * hz) + 1) / hz;
      if (!carrier || carrier.boarded ||
        s.missingFuseElapsed >= Math.min(fuse.returnSeconds, guardrails.criticalItemReturnSeconds)) {
        this.returnFuse();
      } else if (s.missingFuseElapsed >= fuse.radarPingSeconds) {
        s.missingFuseRadarVisible = true;
        s.missingFuseRadarX = carrier.x;
        s.missingFuseRadarZ = carrier.z;
      }
    }
    this.countFaults();
  }

  private countermeasures(): void {
    const s = this.state;
    for (const p of s.players.values()) {
      const id = p.interactingStationId;
      if (id && id === p.carryingFuseStationId) this.returnFuse();
      if (id === "reactor") s.reactorBypassRemaining = 0;
      if (id === "pump") s.pumpDivertRemaining = 0;
      if (id === "bus") s.powerBusRerouteRemaining = 0;
      if (id === "air-A") s.airlockADelayRemaining = 0;
      if (id === "air-B") s.airlockBDelayRemaining = 0;
    }
    for (const cart of ["cart-west", "cart-east"] as const) {
      const [timer] = machines[cart];
      let fixMult = 0;
      if (s[timer]) {
        for (const p of s.players.values()) {
          if (p.interactingStationId === cart) {
            fixMult = Math.max(fixMult, this.perkFor(p)?.cartFixMult ?? 1);
          }
        }
      }
      const held = fixMult > 0 ? (this.relockTicks.get(cart) ?? 0) + fixMult : 0;
      if (held >= hz - 1e-9) s[timer] = 0;
      this.relockTicks.set(cart, s[timer] ? held : 0);
    }
  }

  private resetLoosening(actor: PlayerSchema): void {
    this.loosening.delete(actor);
    actor.valveLoosenProgress = 0;
  }

  private loosenValve(actor: PlayerSchema): boolean {
    let target = this.loosening.get(actor);
    const eligible = (p: PlayerSchema) => !p.boarded && !p.valveHissRemaining
      && isBehindTarget(actor, p, valve.reachM, valve.rearArcDegrees) && reachable(actor, p);
    if (target && !eligible(target)) {
      this.resetLoosening(actor);
      return false;
    }
    if (!target) {
      target = Array.from(this.state.players.values()).find(eligible);
      if (!target) return false;
      this.loosening.set(actor, target);
    }
    const duration = valve.behindSeconds * hz;
    const ticks = Math.round(actor.valveLoosenProgress * duration) + 1;
    if (ticks < duration) {
      actor.valveLoosenProgress = ticks / duration;
      return false;
    }
    target.valveHissRemaining = Math.min(valve.maxSeconds, guardrails.maxCriticalLockoutSeconds);
    const roomId = roomAt(target)?.id;
    if (roomId) {
      this.record({ tick: this.state.tick, roomId, kind: "pressureDrop", deltaKpa: -12 });
      for (const [id, player] of this.state.players) {
        if (player === target) this.recordStress(id, true);
      }
    }
    this.resetLoosening(actor);
    return true;
  }

  private recordStress(playerId: string, hissStarted = false): void {
    const participant = this.roster.get(playerId)!;
    const { player, lastStressTick } = participant;
    if (!hissStarted && (player.oxygen >= 50 || this.worldTick - lastStressTick < 10 * hz)) return;
    const roomId = roomAt(player)?.id;
    if (!roomId) return;
    participant.lastStressTick = this.worldTick;
    const pulseBpm = hissStarted ? 146 : 128 + Math.round((50 - player.oxygen) * 0.36);
    this.record({ tick: this.state.tick, roomId, kind: "biometricStress", playerId, pulseBpm });
  }

  private sabotageStation(actor: PlayerSchema, station: Station): boolean {
    const s = this.state;
    const { id, roomId } = station;
    if (id === "bank" || (this.cooldownUntil.get(id) ?? 0) > this.worldTick) return false;
    if (s.lineProtectionRemaining && (id.startsWith("brake-") || id.startsWith("cart-"))) return false;
    if (s.dualApprovalRemaining && !Array.from(s.players.values()).some(other =>
      other !== actor && !other.boarded && distance(other, station) <= approvalRadius)) return false;
    if (id.startsWith("fuse-")) {
      if (s.blackoutActive) return false;
      s.blackoutActive = true;
      s.missingFuseStationId = actor.carryingFuseStationId = id;
      s.missingFuseElapsed = 0;
    } else {
      if (!(id in machines)) return false;
      const [timer, seconds] = machines[id as keyof typeof machines];
      if (s[timer] > 0) return false;
      if (id === "brake-west") {
        if (s.westRecoilUsedThisCycle) return false;
        s.westRecoilUsedThisCycle = true;
      }
      if (id === "brake-east") {
        if (s.eastRecoilUsedThisCycle) return false;
        s.eastRecoilUsedThisCycle = true;
      }
      s[timer] = Math.min(seconds, guardrails.maxCriticalLockoutSeconds);
    }
    this.cooldownUntil.set(id, this.worldTick + guardrails.machineCooldownSeconds * hz);
    this.syncCooldownStations();
    this.record({ tick: s.tick, roomId, kind: "overrideZone", stationId: id });
    if (id.startsWith("brake-") || id.startsWith("air-")) {
      this.record({ tick: s.tick, roomId, kind: "pressureDrop", deltaKpa: id.startsWith("brake-") ? -18 : -14 });
    }
    return true;
  }

  private applyOverrides(): void {
    const s = this.state;
    for (const [id, actor] of s.players) {
      const input = this.currentInput(id);
      if (actor.boarded || !input?.sabotage || input.interact || !actor.overrideSealsLeft
        || s.activeFaultCount >= guardrails.maxConcurrentFaults) {
        this.resetLoosening(actor);
        continue;
      }
      // Only an ongoing valve hold may reuse a packet. Never retry a rejected press
      // when a cooldown expires, a fault clears or the next cycle starts.
      const holding = this.loosening.has(actor);
      if (!holding && this.inputs.get(id)?.receivedAt !== s.tick - 1) continue;
      const station = holding ? undefined : this.stationAt(actor);
      // Movement and earlier human overrides can change the situation within this tick.
      if (this.bots.has(id)) {
        const side = this.roster.get(id)!.doc.priorities[s.cycle - 1];
        if (s.activeFaultCount || s.oxygenLevel < 65 || station?.id !== (side === "west" ? "cart-east" : "cart-west")) continue;
      }
      const accepted = station ? this.sabotageStation(actor, station) : this.loosenValve(actor);
      if (accepted) {
        actor.overrideSealsLeft--;
        s.activeFaultCount++;
      }
    }
  }

  private updateValve(target: PlayerSchema): void {
    const s = this.state;
    let tightenMult = 0;
    for (const [id, helper] of s.players) {
      if (helper.boarded || !this.currentInput(id)?.interact) continue;
      if (helper === target || (distance(helper, target) <= valve.reachM && reachable(helper, target))) {
        tightenMult = Math.max(tightenMult, this.perkFor(helper)?.valveTightenMult ?? 1);
      }
    }
    const duration = valve.tightenSeconds * hz;
    const progress = tightenMult > 0 ? (this.valveTightenTicks.get(target) ?? 0) + tightenMult : 0;
    target.valveHissRemaining = progress >= duration - 1e-9 ? 0 : countdown(target.valveHissRemaining);
    if (target.valveHissRemaining && progress > 0) {
      this.valveTightenTicks.set(target, progress);
      target.valveTightenProgress = progress / duration;
    } else {
      this.valveTightenTicks.delete(target);
      target.valveTightenProgress = 0;
    }
  }

  private updateSystems(): void {
    const s = this.state;
    const power = s.powerBusRerouteRemaining ? 0.65 : 1;
    const drift = (value: number, rate: number, workers: number) =>
      Math.max(20, Math.min(100, value + (16 * workers * power - rate) * dt));
    s.reactorStability = drift(s.reactorStability, s.reactorBypassRemaining ? 1.8 : 0.6, this.workerPower("reactor", "reactorRateMult"));
    s.pumpPressure = drift(s.pumpPressure, s.pumpDivertRemaining ? 1.5 : 0.5, this.workerPower("pump", "pumpRateMult"));

    const bank = this.workers("bank");
    const bankPower = this.workerPower("bank", "bankChargeMult");
    const decay = (s.reactorBypassRemaining ? 0.15 : 0.10) + (100 - s.reactorStability) * 0.001;
    let supply = (2 * bank * power - decay) * dt;
    if (s.phase === "preparation" && bank && s.bankChargePercent < 100) {
      s.bankChargePercent = Math.min(100, s.bankChargePercent + 14 * bankPower * power * dt);
      if (s.bankChargePercent === 100) {
        s.banksCompleted++;
        // Two permanent indicator lights, three separately counted cycle charges.
        s.westBankSealed = true;
        s.eastBankSealed = s.banksCompleted >= 2;
        supply += 10;
        s.podPrepPercent = Math.min(100, s.podPrepPercent + 15);
      }
    }
    s.oxygenLevel = this.bunker.change(s.oxygenLevel, supply, 0);
    s.podPrepPercent = Math.min(100, s.podPrepPercent + this.workerPower("pod", "podPrepMult") * 12 * power * dt);
    s.podReady = s.podPrepPercent === 100;

    for (const [id, p] of s.players) {
      if (p.boarded) continue;
      const inHub = roomAt(p)?.id === "06";
      const refill = p.interactingStationId === "bank" ? 22 : inHub ? 4 : 0;
      const { oxygen } = this.roster.get(id)!;
      const drainMult = !inHub && p.interactingStationId !== "bank"
        ? (this.perkFor(p)?.o2DrainMult ?? 1)
        : 1;
      const rate = p.valveHissRemaining ? -valve.drainPercentPerSecond : refill - 0.35 * drainMult;
      p.oxygen = oxygen.change(p.oxygen, rate * dt, balance.oxygen.criticalFloorPercent);
      if (rate < 0 && p.oxygen < 50) this.recordStress(id);
      if (p.valveHissRemaining) this.updateValve(p);
      // The roster limit equals the seat count. Every simultaneous pod user fits.
      if (s.phase === "evacuation" && s.podReady && p.interactingStationId === "pod") {
        p.boarded = true;
        p.valveHissRemaining = p.valveTightenProgress = 0;
        this.valveTightenTicks.delete(p);
        p.interactingStationId = "";
      }
    }
  }

  private advanceSleds(): void {
    const s = this.state;
    const boost = (s.pumpDivertRemaining ? 0.125 : 0.25) * s.pumpPressure / 100;
    const speed = 8 * (1 + boost) * dt;
    const west = s.westSledProgress + this.workerPower("cart-west", "sledPushMult") * speed * (s.cartWestUnlockRemaining ? 0.35 : 1);
    const east = s.eastSledProgress + this.workerPower("cart-east", "sledPushMult") * speed * (s.cartEastUnlockRemaining ? 0.35 : 1);
    s.westSledProgress = Math.min(100, west);
    s.eastSledProgress = Math.min(100, east);
    if (west < 100 && east < 100 && this.remainingTicks > 0) return;

    const tie: SledSide = (this.matchSeed + s.cycle) % 2 === 0 ? "west" : "east";
    s[winnerKeys[s.cycle - 1]!] = west === east ? tie : west > east ? "west" : "east";
    s.phase = "race";
    this.clearRequest();
    this.setTimer(Math.min(liftTicks, this.remainingTicks));
    this.clearInteractions();
  }

  private finish(outcome: "evacuated" | "collapsed"): MatchResultPayload {
    const s = this.state;
    s.phase = "result";
    this.clearRequest();
    this.clearFaults();
    s.evacuationImmunityActive = false;
    s.outcome = outcome;
    this.setTimer(0);
    this.clearInteractions();
    const cycleWinners = [s.cycleWinner1, s.cycleWinner2, s.cycleWinner3] as const;
    return {
      outcome, cycleWinners, oxygenLevel: s.oxygenLevel, totalSeconds: s.tick / hz,
      banksCompleted: s.banksCompleted, podPrepPercent: s.podPrepPercent,
      players: Array.from(this.roster.values(), ({ doc, player }) => ({
        ...doc, slot: player.slot, code: OP_ROSTER[player.slot]!.code,
        name: player.name, boarded: player.boarded,
        matchedCycles: doc.priorities.filter((side, i) => side === cycleWinners[i]).length,
      })),
    };
  }
}
