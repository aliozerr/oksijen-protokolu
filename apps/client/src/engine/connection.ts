import { Client, type Room } from "colyseus.js";
import {
  type QuickPingEvent, type QuickPingKind, type SendPingPayload,
  OP_ROSTER,
  ROOM_NAME,
  balance,
  type CastVotePayload,
  type CyclePriorityDoc,
  type HearingClosedPayload,
  type HearingVoteOption,
  type InputPacket,
  type MatchPhase,
  type MatchResultPayload,
  type PlayerSnapshot,
  type PublicMatchSnapshot,
  type SelectSlotPayload,
  type SensorLogEntry,
  type SensorLogPayload,
  type SetNamePayload,
  type SetReadyPayload,
} from "@oksijen/shared";

/** Backwards-compatible alias for operator state consumers. */
export type OperatorState = PlayerSnapshot;

export interface RoomStateSnapshot extends PublicMatchSnapshot {
  players: Map<string, PlayerSnapshot>;
}

/** Default Phase 1 + Phase 2 public match snapshot for initial / offline states. */
export function createDefaultMatchSnapshot(roomCode = "S07-YEREL"): PublicMatchSnapshot {
  return {
    roomCode,
    hostId: "",
    phase: "lobby",
    cycle: 1,
    phaseRemainingSeconds: 0,
    oxygenLevel: balance.oxygen.initialPercent,
    westSledProgress: 0,
    eastSledProgress: 0,
    westBankSealed: false,
    eastBankSealed: false,
    bankChargePercent: 0,
    banksCompleted: 0,
    reactorStability: 88,
    pumpPressure: 86,
    podPrepPercent: 0,
    podReady: false,
    cycleWinner1: "none",
    cycleWinner2: "none",
    cycleWinner3: "none",
    outcome: "none",
    tick: 0,
    // Phase 2 — Physical Sabotage, Blackout & Guardrails
    activeFaultCount: 0,
    westRecoilWarning: 0,
    eastRecoilWarning: 0,
    westRecoilUsedThisCycle: false,
    eastRecoilUsedThisCycle: false,
    reactorBypassRemaining: 0,
    pumpDivertRemaining: 0,
    cartWestUnlockRemaining: 0,
    cartEastUnlockRemaining: 0,
    airlockADelayRemaining: 0,
    airlockBDelayRemaining: 0,
    powerBusRerouteRemaining: 0,
    blackoutActive: false,
    missingFuseStationId: "",
    missingFuseElapsed: 0,
    missingFuseRadarVisible: false,
    missingFuseRadarX: 0,
    missingFuseRadarZ: 0,
    evacuationImmunityActive: false,
    // Phase 3 — Protocol Hearing & Sensor Log
    hearingsUsed: 0,
    hearingCooldownRemaining: 0,
    hearingInitiatorId: "",
    hearingRequestRemaining: 0,
    hearingRemainingSeconds: 0,
    hearingLastOutcome: "",
    dualApprovalRemaining: 0,
    lineProtectionRemaining: 0,
    sensorLogCount: 0,
    cooldownStations: "",
  };
}

