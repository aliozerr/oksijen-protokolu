import * as T from "three";
import {
  QUICK_PING_PRESETS, type QuickPingKind, type QuickPingEvent,
  HEARING_REQUEST_SECONDS,
  OP_ROSTER,
  PHASE1_INTERACT_RADIUS_M,
  SLED_RECOIL_PROGRESS_DROP,
  balance,
  findReachableStation,
  formatRoomName,
  generatePriorityDocs,
  getOperatorProfile,
  moveCircle,
  movementBarriers,
  roomAt,
  sector07,
  sledCenterX,
  stepMovement,
  tickMs,
  type AABB,
  type Barrier,
  type CyclePriorityDoc,
  type CycleWinner,
  type HearingClosedPayload,
  type HearingVoteOption,
  type InputPacket,
  type MatchOutcome,
  type MatchResultPayload,
  type MatchPhase,
  type PlayerRevealSummary,
  type PlayerSnapshot,
  type Point,
  type PublicMatchSnapshot,
  type RoomId,
  type SensorLogEntry,
  type SledSide,
} from "@oksijen/shared";
import { soundEngine } from "../audio/soundEngine";
import { PlatformInputAdapter } from "./inputAdapter";
import { FirstPersonCameraController, IsometricCameraController, type ICameraController } from "./ICameraController";
import {
  Connection,
  createDefaultMatchSnapshot,
  type LinkStatus,
} from "./connection";
import { createFlashlightField, createOperator, setOperatorBlackoutLevel } from "./operator";
import { createSector } from "./sector";
import type { OperatorVisualHandle } from "./visualTypes";
import { createWorldVisuals } from "./worldSync";

export interface CompletionEvent {
  id: number;
  stationId: string;
  title: string;
  subtitle: string;
  tone: "emerald" | "cyan" | "amber";
}

export type InteractionSoundEvent =
  | "step"
  | "workTick"
  | "complete"
  | "sabotage"
  | "blackout"
  | "valveHiss"
  | "hearingBell"
  | "boardPod"
  | "recoilAlarm"
  | "lowO2"
  | "vote"
  | "matchEnd";

type InteractionSoundHook = (event: InteractionSoundEvent, value?: number) => void;

export interface StationPromptInfo {
  actionMode: "hold" | "press" | "done" | "nominal" | "disabled";
  chargeMs?: number;
  actionVerb: string;
  completed: boolean;
  working: boolean;
  statusTag?: string;
  id: string;
  name: string;
  roomId: string;
  progress: number;
  hint: string;
  active: boolean;
  countermeasure: boolean;
  sabotageLabel?: string;
  canSabotage: boolean;
  sabotageBlockReason?: string;
  sabotageActive: boolean;
}

export interface LobbyPlayerInfo {
  id: string;
  slot: number;
  code: string;
  name: string;
  role: string;
  ready: boolean;
  isLocal: boolean;
  accentColor: string;
}

export interface OperatorStatusInfo {
  id: string;
  slot: number;
  code: string;
  name: string;
  isLocal: boolean;
  accentColor: string;
  hearingVote: string;
}

export interface HudTelemetry {
  recentPings?: QuickPingEvent[];
  completionEvent?: CompletionEvent | null;
  firstPerson: boolean;
  x: number;
  z: number;
  room: string;
  status: LinkStatus;
  connectionNotice: string | null;
  localId: string;
  localSlot: number;
  localName: string;
  localOxygen: number;
  localReady: boolean;
  localBoarded: boolean;
  localOverrideSealsLeft: number;
  localValveHissRemaining: number;
  localValveLoosenProgress: number;
  localValveTightenProgress: number;
  localCarryingFuseStationId: string;
  localBrakingSide: string;
  localHearingVote: string;
  playersCount: number;
  lobbyPlayers: LobbyPlayerInfo[];
  operators: OperatorStatusInfo[];
  match: PublicMatchSnapshot;
  nearestStation: StationPromptInfo | null;
  priorityDoc: CyclePriorityDoc | null;
  matchResult: MatchResultPayload | null;
  sensorEntries: SensorLogEntry[];
  lastHearingClosed: HearingClosedPayload | null;
}

/** Backwards-compatible alias. */
export type Telemetry = HudTelemetry;

interface StationMeta {
  label: string;
  hint: string;
  sabotageLabel?: string;
}

const STATION_META: Record<string, StationMeta> = {
  reactor: {
    label: "Reaktör",
    hint: "Reaktörü tamir et",
    sabotageLabel: "Reaktörü boz",
  },
  bank: {
    label: "Oksijen Deposu",
    hint: "Depoyu doldur (dolunca kapsül hızlanır)",
  },
  pump: {
    label: "Pompa",
    hint: "Pompayı tamir et",
    sabotageLabel: "Pompayı yavaşlat",
  },
  bus: {
    label: "Elektrik Panosu",
    hint: "Elektrik hattını kontrol et",
    sabotageLabel: "Elektriği kes",
  },
  "cart-west": {
    label: "Batı Kızağı",
    hint: "Kızağı ileri it",
    sabotageLabel: "Kızağı kilitle",
  },
  "cart-east": {
    label: "Doğu Kızağı",
    hint: "Kızağı ileri it",
    sabotageLabel: "Kızağı kilitle",
  },
  "brake-west": {
    label: "Batı Freni",
    hint: "Kızağı sabit tut",
    sabotageLabel: "Kızağı geri kaydır",
  },
  "brake-east": {
    label: "Doğu Freni",
    hint: "Kızağı sabit tut",
    sabotageLabel: "Kızağı geri kaydır",
  },
  pod: { label: "Kaçış Kapsülü", hint: "Kaçış kapsülünü kalkışa hazırla" },
  lever: { label: "Oylama Kolu", hint: "Oylama için kolu çek (1 kişi daha onaylamalı)" },
  radar: { label: "Sensör Radarı", hint: "Sensör kayıtlarına bak" },
  "air-A": {
    label: "Hava Kilidi A",
    hint: "Basıncı dengele",
    sabotageLabel: "Kapıyı kilitle",
  },
  "air-B": {
    label: "Hava Kilidi B",
    hint: "Basıncı dengele",
    sabotageLabel: "Kapıyı kilitle",
  },
};

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, "0")}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function matchesFaultHoldStation(
  stationId: string,
  patterns: readonly string[],
  isFault: boolean,
): boolean {
  if (patterns.length === 0) return isFault;
  for (let i = 0; i < patterns.length; i++) {
    const pattern = patterns[i]!;
    if (pattern.endsWith("-")) {
      if (stationId.startsWith(pattern)) return true;
    } else if (stationId === pattern) {
      return true;
    }
  }
  return false;
}

function countActiveFaults(m: PublicMatchSnapshot): number {
  let count = 0;
  if (m.westRecoilWarning > 0) count++;
  if (m.eastRecoilWarning > 0) count++;
  if (m.reactorBypassRemaining > 0) count++;
  if (m.pumpDivertRemaining > 0) count++;
  if (m.cartWestUnlockRemaining > 0) count++;
  if (m.cartEastUnlockRemaining > 0) count++;
  if (m.airlockADelayRemaining > 0) count++;
  if (m.airlockBDelayRemaining > 0) count++;
  if (m.powerBusRerouteRemaining > 0) count++;
  if (m.blackoutActive) count++;
  return count;
}

function csvIncludes(csv: string, target: string): boolean {
  if (!csv) return false;
  let start = 0;
  const len = csv.length;
  while (start <= len) {
    const comma = csv.indexOf(",", start);
    const end = comma === -1 ? len : comma;
    if (end - start === target.length && csv.startsWith(target, start)) return true;
    if (comma === -1) break;
    start = comma + 1;
  }
  return false;
}

function cycleWinnerFor(m: PublicMatchSnapshot): CycleWinner | undefined {
  if (m.phase !== "race") return undefined;
  return m.cycle === 1 ? m.cycleWinner1 : m.cycle === 2 ? m.cycleWinner2 : m.cycleWinner3;
}

function copyPlayerSnapshot(source: Partial<PlayerSnapshot>, out: PlayerSnapshot): PlayerSnapshot {
  const slot = source.slot ?? 0;
  const fallbackName = OP_ROSTER[slot % OP_ROSTER.length]?.name ?? "OPERATÖR";
  out.x = source.x ?? 0;
  out.z = source.z ?? 0;
  out.yaw = source.yaw ?? (-3 * Math.PI) / 4;
  out.slot = slot;
  out.name = source.name || fallbackName;
  out.oxygen = source.oxygen ?? balance.oxygen.initialPercent;
  out.ready = Boolean(source.ready);
  out.boarded = Boolean(source.boarded);
  out.interactingStationId = source.interactingStationId ?? "";
  out.overrideSealsLeft = source.overrideSealsLeft ?? balance.guardrails.overrideSealsPerPlayerPerCycle;
  out.valveHissRemaining = source.valveHissRemaining ?? 0;
  out.valveLoosenProgress = source.valveLoosenProgress ?? 0;
  out.valveTightenProgress = source.valveTightenProgress ?? 0;
  out.carryingFuseStationId = source.carryingFuseStationId ?? "";
  out.brakingSide = source.brakingSide ?? "";
  out.hearingVote = source.hearingVote ?? "";
  return out;
}

function copyMatchSnapshot(source: Partial<PublicMatchSnapshot>, out: PublicMatchSnapshot): PublicMatchSnapshot {
  out.hostId = source.hostId ?? "";
  out.roomCode = source.roomCode ?? "S07-YEREL";
  out.phase = source.phase ?? "lobby";
  out.cycle = source.cycle ?? 1;
  out.phaseRemainingSeconds = source.phaseRemainingSeconds ?? 0;
  out.oxygenLevel = source.oxygenLevel ?? balance.oxygen.initialPercent;
  out.westSledProgress = source.westSledProgress ?? 0;
  out.eastSledProgress = source.eastSledProgress ?? 0;
  out.westBankSealed = Boolean(source.westBankSealed);
  out.eastBankSealed = Boolean(source.eastBankSealed);
  out.bankChargePercent = source.bankChargePercent ?? 0;
  out.banksCompleted = source.banksCompleted ?? 0;
  out.reactorStability = source.reactorStability ?? 88;
  out.pumpPressure = source.pumpPressure ?? 86;
  out.podPrepPercent = source.podPrepPercent ?? 0;
  out.podReady = Boolean(source.podReady);
  out.cycleWinner1 = source.cycleWinner1 ?? "none";
  out.cycleWinner2 = source.cycleWinner2 ?? "none";
  out.cycleWinner3 = source.cycleWinner3 ?? "none";
  out.outcome = source.outcome ?? "none";
  out.tick = source.tick ?? 0;
  out.activeFaultCount = source.activeFaultCount ?? 0;
  out.westRecoilWarning = source.westRecoilWarning ?? 0;
  out.eastRecoilWarning = source.eastRecoilWarning ?? 0;
  out.westRecoilUsedThisCycle = Boolean(source.westRecoilUsedThisCycle);
  out.eastRecoilUsedThisCycle = Boolean(source.eastRecoilUsedThisCycle);
  out.reactorBypassRemaining = source.reactorBypassRemaining ?? 0;
  out.pumpDivertRemaining = source.pumpDivertRemaining ?? 0;
  out.cartWestUnlockRemaining = source.cartWestUnlockRemaining ?? 0;
  out.cartEastUnlockRemaining = source.cartEastUnlockRemaining ?? 0;
  out.airlockADelayRemaining = source.airlockADelayRemaining ?? 0;
  out.airlockBDelayRemaining = source.airlockBDelayRemaining ?? 0;
  out.powerBusRerouteRemaining = source.powerBusRerouteRemaining ?? 0;
  out.blackoutActive = Boolean(source.blackoutActive);
  out.missingFuseStationId = source.missingFuseStationId ?? "";
  out.missingFuseElapsed = source.missingFuseElapsed ?? 0;
  out.missingFuseRadarVisible = Boolean(source.missingFuseRadarVisible);
  out.missingFuseRadarX = source.missingFuseRadarX ?? 0;
  out.missingFuseRadarZ = source.missingFuseRadarZ ?? 0;
  out.evacuationImmunityActive = Boolean(source.evacuationImmunityActive);
  out.hearingsUsed = source.hearingsUsed ?? 0;
  out.hearingCooldownRemaining = source.hearingCooldownRemaining ?? 0;
  out.hearingInitiatorId = source.hearingInitiatorId ?? "";
  out.hearingRequestRemaining = source.hearingRequestRemaining ?? 0;
  out.hearingRemainingSeconds = source.hearingRemainingSeconds ?? 0;
  out.hearingLastOutcome = source.hearingLastOutcome ?? "";
  out.dualApprovalRemaining = source.dualApprovalRemaining ?? 0;
  out.lineProtectionRemaining = source.lineProtectionRemaining ?? 0;
  out.sensorLogCount = source.sensorLogCount ?? 0;
  out.cooldownStations = source.cooldownStations ?? "";
  return out;
}

