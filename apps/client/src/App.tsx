import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  OP_ROSTER,
  QUICK_PING_PRESETS,
  type QuickPingKind,
  balance,
  type HearingClosedPayload,
  type HearingVoteOption,
  type PublicMatchSnapshot,
} from "@oksijen/shared";
import { TouchControls } from "./components/TouchControls";
import { GameHud, type EventBanner } from "./components/GameHud";
import { GuideOverlay, type GuideTab } from "./components/GuideOverlay";
import { HearingModal } from "./components/HearingModal";
import { LobbyOverlay } from "./components/LobbyOverlay";
import { PriorityDocModal } from "./components/PriorityDocModal";
import { ResultOverlay } from "./components/ResultOverlay";
import { SensorLogModal } from "./components/SensorLogModal";
import { SettingsModal } from "./components/SettingsModal";
import {
  loadGameSettings,
  resetGameSettings,
  saveGameSettings,
  type GameSettings,
} from "./audio/settingsStore";
import { soundEngine } from "./audio/soundEngine";
import { createDefaultMatchSnapshot } from "./engine/connection";
import { IsometricScene, type HudTelemetry } from "./engine/IsometricScene";

const INITIAL_MATCH: PublicMatchSnapshot = createDefaultMatchSnapshot("S07-YEREL");
const LANDING_SEEN_KEY = "oksijen_seen_landing";

function shouldShowInitialLanding(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has("oda")) return false;
    return window.sessionStorage.getItem(LANDING_SEEN_KEY) !== "1";
  } catch {
    return true;
  }
}

function markLandingSeen(): void {
  try {
    window.sessionStorage.setItem(LANDING_SEEN_KEY, "1");
  } catch {
    // Ignore storage unavailability in restricted contexts.
  }
}

const INITIAL_TELEMETRY: HudTelemetry = {
  firstPerson: false,
  x: 1.5,
  z: 1.5,
  room: "Merkez Oda",
  status: "connecting",
  connectionNotice: null,
  localId: "local",
  localSlot: 0,
  localName: OP_ROSTER[0]!.name,
  localOxygen: balance.oxygen.initialPercent,
  localReady: false,
  localBoarded: false,
  localOverrideSealsLeft: balance.guardrails.overrideSealsPerPlayerPerCycle,
  localValveHissRemaining: 0,
  localValveLoosenProgress: 0,
  localValveTightenProgress: 0,
  localCarryingFuseStationId: "",
  localBrakingSide: "",
  localHearingVote: "",
  playersCount: 1,
  lobbyPlayers: [
    {
      id: "local",
      slot: 0,
      code: OP_ROSTER[0]!.code,
      name: OP_ROSTER[0]!.name,
      role: OP_ROSTER[0]!.role,
      ready: false,
      isLocal: true,
      accentColor: `#${OP_ROSTER[0]!.accentHex.toString(16).padStart(6, "0")}`,
    },
  ],
  operators: [
    {
      id: "local",
      slot: 0,
      code: OP_ROSTER[0]!.code,
      name: OP_ROSTER[0]!.name,
      isLocal: true,
      accentColor: `#${OP_ROSTER[0]!.accentHex.toString(16).padStart(6, "0")}`,
      hearingVote: "",
    },
  ],
  match: INITIAL_MATCH,
  nearestStation: null,
  priorityDoc: null,
  matchResult: null,
  sensorEntries: [],
  lastHearingClosed: null,
};

