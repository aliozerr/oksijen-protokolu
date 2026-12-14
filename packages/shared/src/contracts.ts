import type balanceData from "./data/balance.json";

export type BalanceConfig = typeof balanceData;
export type SledSide = "west" | "east";
export type CycleWinner = "none" | SledSide;
export type MatchOutcome = "none" | "evacuated" | "collapsed";
export type SabotageType = keyof BalanceConfig["sabotage"];
export type RoomId = "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08";
export type HearingVoteOption = "dualApproval" | "lineProtection" | "continue";
export type ICameraMode = "isometric" | "firstPerson";
export type MatchPhase = "lobby" | "preparation" | "race" | "hearing" | "evacuation" | "result";
export const ROOM_NAME = "bunker";
/** Temporary public-playtest feature flag: set false to hide dedicated Bot Room buttons. */
export const ENABLE_BOT_ROOM = true;

export const PHASE1_INTERACT_RADIUS_M = 2.4;
export const HEARING_REQUEST_SECONDS = 15;
/** Rail span from start (18 m) to center lift edge (2.45 m). */
export const SLED_RAIL_LENGTH_M = 15.55;
/** Exact progress % equal to a 2.00 m recoil slide along the 15.55 m rail. */
export const SLED_RECOIL_PROGRESS_DROP = (2 / SLED_RAIL_LENGTH_M) * 100;

export interface OperatorPerk {
  /** Short Turkish title of the specialty. */
  title: string;
  /** Compact HUD/lobby tag (e.g. "KAPSÜL +%25"). */
  shortTag: string;
  /** Full Turkish explanation of exact gameplay effect. */
  description: string;
  /** Short tactical usage hint for the Guide screen. */
  tacticalTip: string;
  /** Authoritative station/movement multipliers (1 = neutral baseline). */
  reactorRateMult: number;
  pumpRateMult: number;
  bankChargeMult: number;
  podPrepMult: number;
  sledPushMult: number;
  o2DrainMult: number;
  valveTightenMult: number;
  cartFixMult: number;
  interactRangeBonusM: number;
  flashlightRangeMult: number;
  /** Client progressive-hold charge duration multiplier for matching fault/board stations (< 1 = faster). */
  faultHoldMult: number;
  /** Station ID prefixes/ids that receive faultHoldMult (empty = all fault holds). */
  faultHoldStations: readonly string[];
  /** Low-O2 movement speed floor override (default 0.72; higher = less slowdown under <=15% O2). */
  lowO2SpeedFloor: number;
}

export interface OperatorProfile {
  slot: number;
  code: string;
  name: string;
  role: string;
  accentHex: number;
  armorHex: number;
  clothHex: number;
  visorHex: number;
  perk: OperatorPerk;
}

const BASE_PERK: Omit<OperatorPerk, "title" | "shortTag" | "description" | "tacticalTip"> = {
  reactorRateMult: 1,
  pumpRateMult: 1,
  bankChargeMult: 1,
  podPrepMult: 1,
  sledPushMult: 1,
  o2DrainMult: 1,
  valveTightenMult: 1,
  cartFixMult: 1,
  interactRangeBonusM: 0,
  flashlightRangeMult: 1,
  faultHoldMult: 1,
  faultHoldStations: [],
  lowO2SpeedFloor: 0.72,
};

