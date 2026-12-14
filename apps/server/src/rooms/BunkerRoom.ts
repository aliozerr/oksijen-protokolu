import { randomBytes } from "node:crypto";
import { ClientState, Room, type Client } from "colyseus";
import {
  balance, tickMs, type CastVotePayload, type CyclePriorityDoc, type MatchResultPayload,
  type SendPingPayload, type SelectSlotPayload, type SensorLogPayload, type SetNamePayload, type SetReadyPayload,
} from "@oksijen/shared";
import type { BunkerState } from "../schema/BunkerState";
import { MatchEngine } from "../simulation/matchEngine";

interface ReplayStart {
  matchSeed: number;
  roster: string[];
  startedAtTick: number;
}

export class BunkerRoom extends Room<BunkerState> {
  maxClients = balance.players.max;
  private readonly engine = new MatchEngine(
    result => this.broadcast("hearingClosed", result),
    { operatorPerks: true, onPing: event => this.broadcast("quickPing", event) },
  );

  private reconnectSeconds = 15;
  private botSolo = false;
  private autoStartOnJoin = false;
  private initialSlot?: number;
  private docs = new Map<string, CyclePriorityDoc>();
  private replayStart?: ReplayStart;
  private lastMatchResult?: MatchResultPayload;
  lastReplay?: ReplayStart & Pick<MatchResultPayload, "cycleWinners" | "outcome"> & { finishedAtTick: number };

  private sensorLog(): SensorLogPayload {
    return { entries: this.engine.sensorLog };
  }

  onCreate({
    reconnectSeconds = 15,
    botSolo = false,
    autoStart = false,
    slot,
  }: { reconnectSeconds?: number; botSolo?: boolean; autoStart?: boolean; slot?: number } = {}): void {
    this.reconnectSeconds = reconnectSeconds;
    this.botSolo = Boolean(botSolo);
    if (this.botSolo) {
      this.maxClients = 1;
      void this.setPrivate(true);
      this.autoStartOnJoin = Boolean(autoStart);
      if (typeof slot === "number" && Number.isInteger(slot)) this.initialSlot = slot;
    }
    this.setState(this.engine.state);
    this.state.roomCode = this.roomId;
    this.setPatchRate(tickMs);
    this.onMessage("quickPing", (client, payload: SendPingPayload) => {
      this.engine.sendPing(client.sessionId, payload?.kind);
    });
    this.onMessage("input", (client, packet: unknown) => {
      this.engine.input(client.sessionId, packet);
    });
    this.onMessage("setName", (client, payload: SetNamePayload) => {
      this.engine.setName(client.sessionId, payload?.name);
    });
    this.onMessage("selectSlot", (client, payload: SelectSlotPayload) => {
      this.engine.selectSlot(client.sessionId, payload?.slot);
    });
    this.onMessage("startMatch", client => this.startByHost(client.sessionId));
    this.onMessage("setReady", (client, payload: SetReadyPayload) => {
      this.engine.setReady(client.sessionId, payload?.ready);
      this.startIfReady();
    });
    this.onMessage("requestSensorLog", client => client.send("sensorLog", this.sensorLog()));
    this.onMessage("confirmHearing", client => {
      if (this.engine.confirmHearing(client.sessionId)) this.broadcast("sensorLog", this.sensorLog());
    });
    this.onMessage("castVote", (client, payload: CastVotePayload) => {
      this.engine.castVote(client.sessionId, payload?.option);
    });
    this.onMessage("rematch", client => {
      const hadEntries = this.state.sensorLogCount > 0;
      if (!this.engine.rematch(client.sessionId)) return;
      this.docs.clear();
      this.lastMatchResult = undefined;
      if (hadEntries) this.broadcast("sensorLog", this.sensorLog());
      if (!this.hasReachedMaxClients()) void this.unlock();
    });
    this.setSimulationInterval(() => {
      const previous = this.engine.sensorLogRevision;
      const result = this.engine.step();
      if (previous !== this.engine.sensorLogRevision) this.broadcast("sensorLog", this.sensorLog());
      if (result) {
        this.lastMatchResult = result;
        if (this.replayStart) {
          this.lastReplay = {
            ...this.replayStart, finishedAtTick: this.state.tick,
            cycleWinners: result.cycleWinners, outcome: result.outcome,
          };
        }
        // Flush the result phase before revealing documents, even on an instant rematch.
        this.broadcastPatch();
        this.broadcast("matchResult", result);
      }
    }, tickMs);
  }

  onJoin(client: Client): void {
    this.engine.join(client.sessionId);
    if (this.botSolo && this.initialSlot !== undefined) {
      this.engine.selectSlot(client.sessionId, this.initialSlot);
    }
    // Colyseus queues initial data during the join handshake.
    if (client.state === ClientState.JOINING) client.send("sensorLog", this.sensorLog());
    if (this.botSolo && this.autoStartOnJoin && this.state.phase === "lobby") {
      this.autoStartOnJoin = false;
      this.startByHost(client.sessionId);
    }
  }

  onLeave(client: Client, consented = false): void | Promise<void> {
    const { phase } = this.state;
    if (!consented && phase !== "lobby" && phase !== "result" && this.reconnectSeconds > 0) {
      return this.reconnect(client);
    }
    this.removePlayer(client);
  }

  private async reconnect(client: Client): Promise<void> {
    let resumed: Client;
    try {
      resumed = await this.allowReconnection(client, this.reconnectSeconds);
    } catch {
      this.removePlayer(client);
      return;
    }
    const doc = this.docs.get(client.sessionId);
    if (doc) resumed.send("priorityDoc", doc);
    resumed.send("sensorLog", this.sensorLog());
    if (this.state.phase === "result" && this.lastMatchResult) {
      resumed.send("matchResult", this.lastMatchResult);
    }
  }

  private removePlayer(client: Client): void {
    this.docs.delete(client.sessionId);
    this.engine.leave(client.sessionId);
    if (this.state.phase !== "lobby") return;
    this.startIfReady();
    if (this.state.phase === "lobby" && this.locked && !this.hasReachedMaxClients()) {
      void this.unlock();
    }
  }

  private startIfReady(): void {
    this.startMatch(seed => this.engine.tryStart(seed));
  }

  private startByHost(id: string): void {
    this.startMatch(seed => this.engine.startByHost(id, seed));
  }

  private startMatch(start: (seed: () => number) => CyclePriorityDoc[] | null | undefined): void {
    let matchSeed = 0;
    const docs = start(() => (matchSeed = randomBytes(4).readUInt32LE()));
    if (!docs) return;
    this.docs = new Map(docs.map(doc => [doc.playerId, doc]));
    this.lastMatchResult = undefined;
    this.replayStart = { matchSeed, roster: [...this.state.players.keys()], startedAtTick: this.state.tick };
    void this.lock();
    for (const doc of docs) {
      this.clients.getById(doc.playerId)?.send("priorityDoc", doc);
    }
  }
}