/** Copy a Colyseus or local PublicMatchSnapshot with safe defaults for all Phase 2 fields. */
export function normalizeMatchSnapshot(source: Partial<PublicMatchSnapshot>): PublicMatchSnapshot {
  const base = createDefaultMatchSnapshot(source.roomCode ?? "S07-YEREL");
  return {
    roomCode: source.roomCode ?? base.roomCode,
    hostId: source.hostId ?? "",
    phase: source.phase ?? base.phase,
    cycle: source.cycle ?? base.cycle,
    phaseRemainingSeconds: source.phaseRemainingSeconds ?? base.phaseRemainingSeconds,
    oxygenLevel: source.oxygenLevel ?? base.oxygenLevel,
    westSledProgress: source.westSledProgress ?? base.westSledProgress,
    eastSledProgress: source.eastSledProgress ?? base.eastSledProgress,
    westBankSealed: source.westBankSealed ?? base.westBankSealed,
    eastBankSealed: source.eastBankSealed ?? base.eastBankSealed,
    bankChargePercent: source.bankChargePercent ?? base.bankChargePercent,
    banksCompleted: source.banksCompleted ?? base.banksCompleted,
    reactorStability: source.reactorStability ?? base.reactorStability,
    pumpPressure: source.pumpPressure ?? base.pumpPressure,
    podPrepPercent: source.podPrepPercent ?? base.podPrepPercent,
    podReady: source.podReady ?? base.podReady,
    cycleWinner1: source.cycleWinner1 ?? base.cycleWinner1,
    cycleWinner2: source.cycleWinner2 ?? base.cycleWinner2,
    cycleWinner3: source.cycleWinner3 ?? base.cycleWinner3,
    outcome: source.outcome ?? base.outcome,
    tick: source.tick ?? base.tick,
    activeFaultCount: source.activeFaultCount ?? 0,
    westRecoilWarning: source.westRecoilWarning ?? 0,
    eastRecoilWarning: source.eastRecoilWarning ?? 0,
    westRecoilUsedThisCycle: Boolean(source.westRecoilUsedThisCycle),
    eastRecoilUsedThisCycle: Boolean(source.eastRecoilUsedThisCycle),
    reactorBypassRemaining: source.reactorBypassRemaining ?? 0,
    pumpDivertRemaining: source.pumpDivertRemaining ?? 0,
    cartWestUnlockRemaining: source.cartWestUnlockRemaining ?? 0,
    cartEastUnlockRemaining: source.cartEastUnlockRemaining ?? 0,
    airlockADelayRemaining: source.airlockADelayRemaining ?? 0,
    airlockBDelayRemaining: source.airlockBDelayRemaining ?? 0,
    powerBusRerouteRemaining: source.powerBusRerouteRemaining ?? 0,
    blackoutActive: Boolean(source.blackoutActive),
    missingFuseStationId: source.missingFuseStationId ?? "",
    missingFuseElapsed: source.missingFuseElapsed ?? 0,
    missingFuseRadarVisible: Boolean(source.missingFuseRadarVisible),
    missingFuseRadarX: source.missingFuseRadarX ?? 0,
    missingFuseRadarZ: source.missingFuseRadarZ ?? 0,
    evacuationImmunityActive: Boolean(source.evacuationImmunityActive),
    // Phase 3 — Protocol Hearing & Sensor Log
    hearingsUsed: source.hearingsUsed ?? 0,
    hearingCooldownRemaining: source.hearingCooldownRemaining ?? 0,
    hearingInitiatorId: source.hearingInitiatorId ?? "",
    hearingRequestRemaining: source.hearingRequestRemaining ?? 0,
    hearingRemainingSeconds: source.hearingRemainingSeconds ?? 0,
    hearingLastOutcome: source.hearingLastOutcome ?? "",
    dualApprovalRemaining: source.dualApprovalRemaining ?? 0,
    lineProtectionRemaining: source.lineProtectionRemaining ?? 0,
    sensorLogCount: source.sensorLogCount ?? 0,
    cooldownStations: source.cooldownStations ?? "",
  };
}

/** Normalize a Colyseus PlayerSnapshot with safe Phase 2 defaults. */
export function normalizePlayerSnapshot(source: Partial<PlayerSnapshot>): PlayerSnapshot {
  const slot = source.slot ?? 0;
  const fallbackName = OP_ROSTER[slot % OP_ROSTER.length]?.name ?? "OPERATÖR";
  return {
    x: source.x ?? 0,
    z: source.z ?? 0,
    yaw: source.yaw ?? (-3 * Math.PI) / 4,
    slot,
    name: source.name || fallbackName,
    oxygen: source.oxygen ?? balance.oxygen.initialPercent,
    ready: Boolean(source.ready),
    boarded: Boolean(source.boarded),
    interactingStationId: source.interactingStationId ?? "",
    overrideSealsLeft: source.overrideSealsLeft ?? balance.guardrails.overrideSealsPerPlayerPerCycle,
    valveHissRemaining: source.valveHissRemaining ?? 0,
    valveLoosenProgress: source.valveLoosenProgress ?? 0,
    valveTightenProgress: source.valveTightenProgress ?? 0,
    carryingFuseStationId: source.carryingFuseStationId ?? "",
    brakingSide: source.brakingSide ?? "",
    // Phase 3 — Protocol Hearing
    hearingVote: source.hearingVote ?? "",
  };
}