export const OP_ROSTER: readonly OperatorProfile[] = [
  {
    slot: 0, code: "OP-01", name: "KAYNAKÇI", role: "Arıza onarımı",
    accentHex: 0xf0a139, armorHex: 0x515b5e, clothHex: 0x30383c, visorHex: 0xffb442,
    perk: {
      ...BASE_PERK,
      title: "Hızlı tamir",
      shortTag: "Kızak tamiri +%25",
      description: "Kızak kilidini %25 daha hızlı onarırsın. Hava kilidi, reaktör, pompa ve elektrik arızalarını %20 daha kısa sürede giderirsin.",
      tacticalTip: "Kızak yavaşlarsa önce kilidini kontrol et.",
      cartFixMult: 1.25,
      faultHoldMult: 0.8,
      faultHoldStations: ["air-A", "air-B", "reactor", "pump", "bus"],
    },
  },
  {
    slot: 1, code: "OP-02", name: "KİMYAGER", role: "Oksijen desteği",
    accentHex: 0xd9c437, armorHex: 0x687044, clothHex: 0x394037, visorHex: 0xb8e979,
    perk: {
      ...BASE_PERK,
      title: "Tasarruflu tüp",
      shortTag: "Dolum +%20 · Tüketim −%15",
      description: "Oksijen Deposu’nu %20 daha hızlı doldurursun. Merkez Oda dışında %15 daha az oksijen harcarsın.",
      tacticalTip: "Her tur başında depoyu doldur. Kapsülün hazırlığı da ilerler.",
      bankChargeMult: 1.2,
      o2DrainMult: 0.85,
    },
  },
  {
    slot: 2, code: "OP-03", name: "RADYOLOG", role: "Reaktör bakımı",
    accentHex: 0xe76b32, armorHex: 0x8a5039, clothHex: 0x453c38, visorHex: 0xff9255,
    perk: {
      ...BASE_PERK,
      title: "Hızlı soğutma",
      shortTag: "Onarım süresi −%35",
      description: "Reaktörün soğutma arızasını %35 daha kısa sürede giderirsin. Oksijenin %15 veya altına indiğinde normal hızının %84’ünü korursun.",
      tacticalTip: "Soğutma bozulursa Reaktör’e git ve arızayı gider.",
      faultHoldMult: 0.65,
      faultHoldStations: ["reactor"],
      lowO2SpeedFloor: 0.84,
    },
  },
  {
    slot: 3, code: "OP-04", name: "HATÇI", role: "Elektrik bakımı",
    accentHex: 0x65c7d9, armorHex: 0x536974, clothHex: 0x303d46, visorHex: 0x85e8ff,
    perk: {
      ...BASE_PERK,
      title: "Güçlü fener",
      shortTag: "Fener menzili +%15",
      description: "Sigorta ve elektrik arızalarını %35 daha kısa sürede giderirsin. Fenerin %15 daha uzağı aydınlatır.",
      tacticalTip: "Işıklar sönerse sigortayı kontrol et. Güç düşerse Elektrik Odası’na git.",
      faultHoldMult: 0.65,
      faultHoldStations: ["bus", "fuse-"],
      flashlightRangeMult: 1.15,
    },
  },
  {
    slot: 4, code: "OP-05", name: "PİLOT", role: "Kapsül hazırlığı",
    accentHex: 0xe8a445, armorHex: 0xc6c3af, clothHex: 0x676e6b, visorHex: 0xffca75,
    perk: {
      ...BASE_PERK,
      title: "Hızlı tahliye",
      shortTag: "Kapsül hazırlığı +%25",
      description: "Kapsülü %25 daha hızlı hazırlarsın. Kapsüle binmen %30 daha kısa sürer.",
      tacticalTip: "Tahliye başlamadan Tahliye Odası’na git ve kapsülü hazırla.",
      podPrepMult: 1.25,
      faultHoldMult: 0.7,
      faultHoldStations: ["pod"],
    },
  },
  {
    slot: 5, code: "OP-06", name: "DENETÇİ", role: "Güvenlik",
    accentHex: 0xd84a50, armorHex: 0x444b53, clothHex: 0x272e35, visorHex: 0xff484e,
    perk: {
      ...BASE_PERK,
      title: "Uzaktan erişim",
      shortTag: "Erişim +35 cm · Vana +%20",
      description: "İstasyonları 35 cm daha uzaktan kullanırsın. Tüpünün vanasını %20 daha hızlı sıkarsın.",
      tacticalTip: "Frenin önü kalabalıksa bir adım geriden dene.",
      interactRangeBonusM: 0.35,
      valveTightenMult: 1.2,
    },
  },
  {
    slot: 6, code: "OP-07", name: "POMPACI", role: "Pompa bakımı",
    accentHex: 0xd47d3d, armorHex: 0x7a5136, clothHex: 0x3a322e, visorHex: 0xffb766,
    perk: {
      ...BASE_PERK,
      title: "Hızlı basınç artışı",
      shortTag: "Pompa +%20 · Vana +%25",
      description: "Pompa basıncını %20 daha hızlı artırırsın. Tüpünün vanasını %25 daha hızlı sıkarsın.",
      tacticalTip: "Basınç düşünce Pompa Odası’na git. Basıncı artırınca iki kızak da hızlanır.",
      pumpRateMult: 1.2,
      valveTightenMult: 1.25,
    },
  },
  {
    slot: 7, code: "OP-08", name: "TEKNİSYEN", role: "Reaktör ve kızak desteği",
    accentHex: 0x99d93b, armorHex: 0x4d5955, clothHex: 0x2d3534, visorHex: 0xc2ff6b,
    perk: {
      ...BASE_PERK,
      title: "Güçlü itiş",
      shortTag: "Reaktör +%18 · Kızak +%12",
      description: "Reaktörü %18 daha hızlı dengelersin. Kızağı %12 daha güçlü itersin.",
      tacticalTip: "Önce reaktörü dengele, sonra önceliğin olan kızağı it.",
      reactorRateMult: 1.18,
      sledPushMult: 1.12,
    },
  },
] as const;

