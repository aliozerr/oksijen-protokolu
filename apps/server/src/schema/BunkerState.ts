import { MapSchema, Schema, type } from "@colyseus/schema";
import {
  balance, OP_ROSTER, sector07, type CycleWinner, type MatchOutcome,
  type HearingVoteOption, type MatchPhase, type PlayerSnapshot, type PublicMatchSnapshot,
} from "@oksijen/shared";

export class PlayerSchema extends Schema implements PlayerSnapshot {
  @type("float32") x: number;
  @type("float32") z: number;
  @type("float32") yaw = -3 * Math.PI / 4;
  @type("uint8") slot: number;
  @type("string") name: string;
  @type("uint8") oxygen = balance.oxygen.initialPercent;
  @type("boolean") ready = false;
  @type("boolean") boarded = false;
  @type("string") interactingStationId = "";
  @type("uint8") overrideSealsLeft = balance.guardrails.overrideSealsPerPlayerPerCycle;
  @type("float32") valveHissRemaining = 0;
  @type("float32") valveLoosenProgress = 0;
  @type("float32") valveTightenProgress = 0;
  @type("string") carryingFuseStationId = "";
  @type("string") brakingSide = "";
  @type("string") hearingVote: HearingVoteOption | "" = "";

  constructor(slot = 0) {
    super();
    const profile = OP_ROSTER[slot]!;
    const spawn = sector07.spawns[slot]!;
    this.slot = slot;
    this.name = `${profile.code} ${profile.name}`;
    this.x = spawn.x;
    this.z = spawn.z;
  }
}

export class BunkerState extends Schema implements PublicMatchSnapshot {
  @type("string") hostId = "";
  @type("string") roomCode = "";
  @type("string") phase: MatchPhase = "lobby";
  @type("uint8") cycle = 1;
  @type("float32") phaseRemainingSeconds = 0;
  @type("uint8") oxygenLevel = balance.oxygen.initialPercent;
  @type("float32") westSledProgress = 0;
  @type("float32") eastSledProgress = 0;
  @type("boolean") westBankSealed = false;
  @type("boolean") eastBankSealed = false;
  @type("float32") bankChargePercent = 0;
  @type("uint8") banksCompleted = 0;
  @type("float32") reactorStability = 100;
  @type("float32") pumpPressure = 100;
  @type("float32") podPrepPercent = 0;
  @type("boolean") podReady = false;
  @type("string") cycleWinner1: CycleWinner = "none";
  @type("string") cycleWinner2: CycleWinner = "none";
  @type("string") cycleWinner3: CycleWinner = "none";
  @type("string") outcome: MatchOutcome = "none";
  @type({ map: PlayerSchema }) players = new MapSchema<PlayerSchema>();
  @type("uint32") tick = 0;
  @type("uint8") activeFaultCount = 0;
  @type("float32") westRecoilWarning = 0;
  @type("float32") eastRecoilWarning = 0;
  @type("boolean") westRecoilUsedThisCycle = false;
  @type("boolean") eastRecoilUsedThisCycle = false;
  @type("float32") reactorBypassRemaining = 0;
  @type("float32") pumpDivertRemaining = 0;
  @type("float32") cartWestUnlockRemaining = 0;
  @type("float32") cartEastUnlockRemaining = 0;
  @type("float32") airlockADelayRemaining = 0;
  @type("float32") airlockBDelayRemaining = 0;
  @type("float32") powerBusRerouteRemaining = 0;
  @type("boolean") blackoutActive = false;
  @type("string") missingFuseStationId = "";
  @type("float32") missingFuseElapsed = 0;
  @type("boolean") missingFuseRadarVisible = false;
  @type("float32") missingFuseRadarX = 0;
  @type("float32") missingFuseRadarZ = 0;
  @type("boolean") evacuationImmunityActive = false;
  @type("uint8") hearingsUsed = 0;
  @type("float32") hearingCooldownRemaining = 0;
  @type("string") hearingInitiatorId = "";
  @type("float32") hearingRequestRemaining = 0;
  @type("float32") hearingRemainingSeconds = 0;
  @type("string") hearingLastOutcome = "";
  @type("float32") dualApprovalRemaining = 0;
  @type("float32") lineProtectionRemaining = 0;
  @type("uint32") sensorLogCount = 0;
  @type("string") cooldownStations = "";
}