export type LinkStatus = "connecting" | "online" | "offline";

export interface ConnectionCallbacks {
  onStatusChange?: (status: LinkStatus) => void;
  onNotice?: (notice: string | null) => void;
  onPhaseChange?: (phase: MatchPhase) => void;
  onPriorityDoc?: (doc: CyclePriorityDoc) => void;
  onMatchResult?: (result: MatchResultPayload) => void;
  onSensorLog?: (payload: SensorLogPayload) => void;
  onQuickPing?: (event: QuickPingEvent) => void;
  onHearingClosed?: (payload: HearingClosedPayload) => void;
}

/** A failed or late handshake never takes control away from the local preview. */
export class Connection {
  status: LinkStatus = "connecting";
  notice: string | null = null;
  room?: Room<RoomStateSnapshot>;
  priorityDoc: CyclePriorityDoc | null = null;
  matchResult: MatchResultPayload | null = null;
  sensorEntries: SensorLogEntry[] = [];
  lastHearingClosed: HearingClosedPayload | null = null;

  private readonly tokenKey = `son-kizak:${import.meta.env.VITE_SERVER_URL || location.host}:${new URLSearchParams(location.search).get("oda") ?? ""}`;
  private token = this.readToken();

  private readToken(): string | null {
    try {
      return sessionStorage.getItem(this.tokenKey);
    } catch {
      return null;
    }
  }

  private saveToken(token: string | null): void {
    this.token = token;
    try {
      if (token) sessionStorage.setItem(this.tokenKey, token);
      else sessionStorage.removeItem(this.tokenKey);
    } catch {
      // Restricted WebViews can still reconnect in memory.
    }
  }

  private timeout?: number;
  private disposed = false;
  private attemptId = 0;
  private lastPhase?: MatchPhase;

  constructor(private readonly callbacks: ConnectionCallbacks = {}) {}

  get sessionId(): string | undefined {
    return this.room?.sessionId;
  }

  get state(): RoomStateSnapshot | undefined {
    return this.status === "online" ? this.room?.state : undefined;
  }

  private setNotice(message: string | null): void {
    if (this.notice === message) return;
    this.notice = message;
    this.callbacks.onNotice?.(message);
  }