export function getOperatorProfile(slot: number): OperatorProfile {
  const index = Number.isInteger(slot) && slot >= 0 && slot < OP_ROSTER.length ? slot : 0;
  return OP_ROSTER[index]!;
}

export interface Point { x: number; z: number }
export interface PlayerPose extends Point { yaw: number }
export interface InputPacket {
  seq: number;
  /** World-space intent. Neither positions nor elapsed time come from the client. */
  moveX: number;
  moveZ: number;
  yaw: number;
  interact: boolean;
  /** Phase 2: Override sabotage, rear valve loosen, or fuse pull (`F` key). Optional for backwards compat. */
  sabotage?: boolean;
}

export interface CyclePriorityDoc {
  playerId: string;
  priorities: readonly [SledSide, SledSide, SledSide];
}

/** Public player state replicated in Colyseus room schema (NEVER includes secret priorities). */
export interface PlayerSnapshot extends PlayerPose {
  slot: number;
  name: string;
  oxygen: number;
  ready: boolean;
  boarded: boolean;
  interactingStationId: string;
  // Phase 2 — Sabotage, Valve Hiss & Defense
  overrideSealsLeft: number;
  valveHissRemaining: number;
  valveLoosenProgress: number;
  valveTightenProgress: number;
  carryingFuseStationId: string;
  brakingSide: string;
  // Phase 3 — Protocol Hearing
  hearingVote: string;
}

/** Public match state replicated in Colyseus room schema. */
export const ROOM_DISPLAY_NAMES: Readonly<Record<RoomId, string>> = {
  "01": "Reaktör",
  "02": "Oksijen Deposu",
  "03": "Pompa Odası",
  "04": "Elektrik Odası",
  "05": "Batı Rayı",
  "06": "Merkez Oda",
  "07": "Doğu Rayı",
  "08": "Tahliye Odası",
};

export function formatRoomName(roomId: RoomId | string): string {
  return ROOM_DISPLAY_NAMES[roomId as RoomId] ?? roomId;
}

export interface PublicMatchSnapshot {
  roomCode: string;
  hostId: string;
  phase: MatchPhase;
  cycle: number;
  phaseRemainingSeconds: number;
  oxygenLevel: number;
  westSledProgress: number;
  eastSledProgress: number;
  westBankSealed: boolean;
  eastBankSealed: boolean;
  bankChargePercent: number;
  banksCompleted: number;
  reactorStability: number;
  pumpPressure: number;
  podPrepPercent: number;
  podReady: boolean;
  cycleWinner1: CycleWinner;
  cycleWinner2: CycleWinner;
  cycleWinner3: CycleWinner;
  outcome: MatchOutcome;
  tick: number;
  // Phase 2 — Physical Sabotage, Blackout & Guardrails
  activeFaultCount: number;
  westRecoilWarning: number;
  eastRecoilWarning: number;
  westRecoilUsedThisCycle: boolean;
  eastRecoilUsedThisCycle: boolean;
  reactorBypassRemaining: number;
  pumpDivertRemaining: number;
  cartWestUnlockRemaining: number;
  cartEastUnlockRemaining: number;
  airlockADelayRemaining: number;
  airlockBDelayRemaining: number;
  powerBusRerouteRemaining: number;
  blackoutActive: boolean;
  missingFuseStationId: string;
  missingFuseElapsed: number;
  missingFuseRadarVisible: boolean;
  missingFuseRadarX: number;
  missingFuseRadarZ: number;
  evacuationImmunityActive: boolean;
  // Phase 3 — Protocol Hearing & Sensor Log
  hearingsUsed: number;
  hearingCooldownRemaining: number;
  hearingInitiatorId: string;
  hearingRequestRemaining: number;
  hearingRemainingSeconds: number;
  hearingLastOutcome: string;
  dualApprovalRemaining: number;
  lineProtectionRemaining: number;
  sensorLogCount: number;
  cooldownStations: string;
}

/** Revealed ONLY after phase === "result". */
export interface PlayerRevealSummary {
  playerId: string;
  slot: number;
  code: string;
  name: string;
  boarded: boolean;
  priorities: readonly [SledSide, SledSide, SledSide];
  matchedCycles: number;
}