function disposeObject(root: T.Object3D): void {
  const materials = new Set<T.Material>();
  root.traverse(child => {
    if (child instanceof T.Sprite) {
      materials.add(child.material);
      return;
    }
    if (!(child instanceof T.Mesh)) return;
    if (child instanceof T.InstancedMesh) child.dispose();
    if (child.geometry.userData?.shared !== true) {
      child.geometry.dispose();
    }
    if (Array.isArray(child.material)) child.material.forEach(m => materials.add(m));
    else materials.add(child.material);
  });
  const textures = new Set<T.Texture>();
  for (const material of materials) {
    if (material.userData?.shared === true) continue;
    for (const value of Object.values(material)) {
      if (value instanceof T.Texture && value.userData?.shared !== true) textures.add(value);
    }
    material.dispose();
  }
  for (const texture of textures) texture.dispose();
  root.removeFromParent();
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export class IsometricScene {
  private readonly renderer = new T.WebGLRenderer({
    antialias: true,
    powerPreference: "high-performance",
    stencil: false,
  });
  private readonly scene = new T.Scene();
  private readonly recentPings: QuickPingEvent[] = [];
  private readonly pingTimes: number[] = [];
  private nextLocalPing = 0;
  private pingSequence = 0;
  private nextBeacon = 0;
  private readonly beacons = Array.from({ length: 4 }, () => {
    const group = new T.Group();
    const material = new T.MeshBasicMaterial({
      transparent: true, depthWrite: false, side: T.DoubleSide, toneMapped: false,
    });
    const ring = new T.Mesh(new T.RingGeometry(0.91, 1, 48), material);
    ring.rotation.x = -Math.PI / 2;
    const pillar = new T.Mesh(new T.CylinderGeometry(0.035, 0.14, 3.6, 10, 1, true), material.clone());
    pillar.position.y = 1.8;
    group.add(ring, pillar);
    group.visible = false;
    this.scene.add(group);
    return { group, ring, pillar, start: 0 };
  });
  private readonly sectorRoot: T.Group = createSector();
  private readonly ceilingGroups: T.Object3D[] = [];
  private lastCeilingVisible: boolean | null = null;
  private lastSectorBlackout: boolean | null = null;
  private readonly deckPools = this.sectorRoot.getObjectByName("DeckLightPools") as T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>;
  private readonly roomLights: T.PointLight[] = [];
  private readonly worldVisuals = createWorldVisuals();
  private readonly link: Connection;
  readonly input = new PlatformInputAdapter((code, repeat) => this.press(code, repeat));
  private readonly unbindLook: () => void;
  private readonly lamps = createFlashlightField();
  private local: OperatorVisualHandle = createOperator(true, 0, this.lamps, () => this.controller.camera);
  private readonly remote = new Map<string, OperatorVisualHandle>();
  private readonly observer = new ResizeObserver(() => this.resize());

  private readonly hemiLight = new T.HemisphereLight(0xdaeeff, 0x3e3027, 1.28);
  private readonly keyLight = new T.DirectionalLight(0xffedd4, 2.05);
  private readonly rimLight = new T.DirectionalLight(0x70d8ff, 0.48);
  private readonly alarmLights: T.PointLight[] = [];
  private readonly liftLights: T.PointLight[] = [];
  private readonly normalBg = new T.Color(0x0b0e11);
  private readonly blackoutBg = new T.Color(0x030508);
  private readonly currentBg = new T.Color(0x0b0e11);

  private readonly localPose: PlayerSnapshot = {
    ...sector07.spawns[0]!,
    yaw: -3 * Math.PI / 4,
    slot: 0,
    name: OP_ROSTER[0]!.name,
    oxygen: balance.oxygen.initialPercent,
    ready: false,
    boarded: false,
    interactingStationId: "",
    overrideSealsLeft: balance.guardrails.overrideSealsPerPlayerPerCycle,
    valveHissRemaining: 0,
    valveLoosenProgress: 0,
    valveTightenProgress: 0,
    carryingFuseStationId: "",
    brakingSide: "",
    hearingVote: "",
  };
  private readonly renderLocalPose: PlayerSnapshot = { ...this.localPose };
  private readonly remotePoseScratch: PlayerSnapshot = { ...this.localPose };
  private readonly matchScratch: PublicMatchSnapshot = createDefaultMatchSnapshot();
  private readonly sledColliders: [Barrier, Barrier] = [
    { id: "sled-west", x: sledCenterX("west", 0), z: 0, width: 3.1, depth: 1.55, blocksSight: false },
    { id: "sled-east", x: sledCenterX("east", 0), z: 0, width: 3.1, depth: 1.55, blocksSight: false },
  ];
  private readonly airlockBarrierScratch: AABB[] = sector07.airlocks.map(lock => ({
    x: lock.x, width: lock.width, depth: 0.002, z: lock.z,
  }));
  private readonly extraBarriersScratch: AABB[] = [];
  private readonly predictBarriersScratch: AABB[] = [...movementBarriers];
  private readonly predictOrigin: Point = { x: 0, z: 0 };
  private readonly predictDelta: Point = { x: 0, z: 0 };
  private readonly zeroMove: Point = { x: 0, z: 0 };
  private prevLocalX = sector07.spawns[0]!.x;
  private prevLocalZ = sector07.spawns[0]!.z;
  private visualLocalX = sector07.spawns[0]!.x;
  private visualLocalZ = sector07.spawns[0]!.z;
  private visualLocalInitialized = false;
  private onlineStopIdleSec = 0;

  private offlineMatch: PublicMatchSnapshot = { ...createDefaultMatchSnapshot(), hostId: "local" };
  private offlineDocs: CyclePriorityDoc[] = [];
  private offlinePriorityDoc: CyclePriorityDoc | null = null;
  private offlineResult: MatchResultPayload | null = null;
  private offlineElapsedSeconds = 0;
  private offlineSealRefillTimer = 0;
  // Phase 3 offline solo preview state
  private offlineSensorLog: SensorLogEntry[] = [];
  private offlineLastHearingClosed: HearingClosedPayload | null = null;
  private offlineLastRoomId: RoomId | null = null;
  private offlineLastPressureSample = 86;
  private offlineStressCooldown = 0;
  private offlineHearingAutoConfirmTimer = 0;
  private offlinePhaseBeforeHearing: MatchPhase = "preparation";
  private offlineBotVotes: Record<string, string> = { "bot-2": "", "bot-3": "", "bot-4": "" };
  private offlineBotVoteTimer = 0;
  private offlineHearingCloseTimer = 0;

  private blackoutFactor = 0;
  private evacFactor = 0;
  private lightTime = 0;
  private seq = 0;
  private lastTime = 0;
  private elapsed = 0;
  private lastReport = -Infinity;
  private forceReport = true;
  private inputBlocked = false;
  private lookBlocked = false;
  private lookInputMode: "mouse" | "drag" = "mouse";
  private wasOnline = false;
  private retriedLobby = false;
  private selectedSlot?: number;
  private disposed = false;
  private lookSensitivity = 1;
  private soundHook: InteractionSoundHook | null = null;
  private completionEvent: CompletionEvent | null = null;
  private completionTime = 0;
  private completionId = 0;
  private interactCompletedLatch: string | null = null;
  private heldStation: StationPromptInfo | null = null;
  private tightening = false;
  private pendingPress: string | null = null;
  private nextWorkTick = 0;
  private nextStep = 0;
  private lastTickX = 0;
  private lastTickZ = 0;
  private hasLastTickPos = false;
  private holdStartedAt = 0;
  private chargeTimer?: number;
  private simulationTime = 0;
  private pendingCharge: { station: StationPromptInfo; sentAt: number } | null = null;

  setLookSensitivity(mult: number): void {
    this.lookSensitivity = Number.isFinite(mult) ? clamp(mult, 0.4, 2.2) : 1;
  }

  setVisualBrightness(factor: number): void {
    this.renderer.toneMappingExposure = 1.12 * (Number.isFinite(factor) ? clamp(factor, 0.4, 2.2) : 1);
  }

  setInteractionSoundHook(cb: InteractionSoundHook | null): void {
    this.soundHook = cb;
  }


  constructor(
    private readonly mount: HTMLElement,
    private readonly report: (info: HudTelemetry) => void,
    private readonly onTogglePriorityDoc?: () => void,
    private readonly onToggleSensorLog?: () => void,
    private readonly onOpenSensorLog?: () => void,
    private controller: ICameraController = new IsometricCameraController(),
  ) {
    this.link = new Connection({
      onQuickPing: event => this.receivePing(event),
      onStatusChange: (nextStatus) => {
        if (nextStatus === "connecting") this.clear();
        if (nextStatus === "online") {
          this.wasOnline = true;
          this.retriedLobby = false;
          if (this.selectedSlot !== undefined && this.link.state?.phase === "lobby") {
            this.link.sendSelectSlot(this.selectedSlot);
          }
          this.selectedSlot = undefined;
          this.visualLocalInitialized = false;
        } else if (nextStatus === "offline" && this.wasOnline) {
          this.wasOnline = false;
          this.selectedSlot = this.localPose.slot;
          this.resetLocalPoseToLobby();
          this.clear();
        }
        if (nextStatus === "offline" && !this.inputBlocked) this.ensureOnline();
        this.forceReport = true;
      },
      onNotice: () => { this.forceReport = true; },
      onPhaseChange: () => {
        // The final progress patch can also hide the prompt by starting the race.
        if (this.heldStation || this.pendingCharge) {
          const room = this.link.room;
          const player = room?.state.players.get(room.sessionId);
          if (player) copyPlayerSnapshot(player, this.localPose);
          this.checkHold(this.getCurrentMatch(), true);
        }
        this.visualLocalInitialized = false;
        this.clear();
        this.forceReport = true;
      },
      onPriorityDoc: () => { this.forceReport = true; },
      onMatchResult: () => { this.forceReport = true; },
      onSensorLog: () => { this.forceReport = true; },
      onHearingClosed: () => { this.forceReport = true; },
    });

    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.outputColorSpace = T.SRGBColorSpace;

    this.sectorRoot.traverse(child => {
      if (child.name === "CeilingGroup") {
        this.ceilingGroups.push(child);
      }
    });
    this.syncCeilingVisibility();
    this.scene.background = this.currentBg;
    this.scene.add(this.sectorRoot, this.worldVisuals.root, this.local.root);
    this.lamps.illuminate(this.sectorRoot);
    this.lamps.illuminate(this.worldVisuals.root);
    this.scene.add(this.hemiLight);

    this.keyLight.position.set(-5, 12, 7);
    this.scene.add(this.keyLight);

    this.rimLight.position.set(9, 7, -10);
    this.scene.add(this.rimLight);

    for (const sign of [-1, 1]) {
      const alarm = new T.PointLight(0xff2616, 22, 9);
      alarm.position.set(6.5 * sign, 1.9, 2.2 * sign);
      const lift = new T.PointLight(0xff9a26, 16, 8);
      lift.position.set(0, 2.5, 2.7 * sign);
      this.alarmLights.push(alarm);
      this.liftLights.push(lift);
      this.scene.add(alarm, lift);
    }

    const accents: Record<string, number> = {
      reactor: 0xff314a, bank: 0x42dbff, pump: 0xffad48, pod: 0x92deff,
    };
    for (const station of sector07.stations) {
      const tint = accents[station.id];
      if (!tint) continue;
      const light = new T.PointLight(tint, 11, 6.4);
      light.position.set(station.x, 2.85, station.z + (station.id === "pod" ? -1.9 : 1.6));
      this.roomLights.push(light);
      this.scene.add(light);
    }

    this.unbindLook = this.input.bindLook(this.renderer.domElement,
      () => this.controller.mode === "firstPerson" && !this.inputBlocked && !this.lookBlocked && this.canPlay()
        && !this.localPose.boarded,
      () => !this.lookBlocked && this.lookInputMode === "mouse");
    this.mount.appendChild(this.renderer.domElement);
    this.resize();
    this.observer.observe(mount);
    window.addEventListener("keydown", this.keyDown);
    window.addEventListener("keyup", this.keyUp);
    window.addEventListener("blur", this.clear);
    window.addEventListener("contextmenu", this.contextMenu);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.renderer.setAnimationLoop(this.frame);
    void this.link.connect();
  }

  /** Block gameplay movement/actions while a fullscreen modal (e.g. SensorLogModal) is open. */
  setInputBlocked(blocked: boolean): void {
    this.inputBlocked = blocked;
    if (blocked) this.clear();
    else this.ensureOnline();
  }

  /** Push FPS look-blocked state from UI modals/overlays (avoids per-frame DOM queries). */
  setLookBlocked(blocked: boolean): void {
    this.lookBlocked = blocked;
    if (blocked) this.input.clearLook();
  }

  /** Optional explicit look mode push ("blocked" | "drag" | "mouse") for touch/desktop HUDs. */
  setLookMode(mode: "blocked" | "drag" | "mouse"): void {
    if (mode === "blocked") {
      this.setLookBlocked(true);
      return;
    }
    this.lookBlocked = false;
    this.lookInputMode = mode;
    if (mode === "drag" && document.pointerLockElement === this.renderer.domElement) {
      this.input.clearLook();
    }
  }

  /** Switch between 45° isometric and first-person camera regardless of inputBlocked or phase. */
  toggleCameraMode(): void {
    this.input.clearLook();
    this.controller = this.controller.mode === "firstPerson"
      ? new IsometricCameraController()
      : new FirstPersonCameraController();
    if (this.controller instanceof FirstPersonCameraController) {
      this.controller.syncYaw(this.localPose.yaw);
    }
    this.controller.resize(Math.max(1, this.mount.clientWidth), Math.max(1, this.mount.clientHeight));
    const m = this.getCurrentMatch();
    this.syncRenderLocalPoseFields();
    if (this.controller instanceof FirstPersonCameraController) {
      this.updateSledColliders(m);
      this.controller.update(this.renderLocalPose, 0, false, this.sledColliders);
    } else {
      this.controller.update(this.renderLocalPose, 0);
    }
    this.syncCeilingVisibility();
    this.forceReport = false;
    this.publishTelemetry(m);
  }

  /** Re-attempt connecting to the Colyseus server from offline lobby. */
  ensureOnline(): void {
    if (this.link.status !== "offline" || this.offlineMatch.phase !== "lobby" || this.retriedLobby) return;
    this.retriedLobby = true;
    void this.link.reconnect();
  }

  reconnect(): void {
    if (this.link.status === "connecting") return;
    this.clear();
    this.resetLocalPoseToLobby();
    void this.link.reconnect();
    this.forceReport = true;
  }

  private resetLocalPoseToLobby(): void {
    this.offlineMatch = { ...createDefaultMatchSnapshot(), hostId: "local" };
    this.offlineDocs = [];
    this.offlinePriorityDoc = null;
    this.offlineResult = null;
    this.offlineElapsedSeconds = 0;
    this.offlineSealRefillTimer = 0;
    const preservedSlot =
      Number.isInteger(this.localPose.slot) && this.localPose.slot >= 0 && this.localPose.slot < OP_ROSTER.length
        ? this.localPose.slot
        : 0;
    const spawn = sector07.spawns[preservedSlot] ?? sector07.spawns[0]!;
    this.localPose.slot = preservedSlot;
    this.localPose.x = spawn.x;
    this.localPose.z = spawn.z;
    this.localPose.yaw = -3 * Math.PI / 4;
    this.ensureLocalSlot(preservedSlot);
    this.localPose.oxygen = balance.oxygen.initialPercent;
    this.localPose.ready = false;
    this.localPose.boarded = false;
    this.localPose.interactingStationId = "";
    this.localPose.overrideSealsLeft = balance.guardrails.overrideSealsPerPlayerPerCycle;
    this.localPose.valveHissRemaining = 0;
    this.localPose.valveLoosenProgress = 0;
    this.localPose.valveTightenProgress = 0;
    this.localPose.carryingFuseStationId = "";
    this.localPose.brakingSide = "";
    this.localPose.hearingVote = "";
    this.offlineSensorLog = [];
    this.offlineLastHearingClosed = null;
    this.offlineLastRoomId = roomAt(this.localPose)?.id ?? "06";
    this.offlineLastPressureSample = this.offlineMatch.pumpPressure;
    this.offlineStressCooldown = 0;
    this.offlineHearingAutoConfirmTimer = 0;
    this.offlinePhaseBeforeHearing = "preparation";
    this.offlineBotVotes = { "bot-2": "", "bot-3": "", "bot-4": "" };
    this.offlineBotVoteTimer = 0;
    this.offlineHearingCloseTimer = 0;
    this.snapVisualLocalPose();
  }

  /** Toggle operator ready state (online via Colyseus or local preview). */
  setReady(ready: boolean): void {
    if (this.link.status === "online") {
      this.link.sendReady(ready);
      return;
    }
    this.localPose.ready = ready;
    this.forceReport = true;
  }

  /** Update operator display name (online via Colyseus or local preview). */
  setName(name: string): void {
    const cleaned = name.trim().slice(0, 16);
    if (!cleaned) return;
    this.localPose.name = cleaned;
    if (this.link.status === "online") {
      this.link.sendName(cleaned);
    }
    this.forceReport = true;
  }

  /** Switch operator roster slot in lobby (live 3D swap offline, or authoritative request online). */
  public selectSlot(slot: number): void {
    if (!Number.isInteger(slot) || slot < 0 || slot >= OP_ROSTER.length) return;
    if (this.link.status === "online") {
      if (this.link.state?.phase === "lobby") {
        this.link.sendSelectSlot(slot);
      }
      return;
    }
    if (this.offlineMatch.phase !== "lobby" || this.localPose.ready) return;
    this.selectedSlot = slot;
    const prevProfile = getOperatorProfile(this.localPose.slot);
    const nextProfile = getOperatorProfile(slot);
    if (this.localPose.name === prevProfile.name) {
      this.localPose.name = nextProfile.name;
    }
    const spawn = sector07.spawns[slot] ?? sector07.spawns[0]!;
    this.localPose.slot = slot;
    this.localPose.x = spawn.x;
    this.localPose.z = spawn.z;
    this.ensureLocalSlot(slot);
    this.snapVisualLocalPose();
    this.forceReport = false;
    this.lastReport = this.lastTime;
    this.publishTelemetry(this.getCurrentMatch());
  }

  public sendQuickPing(kind: QuickPingKind): void {
    if (this.disposed) return;
    if (this.link.status === "online") return this.link.sendQuickPing(kind);
    const { phase, tick } = this.offlineMatch;
    const now = performance.now();
    if (this.link.status !== "offline" || phase === "lobby" || phase === "result"
      || now < this.nextLocalPing || !QUICK_PING_PRESETS.some(p => p.kind === kind)) return;
    this.nextLocalPing = now + 3000;
    const { name, slot, x, z } = this.localPose;
    const room = roomAt(this.localPose);
    this.receivePing({
      id: `${tick}-local-${++this.pingSequence}`, playerId: "local", senderName: name,
      kind, slot, x, z, tick, roomId: room?.id ?? "corridor",
      roomName: room ? formatRoomName(room.id) : "Koridor",
    });
  }

  private receivePing(event: QuickPingEvent): void {
    const preset = QUICK_PING_PRESETS.find(p => p.kind === event.kind);
    if (!preset || this.disposed) return;
    const now = performance.now();
    this.recentPings.unshift(event);
    this.pingTimes.unshift(now);
    if (this.recentPings.length > 4) this.recentPings.length = this.pingTimes.length = 4;
    const beacon = this.beacons[this.nextBeacon]!;
    this.nextBeacon = (this.nextBeacon + 1) % this.beacons.length;
    const color = preset.tone === "info" ? 0x42ebff : preset.tone === "warn" ? 0xffba38 : 0xff4655;
    beacon.ring.material.color.setHex(color);
    beacon.pillar.material.color.setHex(color);
    beacon.group.position.set(event.x, 0.08, event.z);
    beacon.group.visible = true;
    beacon.start = now;
    this.updatePings(now, false);
    soundEngine.playQuickPing(preset.tone);
    this.publishTelemetry(this.getCurrentMatch());
  }

  private updatePings(now: number, reset: boolean): void {
    if (reset) this.nextLocalPing = 0;
    while (this.pingTimes.length && (reset || now - this.pingTimes[this.pingTimes.length - 1]! >= 5500)) {
      this.pingTimes.pop();
      this.recentPings.pop();
      this.forceReport = true;
    }
    for (let i = 0; i < this.beacons.length; i++) {
      const { group, ring, pillar, start } = this.beacons[i]!;
      if (!group.visible) continue;
      const age = now - start;
      if (reset || age >= 4500) {
        group.visible = false;
        continue;
      }
      const t = (age % 1125) / 1125;
      const fade = Math.min(1, (4500 - age) / 600);
      ring.scale.setScalar(0.45 + 1.45 * t);
      ring.material.opacity = fade * (1 - t * t);
      pillar.material.opacity = fade * (0.32 + 0.14 * Math.cos(2 * Math.PI * t));
    }
  }

  /** Request a rematch (online via Colyseus or reset offline preview to lobby). */
  requestRematch(): void {
    this.clear();
    if (this.link.status === "online") {
      this.link.sendRematch();
      return;
    }
    this.resetLocalPoseToLobby();
    this.forceReport = true;
  }

  public startMatch(): void {
    if (this.link.status === "online") this.link.sendStartMatch();
    else if (this.link.status === "offline") this.startOfflineDemo();
  }

  /** Create a private 1-human + 3-smart-bot room on the server (removable via ENABLE_BOT_ROOM). */
  public startBotRoom(slot?: number, autoStart = true): void {
    if (this.link.status === "offline") {
      if (typeof slot === "number") this.selectSlot(slot);
      this.startOfflineDemo();
      return;
    }
    this.clear();
    this.updatePings(performance.now(), true);
    void this.link.connectBotRoom(slot, autoStart);
  }

  /** Launch the interactive offline Phase-3 solo preview loop. */
  startOfflineDemo(): void {
    if (this.link.status === "online") return;
    const seed = Math.floor((Date.now() % 90000) + 100);
    const docs = generatePriorityDocs(["local", "bot-2", "bot-3", "bot-4"], seed);
    this.offlineDocs = docs;
    this.offlinePriorityDoc = docs.find(d => d.playerId === "local") ?? docs[0] ?? null;
    this.offlineResult = null;
    this.offlineElapsedSeconds = 0;
    this.offlineSealRefillTimer = 0;
    this.offlineMatch = {
      ...createDefaultMatchSnapshot("S07-YEREL"),
      hostId: "local",
      phase: "preparation",
      cycle: 1,
      phaseRemainingSeconds: balance.match.cycleSeconds,
    };
    const spawn = sector07.spawns[this.localPose.slot] ?? sector07.spawns[0]!;
    this.localPose.x = spawn.x;
    this.localPose.z = spawn.z;
    this.localPose.yaw = -3 * Math.PI / 4;
    this.localPose.oxygen = balance.oxygen.initialPercent;
    this.localPose.ready = true;
    this.localPose.boarded = false;
    this.localPose.interactingStationId = "";
    this.localPose.overrideSealsLeft = balance.guardrails.overrideSealsPerPlayerPerCycle;
    this.localPose.valveHissRemaining = 0;
    this.localPose.valveLoosenProgress = 0;
    this.localPose.valveTightenProgress = 0;
    this.localPose.carryingFuseStationId = "";
    this.localPose.brakingSide = "";
    this.localPose.hearingVote = "";
    this.offlineSensorLog = [];
    this.offlineLastHearingClosed = null;
    this.offlineLastRoomId = roomAt(this.localPose)?.id ?? "06";
    this.offlineLastPressureSample = this.offlineMatch.pumpPressure;
    this.offlineStressCooldown = 0;
    this.offlineHearingAutoConfirmTimer = 0;
    this.offlinePhaseBeforeHearing = "preparation";
    this.offlineBotVotes = { "bot-2": "", "bot-3": "", "bot-4": "" };
    this.offlineBotVoteTimer = 0;
    this.offlineHearingCloseTimer = 0;
    this.snapVisualLocalPose();
    this.forceReport = true;
  }

  /** Phase 3: Confirm an incoming Protocol Hearing request from the wrist terminal ([G]). */
  confirmHearing(): void {
    if (this.link.status === "online") {
      this.link.sendConfirmHearing();
      return;
    }
    if (this.offlineMatch.hearingRequestRemaining > 0 && this.offlineMatch.phase !== "hearing") {
      this.openOfflineHearing();
    }
  }

  /** Phase 3: Cast a vote during an active 25s Protocol Hearing. */
  castVote(option: HearingVoteOption): void {
    if (this.link.status === "online") {
      if (this.link.state?.phase === "hearing") {
        this.soundHook?.("vote");
      }
      this.link.sendCastVote(option);
      return;
    }
    if (this.offlineMatch.phase !== "hearing") return;
    this.localPose.hearingVote = option;
    this.soundHook?.("vote");
    // Simulate remaining operators finalizing votes so solo tester can test all 3 outcomes cleanly
    const others: HearingVoteOption[] = (["dualApproval", "lineProtection", "continue"] as const).filter(
      o => o !== option,
    );
    this.offlineBotVotes["bot-2"] = option;
    this.offlineBotVotes["bot-3"] = others[0] ?? "continue";
    this.offlineBotVotes["bot-4"] = option;
    this.offlineHearingCloseTimer = 1.1;
    this.forceReport = true;
  }

  /** Phase 3: Request latest real sensor radar log entries. */
  requestSensorLog(): void {
    if (this.link.status === "online") {
      this.link.requestSensorLog();
      return;
    }
    this.forceReport = true;
  }

  private pushOfflineSensorEntry(entry: SensorLogEntry): void {
    this.offlineSensorLog.push(entry);
    if (this.offlineSensorLog.length > 60) {
      this.offlineSensorLog.splice(0, this.offlineSensorLog.length - 60);
    }
    this.offlineMatch.sensorLogCount = this.offlineSensorLog.length;
  }

  private startOfflineHearingRequest(): void {
    const m = this.offlineMatch;
    if (
      m.phase === "lobby" ||
      m.phase === "result" ||
      m.phase === "hearing" ||
      (balance.hearing.disabledDuringRace && m.phase === "race") ||
      (balance.hearing.disabledDuringEvacuation && m.phase === "evacuation") ||
      m.hearingsUsed >= balance.hearing.maxPerMatch ||
      m.hearingCooldownRemaining > 0 ||
      m.hearingRequestRemaining > 0
    ) {
      return;
    }
    m.hearingInitiatorId = "local";
    m.hearingRequestRemaining = HEARING_REQUEST_SECONDS;
    // Auto-simulate 2nd operator wrist confirmation after 0.5s in offline solo preview
    this.offlineHearingAutoConfirmTimer = 0.5;
    this.forceReport = true;
  }

  private openOfflineHearing(): void {
    const m = this.offlineMatch;
    if (m.phase !== "preparation") return;
    this.clear();
    this.offlinePhaseBeforeHearing = m.phase;
    m.phase = "hearing";
    m.hearingsUsed += 1;
    m.hearingRequestRemaining = 0;
    m.hearingInitiatorId = "";
    m.hearingRemainingSeconds = balance.hearing.durationSeconds;
    this.localPose.hearingVote = "";
    this.offlineBotVotes = { "bot-2": "", "bot-3": "", "bot-4": "" };
    this.offlineHearingAutoConfirmTimer = 0;
    this.offlineBotVoteTimer = 2.0;
    this.offlineHearingCloseTimer = 0;
    this.forceReport = true;
  }

  private closeOfflineHearing(): void {
    const m = this.offlineMatch;
    if (m.phase !== "hearing") return;
    const counts: Record<HearingVoteOption, number> = {
      dualApproval: 0,
      lineProtection: 0,
      continue: 0,
    };
    const allVotes = [
      this.localPose.hearingVote,
      this.offlineBotVotes["bot-2"],
      this.offlineBotVotes["bot-3"],
      this.offlineBotVotes["bot-4"],
    ];
    for (const v of allVotes) {
      if (v === "dualApproval" || v === "lineProtection" || v === "continue") {
        counts[v] += 1;
      }
    }

    let outcome: HearingVoteOption = "continue";
    if (counts.dualApproval > counts.lineProtection && counts.dualApproval > counts.continue) {
      outcome = "dualApproval";
    } else if (counts.lineProtection > counts.dualApproval && counts.lineProtection > counts.continue) {
      outcome = "lineProtection";
    } else if (
      this.localPose.hearingVote === "dualApproval" ||
      this.localPose.hearingVote === "lineProtection" ||
      this.localPose.hearingVote === "continue"
    ) {
      outcome = this.localPose.hearingVote;
    }

    let durationSeconds = 0;
    if (outcome === "dualApproval") {
      durationSeconds = balance.hearing.dualApprovalSeconds;
      m.dualApprovalRemaining = durationSeconds;
    } else if (outcome === "lineProtection") {
      durationSeconds = balance.hearing.lineProtectionSeconds;
      m.lineProtectionRemaining = durationSeconds;
      m.cartWestUnlockRemaining = 0;
      m.cartEastUnlockRemaining = 0;
      m.westRecoilWarning = 0;
      m.eastRecoilWarning = 0;
      m.activeFaultCount = countActiveFaults(m);
    }

    m.hearingLastOutcome = outcome;
    m.hearingRemainingSeconds = 0;
    // Short 8s cooldown in offline solo preview so tester can verify multiple outcomes cleanly
    m.hearingCooldownRemaining = 8;
    m.phase = this.offlinePhaseBeforeHearing === "hearing" ? "preparation" : this.offlinePhaseBeforeHearing;
    this.localPose.hearingVote = "";
    this.offlineBotVotes = { "bot-2": "", "bot-3": "", "bot-4": "" };
    this.offlineHearingCloseTimer = 0;
    this.offlineLastHearingClosed = {
      outcome,
      counts,
      durationSeconds,
    };
    this.forceReport = true;
  }

  private resize(): void {
    const width = Math.max(1, this.mount.clientWidth);
    const height = Math.max(1, this.mount.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.setSize(width, height);
    this.controller.resize(width, height);
  }

  private keyDown = (event: KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTypingTarget(event.target)) return;

    const consumed = this.input.keyDown(event.code, event.repeat);
    if (consumed && ["KeyB", "KeyG", "KeyL", "KeyC", "Tab"].includes(event.code) && this.canPlay()) {
      event.preventDefault();
    }
  };

  private canPlay(): boolean {
    const phase = this.link.state?.phase ?? this.offlineMatch.phase;
    return phase !== "lobby" && phase !== "result" && phase !== "hearing";
  }

  private press(code: string, repeat: boolean): boolean {
    if (this.inputBlocked) return true;
    if (code === "KeyE" && repeat) return true;
    const match = this.getCurrentMatch();
    const inMatch = match.phase !== "lobby" && match.phase !== "result";

    if (!repeat && (code === "KeyB" || code === "Tab")) {
      if (!inMatch) return true;
      this.input.clearLook();
      this.onTogglePriorityDoc?.();
      return true;
    }

    // Phase 3: [L] toggle real Sensor Radar Log terminal
    if (!repeat && code === "KeyL" && inMatch && match.phase !== "hearing") {
      this.requestSensorLog();
      this.input.clearLook();
      this.onToggleSensorLog?.();
      return true;
    }

    if (!inMatch || match.phase === "hearing") return true;

    if (code === "KeyC") {
      if (!repeat) this.toggleCameraMode();
      return true;
    }

    // Phase 3: [G] wrist confirmation for an incoming Protocol Hearing request
    if (!repeat && code === "KeyG") {
      const localId = this.link.sessionId ?? "local";
      if (
        match.hearingRequestRemaining > 0 &&
        match.hearingInitiatorId &&
        (match.hearingInitiatorId !== localId || this.link.status !== "online")
      ) {
        this.confirmHearing();
        return true;
      }
    }

    // Phase 3: [E] at radar opens Sensor Log; [E] at lever in offline mode initiates Protocol Hearing
    if (!repeat && code === "KeyE" && !this.localPose.boarded) {
      if (!this.input.has("KeyE")) this.releaseHold();
      const nearest = this.buildStationPrompt(match);
      const podBoarding = nearest?.id === "pod" && match.phase === "evacuation" && match.podReady;
      if (this.localPose.valveHissRemaining > 0 && !podBoarding) return false;
      if (nearest?.chargeMs && !this.pendingCharge && !this.input.has("KeyE")) {
        this.heldStation = nearest;
        this.startChargeClock();
        this.nextWorkTick = this.holdStartedAt + 160;
        this.forceReport = true;
      }
      if (nearest?.actionMode === "press" && !nearest.countermeasure) this.pendingPress = nearest.id;
      if (nearest?.id === "radar") {
        this.input.clearLook();
        this.requestSensorLog();
        this.onOpenSensorLog?.();
      } else if (nearest?.id === "lever" && nearest.actionMode === "press" && this.link.status !== "online") {
        this.startOfflineHearingRequest();
      }
    }

    // Phase 2 Offline Solo Preview: [V] simulates 12s rear tank valve hiss for white steam & 3s tighten test
    if (
      !repeat &&
      code === "KeyV" &&
      this.link.status !== "online" &&
      !this.localPose.boarded &&
      !this.offlineMatch.evacuationImmunityActive
    ) {
      this.localPose.valveHissRemaining = balance.sabotage.tankValveHiss.maxSeconds;
      this.localPose.valveTightenProgress = 0;
      const curRoomId = roomAt(this.localPose)?.id ?? "06";
      this.pushOfflineSensorEntry({
        tick: this.offlineMatch.tick,
        roomId: curRoomId,
        kind: "pressureDrop",
        deltaKpa: -14,
      });
      this.pushOfflineSensorEntry({
        tick: this.offlineMatch.tick,
        roomId: curRoomId,
        kind: "biometricStress",
        playerId: "local",
        pulseBpm: Math.min(188, Math.round(132 + (100 - this.localPose.oxygen) * 0.55)),
      });
      this.forceReport = true;
      return true;
    }
    return false;
  }

  private keyUp = (event: KeyboardEvent): void => {
    this.input.keyUp(event.code);
    if (event.code === "KeyE" && !this.input.has("KeyE")) this.releaseHold();
  };

  private contextMenu = (event: MouseEvent): void => {
    if (event.target === this.renderer.domElement) event.preventDefault();
    if (!event.defaultPrevented) this.clear();
  };

  private clear = (): void => {
    this.input.clear();
    this.pendingPress = null;
    this.pendingCharge = null;
    this.hasLastTickPos = false;
    this.releaseHold();
  };

  private startChargeClock(): void {
    this.holdStartedAt = performance.now();
    this.stopChargeClock();
    // The adapter records E after press() returns, for both touch and keyboard.
    queueMicrotask(() => {
      if (this.disposed || this.chargeTimer !== undefined || !this.heldStation?.chargeMs || !this.input.has("KeyE")) return;
      this.publishTelemetry(this.getCurrentMatch());
      this.chargeTimer = window.setInterval(() => {
        this.advanceSimulation();
        const match = this.getCurrentMatch();
        this.checkHold(match);
        this.publishTelemetry(match);
        if (!this.heldStation?.chargeMs && !this.pendingCharge) this.stopChargeClock();
      }, 40);
    });
  }

  private stopChargeClock(): void {
    window.clearInterval(this.chargeTimer);
    this.chargeTimer = undefined;
  }

  private releaseHold(): void {
    if (this.pendingCharge?.station.id.startsWith("fuse-")) this.pendingCharge = null;
    if (!this.pendingCharge) this.stopChargeClock();
    if (this.heldStation || this.interactCompletedLatch) this.forceReport = true;
    this.holdStartedAt = 0;
    this.interactCompletedLatch = null;
    this.heldStation = null;
    this.tightening = false;
  }

  private handleVisibilityChange = (): void => {
    if (document.hidden) this.clear();
  };

  private findNearestStation(x: number, z: number, match: PublicMatchSnapshot) {
    const reachM = PHASE1_INTERACT_RADIUS_M + getOperatorProfile(this.localPose.slot).perk.interactRangeBonusM;
    return findReachableStation({ x, z }, reachM, sector07.stations, match.phase === "evacuation" ? undefined : {
      west: match.westSledProgress, east: match.eastSledProgress, winner: cycleWinnerFor(match),
    }) ?? null;
  }

  private buildStationPrompt(match: PublicMatchSnapshot, includeRace = false): StationPromptInfo | null {
    if (
      match.phase === "lobby" ||
      match.phase === "result" ||
      match.phase === "hearing" ||
      (!includeRace && match.phase === "race") ||
      this.localPose.boarded
    ) {
      return null;
    }
    const station = this.findNearestStation(this.localPose.x, this.localPose.z, match);
    if (!station) return null;
    const localId = this.link.sessionId ?? "local";

    const isFuse = station.id.startsWith("fuse-");
    const meta: StationMeta = STATION_META[station.id] ?? {
      label: isFuse ? "Sigorta Kutusu" : station.name,
      hint: isFuse ? "Sigortayı yerine tak" : "İstasyonu kontrol et",
      sabotageLabel: isFuse ? "Işıkları söndür (sigortayı çek)" : undefined,
    };

    let progress = 0;
    let hint = meta.hint;
    let countermeasure = false;
    let actionMode: StationPromptInfo["actionMode"] = "hold";
    let actionVerb = meta.hint;
    let statusTag: string | undefined;
    let doneTag: string | undefined;
    let doneHint = "";
    let chargeMs: number | undefined;

    switch (station.id) {
      case "cart-west":
      case "cart-east":
      case "brake-west":
      case "brake-east": {
        const west = station.id.endsWith("west");
        const brake = station.id.startsWith("brake");
        const warning = west ? match.westRecoilWarning : match.eastRecoilWarning;
        const unlock = west ? match.cartWestUnlockRemaining : match.cartEastUnlockRemaining;
        progress = west ? match.westSledProgress : match.eastSledProgress;
        doneTag = "Hedefte ✓";
        doneHint = west ? "Batı kızağı hedefte" : "Doğu kızağı hedefte";
        actionVerb = brake ? "Freni Tut" : "Kızağı İt";
        if (brake && warning > 0) {
          countermeasure = true;
          actionVerb = "Freni Tut!";
          progress = 100 * (1 - warning / balance.sabotage.sledRecoil.warningSeconds);
          hint = `Kızak kayıyor — freni basılı tut! (${warning.toFixed(1)} sn)`;
        } else if (!brake && unlock > 0) {
          countermeasure = true;
          actionVerb = "Kilidi Aç";
          hint = `Kızak kilitli (${Math.ceil(unlock)} sn)`;
        }
        break;
      }
      case "bank":
        progress = match.bankChargePercent;
        actionVerb = "Oksijen Doldur";
        doneTag = "Dolu ✓";
        doneHint = "Depo dolu ve kilitli";
        break;
      case "reactor":
      case "bus": {
        const bus = station.id === "bus";
        progress = match.reactorStability;
        const remaining = bus ? match.powerBusRerouteRemaining : match.reactorBypassRemaining;
        countermeasure = remaining > 0;
        actionVerb = bus
          ? countermeasure ? "Elektriği Aç" : "Panoyu Kontrol Et"
          : "Reaktörü Tamir Et";
        if (countermeasure) hint = `${bus ? "Elektrik kesildi" : "Reaktör bozuk"} (${Math.ceil(remaining)} sn)`;
        break;
      }
      case "pump":
      case "air-A":
      case "air-B": {
        const pump = station.id === "pump";
        const remaining = pump ? match.pumpDivertRemaining
          : station.id === "air-A" ? match.airlockADelayRemaining : match.airlockBDelayRemaining;
        countermeasure = remaining > 0;
        progress = match.pumpPressure;
        actionVerb = pump ? "Pompayı Tamir Et" : countermeasure ? "Kapıyı Aç" : "Basıncı Dengele";
        if (countermeasure) hint = `${pump ? "Pompa yavaşladı" : "Kapı kilitli"} (${Math.ceil(remaining)} sn)`;
        break;
      }
      case "pod":
        progress = match.podReady ? 100 : match.podPrepPercent;
        actionVerb = "Kapsülü Hazırla";
        doneTag = "Hazır ✓";
        doneHint = `Kapsül hazır — son ${balance.match.evacuationSeconds} saniyede binip kaçabilirsin`;
        if (match.phase === "evacuation" && match.podReady) {
          chargeMs = 850;
          actionVerb = "Kapsüle Bin";
          hint = "Binmek için E tuşunu basılı tut";
        }
        break;
      case "lever":
        actionMode = "disabled";
        actionVerb = "Kapalı";
        if (match.phase === "evacuation") {
          hint = "Tahliye sırasında oylama yapılamaz";
        } else if (match.hearingsUsed >= balance.hearing.maxPerMatch) {
          hint = "Oylama hakkı bitti";
        } else if (match.hearingCooldownRemaining > 0) {
          hint = `Yeni oylamaya ${Math.ceil(match.hearingCooldownRemaining)} sn kaldı`;
        } else if (match.hearingRequestRemaining > 0 && match.hearingInitiatorId === localId) {
          statusTag = "Onay bekleniyor";
          hint = `Bir kişi daha onaylamalı (${Math.ceil(match.hearingRequestRemaining)} sn)`;
        } else {
          actionMode = "press";
          countermeasure = match.hearingRequestRemaining > 0;
          actionVerb = countermeasure ? "[G] Onayla" : "Oylama Başlat";
          hint = countermeasure ? "Oylamayı başlatmak için onayla" : meta.hint;
        }
        break;
      case "radar":
        actionMode = "press";
        actionVerb = "Kayıtları Aç";
        break;
      default:
        if (isFuse) {
          countermeasure = match.blackoutActive && match.missingFuseStationId === station.id;
          progress = countermeasure ? 0 : 100;
          actionVerb = "Sigortayı Tak";
          const left = Math.max(0, balance.sabotage.fusePull.returnSeconds - match.missingFuseElapsed);
          hint = `Sigorta çıkarıldı (${Math.ceil(left)} sn)`;
        }
    }

    const brake = station.id.startsWith("brake-");
    if (actionMode === "hold" && countermeasure) {
      statusTag = "Arıza";
      if (!brake) chargeMs = 1000;
      if (isFuse && this.link.status === "online" && this.localPose.carryingFuseStationId !== station.id) {
        actionMode = "disabled";
        actionVerb = "Sigorta bekleniyor";
        chargeMs = undefined;
      }
    }
    if (chargeMs) {
      const perk = getOperatorProfile(this.localPose.slot).perk;
      if (station.id.startsWith("cart-") && countermeasure && perk.cartFixMult > 0 && perk.cartFixMult !== 1) {
        chargeMs = Math.round(chargeMs / perk.cartFixMult);
      } else if (
        perk.faultHoldMult > 0 &&
        perk.faultHoldMult !== 1 &&
        matchesFaultHoldStation(station.id, perk.faultHoldStations, countermeasure)
      ) {
        chargeMs = Math.round(chargeMs * perk.faultHoldMult);
      }
    }
    const latched = this.interactCompletedLatch !== null && this.input.has("KeyE");
    if (chargeMs) {
      const sameHold = this.heldStation?.id === station.id && this.heldStation.chargeMs === chargeMs;
      const elapsedMs = performance.now() - this.holdStartedAt;
      const holdCharge = sameHold && this.input.has("KeyE") ? clamp(elapsedMs / chargeMs, 0, 1) : 0;
      progress = this.pendingCharge?.station.id === station.id ? 100 : holdCharge * 100;
    } else if (actionMode === "hold" && !countermeasure) {
      const objective = station.id === "pod" ? match.podReady : !!doneTag && progress >= 100;
      // Only reactor and pump operators contribute to those meters online.
      const passive = this.link.status === "online" && (station.id === "bus" || station.id.startsWith("air-"));
      // The natural drain starts again immediately. Suppress flicker at idle,
      // but keep a running repair active until the actual meter hits 100.
      const nominalThreshold = this.heldStation?.id === station.id ? 100 : 99.5;
      if (objective) {
        actionMode = "done";
        actionVerb = "Tamamlandı";
        statusTag = doneTag;
        hint = doneHint;
      } else if (!doneTag && (passive || progress >= nominalThreshold)) {
        actionMode = "nominal";
        actionVerb = "Sağlam";
        hint = isFuse ? "Sigorta sağlam" : `${meta.label} iyi durumda`;
      }
    }
    const completed = actionMode === "done";

    // Determine Phase 2 [F] Override sabotage eligibility & block reasons
    const sabotageLabel = meta.sabotageLabel;
    let canSabotage = false;
    let sabotageBlockReason: string | undefined;

    if (sabotageLabel) {
      const faultsFull = match.activeFaultCount >= balance.guardrails.maxConcurrentFaults;
      const isSealedBank = station.id === "bank";
      const isRailStation =
        station.id === "brake-west" ||
        station.id === "brake-east" ||
        station.id === "cart-west" ||
        station.id === "cart-east";
      const hasNearbyPeer = this.hasNearbyOperator(station, 3.5);
      const onCooldown = csvIncludes(match.cooldownStations, station.id);
      const stationAlreadyFaulted =
        (station.id === "reactor" && match.reactorBypassRemaining > 0) ||
        (station.id === "pump" && match.pumpDivertRemaining > 0) ||
        (station.id === "bus" && match.powerBusRerouteRemaining > 0) ||
        (station.id === "cart-west" && match.cartWestUnlockRemaining > 0) ||
        (station.id === "cart-east" && match.cartEastUnlockRemaining > 0);

      if (match.evacuationImmunityActive) {
        sabotageBlockReason = "Son 20 saniyede sabotaj kapalı";
      } else if (isSealedBank) {
        sabotageBlockReason = "Bu depo zaten kilitli";
      } else if (match.lineProtectionRemaining > 0 && isRailStation) {
        sabotageBlockReason = "Hat koruması aktif";
      } else if (match.dualApprovalRemaining > 0 && !hasNearbyPeer) {
        sabotageBlockReason = "Yakında 1 kişi daha olmalı (Çift Onay)";
      } else if (this.localPose.overrideSealsLeft <= 0) {
        sabotageBlockReason = "Bu turda hakkın bitti";
      } else if (onCooldown) {
        sabotageBlockReason = "Kısa süre bekle";
      } else if (stationAlreadyFaulted) {
        sabotageBlockReason = "Zaten arızalı";
      } else if (faultsFull) {
        sabotageBlockReason = `En fazla ${balance.guardrails.maxConcurrentFaults} arıza olabilir`;
      } else if (isFuse && match.blackoutActive) {
        sabotageBlockReason = "Işıklar zaten kapalı";
      } else if (station.id === "brake-west" && (match.westRecoilWarning > 0 || (this.link.status === "online" && match.westRecoilUsedThisCycle))) {
        sabotageBlockReason = "Bu rayda hakkın bitti";
      } else if (station.id === "brake-east" && (match.eastRecoilWarning > 0 || (this.link.status === "online" && match.eastRecoilUsedThisCycle))) {
        sabotageBlockReason = "Bu rayda hakkın bitti";
      } else if (station.id === "air-A" && match.airlockADelayRemaining > 0) {
        sabotageBlockReason = "Kapı zaten kilitli";
      } else if (station.id === "air-B" && match.airlockBDelayRemaining > 0) {
        sabotageBlockReason = "Kapı zaten kilitli";
      } else {
        canSabotage = true;
      }
    }

    // Prioritize tightening a leaking rear tank valve over nearby stations,
    // except pod boarding during evacuation so an escaping operator can still board.
    const podBoarding = station.id === "pod" && match.phase === "evacuation" && match.podReady;
    const valveFirst = this.localPose.valveHissRemaining > 0 && !podBoarding;
    const working = !this.inputBlocked && !latched && !valveFirst && this.input.has("KeyE") &&
      actionMode === "hold" && this.pendingCharge?.station.id !== station.id;
    if (latched && actionMode === "hold") statusTag = "E tuşunu bırak";
    if (this.pendingCharge?.station.id === station.id) statusTag = "Onay bekleniyor";

    return {
      id: station.id,
      name: meta.label,
      roomId: station.roomId,
      progress: clamp(progress, 0, 100),
      hint,
      active: working,
      chargeMs,
      actionMode,
      actionVerb,
      completed,
      working,
      statusTag,
      countermeasure,
      sabotageLabel,
      canSabotage,
      sabotageBlockReason,
      sabotageActive: this.input.has("KeyF"),
    };
  }

  private hasNearbyOperator(center: Point, radiusM: number): boolean {
    const room = this.link.status === "online" ? this.link.room : undefined;
    if (!room?.state.players) return false;
    let found = false;
    room.state.players.forEach((p, id) => {
      if (id === room.sessionId || p.boarded) return;
      if (Math.hypot(p.x - center.x, p.z - center.z) <= radiusM) {
        found = true;
      }
    });
    return found;
  }

  private clearOfflineFaults(): void {
    const m = this.offlineMatch;
    m.westRecoilWarning = 0;
    m.eastRecoilWarning = 0;
    m.reactorBypassRemaining = 0;
    m.pumpDivertRemaining = 0;
    m.cartWestUnlockRemaining = 0;
    m.cartEastUnlockRemaining = 0;
    m.airlockADelayRemaining = 0;
    m.airlockBDelayRemaining = 0;
    m.powerBusRerouteRemaining = 0;
    m.blackoutActive = false;
    m.missingFuseStationId = "";
    m.missingFuseElapsed = 0;
    m.missingFuseRadarVisible = false;
    m.missingFuseRadarX = 0;
    m.missingFuseRadarZ = 0;
    this.localPose.carryingFuseStationId = "";
    this.localPose.valveHissRemaining = 0;
    this.localPose.valveTightenProgress = 0;
    this.localPose.valveLoosenProgress = 0;
    m.activeFaultCount = 0;
  }

  private clearOfflineHearingRequest(): void {
    this.offlineMatch.hearingRequestRemaining = 0;
    this.offlineMatch.hearingInitiatorId = "";
    this.offlineHearingAutoConfirmTimer = 0;
  }

  private completeOfflineCycle(winner: SledSide): void {
    const m = this.offlineMatch;
    if (m.cycle === 1) m.cycleWinner1 = winner;
    else if (m.cycle === 2) m.cycleWinner2 = winner;
    else if (m.cycle === 3) m.cycleWinner3 = winner;

    this.clearOfflineHearingRequest();
    this.localPose.overrideSealsLeft = balance.guardrails.overrideSealsPerPlayerPerCycle;
    m.westRecoilWarning = 0;
    m.eastRecoilWarning = 0;
    m.westRecoilUsedThisCycle = false;
    m.eastRecoilUsedThisCycle = false;

    if (m.cycle >= balance.match.cycles) {
      m.phase = "evacuation";
      m.phaseRemainingSeconds = balance.match.evacuationSeconds;
    } else {
      m.cycle += 1;
      m.phase = "preparation";
      m.phaseRemainingSeconds = balance.match.cycleSeconds;
      m.westSledProgress = 0;
      m.eastSledProgress = 0;
      m.bankChargePercent = 0;
    }
    m.activeFaultCount = countActiveFaults(m);
    this.forceReport = true;
  }

  private finishOfflineMatch(outcome: MatchOutcome): void {
    const m = this.offlineMatch;
    this.clear();
    this.clearOfflineHearingRequest();
    this.clearOfflineFaults();
    m.evacuationImmunityActive = false;
    m.phase = "result";
    m.outcome = outcome;
    m.phaseRemainingSeconds = 0;

    const winners: readonly [CycleWinner, CycleWinner, CycleWinner] = [
      m.cycleWinner1,
      m.cycleWinner2,
      m.cycleWinner3,
    ];

    const botSlots = this.offlineBotSlots();
    const rosterEntries: readonly { id: string; slot: number }[] = [
      { id: "local", slot: this.localPose.slot },
      { id: "bot-2", slot: botSlots[0] },
      { id: "bot-3", slot: botSlots[1] },
      { id: "bot-4", slot: botSlots[2] },
    ];
    const players: PlayerRevealSummary[] = rosterEntries.map(({ id, slot }) => {
      const profile = getOperatorProfile(slot);
      const doc = this.offlineDocs.find(d => d.playerId === id);
      const priorities: readonly [SledSide, SledSide, SledSide] = doc?.priorities ?? ["west", "east", "west"];
      let matchedCycles = 0;
      for (let i = 0; i < 3; i++) {
        if (winners[i] !== "none" && winners[i] === priorities[i]) matchedCycles += 1;
      }
      const isLocal = id === "local";
      return {
        playerId: id,
        slot,
        code: profile.code,
        name: isLocal ? this.localPose.name : profile.name,
        boarded: outcome === "evacuated" ? (isLocal ? this.localPose.boarded : true) : false,
        priorities,
        matchedCycles,
      };
    });

    this.offlineResult = {
      outcome,
      oxygenLevel: Math.round(m.oxygenLevel),
      totalSeconds: Math.round(this.offlineElapsedSeconds),
      cycleWinners: winners,
      banksCompleted: m.banksCompleted,
      podPrepPercent: Math.round(m.podPrepPercent),
      players,
    };
    this.forceReport = true;
  }

  private stepOfflineSimulation(interact: boolean, sabotage: boolean): void {
    const m = this.offlineMatch;
    const dt = 1 / balance.simulation.hz;
    const perk = getOperatorProfile(this.localPose.slot).perk;
    m.tick += 1;

    if (m.phase === "lobby" || m.phase === "result") {
      this.localPose.interactingStationId = "";
      this.localPose.brakingSide = "";
      return;
    }

    // Phase 3 Offline Protocol Hearing active countdown & bot vote resolution
    if (m.phase === "hearing") {
      this.localPose.interactingStationId = "";
      this.localPose.brakingSide = "";
      m.hearingRemainingSeconds = Math.max(0, m.hearingRemainingSeconds - dt);

      if (this.offlineBotVoteTimer > 0) {
        this.offlineBotVoteTimer = Math.max(0, this.offlineBotVoteTimer - dt);
        if (this.offlineBotVoteTimer === 0 && !this.offlineBotVotes["bot-2"]) {
          this.offlineBotVotes["bot-2"] = "dualApproval";
          this.forceReport = true;
        }
      }

      if (this.offlineHearingCloseTimer > 0) {
        this.offlineHearingCloseTimer = Math.max(0, this.offlineHearingCloseTimer - dt);
        if (this.offlineHearingCloseTimer === 0) {
          this.closeOfflineHearing();
          return;
        }
      }

      if (m.hearingRemainingSeconds <= 0) {
        this.closeOfflineHearing();
      }
      return;
    }

    // Phase 3 Offline timers (pending lever request auto-confirm, cooldown, dual approval, line protection)
    if (m.hearingCooldownRemaining > 0) {
      m.hearingCooldownRemaining = Math.max(0, m.hearingCooldownRemaining - dt);
    }
    if (m.dualApprovalRemaining > 0) {
      m.dualApprovalRemaining = Math.max(0, m.dualApprovalRemaining - dt);
    }
    if (m.lineProtectionRemaining > 0) {
      m.lineProtectionRemaining = Math.max(0, m.lineProtectionRemaining - dt);
    }
    if (m.hearingRequestRemaining > 0) {
      m.hearingRequestRemaining = Math.max(0, m.hearingRequestRemaining - dt);
      if (this.offlineHearingAutoConfirmTimer > 0) {
        this.offlineHearingAutoConfirmTimer = Math.max(0, this.offlineHearingAutoConfirmTimer - dt);
        if (this.offlineHearingAutoConfirmTimer === 0) {
          this.openOfflineHearing();
          return;
        }
      }
      if (m.hearingRequestRemaining === 0) {
        m.hearingInitiatorId = "";
        this.forceReport = true;
      }
    }

    // Record real local doorTransition entries as the operator crosses room boundaries
    const currentRoom = roomAt(this.localPose);
    if (currentRoom && this.offlineLastRoomId && currentRoom.id !== this.offlineLastRoomId) {
      const fromId = this.offlineLastRoomId;
      const toId = currentRoom.id;
      const door = sector07.doors.find(
        d => (d.rooms[0] === fromId && d.rooms[1] === toId) || (d.rooms[0] === toId && d.rooms[1] === fromId),
      );
      this.pushOfflineSensorEntry({
        tick: m.tick,
        roomId: toId,
        kind: "doorTransition",
        doorId: door?.id ?? `${fromId}-${toId}`,
        playerId: "local",
      });
      this.offlineLastRoomId = toId;
      this.forceReport = true;
    } else if (currentRoom && !this.offlineLastRoomId) {
      this.offlineLastRoomId = currentRoom.id;
    }

    // Record real biometricStress if personal O2 drops below 45% (rate-limited)
    if (this.offlineStressCooldown > 0) {
      this.offlineStressCooldown = Math.max(0, this.offlineStressCooldown - dt);
    } else if (this.localPose.oxygen < 45) {
      this.offlineStressCooldown = 8;
      this.pushOfflineSensorEntry({
        tick: m.tick,
        roomId: currentRoom?.id ?? "06",
        kind: "biometricStress",
        playerId: "local",
        pulseBpm: Math.min(190, Math.round(124 + (100 - this.localPose.oxygen) * 0.7)),
      });
    }

    this.offlineElapsedSeconds += dt;
    m.phaseRemainingSeconds = Math.max(0, m.phaseRemainingSeconds - dt);

    // Offline solo preview seal auto-refill so tester can try all 8 stations in one session
    if (this.localPose.overrideSealsLeft <= 0 && this.offlineSealRefillTimer > 0) {
      this.offlineSealRefillTimer = Math.max(0, this.offlineSealRefillTimer - dt);
      if (this.offlineSealRefillTimer === 0) {
        this.localPose.overrideSealsLeft = balance.guardrails.overrideSealsPerPlayerPerCycle;
        this.forceReport = true;
      }
    }

    // Final 20s evacuation immunity guardrail
    const enteringImmunity =
      !m.evacuationImmunityActive &&
      m.phase === "evacuation" &&
      m.phaseRemainingSeconds <= balance.guardrails.evacuationImmunitySeconds;
    m.evacuationImmunityActive =
      m.phase === "evacuation" &&
      m.phaseRemainingSeconds <= balance.guardrails.evacuationImmunitySeconds;
    if (enteringImmunity || m.evacuationImmunityActive) {
      this.clearOfflineFaults();
    }

    // Tick down active Phase 2 machine faults
    if (m.reactorBypassRemaining > 0) m.reactorBypassRemaining = Math.max(0, m.reactorBypassRemaining - dt);
    if (m.pumpDivertRemaining > 0) m.pumpDivertRemaining = Math.max(0, m.pumpDivertRemaining - dt);
    if (m.cartWestUnlockRemaining > 0) m.cartWestUnlockRemaining = Math.max(0, m.cartWestUnlockRemaining - dt);
    if (m.cartEastUnlockRemaining > 0) m.cartEastUnlockRemaining = Math.max(0, m.cartEastUnlockRemaining - dt);
    if (m.airlockADelayRemaining > 0) m.airlockADelayRemaining = Math.max(0, m.airlockADelayRemaining - dt);
    if (m.airlockBDelayRemaining > 0) m.airlockBDelayRemaining = Math.max(0, m.airlockBDelayRemaining - dt);
    if (m.powerBusRerouteRemaining > 0) m.powerBusRerouteRemaining = Math.max(0, m.powerBusRerouteRemaining - dt);

    // Tick blackout fuse timer: 30s radar ping + 60s auto-return
    if (m.blackoutActive) {
      m.missingFuseElapsed += dt;
      if (m.missingFuseElapsed >= balance.sabotage.fusePull.radarPingSeconds) {
        m.missingFuseRadarVisible = true;
        m.missingFuseRadarX = this.localPose.x;
        m.missingFuseRadarZ = this.localPose.z;
      }
      if (m.missingFuseElapsed >= balance.sabotage.fusePull.returnSeconds) {
        m.blackoutActive = false;
        m.missingFuseStationId = "";
        m.missingFuseElapsed = 0;
        m.missingFuseRadarVisible = false;
        this.localPose.carryingFuseStationId = "";
        this.forceReport = true;
      }
    }

    const repairingValve = this.localPose.valveHissRemaining > 0;
    // Rear tank valve hiss ([V] preview trigger) — 8%/s drain (never < 1%), hold [E] 3s to tighten
    if (this.localPose.valveHissRemaining > 0) {
      this.localPose.valveHissRemaining = Math.max(0, this.localPose.valveHissRemaining - dt);
      this.localPose.oxygen = clamp(
        this.localPose.oxygen - balance.sabotage.tankValveHiss.drainPercentPerSecond * dt,
        balance.oxygen.criticalFloorPercent,
        100,
      );
      if (interact) {
        this.localPose.valveTightenProgress = clamp(
          this.localPose.valveTightenProgress + (dt * perk.valveTightenMult) / balance.sabotage.tankValveHiss.tightenSeconds,
          0,
          1,
        );
        if (this.localPose.valveTightenProgress >= 1) {
          this.localPose.valveHissRemaining = 0;
          this.localPose.valveTightenProgress = 0;
          this.forceReport = true;
        }
      } else {
        this.localPose.valveTightenProgress = 0;
      }
    } else {
      this.localPose.valveTightenProgress = 0;
    }

    const nearForValve = this.findNearestStation(this.localPose.x, this.localPose.z, m);
    const podBoardingOffline = nearForValve?.id === "pod" && m.phase === "evacuation" && m.podReady;
    if (repairingValve && !podBoardingOffline) interact = false;

    // Subtle system drift (amplified during reactor bypass / pump divert)
    const reactorDrain = m.reactorBypassRemaining > 0 ? 1.95 : 0.65;
    const pumpDrain = m.pumpDivertRemaining > 0 ? 1.95 : 0.65;
    m.reactorStability = clamp(m.reactorStability - reactorDrain * dt, 10, 100);
    m.pumpPressure = clamp(m.pumpPressure - pumpDrain * dt, 10, 100);
    if (this.offlineLastPressureSample - m.pumpPressure >= 8) {
      const drop = Math.round(this.offlineLastPressureSample - m.pumpPressure);
      this.offlineLastPressureSample = m.pumpPressure;
      this.pushOfflineSensorEntry({
        tick: m.tick,
        roomId: "03",
        kind: "pressureDrop",
        deltaKpa: -drop,
      });
    } else if (m.pumpPressure > this.offlineLastPressureSample) {
      this.offlineLastPressureSample = m.pumpPressure;
    }
    const drainRate =
      (m.reactorStability < 40 || m.pumpPressure < 40 ? 0.55 : 0.25) +
      (m.reactorBypassRemaining > 0 ? 0.22 : 0);
    m.oxygenLevel = clamp(m.oxygenLevel - drainRate * dt, 0, 100);
    if (this.localPose.valveHissRemaining <= 0) {
      if (currentRoom?.id === "06") {
        this.localPose.oxygen = clamp(
          this.localPose.oxygen + (4 - 0.35) * dt,
          balance.oxygen.criticalFloorPercent,
          100,
        );
      } else {
        this.localPose.oxygen = clamp(
          this.localPose.oxygen - drainRate * 0.85 * perk.o2DrainMult * dt,
          balance.oxygen.criticalFloorPercent,
          100,
        );
      }
    }

    if (m.oxygenLevel <= 0) {
      this.finishOfflineMatch("collapsed");
      return;
    }

    // Phase timer transitions.
    if (m.phaseRemainingSeconds <= 0) {
      if (m.phase === "preparation" || m.phase === "race") {
        const autoWinner: SledSide = m.eastSledProgress > m.westSledProgress ? "east" : "west";
        this.completeOfflineCycle(autoWinner);
        return;
      } else if (m.phase === "evacuation") {
        this.finishOfflineMatch(this.localPose.boarded ? "evacuated" : "collapsed");
        return;
      }
    }

    const nearest = this.findNearestStation(this.localPose.x, this.localPose.z, m);

    // Check manual brake [E] at brake-west / brake-east
    if (interact && nearest?.id === "brake-west") {
      this.localPose.brakingSide = "west";
    } else if (interact && nearest?.id === "brake-east") {
      this.localPose.brakingSide = "east";
    } else {
      this.localPose.brakingSide = "";
    }

    // Resolve 3s sled recoil warnings (prevented if holding manual brake [E]!)
    if (m.westRecoilWarning > 0) {
      m.westRecoilWarning = Math.max(0, m.westRecoilWarning - dt);
      if (m.westRecoilWarning === 0 && this.localPose.brakingSide !== "west") {
        m.westSledProgress = Math.max(0, m.westSledProgress - SLED_RECOIL_PROGRESS_DROP);
        this.forceReport = true;
      }
    }
    if (m.eastRecoilWarning > 0) {
      m.eastRecoilWarning = Math.max(0, m.eastRecoilWarning - dt);
      if (m.eastRecoilWarning === 0 && this.localPose.brakingSide !== "east") {
        m.eastSledProgress = Math.max(0, m.eastSledProgress - SLED_RECOIL_PROGRESS_DROP);
        this.forceReport = true;
      }
    }

    m.activeFaultCount = countActiveFaults(m);

    // Phase 2 [F] Sabotage triggers in offline solo preview (respecting Phase 3 dualApproval & lineProtection)
    const isRailTarget =
      nearest?.id === "brake-west" ||
      nearest?.id === "brake-east" ||
      nearest?.id === "cart-west" ||
      nearest?.id === "cart-east";
    const blockedByDualApproval = m.dualApprovalRemaining > 0;
    const blockedByLineProtection = m.lineProtectionRemaining > 0 && isRailTarget;

    if (
      sabotage &&
      !interact &&
      nearest &&
      !m.evacuationImmunityActive &&
      !blockedByDualApproval &&
      !blockedByLineProtection &&
      this.localPose.overrideSealsLeft > 0 &&
      m.activeFaultCount < balance.guardrails.maxConcurrentFaults &&
      nearest.id !== "bank"
    ) {
      let triggered = false;
      if (nearest.id === "brake-west" && m.westRecoilWarning <= 0) {
        m.westRecoilWarning = balance.sabotage.sledRecoil.warningSeconds;
        m.westRecoilUsedThisCycle = true;
        triggered = true;
      } else if (nearest.id === "brake-east" && m.eastRecoilWarning <= 0) {
        m.eastRecoilWarning = balance.sabotage.sledRecoil.warningSeconds;
        m.eastRecoilUsedThisCycle = true;
        triggered = true;
      } else if (nearest.id === "reactor" && m.reactorBypassRemaining <= 0) {
        m.reactorBypassRemaining = balance.sabotage.reactorCoolingBypass.seconds;
        triggered = true;
      } else if (nearest.id === "pump" && m.pumpDivertRemaining <= 0) {
        m.pumpDivertRemaining = balance.sabotage.pumpPressureDivert.seconds;
        this.pushOfflineSensorEntry({
          tick: m.tick,
          roomId: nearest.roomId,
          kind: "pressureDrop",
          deltaKpa: -18,
        });
        triggered = true;
      } else if (nearest.id === "cart-west" && m.cartWestUnlockRemaining <= 0) {
        m.cartWestUnlockRemaining = balance.sabotage.cartSteeringUnlock.seconds;
        triggered = true;
      } else if (nearest.id === "cart-east" && m.cartEastUnlockRemaining <= 0) {
        m.cartEastUnlockRemaining = balance.sabotage.cartSteeringUnlock.seconds;
        triggered = true;
      } else if (nearest.id === "air-A" && m.airlockADelayRemaining <= 0) {
        m.airlockADelayRemaining = balance.sabotage.airlockPressureDelay.seconds;
        this.pushOfflineSensorEntry({
          tick: m.tick,
          roomId: nearest.roomId,
          kind: "pressureDrop",
          deltaKpa: -12,
        });
        triggered = true;
      } else if (nearest.id === "air-B" && m.airlockBDelayRemaining <= 0) {
        m.airlockBDelayRemaining = balance.sabotage.airlockPressureDelay.seconds;
        this.pushOfflineSensorEntry({
          tick: m.tick,
          roomId: nearest.roomId,
          kind: "pressureDrop",
          deltaKpa: -12,
        });
        triggered = true;
      } else if (nearest.id === "bus" && m.powerBusRerouteRemaining <= 0) {
        m.powerBusRerouteRemaining = balance.sabotage.powerBusReroute.seconds;
        triggered = true;
      } else if (nearest.id.startsWith("fuse-") && !m.blackoutActive) {
        m.blackoutActive = true;
        m.missingFuseStationId = nearest.id;
        m.missingFuseElapsed = 0;
        m.missingFuseRadarVisible = false;
        this.localPose.carryingFuseStationId = nearest.id;
        triggered = true;
      }

      if (triggered) {
        // Record real overrideZone sensor log entry (perpetrator ID NEVER recorded!)
        this.pushOfflineSensorEntry({
          tick: m.tick,
          roomId: nearest.roomId,
          kind: "overrideZone",
          stationId: nearest.id,
        });
        this.localPose.overrideSealsLeft = Math.max(0, this.localPose.overrideSealsLeft - 1);
        this.offlineSealRefillTimer = 4.0;
        m.activeFaultCount = countActiveFaults(m);
        this.forceReport = true;
      }
    }

    if (!interact || !nearest) {
      this.localPose.interactingStationId = "";
      m.activeFaultCount = countActiveFaults(m);
      return;
    }

    this.localPose.interactingStationId = nearest.id;
    const busFactor = m.powerBusRerouteRemaining > 0 ? 0.65 : 1;
    let repairedFault = false;

    switch (nearest.id) {
      case "cart-west":
        if (m.cartWestUnlockRemaining > 0) {
          m.cartWestUnlockRemaining = 0;
          repairedFault = true;
        }
        if ((m.phase === "preparation" || m.phase === "race") && m.westSledProgress < 100) {
          const speed = 24 * perk.sledPushMult * (m.pumpDivertRemaining > 0 ? 0.65 : 1);
          m.westSledProgress = clamp(m.westSledProgress + speed * dt, 0, 100);
          if (m.westSledProgress >= 100) {
            this.checkHold(m);
            this.completeOfflineCycle("west");
          }
        }
        break;
      case "cart-east":
        if (m.cartEastUnlockRemaining > 0) {
          m.cartEastUnlockRemaining = 0;
          repairedFault = true;
        }
        if ((m.phase === "preparation" || m.phase === "race") && m.eastSledProgress < 100) {
          const speed = 24 * perk.sledPushMult * (m.pumpDivertRemaining > 0 ? 0.65 : 1);
          m.eastSledProgress = clamp(m.eastSledProgress + speed * dt, 0, 100);
          if (m.eastSledProgress >= 100) {
            this.checkHold(m);
            this.completeOfflineCycle("east");
          }
        }
        break;
      case "bank":
        this.localPose.oxygen = clamp(this.localPose.oxygen + 22 * dt, 0, 100);
        if (m.phase === "preparation" && m.bankChargePercent < 100) {
          m.bankChargePercent = clamp(m.bankChargePercent + 30 * busFactor * perk.bankChargeMult * dt, 0, 100);
          if (m.bankChargePercent >= 100) {
            m.banksCompleted += 1;
            m.westBankSealed = true;
            m.eastBankSealed = m.banksCompleted >= 2;
            m.oxygenLevel = clamp(m.oxygenLevel + 10, 0, 100);
            m.podPrepPercent = clamp(m.podPrepPercent + 15, 0, 100);
            m.podReady = m.podPrepPercent >= 100;
            this.forceReport = true;
          }
        }
        break;
      case "reactor":
        if (m.reactorBypassRemaining > 0) {
          m.reactorBypassRemaining = 0;
          repairedFault = true;
        }
        m.reactorStability = clamp(m.reactorStability + 28 * perk.reactorRateMult * dt, 0, 100);
        break;
      case "bus":
        if (m.powerBusRerouteRemaining > 0) {
          m.powerBusRerouteRemaining = 0;
          repairedFault = true;
        }
        m.reactorStability = clamp(m.reactorStability + 20 * perk.reactorRateMult * dt, 0, 100);
        break;
      case "pump":
        if (m.pumpDivertRemaining > 0) {
          m.pumpDivertRemaining = 0;
          repairedFault = true;
        }
        m.pumpPressure = clamp(m.pumpPressure + 28 * perk.pumpRateMult * dt, 0, 100);
        break;
      case "air-A":
        if (m.airlockADelayRemaining > 0) {
          m.airlockADelayRemaining = 0;
          repairedFault = true;
        }
        m.pumpPressure = clamp(m.pumpPressure + 18 * perk.pumpRateMult * dt, 0, 100);
        break;
      case "air-B":
        if (m.airlockBDelayRemaining > 0) {
          m.airlockBDelayRemaining = 0;
          repairedFault = true;
        }
        m.pumpPressure = clamp(m.pumpPressure + 18 * perk.pumpRateMult * dt, 0, 100);
        break;
      case "pod":
        if (!m.podReady) {
          m.podPrepPercent = clamp(m.podPrepPercent + 25 * busFactor * perk.podPrepMult * dt, 0, 100);
          if (m.podPrepPercent >= 100) {
            m.podReady = true;
            this.forceReport = true;
          }
        } else if (m.phase === "evacuation") {
          this.localPose.boarded = true;
          this.checkHold(m);
          this.finishOfflineMatch("evacuated");
        }
        break;
      default:
        if (nearest.id.startsWith("fuse-") && m.blackoutActive && m.missingFuseStationId === nearest.id) {
          m.blackoutActive = false;
          m.missingFuseStationId = "";
          m.missingFuseElapsed = 0;
          m.missingFuseRadarVisible = false;
          this.localPose.carryingFuseStationId = "";
          repairedFault = true;
        }
        break;
    }

    if (repairedFault) {
      this.localPose.overrideSealsLeft = balance.guardrails.overrideSealsPerPlayerPerCycle;
      this.offlineSealRefillTimer = 0;
      this.forceReport = true;
    }
    m.activeFaultCount = countActiveFaults(m);
  }

  private finishHold(stationId: string, title: string, subtitle: string, repaired = false, silentSound = false): void {
    this.interactCompletedLatch = stationId;
    this.heldStation = null;
    this.tightening = false;
    this.localPose.interactingStationId = "";
    this.localPose.brakingSide = "";
    this.completionTime = performance.now();
    this.completionEvent = {
      id: ++this.completionId, stationId, title, subtitle, tone: repaired ? "cyan" : "emerald",
    };
    this.forceReport = true;
    if (!silentSound) this.soundHook?.("complete");
  }

  // Check both before sending input and after simulation/snapshot updates.
  private checkHold(match: PublicMatchSnapshot, includeRace = false): StationPromptInfo | null {
    const prompt = this.buildStationPrompt(match, includeRace);
    const held = this.heldStation;
    // A charge earns confirmation packets until the resulting simulation/snapshot
    // confirms completion, even if E was released during network transit.
    if (this.pendingCharge) {
      const { station, sentAt } = this.pendingCharge;
      const boarded = station.id === "pod" && this.localPose.boarded;
      // A fuse may return by itself after 60 s. Only credit a live, submitted hold.
      const fuse = station.id.startsWith("fuse-");
      const fixed = station.countermeasure && prompt?.id === station.id && !prompt.countermeasure &&
        (!fuse || (this.input.has("KeyE") && this.interactCompletedLatch === station.id));
      if (boarded || fixed) {
        this.pendingCharge = null;
        this.finishHold(
          station.id,
          boarded ? "Kapsüle Bindin!" : "Arıza Giderildi!",
          station.name,
          fixed,
          boarded,
        );
        if (!this.input.has("KeyE")) this.releaseHold();
        return this.buildStationPrompt(match);
      }
      if (performance.now() - sentAt > 3500 || (fuse && !this.input.has("KeyE"))) {
        this.pendingCharge = null;
      }
    }
    if (!this.input.has("KeyE") || this.inputBlocked) {
      this.releaseHold();
      return prompt;
    }
    if (this.tightening && this.localPose.valveHissRemaining <= 0) {
      this.finishHold("valve", "Valf Kapatıldı!", "Oksijen sızıntısı durdu", true);
    } else if (held && prompt?.id === held.id) {
      const prepared = held.id === "pod" && !held.chargeMs && match.podReady;
      const reachedFull = !held.countermeasure && !held.chargeMs && held.progress < 100 &&
        (prepared || (prompt.progress >= 100 && (prompt.completed || prompt.actionMode === "nominal")));
      if (reachedFull && prepared) {
        this.finishHold("pod", "Kapsül Hazır! (%100)",
          match.phase === "evacuation" ? "Binmek için E tuşunu tekrar basılı tut" : "Tahliye başlayınca binebilirsin");
      } else if (reachedFull) {
        const title = prompt.id === "bank" ? "Oksijen Deposu Doldu!"
          : prompt.completed ? "Kızak Hedefte!" : "Tamir Bitti!";
        this.finishHold(prompt.id, title, prompt.hint);
      } else if (held.countermeasure && !prompt.countermeasure) {
        // A timeout or another operator resolving a fault during charge is not our repair.
        if (held.id.startsWith("brake-")) {
          this.finishHold(held.id, "Kızak Durdu!", held.name, true);
        } else if (held.id.startsWith("cart-") && performance.now() - this.holdStartedAt >= (held.chargeMs ?? 1000) - tickMs * 3) {
          this.finishHold(held.id, "Kızağın Kilidi Açıldı!", held.name, true);
        } else {
          this.heldStation = null;
          this.interactCompletedLatch = held.id;
        }
      } else if (held.chargeMs !== prompt.chargeMs) {
        this.heldStation = null;
      } else return prompt;
    } else {
      this.heldStation = null;
      return prompt;
    }
    return this.buildStationPrompt(match);
  }

  private interactionInput(match: PublicMatchSnapshot): boolean {
    const prompt = this.checkHold(match);
    const pressed = this.pendingPress;
    this.pendingPress = null;
    if (this.pendingCharge) {
      if (this.inputBlocked || this.localPose.boarded || !this.canPlay()) return false;
      if (prompt?.id === this.pendingCharge.station.id) {
        return performance.now() - this.pendingCharge.sentAt < 200;
      }
    }
    if (this.interactCompletedLatch || this.inputBlocked || this.localPose.boarded || !this.canPlay()) return false;
    this.tightening = !prompt?.working && this.input.has("KeyE") && this.localPose.valveHissRemaining > 0;
    if (!prompt?.working && !this.tightening) {
      this.heldStation = null;
      return prompt?.actionMode === "press" && !prompt.countermeasure && pressed === prompt.id;
    }

    if (prompt?.working && !this.heldStation && prompt.chargeMs) this.startChargeClock();
    this.heldStation = prompt?.working ? prompt : null;
    const station = this.heldStation;
    // Steering already requires continuous input for one second online.
    const serverTimed = this.link.status === "online" && station?.id.startsWith("cart-");
    if (station?.chargeMs && station.progress >= 100 && !serverTimed) {
      this.pendingCharge = { station, sentAt: performance.now() };
      this.interactCompletedLatch = station.id;
      this.heldStation = null;
      this.forceReport = true;
      return true;
    }
    if (performance.now() >= this.nextWorkTick) {
      this.nextWorkTick = performance.now() + (station?.chargeMs ? 240 : 320);
      this.soundHook?.("workTick", station ? station.progress / 100 : this.localPose.valveTightenProgress);
    }
    return !station?.chargeMs || !!serverTimed;
  }

  private snapVisualLocalPose(): void {
    this.prevLocalX = this.localPose.x;
    this.prevLocalZ = this.localPose.z;
    this.visualLocalX = this.localPose.x;
    this.visualLocalZ = this.localPose.z;
    this.visualLocalInitialized = true;
    this.onlineStopIdleSec = 0;
    this.syncRenderLocalPoseFields();
  }

  private syncRenderLocalPoseFields(): void {
    copyPlayerSnapshot(this.localPose, this.renderLocalPose);
    if (this.visualLocalInitialized) {
      this.renderLocalPose.x = this.visualLocalX;
      this.renderLocalPose.z = this.visualLocalZ;
    }
  }

  private updateSledColliders(match: PublicMatchSnapshot): void {
    const winner = cycleWinnerFor(match);
    this.sledColliders[0].x = sledCenterX("west", match.westSledProgress, winner === "west");
    this.sledColliders[1].x = sledCenterX("east", match.eastSledProgress, winner === "east");
  }

  private fillDynamicBarriers(match: PublicMatchSnapshot, refZ: number, includeStatic: boolean, out: AABB[]): AABB[] {
    this.updateSledColliders(match);
    out.length = includeStatic ? movementBarriers.length : 0;
    out.push(this.sledColliders[0], this.sledColliders[1]);
    for (let i = 0; i < sector07.airlocks.length; i++) {
      const lock = sector07.airlocks[i]!;
      const active = lock.id === "A" ? match.airlockADelayRemaining > 0 : match.airlockBDelayRemaining > 0;
      if (!active) continue;
      const box = this.airlockBarrierScratch[i]!;
      box.z = lock.z + (refZ < lock.z ? 1 : -1) * balance.movement.radiusM;
      out.push(box);
    }
    return out;
  }

  private updateRenderLocalPose(match: PublicMatchSnapshot, dt: number): boolean {
    const safeDt = Math.max(0, Math.min(0.05, dt));
    const allowMotion = !this.inputBlocked && !this.localPose.boarded && this.canPlay();
    const { right, forward } = this.input.movement(this.controller.mode === "firstPerson");
    const hasInput = allowMotion && (right !== 0 || forward !== 0);
    const move = hasInput ? this.controller.worldMovement(right, forward) : this.zeroMove;
    const moving = move.x !== 0 || move.z !== 0;

    if (this.link.status === "online") {
      if (!this.visualLocalInitialized) {
        this.visualLocalX = this.localPose.x;
        this.visualLocalZ = this.localPose.z;
        this.visualLocalInitialized = true;
        this.onlineStopIdleSec = 0;
      } else if (moving) {
        this.onlineStopIdleSec = 0;
        const lowO2Floor = getOperatorProfile(this.localPose.slot).perk.lowO2SpeedFloor;
        const speed = balance.movement.speedMps * (this.localPose.oxygen <= 15 ? lowO2Floor : 1);
        const barriers = this.fillDynamicBarriers(match, this.visualLocalZ, true, this.predictBarriersScratch);
        this.predictOrigin.x = this.visualLocalX;
        this.predictOrigin.z = this.visualLocalZ;
        this.predictDelta.x = move.x * speed * safeDt;
        this.predictDelta.z = move.z * speed * safeDt;
        const stepped = moveCircle(this.predictOrigin, this.predictDelta, balance.movement.radiusM, barriers);
        this.visualLocalX = stepped.x;
        this.visualLocalZ = stepped.z;

        const errX = this.localPose.x - this.visualLocalX;
        const errZ = this.localPose.z - this.visualLocalZ;
        const err = Math.hypot(errX, errZ);
        if (err > 1.8) {
          this.visualLocalX = this.localPose.x;
          this.visualLocalZ = this.localPose.z;
        } else if (err > 0.38) {
          const pull = 1 - Math.exp(-10 * safeDt);
          this.visualLocalX += errX * pull;
          this.visualLocalZ += errZ * pull;
        } else if (err > 0.015) {
          const pull = 1 - Math.exp(-3.5 * safeDt);
          this.visualLocalX += errX * pull;
          this.visualLocalZ += errZ * pull;
        }
      } else {
        // Released WASD: stop immediately (zero coasting); wait briefly for stop packet before settling residual.
        this.onlineStopIdleSec += safeDt;
        const errX = this.localPose.x - this.visualLocalX;
        const errZ = this.localPose.z - this.visualLocalZ;
        const err = Math.hypot(errX, errZ);
        if (err > 1.8) {
          this.visualLocalX = this.localPose.x;
          this.visualLocalZ = this.localPose.z;
        } else if (this.onlineStopIdleSec >= 0.075 || err > 0.55) {
          if (err < 0.002) {
            this.visualLocalX = this.localPose.x;
            this.visualLocalZ = this.localPose.z;
          } else {
            const settle = 1 - Math.exp(-16 * safeDt);
            this.visualLocalX += errX * settle;
            this.visualLocalZ += errZ * settle;
          }
        }
      }
    } else {
      const dx = this.localPose.x - this.prevLocalX;
      const dz = this.localPose.z - this.prevLocalZ;
      const stepDist = Math.hypot(dx, dz);
      if (!this.visualLocalInitialized || stepDist > 1.8 || stepDist < 1e-6) {
        this.visualLocalX = this.localPose.x;
        this.visualLocalZ = this.localPose.z;
      } else {
        const alpha = clamp(this.elapsed / tickMs, 0, 1);
        this.visualLocalX = this.prevLocalX + dx * alpha;
        this.visualLocalZ = this.prevLocalZ + dz * alpha;
      }
      this.visualLocalInitialized = true;
    }

    this.syncRenderLocalPoseFields();
    if (this.controller instanceof FirstPersonCameraController) {
      this.localPose.yaw = this.controller.getYaw();
      this.renderLocalPose.yaw = this.localPose.yaw;
    } else if (this.link.status === "online" && moving) {
      this.renderLocalPose.yaw = Math.atan2(move.x, move.z);
    }
    return moving;
  }

  private tick(): void {
    const { right, forward } = this.input.movement(this.controller.mode === "firstPerson");
    const allowMotion = !this.inputBlocked && !this.localPose.boarded && this.canPlay();
    const move = allowMotion ? this.controller.worldMovement(right, forward) : this.zeroMove;
    const moveX0 = move.x;
    const moveZ0 = move.z;
    const sabotage = allowMotion && this.input.has("KeyF");
    const prevX = this.hasLastTickPos ? this.lastTickX : this.localPose.x;
    const prevZ = this.hasLastTickPos ? this.lastTickZ : this.localPose.z;
    const rawYaw = this.controller instanceof FirstPersonCameraController
      ? this.controller.getYaw()
      : moveX0 || moveZ0 ? Math.atan2(moveX0, moveZ0) : this.localPose.yaw;
    const yaw = clamp(Number.isFinite(rawYaw) ? rawYaw : 0, -Math.PI, Math.PI);

    const packet: InputPacket = {
      seq: ++this.seq,
      moveX: moveX0,
      moveZ: moveZ0,
      yaw,
      interact: false,
      sabotage,
    };

    if (this.link.status === "online") {
      const room = this.link.room;
      const player = room?.state.players.get(room.sessionId);
      if (player) copyPlayerSnapshot(player, this.localPose);
      packet.interact = this.interactionInput(this.getCurrentMatch());
      this.link.sendInput(packet);
    } else {
      let moveX = moveX0;
      let moveZ = moveZ0;
      if (this.localPose.oxygen <= 15) {
        const lowO2Floor = getOperatorProfile(this.localPose.slot).perk.lowO2SpeedFloor;
        const scale = lowO2Floor / Math.max(1, Math.hypot(moveX, moveZ));
        moveX *= scale;
        moveZ *= scale;
      }
      // Feed the existing offline solver the same moving hulls and radius-offset airlocks as matchEngine.ts.
      const m = this.offlineMatch;
      this.prevLocalX = this.localPose.x;
      this.prevLocalZ = this.localPose.z;
      const extras = this.fillDynamicBarriers(m, this.localPose.z, false, this.extraBarriersScratch);
      const next = stepMovement(this.localPose, { moveX, moveZ }, [], extras);
      this.localPose.x = next.x;
      this.localPose.z = next.z;
      if (Math.hypot(next.x - this.prevLocalX, next.z - this.prevLocalZ) > 1.8) {
        this.prevLocalX = next.x;
        this.prevLocalZ = next.z;
      }
      this.localPose.yaw = packet.yaw;
      this.stepOfflineSimulation(this.interactionInput(m), sabotage);
      this.checkHold(m);
    }

    // syncScene also copies online snapshots between ticks. Compare with the
    // last tick, not the last render or the requested velocity.
    const { x, z } = this.localPose;
    this.lastTickX = x;
    this.lastTickZ = z;
    this.hasLastTickPos = true;
    if ((moveX0 || moveZ0) && this.lastTime >= this.nextStep) {
      const actualMovedDist = Math.hypot(x - prevX, z - prevZ);
      if (actualMovedDist > 0.02 && actualMovedDist < 1) {
        this.nextStep = this.lastTime + 410;
        this.soundHook?.("step");
      }
    }
  }

  private ensureLocalSlot(slot: number): void {
    const clampedSlot = clamp(Math.floor(slot), 0, OP_ROSTER.length - 1);
    if (this.local.slot === clampedSlot) return;
    disposeObject(this.local.root);
    this.local = createOperator(true, clampedSlot, this.lamps, () => this.controller.camera);
    this.local.root.position.set(this.localPose.x, 0, this.localPose.z);
    this.local.root.rotation.y = this.localPose.yaw;
    this.scene.add(this.local.root);
  }

  private getCurrentMatch(): PublicMatchSnapshot {
    const onlineState = this.link.state;
    return onlineState ? copyMatchSnapshot(onlineState, this.matchScratch) : this.offlineMatch;
  }

  private syncCeilingVisibility(): void {
    const showCeiling = this.controller.mode === "firstPerson";
    if (this.lastCeilingVisible === showCeiling) return;
    this.lastCeilingVisible = showCeiling;
    for (const group of this.ceilingGroups) {
      group.visible = showCeiling;
    }
  }

  private updateBlackoutLighting(blackoutActive: boolean, evacuationActive: boolean, dt: number): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    this.lightTime += safeDt;
    const blend = 1 - Math.exp(-5.5 * safeDt);
    this.blackoutFactor += ((blackoutActive ? 1 : 0) - this.blackoutFactor) * blend;
    this.evacFactor += ((evacuationActive ? 1 : 0) - this.evacFactor) * blend;
    setOperatorBlackoutLevel(this.blackoutFactor);
    this.lamps.beginFrame();

    const emergencyFraction = balance.sabotage.fusePull.emergencyLightFraction;
    const lightMul = 1 - this.blackoutFactor * (1 - emergencyFraction);
    this.hemiLight.intensity = 1.28 * lightMul;
    this.keyLight.intensity = 2.05 * lightMul;
    // Preserve a subtle rim floor during 12% blackout so operator silhouettes & reflective visors stay readable.
    this.rimLight.intensity = 0.48 * (lightMul + 0.1 * this.blackoutFactor);
    if (this.deckPools?.material) {
      this.deckPools.material.opacity = 0.38 * lightMul;
    }
    for (let i = 0; i < this.roomLights.length; i++) {
      this.roomLights[i]!.intensity = 11 * lightMul;
    }

    const liftMul = 1 - this.blackoutFactor * 0.78;
    for (let i = 0; i < this.liftLights.length; i++) {
      this.liftLights[i]!.intensity = 16 * liftMul;
    }
    // Smooth, non-flickering emergency alarm cadence for blackout & evacuation phases.
    const blackoutWave = this.blackoutFactor * 0.24 * Math.sin(this.lightTime * 6.0);
    const evacWave = this.evacFactor * (0.14 + 0.22 * (0.5 + 0.5 * Math.sin(this.lightTime * 4.2)));
    const alarmMul = 1 + blackoutWave + evacWave;
    for (let i = 0; i < this.alarmLights.length; i++) {
      this.alarmLights[i]!.intensity = 22 * alarmMul;
    }

    this.currentBg.copy(this.normalBg).lerp(this.blackoutBg, this.blackoutFactor);
  }

  private lastFaultCount = 0;
  private lastBlackout = false;
  private lastHiss = false;
  private lastBoarded = false;
  private winnerMask = 0;
  private lastPhase: MatchPhase = "lobby";
  private lastOverrideSealsLeft = balance.guardrails.overrideSealsPerPlayerPerCycle;
  private lastWestRecoil = false;
  private lastEastRecoil = false;
  private nextLowO2Sound = 0;

  private syncScene(dt: number): PublicMatchSnapshot {
    const room = this.link.status === "online" ? this.link.room : undefined;
    const onlinePlayers = room?.state.players;
    const match = this.getCurrentMatch();

    // Keep cached CeilingGroup nodes hidden in 45° isometric mode and visible in firstPerson mode
    this.syncCeilingVisibility();

    // Update 12% emergency blackout & evacuation lighting BEFORE updating operators so flashlight cones stay in sync
    this.updateBlackoutLighting(match.blackoutActive, match.phase === "evacuation", dt);
    if (this.lastSectorBlackout !== match.blackoutActive) {
      this.lastSectorBlackout = match.blackoutActive;
      (this.sectorRoot.userData.setBlackout as ((active: boolean) => void) | undefined)?.(match.blackoutActive);
    }

    if (room && onlinePlayers) {
      onlinePlayers.forEach((rawState, id) => {
        if (id === room.sessionId) {
          const prevSlot = this.localPose.slot;
          copyPlayerSnapshot(rawState, this.localPose);
          if (this.localPose.slot !== prevSlot) {
            this.ensureLocalSlot(this.localPose.slot);
            this.snapVisualLocalPose();
            this.forceReport = true;
          } else {
            this.ensureLocalSlot(this.localPose.slot);
          }
          return;
        }
        const state = copyPlayerSnapshot(rawState, this.remotePoseScratch);
        let operator = this.remote.get(id);
        if (!operator || operator.slot !== state.slot) {
          if (operator) disposeObject(operator.root);
          operator = createOperator(false, state.slot, this.lamps);
          this.remote.set(id, operator);
          this.scene.add(operator.root);
        }
        operator.update(state, dt, false);
      });
    }

    for (const [id, operator] of this.remote) {
      if (!onlinePlayers?.has(id)) {
        disposeObject(operator.root);
        this.remote.delete(id);
      }
    }

    const walking = this.updateRenderLocalPose(match, dt);
    if (this.controller instanceof FirstPersonCameraController) {
      this.updateSledColliders(match);
      this.controller.update(this.renderLocalPose, dt, walking, this.sledColliders);
    } else {
      this.controller.update(this.renderLocalPose, dt);
    }
    const prompt = this.checkHold(match);
    if (this.interactCompletedLatch) {
      this.localPose.interactingStationId = "";
      this.localPose.brakingSide = "";
      this.renderLocalPose.interactingStationId = "";
      this.renderLocalPose.brakingSide = "";
    }
    this.local.update(this.renderLocalPose, dt, this.controller.mode === "firstPerson");

    const inMatch = match.phase !== "lobby" && match.phase !== "result";
    this.updatePings(performance.now(), !inMatch);
    soundEngine.setAtmosphereMode(!inMatch ? "idle" : match.phase === "evacuation" ? "evacuation"
      : match.blackoutActive ? "blackout"
      : this.localPose.oxygen <= 25 || match.oxygenLevel <= 30 ? "lowO2" : "normal");
    const winners = (match.cycleWinner1 !== "none" ? 1 : 0)
      | (match.cycleWinner2 !== "none" ? 2 : 0) | (match.cycleWinner3 !== "none" ? 4 : 0);
    if (winners & ~this.winnerMask) soundEngine.playSledVictory();
    this.winnerMask = winners;
    if (match.phase === "evacuation" && this.lastPhase !== "evacuation") soundEngine.playEvacuationHorn();
    if ((match.phase === "hearing") !== (this.lastPhase === "hearing")) soundEngine.playHearingChime();
    const hiss = this.localPose.valveHissRemaining > 0;
    const newlyBlackout = match.blackoutActive && !this.lastBlackout;
    const sealSpent = inMatch && this.lastPhase !== "lobby" && this.localPose.overrideSealsLeft < this.lastOverrideSealsLeft;
    const faultRose = inMatch && this.lastPhase !== "lobby" && match.activeFaultCount > this.lastFaultCount;
    const westRecoil = match.westRecoilWarning > 0;
    const eastRecoil = match.eastRecoilWarning > 0;

    if (hiss && !this.lastHiss) this.soundHook?.("valveHiss");
    if (newlyBlackout) this.soundHook?.("blackout");
    if (faultRose) soundEngine.playSabotageAlert();
    else if (sealSpent && !newlyBlackout) {
      this.soundHook?.("sabotage");
    }
    if ((westRecoil && !this.lastWestRecoil) || (eastRecoil && !this.lastEastRecoil)) {
      this.soundHook?.("recoilAlarm");
    }
    if (this.localPose.boarded && !this.lastBoarded) this.soundHook?.("boardPod");
    if (
      inMatch &&
      match.phase !== "hearing" &&
      !this.localPose.boarded &&
      (this.localPose.oxygen <= 20 || match.oxygenLevel <= 20) &&
      this.lastTime >= this.nextLowO2Sound
    ) {
      this.nextLowO2Sound = this.lastTime + 2200;
      this.soundHook?.("lowO2");
    }
    if (match.phase === "result" && this.lastPhase !== "result" && this.lastPhase !== "lobby") {
      this.soundHook?.("matchEnd", match.outcome === "evacuated" ? 1 : 0);
    }

    this.lastHiss = hiss;
    this.lastBlackout = match.blackoutActive;
    this.lastFaultCount = match.activeFaultCount;
    this.lastPhase = match.phase;
    this.lastBoarded = this.localPose.boarded;
    this.lastOverrideSealsLeft = this.localPose.overrideSealsLeft;
    this.lastWestRecoil = westRecoil;
    this.lastEastRecoil = eastRecoil;

    const age = performance.now() - this.completionTime;
    if (this.completionEvent && (age >= 3500 || match.phase === "lobby")) {
      this.completionEvent = null;
      this.forceReport = true;
    }
    const filling = !!prompt && (prompt.working || this.pendingCharge?.station.id === prompt.id);
    const pulse = this.completionEvent && this.completionEvent.stationId !== "valve" && !filling
      ? Math.max(0, 1 - age / 900) : 0;
    this.worldVisuals.update(match, prompt?.id ?? "", dt);
    (this.worldVisuals.setActiveStationFeedback as (
      id: string | null,
      p: number,
      w: boolean,
      pulse: number,
      fp?: boolean,
    ) => void)(
      pulse ? this.completionEvent!.stationId : prompt?.id ?? null,
      (prompt?.progress ?? 0) / 100,
      filling,
      pulse,
      this.controller.mode === "firstPerson",
    );
    return match;
  }

  private offlineBotSlots(): readonly [number, number, number] {
    const slots: number[] = [];
    for (let i = 0; i < OP_ROSTER.length && slots.length < 3; i++) {
      if (i !== this.localPose.slot) slots.push(i);
    }
    return [slots[0] ?? 1, slots[1] ?? 2, slots[2] ?? 3];
  }

  private buildOperatorsStatus(): OperatorStatusInfo[] {
    const room = this.link.status === "online" ? this.link.room : undefined;
    const list: OperatorStatusInfo[] = [];

    if (room?.state.players) {
      room.state.players.forEach((rawState, id) => {
        const state = copyPlayerSnapshot(rawState, this.remotePoseScratch);
        const profile = OP_ROSTER[state.slot % OP_ROSTER.length]!;
        list.push({
          id,
          slot: state.slot,
          code: profile.code,
          name: state.name || profile.name,
          isLocal: id === room.sessionId,
          accentColor: hexToCss(profile.accentHex),
          hearingVote: state.hearingVote,
        });
      });
      list.sort((a, b) => a.slot - b.slot);
      return list;
    }

    const localProfile = OP_ROSTER[this.localPose.slot % OP_ROSTER.length]!;
    list.push({
      id: "local",
      slot: this.localPose.slot,
      code: localProfile.code,
      name: this.localPose.name || localProfile.name,
      isLocal: true,
      accentColor: hexToCss(localProfile.accentHex),
      hearingVote: this.localPose.hearingVote,
    });

    if (this.offlineMatch.phase !== "lobby") {
      const botIds = ["bot-2", "bot-3", "bot-4"] as const;
      const botSlots = this.offlineBotSlots();
      botIds.forEach((botId, idx) => {
        const slot = botSlots[idx]!;
        const profile = getOperatorProfile(slot);
        list.push({
          id: botId,
          slot,
          code: profile.code,
          name: profile.name,
          isLocal: false,
          accentColor: hexToCss(profile.accentHex),
          hearingVote: this.offlineBotVotes[botId] ?? "",
        });
      });
    }

    return list;
  }

  private buildLobbyPlayers(): LobbyPlayerInfo[] {
    const room = this.link.status === "online" ? this.link.room : undefined;
    const list: LobbyPlayerInfo[] = [];

    if (room?.state.players) {
      room.state.players.forEach((state, id) => {
        const profile = OP_ROSTER[state.slot % OP_ROSTER.length]!;
        list.push({
          id,
          slot: state.slot,
          code: profile.code,
          name: state.name || profile.name,
          role: profile.role,
          ready: state.ready,
          isLocal: id === room.sessionId,
          accentColor: hexToCss(profile.accentHex),
        });
      });
      list.sort((a, b) => a.slot - b.slot);
      return list;
    }

    const localProfile = OP_ROSTER[this.localPose.slot % OP_ROSTER.length]!;
    list.push({
      id: "local",
      slot: this.localPose.slot,
      code: localProfile.code,
      name: this.localPose.name || localProfile.name,
      role: localProfile.role,
      ready: this.localPose.ready,
      isLocal: true,
      accentColor: hexToCss(localProfile.accentHex),
    });
    return list;
  }

  private publishTelemetry(match: PublicMatchSnapshot): void {
    const room = roomAt(this.localPose);
    const lobbyPlayers = this.buildLobbyPlayers();
    const operators = this.buildOperatorsStatus();
    const priorityDoc = this.link.status === "online" ? this.link.priorityDoc : this.offlinePriorityDoc;
    const matchResult = this.link.status === "online" ? this.link.matchResult : this.offlineResult;
    const sensorEntries =
      this.link.status === "online" ? [...this.link.sensorEntries] : [...this.offlineSensorLog];
    const lastHearingClosed =
      this.link.status === "online" ? this.link.lastHearingClosed : this.offlineLastHearingClosed;

    const nearestStation = this.buildStationPrompt(match);
    // Keep the final frame of a completed hold legible even when the
    // simulation immediately replaces the repair with a different action.
    if (nearestStation && !nearestStation.working && nearestStation.id === this.completionEvent?.stationId &&
        performance.now() - this.completionTime < 350 && !nearestStation.completed) {
      nearestStation.actionMode = "done";
      nearestStation.completed = true;
      nearestStation.actionVerb = "Tamamlandı";
      nearestStation.hint = this.completionEvent.title;
      nearestStation.statusTag = undefined;
      nearestStation.progress = 100;
    }

    this.report({
      recentPings: this.recentPings.slice(),
      completionEvent: this.completionEvent,
      firstPerson: this.controller.mode === "firstPerson",
      x: this.localPose.x,
      z: this.localPose.z,
      room: room ? formatRoomName(room.id) : "Koridor",
      status: this.link.status,
      connectionNotice: this.link.notice,
      localId: this.link.sessionId ?? "local",
      localSlot: this.localPose.slot,
      localName: this.localPose.name,
      localOxygen: this.localPose.oxygen,
      localReady: this.localPose.ready,
      localBoarded: this.localPose.boarded,
      localOverrideSealsLeft: this.localPose.overrideSealsLeft,
      localValveHissRemaining: this.localPose.valveHissRemaining,
      localValveLoosenProgress: this.localPose.valveLoosenProgress,
      localValveTightenProgress: this.localPose.valveTightenProgress,
      localCarryingFuseStationId: this.localPose.carryingFuseStationId,
      localBrakingSide: this.localPose.brakingSide,
      localHearingVote: this.localPose.hearingVote,
      playersCount: lobbyPlayers.length,
      lobbyPlayers,
      operators,
      match: { ...match },
      nearestStation,
      priorityDoc,
      matchResult,
      sensorEntries,
      lastHearingClosed,
    });
  }

  // Both the renderer and the charge timer consume the same fixed-step budget.
  private advanceSimulation(): void {
    const now = performance.now();
    if (this.simulationTime) this.elapsed += Math.min(150, now - this.simulationTime);
    this.simulationTime = now;
    while (this.elapsed >= tickMs) {
      this.tick();
      this.elapsed -= tickMs;
    }
  }

  private frame = (time: number): void => {
    if (this.disposed) return;
    const ms = this.lastTime ? Math.min(150, time - this.lastTime) : 0;
    this.lastTime = time;
    if (this.controller instanceof FirstPersonCameraController) {
      if (this.inputBlocked || this.lookBlocked || !this.canPlay() || this.localPose.boarded) {
        this.input.clearLook();
      } else {
        if (this.lookInputMode === "drag" && document.pointerLockElement === this.renderer.domElement) {
          this.input.clearLook();
        }
        const { yaw, pitch } = this.input.consumeLook(ms / 1000);
        this.controller.rotate(yaw * this.lookSensitivity, pitch * this.lookSensitivity);
      }
    }
    this.advanceSimulation();
    const dt = ms / 1000;
    const match = this.syncScene(dt);
    this.renderer.render(this.scene, this.controller.camera);

    if (this.forceReport || time - this.lastReport >= (this.heldStation?.chargeMs ? 40 : 100)) {
      this.forceReport = false;
      this.lastReport = time;
      this.publishTelemetry(match);
    }
  };

  dispose(): void {
    this.disposed = true;
    soundEngine.setAtmosphereMode("idle");
    this.stopChargeClock();
    this.renderer.setAnimationLoop(null);
    this.unbindLook();
    this.observer.disconnect();
    window.removeEventListener("keydown", this.keyDown);
    window.removeEventListener("keyup", this.keyUp);
    window.removeEventListener("blur", this.clear);
    window.removeEventListener("contextmenu", this.contextMenu);
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.link.close();
    this.lamps.dispose();
    disposeObject(this.scene);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