export function App() {
  const view = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<IsometricScene | null>(null);
  const [touch, setTouch] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  const [settings, setSettings] = useState<GameSettings>(() => loadGameSettings());
  type Overlay = "landing" | "guide" | "settings" | "document" | "log" | null;
  const [overlay, setOverlay] = useState<Overlay>(() => shouldShowInitialLanding() ? "landing" : null);
  const showLanding = overlay === "landing";
  const guideModalOpen = overlay === "guide";
  const settingsOpen = overlay === "settings";
  const priorityDocOpen = overlay === "document";
  const sensorLogOpen = overlay === "log";
  const retriedOnEntry = useRef(false);
  const [previewSlot, setPreviewSlot] = useState<number | null>(null);
  const pendingPreview = useRef<number | null>(null);
  const [guideTab, setGuideTab] = useState<GuideTab>("overview");
  const [data, setData] = useState<HudTelemetry>(INITIAL_TELEMETRY);
  const [hearingOutcomeToast, setHearingOutcomeToast] = useState<HearingClosedPayload | null>(null);

  const phase = data.match.phase;
  const inMatch = phase !== "lobby" && phase !== "result";
  const guideOpen = showLanding || guideModalOpen;
  const inputBlocked = overlay !== null;
  const lookBlocked = inputBlocked || data.localBoarded || phase === "hearing" || !inMatch;

  const previousMatch = useRef(data.match);
  const [banners, setBanners] = useState<EventBanner[]>([]);
  const eventBanner = banners[0];

  useEffect(() => {
    const previous = previousMatch.current;
    const match = data.match;
    previousMatch.current = match;
    if (!inMatch) {
      setBanners(current => current.length ? [] : current);
      return;
    }

    const events: EventBanner[] = [];
    if (previous.phase !== "evacuation" && phase === "evacuation") {
      events.push({
        title: "TAHLİYE BAŞLADI!",
        subtitle: "75 saniye içinde kaçış kapsülüne binin",
        tone: "warn",
      });
    }
    if (!previous.blackoutActive && match.blackoutActive) {
      events.push({
        title: "IŞIKLAR KESİLDİ!",
        subtitle: "Sigortayı bulup panoya geri takın",
        tone: "alert",
      });
    }
    const winners = ["cycleWinner1", "cycleWinner2", "cycleWinner3"] as const;
    winners.forEach((field, index) => {
      const winner = match[field];
      if (previous[field] !== "none" || (winner !== "west" && winner !== "east")) return;
      const west = winner === "west";
      events.push({
        title: west ? "BATI KIZAĞI KAZANDI!" : "DOĞU KIZAĞI KAZANDI!",
        subtitle: `Tur ${index + 1} tamamlandı · ${west ? "Mavi" : "Sarı"} hat öne geçti`,
        tone: west ? "info" : "warn",
      });
    });
    if (events.length) setBanners(current => [...current, ...events]);
  }, [data.match, inMatch, phase]);

  useEffect(() => {
    if (!eventBanner) return;
    const timer = window.setTimeout(() => setBanners(current => current.slice(1)), 3500);
    return () => window.clearTimeout(timer);
  }, [eventBanner]);

  const handleQuickPing = useCallback((kind: QuickPingKind) => {
    if (!inMatch || phase === "hearing" || inputBlocked) return;
    sceneRef.current?.sendQuickPing(kind);
    soundEngine.playUiClick();
  }, [inMatch, phase, inputBlocked]);

  const settingsRef = useRef(settings);
  const inputBlockedRef = useRef(inputBlocked);
  const lookBlockedRef = useRef(lookBlocked);
  settingsRef.current = settings;
  inputBlockedRef.current = inputBlocked;
  lookBlockedRef.current = lookBlocked;

  // Scene callbacks live for the entire session. Resolve against the latest overlay.
  const togglePriorityDoc = useCallback(() => {
    setOverlay(current => current === "document" ? null : current ?? "document");
  }, []);

  const toggleSensorLog = useCallback(() => {
    setOverlay(current => current === "log" ? null : current ?? "log");
  }, []);

  const openSensorLog = useCallback(() => {
    setOverlay(current => current ?? "log");
  }, []);

  useEffect(() => {
    const unlockAudio = () => {
      void soundEngine.unlock();
    };
    window.addEventListener("pointerdown", unlockAudio, { passive: true });
    window.addEventListener("keydown", unlockAudio, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
    };
  }, []);

  useEffect(() => {
    soundEngine.applySettings(settings);
    saveGameSettings(settings);
    sceneRef.current?.setLookSensitivity(settings.lookSensitivity / 100);
    sceneRef.current?.setVisualBrightness(settings.brightness / 100);
  }, [settings]);

  useEffect(() => {
    let disposed = false;
    void document.fonts.ready.then(() => {
      if (disposed || !view.current) return;
      const scene = new IsometricScene(
        view.current,
        setData,
        togglePriorityDoc,
        toggleSensorLog,
        openSensorLog,
      );
      const currentSettings = settingsRef.current;
      scene.setLookSensitivity(currentSettings.lookSensitivity / 100);
      scene.setVisualBrightness(currentSettings.brightness / 100);
      scene.setInputBlocked(inputBlockedRef.current);
      scene.setLookBlocked(lookBlockedRef.current);
      scene.setInteractionSoundHook((event, value) => {
        switch (event) {
          case "step":
            soundEngine.playStep();
            break;
          case "workTick":
            soundEngine.playWorkTick(value ?? 0);
            break;
          case "complete":
            soundEngine.playTaskComplete();
            break;
          case "sabotage":
            soundEngine.playSabotage();
            break;
          case "blackout":
            soundEngine.playBlackout();
            break;
          case "valveHiss":
            soundEngine.playValveHiss();
            break;
          case "hearingBell":
            soundEngine.playHearingBell();
            break;
          case "boardPod":
            soundEngine.playBoardPod();
            break;
          case "recoilAlarm":
            soundEngine.playRecoilAlarm();
            break;
          case "lowO2":
            soundEngine.playLowOxygenPulse();
            break;
          case "vote":
            soundEngine.playVoteClick();
            break;
          case "matchEnd":
            soundEngine.playMatchEnd(value === 1);
            break;
        }
      });
      sceneRef.current = scene;
      if (pendingPreview.current !== null) {
        scene.selectSlot(pendingPreview.current);
        scene.startOfflineDemo();
        pendingPreview.current = null;
      }
    });
    return () => {
      disposed = true;
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, [togglePriorityDoc, toggleSensorLog, openSensorLog]);

  useLayoutEffect(() => {
    if ((priorityDocOpen && (!inMatch || !data.priorityDoc || phase === "hearing")) ||
        (sensorLogOpen && (!inMatch || phase === "hearing"))) {
      setOverlay(null);
    }
  }, [inMatch, phase, data.priorityDoc, priorityDocOpen, sensorLogOpen]);

  useLayoutEffect(() => {
    sceneRef.current?.setInputBlocked(inputBlocked);
  }, [inputBlocked]);

  useLayoutEffect(() => {
    sceneRef.current?.setLookBlocked(lookBlocked);
  }, [lookBlocked]);

  useEffect(() => {
    if (!data.lastHearingClosed) {
      setHearingOutcomeToast(null);
      return;
    }
    setHearingOutcomeToast(data.lastHearingClosed);
    const timer = window.setTimeout(() => {
      setHearingOutcomeToast(null);
    }, 6500);
    return () => window.clearTimeout(timer);
  }, [data.lastHearingClosed]);

  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const active = document.activeElement;
      const typing = active instanceof HTMLElement &&
        (active.matches("input, textarea, select") || active.isContentEditable);
      if (event.code === "Escape") {
        event.preventDefault();
        if (showLanding || event.repeat) return;
        if (!overlay && typing) {
          active.blur();
          return;
        }
        soundEngine.playUiClick();
        setOverlay(overlay ? null : "settings");
        return;
      }
      if (!overlay && !typing && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const preset = QUICK_PING_PRESETS.find(item => item.key === event.key);
        if (preset) handleQuickPing(preset.kind);
      }
      // The scene can discard all gameplay keys while a panel is open.
      if (!overlay || settingsOpen || guideOpen || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.code !== "KeyB" && event.code !== "KeyL" && event.code !== "Tab") return;
      event.stopPropagation();
      if (typing || event.repeat) return;
      if ((sensorLogOpen && event.code === "KeyL") ||
          (priorityDocOpen && event.code !== "KeyL")) {
        event.preventDefault();
        setOverlay(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleQuickPing, overlay, showLanding, guideOpen, settingsOpen, priorityDocOpen, sensorLogOpen]);

  const handleOpenSettings = useCallback(() => {
    soundEngine.playUiClick();
    setOverlay("settings");
  }, []);

  const handleCloseSettings = useCallback(() => {
    soundEngine.playUiClick();
    setOverlay(null);
  }, []);

  const handleChangeSettings = useCallback((next: GameSettings) => {
    setSettings(next);
  }, []);

  const handleResetSettings = useCallback(() => {
    soundEngine.playUiClick();
    setSettings(resetGameSettings());
  }, []);

  const handleTestSound = useCallback(() => {
    void soundEngine.unlock();
    soundEngine.playTestChime();
  }, []);

  const handleSetReady = useCallback((ready: boolean) => {
    sceneRef.current?.setReady(ready);
  }, []);

  const handleSetName = useCallback((name: string) => {
    sceneRef.current?.setName(name);
  }, []);

  const handleRematch = useCallback(() => {
    setOverlay(null);
    setHearingOutcomeToast(null);
    sceneRef.current?.requestRematch();
  }, []);

  const handleStartOfflineDemo = useCallback(() => {
    sceneRef.current?.startOfflineDemo();
  }, []);

  const handleReconnect = useCallback((automatic = false) => {
    // Share the scene's one-shot guard with setInputBlocked(false).
    if (automatic) sceneRef.current?.ensureOnline();
    else sceneRef.current?.reconnect();
  }, []);

  const handleEnterLobby = useCallback(() => {
    soundEngine.playUiClick();
    markLandingSeen();
    setOverlay(null);
    if (previewSlot !== null) sceneRef.current?.selectSlot(previewSlot);
    if (data.status === "offline" && !retriedOnEntry.current) {
      retriedOnEntry.current = true;
      handleReconnect(true);
    }
  }, [data.status, handleReconnect, previewSlot]);

  const handleStartBotRoom = useCallback(() => {
    soundEngine.playUiClick();
    markLandingSeen();
    setOverlay(null);
    const slot = previewSlot ?? data.localSlot;
    sceneRef.current?.startBotRoom(slot, true);
  }, [data.localSlot, previewSlot]);

  const handleLandingOfflineDemo = useCallback(() => {
    if (data.status === "online") return;
    soundEngine.playUiClick();
    markLandingSeen();
    setOverlay(null);
    const slot = previewSlot ?? data.localSlot;
    const scene = sceneRef.current;
    if (!scene) {
      pendingPreview.current = slot;
      return;
    }
    scene.selectSlot(slot);
    scene.startOfflineDemo();
  }, [data.localSlot, data.status, previewSlot]);

  const handleOpenGuide = useCallback((tab: GuideTab = "overview") => {
    soundEngine.playUiClick();
    setGuideTab(tab);
    setOverlay("guide");
  }, []);

  const handleOpenGuideFromSettings = useCallback(() => {
    setGuideTab("overview");
    setOverlay("guide");
  }, []);

  const handleCloseGuideModal = useCallback(() => {
    soundEngine.playUiClick();
    setOverlay(null);
  }, []);

  const handleSelectSlot = useCallback((slot: number) => {
    soundEngine.playUiClick();
    sceneRef.current?.selectSlot(slot);
  }, []);

  const handleConfirmHearing = useCallback(() => {
    sceneRef.current?.confirmHearing();
  }, []);

  const handleCastVote = useCallback((option: HearingVoteOption) => {
    soundEngine.playVoteClick();
    sceneRef.current?.castVote(option);
  }, []);

  const handleRequestSensorLog = useCallback(() => {
    sceneRef.current?.requestSensorLog();
  }, []);

  const handleToggleSensorLogButton = useCallback(() => {
    if (overlay && !sensorLogOpen) return;
    if (!sensorLogOpen) handleRequestSensorLog();
    toggleSensorLog();
  }, [overlay, sensorLogOpen, handleRequestSensorLog, toggleSensorLog]);

  return (
    <main>
      <div className="viewport" ref={view} aria-label="Oyun alanı" />
      {settings.crtScanlines && <div className="crt" aria-hidden="true" />}

      {phase === "lobby" && !showLanding && (
        <LobbyOverlay
          localId={data.localId}
          hostId={data.match.hostId}
          onStartMatch={() => {
            soundEngine.playUiClick();
            (sceneRef.current as unknown as { startMatch?: () => void } | null)?.startMatch?.();
          }}
          onStartBotRoom={handleStartBotRoom}
          roomCode={data.match.roomCode}
          status={data.status}
          connectionNotice={data.connectionNotice}
          players={data.lobbyPlayers}
          localSlot={data.localSlot}
          localName={data.localName}
          localReady={data.localReady}
          onSelectSlot={handleSelectSlot}
          onOpenGuide={handleOpenGuide}
          onSetReady={handleSetReady}
          onSetName={handleSetName}
          onStartOfflineDemo={handleStartOfflineDemo}
          onReconnect={() => handleReconnect()}
        />
      )}

      {inMatch && (
        <>
          {touch && phase !== "hearing" && !sensorLogOpen && !priorityDocOpen && !settingsOpen && !guideOpen && sceneRef.current && (
            <TouchControls
              input={sceneRef.current.input}
              hasDoc={!!data.priorityDoc}
              canConfirm={data.match.hearingRequestRemaining > 0 &&
                (data.match.hearingInitiatorId !== data.localId || data.status === "offline")}
            />
          )}
          <GameHud
            recentPings={data.recentPings ?? []}
            onQuickPing={handleQuickPing}
            eventBanner={eventBanner}
            touch={touch}
            firstPerson={data.firstPerson}
            settingsOpen={settingsOpen || guideOpen}
            onToggleCamera={() => {
              soundEngine.playUiClick();
              sceneRef.current?.toggleCameraMode();
            }}
            onToggleTouch={() => {
              soundEngine.playUiClick();
              setTouch(v => !v);
            }}
            onOpenSettings={handleOpenSettings}
            completionEvent={data.completionEvent ?? null}
            x={data.x}
            z={data.z}
            room={data.room}
            status={data.status}
            localId={data.localId}
            localSlot={data.localSlot}
            playersCount={data.playersCount}
            operators={data.operators}
            localOxygen={data.localOxygen}
            localBoarded={data.localBoarded}
            localOverrideSealsLeft={data.localOverrideSealsLeft}
            localValveHissRemaining={data.localValveHissRemaining}
            localValveLoosenProgress={data.localValveLoosenProgress}
            localValveTightenProgress={data.localValveTightenProgress}
            localCarryingFuseStationId={data.localCarryingFuseStationId}
            localBrakingSide={data.localBrakingSide}
            match={data.match}
            nearestStation={data.nearestStation}
            hasPriorityDoc={data.priorityDoc !== null}
            priorityDocOpen={priorityDocOpen}
            onTogglePriorityDoc={() => {
              if (data.priorityDoc) togglePriorityDoc();
            }}
            sensorLogCount={data.sensorEntries.length}
            sensorLogOpen={sensorLogOpen}
            onToggleSensorLog={handleToggleSensorLogButton}
            onConfirmHearing={handleConfirmHearing}
            hearingOutcomeToast={hearingOutcomeToast}
          />
          <PriorityDocModal
            open={priorityDocOpen}
            doc={data.priorityDoc}
            localSlot={data.localSlot}
            localName={data.localName}
            match={data.match}
            onClose={() => setOverlay(null)}
          />
          <SensorLogModal
            open={sensorLogOpen && phase !== "hearing"}
            entries={data.sensorEntries}
            operators={data.operators}
            onRefresh={handleRequestSensorLog}
            onClose={() => setOverlay(null)}
          />
          <HearingModal
            open={phase === "hearing"}
            inputDisabled={settingsOpen || guideOpen}
            match={data.match}
            localId={data.localId}
            localVote={data.localHearingVote}
            operators={data.operators}
            entries={data.sensorEntries}
            onCastVote={handleCastVote}
          />
        </>
      )}

      {phase === "result" && (
        <ResultOverlay
          match={data.match}
          result={data.matchResult}
          localId={data.localId}
          onRematch={handleRematch}
        />
      )}

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        firstPerson={data.firstPerson}
        touch={touch}
        status={data.status}
        inMatch={inMatch}
        onChangeSettings={handleChangeSettings}
        onResetSettings={handleResetSettings}
        onToggleCamera={() => {
          soundEngine.playUiClick();
          sceneRef.current?.toggleCameraMode();
        }}
        onToggleTouch={() => {
          soundEngine.playUiClick();
          setTouch(v => !v);
        }}
        onTestSound={handleTestSound}
        onReconnect={() => {
          soundEngine.playUiClick();
          handleReconnect();
        }}
        onOpenGuide={handleOpenGuideFromSettings}
        onClose={handleCloseSettings}
      />

      <GuideOverlay
        open={guideOpen}
        online={data.status === "online"}
        localSlot={previewSlot ?? data.localSlot}
        onSelectSlot={setPreviewSlot}
        mode={guideModalOpen ? "modal" : "landing"}
        initialTab={guideModalOpen ? guideTab : "overview"}
        onEnterLobby={handleEnterLobby}
        onStartBotRoom={handleStartBotRoom}
        onStartOfflineDemo={handleLandingOfflineDemo}
        onClose={handleCloseGuideModal}
      />
    </main>
  );
}