  async connect(options?: { botSolo?: boolean; autoStart?: boolean; slot?: number }): Promise<void> {
    if (this.disposed || (this.status === "connecting" && this.attemptId > 0)) return;
    const currentAttempt = ++this.attemptId;
    window.clearTimeout(this.timeout);
    this.status = "connecting";
    this.callbacks.onStatusChange?.("connecting");

    const protocol = location.protocol === "https:" ? "wss" : "ws";
    const defaultEndpoint = import.meta.env.DEV
      ? `${protocol}://${location.hostname}:2567`
      : `${protocol}://${location.host}`;
    const endpoint = import.meta.env.VITE_SERVER_URL || defaultEndpoint;
    const params = new URLSearchParams(location.search);
    const rawCode = params.get("oda")?.trim();
    const requestedCode =
      !options?.botSolo && rawCode && rawCode.toUpperCase() !== "S07-YEREL" ? rawCode : undefined;

    this.timeout = window.setTimeout(() => {
      if (this.attemptId === currentAttempt && this.status === "connecting") {
        this.fallbackOffline(currentAttempt);
      }
    }, balance.simulation.connectTimeoutMs);

    try {
      const client = new Client(endpoint);
      let recovered: Room<RoomStateSnapshot> | undefined;
      if (!options?.botSolo && this.token) {
        try {
          recovered = await client.reconnect<RoomStateSnapshot>(this.token);
        } catch {
          if (this.disposed || this.attemptId !== currentAttempt) return;
          this.saveToken(null);
        }
      }
      let room: Room<RoomStateSnapshot>;
      if (options?.botSolo) {
        this.setNotice(null);
        room = await client.create<RoomStateSnapshot>(ROOM_NAME, {
          botSolo: true,
          autoStart: Boolean(options.autoStart),
          ...(typeof options.slot === "number" ? { slot: options.slot } : {}),
        });
      } else if (recovered) {
        room = recovered;
      } else if (requestedCode) {
        try {
          room = await client.joinById<RoomStateSnapshot>(requestedCode);
          this.setNotice(null);
        } catch {
          if (this.disposed || this.attemptId !== currentAttempt) return;
          this.setNotice(
            `${requestedCode} odasına giremedin. Başka bir oda aranıyor…`,
          );
          room = await client.joinOrCreate<RoomStateSnapshot>(ROOM_NAME);
        }
      } else {
        this.setNotice(null);
        room = await client.joinOrCreate<RoomStateSnapshot>(ROOM_NAME);
      }

      if (this.disposed || this.attemptId !== currentAttempt) {
        void room.leave();
        return;
      }
      if (!recovered) {
        this.priorityDoc = null;
        this.matchResult = null;
        this.sensorEntries = [];
        this.lastHearingClosed = null;
      } else {
        this.setNotice(null);
      }
      this.lastPhase = undefined;
      this.room = room;
      this.saveToken(room.reconnectionToken);
      const recover = () => {
        if (this.disposed || this.attemptId !== currentAttempt) return;
        this.room = undefined;
        if (this.status !== "online") {
          this.fallbackOffline(currentAttempt);
          return;
        }
        this.setNotice("Bağlantı koptu. Tekrar bağlanıyoruz…");
        void this.connect();
      };
      room.onLeave(recover);
      room.onError(() => {
        if (this.disposed || this.attemptId !== currentAttempt) return;
        recover();
        void room.leave(false);
      });

      room.onMessage("quickPing", (event: QuickPingEvent) => {
        if (this.disposed || this.attemptId !== currentAttempt) return;
        this.callbacks.onQuickPing?.(event);
      });

      room.onMessage("priorityDoc", (doc: CyclePriorityDoc) => {
        if (this.disposed || this.attemptId !== currentAttempt) return;
        this.priorityDoc = doc;
        this.callbacks.onPriorityDoc?.(doc);
      });

      room.onMessage("matchResult", (result: MatchResultPayload) => {
        if (this.disposed || this.attemptId !== currentAttempt) return;
        this.matchResult = result;
        this.callbacks.onMatchResult?.(result);
      });

      room.onMessage("sensorLog", (payload: SensorLogPayload) => {
        if (this.disposed || this.attemptId !== currentAttempt) return;
        const entries = Array.isArray(payload?.entries) ? payload.entries : [];
        this.sensorEntries = entries;
        this.callbacks.onSensorLog?.({ entries });
      });

      room.onMessage("hearingClosed", (payload: HearingClosedPayload) => {
        if (this.disposed || this.attemptId !== currentAttempt) return;
        this.lastHearingClosed = payload;
        this.callbacks.onHearingClosed?.(payload);
      });

      room.onStateChange((state: RoomStateSnapshot) => {
        if (this.disposed || this.attemptId !== currentAttempt) return;
        if (state.players?.has(room.sessionId) && this.status !== "online") {
          window.clearTimeout(this.timeout);
          this.status = "online";
          this.callbacks.onStatusChange?.("online");
        }
        if (state.phase && state.phase !== this.lastPhase) {
          const prevPhase = this.lastPhase;
          this.lastPhase = state.phase;
          if (prevPhase === "result" && state.phase === "lobby") this.saveToken(null);
          if (state.phase === "preparation" && !this.token) this.saveToken(room.reconnectionToken);
          if (state.phase === "lobby") {
            this.priorityDoc = null;
            this.matchResult = null;
            this.sensorEntries = [];
            this.lastHearingClosed = null;
          } else if (state.phase === "preparation") {
            this.matchResult = null;
            if (prevPhase === "lobby" || prevPhase === "result") {
              this.sensorEntries = [];
              this.lastHearingClosed = null;
            }
          } else if (state.phase === "hearing") {
            this.requestSensorLog();
          }
          this.callbacks.onPhaseChange?.(state.phase);
        }
      });
    } catch {
      this.fallbackOffline(currentAttempt);
    }
  }

