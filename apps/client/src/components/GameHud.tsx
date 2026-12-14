import { useState, type CSSProperties } from "react";
import {
  balance,
  QUICK_PING_PRESETS,
  type QuickPingEvent,
  type QuickPingKind,
  formatOperatorName,
  getOperatorProfile,
  type CycleWinner,
  type HearingClosedPayload,
  type MatchPhase,
  type PublicMatchSnapshot,
} from "@oksijen/shared";
import type { LinkStatus } from "../engine/connection";
import "../styles/interact.css";
import type { CompletionEvent, OperatorStatusInfo, StationPromptInfo } from "../engine/IsometricScene";

export interface EventBanner {
  title: string;
  subtitle: string;
  tone: "info" | "warn" | "alert";
}

const pingLabels: Record<QuickPingKind, string> = {
  fault: "Arıza", sled: "Kızak", pod: "Kapsül", help: "Yardım", sabotage: "Sabotaj",
};

function roomLabel(name: string): string {
  return name.replace(/^\s*\d+\s*\/\s*/, "");
}

function PingFeed({ pings }: { pings: QuickPingEvent[] }) {
  if (!pings.length) return null;
  return (
    <aside className="ping-feed" aria-label="Ekip mesajları" aria-live="polite">
      {pings.slice(0, 3).map(ping => {
        const preset = QUICK_PING_PRESETS.find(item => item.kind === ping.kind);
        if (!preset) return null;
        const { code } = getOperatorProfile(ping.slot);
        return (
          <div className="ping-card" data-tone={preset.tone} key={ping.id}>
            <img src={`/portraits/op-${String(ping.slot + 1).padStart(2, "0")}.png`} width={24} height={24} alt="" />
            <strong>{code} {formatOperatorName(code, ping.senderName)}</strong>
            <span>{roomLabel(ping.roomName)}</span>
            <small>{preset.message}</small>
          </div>
        );
      })}
    </aside>
  );
}

interface GameHudProps {
  recentPings: QuickPingEvent[];
  onQuickPing: (kind: QuickPingKind) => void;
  eventBanner?: EventBanner;
  completionEvent?: CompletionEvent | null;
  onOpenSettings?: () => void;
  settingsOpen?: boolean;
  firstPerson: boolean;
  touch: boolean;
  onToggleCamera: () => void;
  onToggleTouch: () => void;
  x: number;
  z: number;
  room: string;
  status: LinkStatus;
  localId: string;
  localSlot?: number;
  playersCount: number;
  operators: OperatorStatusInfo[];
  localOxygen: number;
  localBoarded: boolean;
  localOverrideSealsLeft: number;
  localValveHissRemaining: number;
  localValveLoosenProgress: number;
  localValveTightenProgress: number;
  localCarryingFuseStationId: string;
  localBrakingSide: string;
  match: PublicMatchSnapshot;
  nearestStation: StationPromptInfo | null;
  hasPriorityDoc: boolean;
  priorityDocOpen: boolean;
  onTogglePriorityDoc: () => void;
  sensorLogCount: number;
  sensorLogOpen: boolean;
  onToggleSensorLog: () => void;
  onConfirmHearing: () => void;
  hearingOutcomeToast: HearingClosedPayload | null;
}

const LINK_LABELS: Record<LinkStatus, string> = {
  connecting: "BAĞLANIYOR",
  online: "BAĞLANDIN",
  offline: "ALIŞTIRMA",
};

function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatCoord(n: number): string {
  return (n < 0 ? "−" : "+") + Math.abs(n).toFixed(2).padStart(5, "0");
}

function phaseBadgeText(phase: MatchPhase, cycle: number): string {
  const clampedCycle = Math.min(balance.match.cycles, Math.max(1, cycle));
  switch (phase) {
    case "preparation":
      return `TUR ${clampedCycle}/${balance.match.cycles} · HAZIRLIK`;
    case "race":
      return `TUR ${clampedCycle}/${balance.match.cycles} · YARIŞ`;
    case "hearing":
      return `TUR ${clampedCycle}/${balance.match.cycles} · OYLAMA`;
    case "evacuation":
      return "KAÇIŞ";
    default:
      return "SON KIZAK";
  }
}

function pipLabel(winner: CycleWinner): string {
  if (winner === "west") return "B";
  if (winner === "east") return "D";
  return "·";
}