export interface MatchResultPayload {
  outcome: MatchOutcome;
  oxygenLevel: number;
  totalSeconds: number;
  cycleWinners: readonly [CycleWinner, CycleWinner, CycleWinner];
  banksCompleted: number;
  podPrepPercent: number;
  players: PlayerRevealSummary[];
}

export interface SetReadyPayload {
  ready: boolean;
}

export interface SetNamePayload {
  name: string;
}

export interface SelectSlotPayload {
  slot: number;
}

export interface StartMatchPayload {
  /** Optional flag; server checks hostId authoritatively. */
  fillBots?: boolean;
}

export type QuickPingKind = "fault" | "sled" | "pod" | "help" | "sabotage";

export interface QuickPingPreset {
  kind: QuickPingKind;
  key: "1" | "2" | "3" | "4" | "5";
  label: string;
  message: string;
  tone: "warn" | "info" | "alert";
}

export const QUICK_PING_PRESETS: readonly QuickPingPreset[] = [
  { kind: "fault", key: "1", label: "Arıza var!", message: "Burada arıza var, yardım lazım!", tone: "warn" },
  { kind: "sled", key: "2", label: "Kızağa gel!", message: "Kızağı itmek için destek lazım!", tone: "info" },
  { kind: "pod", key: "3", label: "Kapsüle gel!", message: "Tahliye kapsülüne toplanalım!", tone: "info" },
  { kind: "help", key: "4", label: "Yardım!", message: "Buraya gelin, destek gerekiyor!", tone: "warn" },
  { kind: "sabotage", key: "5", label: "Sabotaj gördüm!", message: "Burada sabotaj tespit edildi!", tone: "alert" },
] as const;

export interface SendPingPayload {
  kind: QuickPingKind;
}

export interface QuickPingEvent {
  id: string;
  playerId: string;
  slot: number;
  senderName: string;
  kind: QuickPingKind;
  roomId: RoomId | "corridor";
  roomName: string;
  x: number;
  z: number;
  tick: number;
}

export interface CastVotePayload {
  option: HearingVoteOption;
}

export interface SensorLogPayload {
  entries: SensorLogEntry[];
}

export interface HearingClosedPayload {
  outcome: HearingVoteOption;
  counts: Record<HearingVoteOption, number>;
  durationSeconds: number;
}

export type SensorLogEntry = { tick: number; roomId: RoomId } & (
  | { kind: "doorTransition"; doorId: string; playerId: string }
  | { kind: "pressureDrop"; deltaKpa: number }
  | { kind: "biometricStress"; playerId: string; pulseBpm: number }
  | { kind: "overrideZone"; stationId: string }
);

export interface AABB extends Point { width: number; depth: number }
export interface Barrier extends AABB { id: string; blocksSight: boolean }
export interface SectorRoom extends AABB {
  id: RoomId;
  name: string;
  radius?: number;
  label: Point;
}

export interface MapDefinition {
  name: string;
  width: number;
  depth: number;
  rooms: SectorRoom[];
  walls: Barrier[];
  windows: Barrier[];
  doors: (AABB & { id: string; rooms: [RoomId, RoomId] })[];
  airlocks: (AABB & { id: "A" | "B"; doors: [string, string] })[];
  rails: { side: SledSide; start: Point; end: Point }[];
  stations: (Point & { id: string; roomId: RoomId; name: string })[];
  spawns: Point[];
}

/** Replayable Fisher-Yates. Supply a private match seed to vary repeated rosters. */
export function generatePriorityDocs(playerIds: string[], seed = 7): CyclePriorityDoc[] {
  const ids = [...new Set(playerIds)].sort();
  if (ids.length !== playerIds.length || ids.length < 4 || ids.length > 8 || ids.includes("")) {
    throw new RangeError("Expected 4–8 distinct non-empty player IDs");
  }
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  }
  const patterns = ids.length <= 5 ? [0, 3, 5, 6, 2] : [1, 2, 3, 4, 5, 6, 0, 7];
  const mask = ids.length === 6 ? (random() < 0.5 ? 0 : 7) : Math.floor(random() * 8);
  const side = (bits: number, bit: number): SledSide => (bits & bit) ? "east" : "west";
  return ids.map((playerId, index) => {
    const bits = patterns[index]! ^ mask;
    return { playerId, priorities: [side(bits, 1), side(bits, 2), side(bits, 4)] };
  });
}