  async connectBotRoom(slot?: number, autoStart = true): Promise<void> {
    if (this.disposed) return;
    window.clearTimeout(this.timeout);
    const oldRoom = this.room;
    this.room = undefined;
    this.attemptId++;
    this.saveToken(null);
    if (oldRoom) {
      void oldRoom.leave(true);
    }
    this.status = "offline";
    this.priorityDoc = null;
    this.matchResult = null;
    this.sensorEntries = [];
    this.lastHearingClosed = null;
    this.lastPhase = undefined;
    this.setNotice(null);
    await this.connect({ botSolo: true, autoStart, slot });
  }

  async reconnect(): Promise<void> {
    if (this.disposed || this.status === "connecting") return;
    window.clearTimeout(this.timeout);
    const oldRoom = this.room;
    this.room = undefined;
    if (oldRoom) {
      this.attemptId++;
      this.saveToken(null);
      void oldRoom.leave();
    }
    this.priorityDoc = null;
    this.matchResult = null;
    this.sensorEntries = [];
    this.lastHearingClosed = null;
    this.lastPhase = undefined;
    this.setNotice(null);
    await this.connect();
  }

  sendInput(packet: InputPacket): void {
    if (this.status === "online") this.room?.send("input", packet);
  }

  /** Legacy alias kept for compatibility. */
  send(packet: InputPacket): void {
    this.sendInput(packet);
  }

  sendQuickPing(kind: QuickPingKind): void {
    if (this.status === "online") this.room?.send("quickPing", { kind } satisfies SendPingPayload);
  }

  sendStartMatch(): void {
    if (this.status === "online") this.room?.send("startMatch", {});
  }

  sendReady(ready: boolean): void {
    if (this.status !== "online") return;
    const payload: SetReadyPayload = { ready };
    this.room?.send("setReady", payload);
  }

  sendName(name: string): void {
    if (this.status !== "online") return;
    const trimmed = name.trim().slice(0, 16);
    if (!trimmed) return;
    const payload: SetNamePayload = { name: trimmed };
    this.room?.send("setName", payload);
  }

  sendSelectSlot(slot: number): void {
    if (this.status !== "online") return;
    const payload: SelectSlotPayload = { slot };
    this.room?.send("selectSlot", payload);
  }

  sendRematch(): void {
    if (this.status !== "online") return;
    this.saveToken(null);
    this.room?.send("rematch");
  }

  sendConfirmHearing(): void {
    if (this.status !== "online") return;
    this.room?.send("confirmHearing");
  }

  sendCastVote(option: HearingVoteOption): void {
    if (this.status !== "online") return;
    const payload: CastVotePayload = { option };
    this.room?.send("castVote", payload);
  }

  requestSensorLog(): void {
    if (this.status !== "online") return;
    this.room?.send("requestSensorLog");
  }

  private fallbackOffline(attemptId = this.attemptId): void {
    if (this.disposed || attemptId !== this.attemptId) return;
    this.attemptId++;
    window.clearTimeout(this.timeout);
    this.status = "offline";
    if (this.notice) this.setNotice("Bağlanamadık. Tekrar dene ya da tek başına oyna.");
    this.lastPhase = undefined;
    const room = this.room;
    this.room = undefined;
    if (room) void room.leave();
    this.callbacks.onStatusChange?.("offline");
  }

  close(): void {
    if (this.disposed) return;
    this.saveToken(null);
    this.disposed = true;
    this.attemptId++;
    window.clearTimeout(this.timeout);
    const room = this.room;
    this.room = undefined;
    if (room) void room.leave();
  }
}