function pipTitle(index: number, winner: CycleWinner): string {
  const name = winner === "west" ? "BATI" : winner === "east" ? "DOĞU" : "SONUÇLANMADI";
  return `Tur ${index + 1}: ${name}`;
}

function hearingOutcomeLabel(outcome: HearingClosedPayload): string {
  switch (outcome.outcome) {
    case "dualApproval":
      return `ÇİFT KİŞİ KURALI (${outcome.durationSeconds || balance.hearing.dualApprovalSeconds} SN)`;
    case "lineProtection":
      return `HAT KORUMASI (${outcome.durationSeconds || balance.hearing.lineProtectionSeconds} SN)`;
    case "continue":
      return "KURALLAR DEĞİŞMEDİ";
  }
}

export function GameHud({
  recentPings, onQuickPing, eventBanner,
  firstPerson, touch, onToggleCamera, onToggleTouch,
  x,
  z,
  room,
  status,
  localId,
  localSlot = 0,
  playersCount,
  operators,
  localOxygen,
  localBoarded,
  localOverrideSealsLeft,
  localValveHissRemaining,
  localValveLoosenProgress,
  localValveTightenProgress,
  localCarryingFuseStationId,
  localBrakingSide,
  match,
  nearestStation,
  completionEvent,
  onOpenSettings,
  settingsOpen = false,
  hasPriorityDoc,
  priorityDocOpen,
  onTogglePriorityDoc,
  sensorLogCount,
  sensorLogOpen,
  onToggleSensorLog,
  onConfirmHearing,
  hearingOutcomeToast,
}: GameHudProps) {
  const [pingMenuOpen, setPingMenuOpen] = useState(false);
  const oxygenPct = Math.max(0, Math.min(100, Math.round(match.oxygenLevel)));
  const oxygenTone = oxygenPct < 30 ? "critical" : oxygenPct < 60 ? "warn" : "nominal";
  const timerUrgent = match.phaseRemainingSeconds <= 20 && match.phase !== "preparation";
  const cycleWinners: readonly [CycleWinner, CycleWinner, CycleWinner] = [
    match.cycleWinner1,
    match.cycleWinner2,
    match.cycleWinner3,
  ];
  const segments = balance.oxygen.gaugeSegments;
  const personalO2 = Math.max(0, Math.min(100, Math.round(localOxygen)));
  const personalTone = personalO2 < 30 ? "critical" : personalO2 < 60 ? "warn" : "nominal";
  const localProfile = getOperatorProfile(localSlot);
  const localAccent = `#${localProfile.accentHex.toString(16).padStart(6, "0")}`;

  // Phase 2 Tactical Telemetry
  const maxSeals = balance.guardrails.overrideSealsPerPlayerPerCycle;
  const sealsLeft = Math.max(0, Math.min(maxSeals, localOverrideSealsLeft));
  const maxFaults = balance.guardrails.maxConcurrentFaults;
  const faultCount = Math.max(0, match.activeFaultCount);
  const edge = match.phase === "hearing" ? "hearing"
    : localOxygen <= 22 || match.oxygenLevel <= 25 ? "oxygen"
    : match.phase === "evacuation" ? "evacuation"
    : match.blackoutActive || faultCount > 0 || localValveHissRemaining > 0 ? "fault"
    : null;
  const fuseReturnLeft = Math.max(0, Math.ceil(balance.sabotage.fusePull.returnSeconds - match.missingFuseElapsed));
  const recoilSide =
    match.westRecoilWarning > 0 && match.eastRecoilWarning > 0
      ? "BATI + DOĞU"
      : match.westRecoilWarning > 0
        ? "BATI KIZAĞI"
        : match.eastRecoilWarning > 0
          ? "DOĞU KIZAĞI"
          : "";
  const recoilSec = Math.max(match.westRecoilWarning, match.eastRecoilWarning);

  const alerts: { id: string; tone: "crimson" | "amber" | "cyan"; text: string }[] = [];
  if (match.evacuationImmunityActive) {
    alerts.push({
      id: "immunity",
      tone: "cyan",
      text: "SON 20 SN · SABOTAJ KAPALI",
    });
  }
  if (localValveHissRemaining > 0) {
    alerts.push({
      id: "valve-hiss",
      tone: "crimson",
      text: `TÜPÜN HAVA KAÇIRIYOR (${Math.ceil(localValveHissRemaining)} SN) — [E] 3 SN BASILI TUT`,
    });
  }
  if (recoilSec > 0) {
    const recoilBrakingActive =
      (match.westRecoilWarning > 0 && localBrakingSide === "west") ||
      (match.eastRecoilWarning > 0 && localBrakingSide === "east");
    alerts.push({
      id: "recoil",
      tone: "crimson",
      text: `${recoilSide} · KAYMAYA ${Math.ceil(recoilSec)} SN — [E] FRENİ TUT${recoilBrakingActive ? " · FRENDE" : ""}`,
    });
  }
  if (match.blackoutActive) {
    const radarTag = match.missingFuseRadarVisible ? " · RADARDA" : "";
    const carryTag = localCarryingFuseStationId ? ` · SİGORTA SENDE` : "";
    alerts.push({
      id: "blackout",
      tone: "amber",
      text: `IŞIKLAR ${fuseReturnLeft} SN SONRA AÇILACAK${radarTag}${carryTag}`,
    });
  }

  const showValveLoosenBar = localValveLoosenProgress > 0.005;
  const showValveTightenBar = localValveHissRemaining > 0 || localValveTightenProgress > 0.005;

  // Phase 3 Protocol Hearing & Wrist Confirmation Telemetry
  const hasPendingHearingRequest =
    match.hearingRequestRemaining > 0 && match.phase !== "hearing";
  const isLocalHearingInitiator =
    hasPendingHearingRequest && match.hearingInitiatorId === localId;
  const initiatorOp = operators.find(op => op.id === match.hearingInitiatorId);
  const initiatorLabel = initiatorOp
    ? `${initiatorOp.code} ${formatOperatorName(initiatorOp.code, initiatorOp.name)}`
    : "OYUNCU";
  const hearingReqSecs = Math.max(1, Math.ceil(match.hearingRequestRemaining));
  const dualApprovalSecs = Math.ceil(match.dualApprovalRemaining);
  const lineProtectionSecs = Math.ceil(match.lineProtectionRemaining);
  const maxHearings = balance.hearing.maxPerMatch;
  const effectiveSensorCount = Math.max(sensorLogCount, match.sensorLogCount);
  const showProtocolBadges =
    dualApprovalSecs > 0 || lineProtectionSecs > 0 || hearingOutcomeToast !== null;

  const lookBlocked = settingsOpen || priorityDocOpen || sensorLogOpen || localBoarded ||
    match.phase === "hearing" || match.phase === "lobby" || match.phase === "result";
  const reticleWorking = firstPerson && !lookBlocked && Boolean(nearestStation?.working);
  const reticleProgress = reticleWorking && nearestStation
    ? Math.max(0, Math.min(100, nearestStation.progress))
    : 0;
  const cleanActionVerb = nearestStation
    ? nearestStation.actionVerb.replace(/^\[[EG]\]\s+/i, "")
    : "";

  return (
    <div data-fps-look={lookBlocked ? "blocked" : touch ? "drag" : "mouse"}
      className={touch ? "hud-layer touch-active" : "hud-layer"} aria-label="Sektör 07 taktik göstergeleri">
      {edge && <div className={`hud-edge edge-${edge}`} aria-hidden="true" />}
      {firstPerson && !lookBlocked && (
        <span
          className={`fps-reticle ${reticleWorking ? "is-working" : ""}`}
          aria-hidden="true"
        >
          {reticleWorking && (
            <svg className="fps-reticle-ring" viewBox="0 0 40 40" width="40" height="40">
              <circle className="fps-reticle-track" cx="20" cy="20" r="16" />
              <circle
                className="fps-reticle-progress"
                cx="20"
                cy="20"
                r="16"
                pathLength={100}
                strokeDasharray="100"
                strokeDashoffset={100 - reticleProgress}
              />
            </svg>
          )}
        </span>
      )}
      <div className="hud-top-stack">
        <header className="hud-top">
          <div className="hud-brand-mini">
            <svg className="brand-mark-mini" aria-hidden="true" viewBox="0 0 48 52" fill="currentColor">
              <path fillRule="evenodd" d="M24 0 47 13v26L24 52 1 39V13ZM24 6 6 16v20l18 10 18-10V16Z" />
              <path d="m11 19 10-6v19l-10-6Zm26 0-10-6v19l10-6ZM11 31l13 8 13-8v5l-13 7-13-7Z" />
            </svg>
            <div>
              <div className="mini-title">OKSİJEN PROTOKOLÜ</div>
              <div className="mini-sub">SON KIZAK</div>
            </div>
          </div>

          <section className="tactical-strip" aria-label="Maç durumu ve kızak ilerlemesi">
            <div className="strip-row-primary">
              <div className={`phase-badge phase-${match.phase}`}>
                {phaseBadgeText(match.phase, match.cycle)}
              </div>

              <div className={`strip-timer ${timerUrgent ? "is-urgent" : ""}`} aria-label="Kalan süre">
                {formatTimer(match.phaseRemainingSeconds)}
              </div>

              <div className={`strip-oxygen tone-${oxygenTone}`} aria-label={`Sığınaktaki hava yüzde ${oxygenPct}`}>
                <div className="strip-o2-head">
                  <span>HAVA</span>
                  <strong>%{oxygenPct}</strong>
                </div>
                <div className="strip-o2-track">
                  <div className="strip-o2-fill" style={{ width: `${oxygenPct}%` }} />
                </div>
              </div>

              <div className="cycle-pips" aria-label="Tur kazananları">
                {cycleWinners.map((winner, index) => {
                  const isActive = match.phase !== "evacuation" && match.cycle === index + 1 && winner === "none";
                  return (
                    <div
                      key={index}
                      className={`cycle-pip winner-${winner} ${isActive ? "is-active" : ""}`}
                      title={pipTitle(index, winner)}
                    >
                      <span className="pip-index">T{index + 1}</span>
                      <b>{pipLabel(winner)}</b>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="strip-row-sleds">
              <div
                className={`sled-meter sled-west ${match.westSledProgress >= 100 ? "is-sealed" : ""} ${match.westRecoilWarning > 0 || match.cartWestUnlockRemaining > 0 ? "is-fault" : ""}`}
              >
                <div className="sled-head">
                  <span>◀ BATI KIZAĞI</span>
                  <strong>%{Math.round(match.westSledProgress)}</strong>
                </div>
                <div className="sled-track">
                  <div
                    className="sled-fill sled-fill-west"
                    style={{ width: `${Math.max(0, Math.min(100, match.westSledProgress))}%` }}
                  />
                </div>
              </div>

              <div
                className={`sled-meter sled-east ${match.eastSledProgress >= 100 ? "is-sealed" : ""} ${match.eastRecoilWarning > 0 || match.cartEastUnlockRemaining > 0 ? "is-fault" : ""}`}
              >
                <div className="sled-head">
                  <strong>%{Math.round(match.eastSledProgress)}</strong>
                  <span>DOĞU KIZAĞI ▶</span>
                </div>
                <div className="sled-track">
                  <div
                    className="sled-fill sled-fill-east"
                    style={{ width: `${Math.max(0, Math.min(100, match.eastSledProgress))}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="strip-systems" aria-label="Sığınak durumu">
              <span className={`sys-seal ${sealsLeft > 0 ? "is-ready" : "is-spent"}`}>
                SABOTAJ <b>{sealsLeft}/{maxSeals}</b>
              </span>
              <span className={`sys-fault ${faultCount > 0 ? "is-active" : ""}`}>
                ARIZA <b>{faultCount}/{maxFaults}</b>
              </span>
              <span className={match.hearingsUsed >= maxHearings ? "sys-seal is-spent" : "sys-hearing"}>
                OYLAMA <b>{match.hearingsUsed}/{maxHearings}</b>
                {match.hearingCooldownRemaining > 0 && ` (${Math.ceil(match.hearingCooldownRemaining)} SN)`}
              </span>
              <span>DEPO <b>{match.banksCompleted}</b></span>
              <span className={match.reactorBypassRemaining > 0 ? "sys-fault is-active" : ""}>
                REAKTÖR <b>%{Math.round(match.reactorStability)}</b>
              </span>
              <span className={match.pumpDivertRemaining > 0 ? "sys-fault is-active" : ""}>
                POMPA <b>%{Math.round(match.pumpPressure)}</b>
              </span>
              <span className={match.podReady ? "sys-ready" : ""}>
                KAPSÜL <b>{match.podReady ? "HAZIR" : `%${Math.round(match.podPrepPercent)}`}</b>
              </span>
            </div>
          </section>

          <div className="hud-net-mini">
            <div role="status" className={`status-pill status-${status}`}>
              <span className="led-dot" aria-hidden="true" />
              {LINK_LABELS[status]}
            </div>
            <small className="net-sub">
              {status === "online" ? `${playersCount} OYUNCU` : "TEK KİŞİLİK"}
            </small>
          </div>
        </header>
        <PingFeed pings={recentPings} />

        {eventBanner && (
          <div className="event-banner" data-tone={eventBanner.tone} role="status" key={eventBanner.subtitle}>
            <strong>{eventBanner.title}</strong>
            <span>{eventBanner.subtitle}</span>
          </div>
        )}

        {hasPendingHearingRequest && (
          <div className="wrist-confirm-banner" role="alert" aria-live="assertive">
            <div className="wrist-confirm-copy">
              <span className="led-dot" aria-hidden="true" />
              {isLocalHearingInitiator ? (
                <span>
                  OYLAMA İÇİN BİR ONAY DAHA GEREKİYOR ({hearingReqSecs} SN)
                </span>
              ) : (
                <span>
                  {initiatorLabel} SARI KOLU ÇEKTİ ({hearingReqSecs} SN)
                </span>
              )}
            </div>
            {!isLocalHearingInitiator && (
              <button
                type="button"
                className="wrist-confirm-btn"
                onClick={onConfirmHearing}
              >
                <kbd>G</kbd>
                <span>OYLAMAYI ONAYLA</span>
              </button>
            )}
          </div>
        )}

        {showProtocolBadges && (
          <div className="protocol-badge-bar" role="status" aria-live="polite">
            {dualApprovalSecs > 0 && (
              <div className="protocol-badge tone-amber">
                <span className="led-dot" aria-hidden="true" />
                <span>ÇİFT KİŞİ KURALI · {dualApprovalSecs} SN</span>
              </div>
            )}
            {lineProtectionSecs > 0 && (
              <div className="protocol-badge tone-cyan">
                <span className="led-dot" aria-hidden="true" />
                <span>HAT KORUMASI · {lineProtectionSecs} SN</span>
              </div>
            )}
            {hearingOutcomeToast &&
              dualApprovalSecs <= 0 &&
              lineProtectionSecs <= 0 && (
                <div className="protocol-badge tone-neutral">
                  <span className="led-dot" aria-hidden="true" />
                  <span>{hearingOutcomeLabel(hearingOutcomeToast)}</span>
                </div>
              )}
          </div>
        )}

        {alerts.length > 0 && (
          <div className="phase2-alert-stack" role="alert" aria-live="assertive">
            {alerts.map(alert => (
              <div key={alert.id} className={`phase2-alert tone-${alert.tone}`}>
                <span className="led-dot" aria-hidden="true" />
                <span>{alert.text}</span>
              </div>
            ))}
          </div>
        )}
        {completionEvent && (
          <div key={completionEvent.id} role="status" className={`task-complete-toast tone-${completionEvent.tone}`}>
            <span aria-hidden="true">✓</span>
            <div>
              <strong>{completionEvent.title}</strong>
              <small>{completionEvent.subtitle}</small>
            </div>
          </div>
        )}
      </div>

      {localBoarded && (
        <div className="boarded-banner" role="status">
          KAPSÜLDESİN
        </div>
      )}

      {!localBoarded && (showValveLoosenBar || showValveTightenBar || nearestStation) && (
        <div className="bottom-center-prompts">
          {(showValveLoosenBar || showValveTightenBar) && (
            <div className="valve-progress-stack" role="status" aria-live="polite">
              {showValveLoosenBar && (
                <div className="valve-bar-card tone-crimson">
                  <div className="valve-bar-head">
                    <span>[F] VANAYI GEVŞET (1,5 SN)</span>
                    <strong>%{Math.round(localValveLoosenProgress * 100)}</strong>
                  </div>
                  <div className="valve-bar-track">
                    <div
                      className="valve-bar-fill fill-crimson"
                      style={{ width: `${Math.max(0, Math.min(100, localValveLoosenProgress * 100))}%` }}
                    />
                  </div>
                </div>
              )}

              {showValveTightenBar && (
                <div className="valve-bar-card tone-amber">
                  <div className="valve-bar-head">
                    <span>[E] VANANI SIK (3 SN)</span>
                    <strong>%{Math.round(localValveTightenProgress * 100)}</strong>
                  </div>
                  <div className="valve-bar-track">
                    <div
                      className="valve-bar-fill fill-cyan"
                      style={{ width: `${Math.max(0, Math.min(100, localValveTightenProgress * 100))}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {nearestStation && (
            <div
              className={`interact-prompt is-${nearestStation.actionMode} ${nearestStation.working ? "is-active" : ""} ${nearestStation.countermeasure ? "is-countermeasure" : ""}`}
              role="status"
              aria-live="polite"
            >
              <div className="interact-head">
                {nearestStation.actionMode !== "nominal" && (
                  <kbd className="key-e" aria-hidden="true">
                    {nearestStation.completed ? "✓" : nearestStation.actionMode === "disabled" ? "KAPALI"
                      : nearestStation.actionMode === "press" && nearestStation.countermeasure ? "G" : "E"}
                  </kbd>
                )}
                <div className="interact-copy">
                  <div className="interact-title">
                    {cleanActionVerb} — {roomLabel(nearestStation.name)}
                  </div>
                  <div className="interact-hint">{nearestStation.hint}</div>
                  {(nearestStation.actionMode === "hold" || nearestStation.statusTag) && (
                    <span className="interact-status">
                      {nearestStation.working ? "BASILI TUT"
                        : nearestStation.statusTag === "Arıza" ? "ARIZA · [E] BASILI TUT"
                        : nearestStation.statusTag ?? "[E] BASILI TUT"}
                    </span>
                  )}
                </div>
                {(nearestStation.completed || nearestStation.actionMode === "hold") && (
                  <strong className="interact-pct">%{Math.floor(nearestStation.progress)}</strong>
                )}
              </div>
              {(nearestStation.completed || nearestStation.actionMode === "hold") && (
                <div className="interact-track">
                  <div className="interact-fill" style={{ width: `${nearestStation.progress}%` }} />
                </div>
              )}

              {nearestStation.sabotageLabel && (
                <div
                  className={`sabotage-row ${nearestStation.canSabotage ? "is-available" : "is-blocked"} ${nearestStation.sabotageActive && nearestStation.canSabotage ? "is-firing" : ""}`}
                >
                  <kbd className="key-f">F</kbd>
                  <div className="sabotage-copy">
                    <span className="sabotage-label">
                      SABOTAJ — {nearestStation.sabotageLabel}
                    </span>
                    {!nearestStation.canSabotage && nearestStation.sabotageBlockReason && (
                      <span className="sabotage-reason">{nearestStation.sabotageBlockReason}</span>
                    )}
                  </div>
                  <span className="sabotage-seal-tag">
                    {nearestStation.canSabotage ? `HAK ${sealsLeft}/${maxSeals}` : "KAPALI"}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="mode-pills">
        <button
          type="button"
          className="mobile-only-pill"
          aria-pressed={priorityDocOpen}
          disabled={!hasPriorityDoc}
          onClick={onTogglePriorityDoc}
        >
          HEDEF
        </button>
        <button
          type="button"
          className="mobile-only-pill"
          aria-pressed={sensorLogOpen}
          onClick={onToggleSensorLog}
        >
          KAYIT{effectiveSensorCount > 0 ? ` ${effectiveSensorCount}` : ""}
        </button>
        <button
          type="button"
          className="mobile-only-pill"
          aria-expanded={pingMenuOpen}
          aria-pressed={pingMenuOpen}
          disabled={settingsOpen || priorityDocOpen || sensorLogOpen || match.phase === "hearing"}
          onClick={() => setPingMenuOpen(v => !v)}
        >
          PİNG
        </button>
        <button aria-pressed={firstPerson} onClick={onToggleCamera}
          title="Kamerayı değiştir">
          <span className="desktop-kbd">[C] </span>{firstPerson ? "BİRİNCİ ŞAHIS" : "ÜSTTEN"}
        </button>
        <button className="mode-touch-toggle" aria-pressed={touch} onClick={onToggleTouch}>DOKUNMATİK</button>
        {onOpenSettings && (
          <button type="button" onClick={onOpenSettings} aria-label="Ayarlar">
            <span className="desktop-kbd">[ESC] </span>
            <span className="settings-label-full">AYARLAR</span>
            <span className="settings-label-icon" aria-hidden="true">⚙</span>
          </button>
        )}
      </div>
      <div className={`quick-ping-bar ${pingMenuOpen ? "is-mobile-open" : ""}`} role="group" aria-label="Hızlı mesaj">
        {QUICK_PING_PRESETS.map(({ kind, key, message, tone }) => (
          <button type="button" key={kind} data-tone={tone} title={message}
            aria-keyshortcuts={key} onClick={() => { onQuickPing(kind); setPingMenuOpen(false); }}
            disabled={settingsOpen || priorityDocOpen || sensorLogOpen || match.phase === "hearing"}>
            <span className="ping-key">[{key}]</span> {pingLabels[kind]}
          </button>
        ))}
      </div>
      <footer className="hud-bottom">
        <section className="telemetry-card" aria-label="Konum ve tüpteki hava">
          <div className="telemetry-location">
            <small className="loc-label">
              <span className="cross" aria-hidden="true">⌖</span> KONUM
            </small>
            <strong className="loc-room">{roomLabel(room)}</strong>
            <div className="coords">
              X <span>{formatCoord(x)}</span> Z <span>{formatCoord(z)}</span> m
            </div>
          </div>

          <div
            className="telemetry-operator-perk"
            style={{ "--op-accent": localAccent } as CSSProperties}
            title={`${localProfile.perk.title}: ${localProfile.perk.description}`}
          >
            <img
              src={`/portraits/op-${String(localProfile.slot + 1).padStart(2, "0")}.png`}
              alt=""
              aria-hidden="true"
              className="telemetry-op-portrait"
              width={22}
              height={22}
            />
            <span className="telemetry-op-id">
              {localProfile.code} {localProfile.name}
            </span>
            <span className="telemetry-op-sep" aria-hidden="true">·</span>
            <strong className="telemetry-op-tag">{localProfile.perk.shortTag}</strong>
          </div>

          <div className={`personal-o2 tone-${personalTone}`}>
            <div className="personal-o2-head">
              <span>KİŞİSEL HAVA</span>
              <strong>%{personalO2}</strong>
            </div>
            <div className="o2-bars" role="img" aria-label={`Tüpündeki hava yüzde ${personalO2}`}>
              {Array.from({ length: segments }, (_, i) => {
                const threshold = (i * 100) / segments;
                const lit = personalO2 > threshold;
                return <span key={i} className={`o2-bar ${lit ? "is-lit" : ""}`} />;
              })}
            </div>
          </div>

          <div className="hud-action-row">
            <button
              type="button"
              className={`doc-trigger-btn ${priorityDocOpen ? "is-open" : ""}`}
              onClick={onTogglePriorityDoc}
              disabled={!hasPriorityDoc}
            >
              <kbd>B</kbd>
              <span>GİZLİ HEDEF</span>
            </button>

            <button
              type="button"
              className={`doc-trigger-btn sensor-trigger-btn ${sensorLogOpen ? "is-open" : ""}`}
              onClick={onToggleSensorLog}
            >
              <kbd>L</kbd>
              <span>KAYITLAR</span>
              {effectiveSensorCount > 0 && (
                <strong className="sensor-badge-num">{effectiveSensorCount}</strong>
              )}
            </button>
          </div>
        </section>

        <aside className="controls-legend" aria-label="Kontrol kısayolları">
          {firstPerson && <div className="legend-group fps-hint"><small>FAREYLE BAK · [C] ÜSTTEN</small></div>}
          <div className="legend-group">
            <div className="keys">
              <kbd>W</kbd>
              <kbd>A</kbd>
              <kbd>S</kbd>
              <kbd>D</kbd>
            </div>
            <small>YÜRÜ</small>
          </div>
          <div className="legend-group">
            <kbd>E</kbd>
            <small>TAMİR / İT</small>
          </div>
          <div className="legend-group legend-sabotage">
            <kbd className="key-f-mini">F</kbd>
            <small>SABOTAJ</small>
          </div>
          {hasPendingHearingRequest && !isLocalHearingInitiator && (
            <div className="legend-group legend-hearing">
              <kbd className="key-g-mini">G</kbd>
              <small>ONAY</small>
            </div>
          )}
          <div className="legend-group">
            <kbd>L</kbd>
            <small>KAYITLAR</small>
          </div>
          {status === "offline" && (
            <div className="legend-group">
              <kbd>V</kbd>
              <small>VANAYI DENE</small>
            </div>
          )}
          <div className="legend-group">
            <kbd>B</kbd>
            <small>HEDEF</small>
          </div>
        </aside>
      </footer>
    </div>
  );
}
