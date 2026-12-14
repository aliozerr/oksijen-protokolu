import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ENABLE_BOT_ROOM, OP_ROSTER, balance, formatOperatorName, getOperatorProfile } from "@oksijen/shared";
import type { LinkStatus } from "../engine/connection";
import type { LobbyPlayerInfo } from "../engine/IsometricScene";
import type { GuideTab } from "./GuideOverlay";

export interface LobbyOverlayProps {
  localId: string;
  hostId: string;
  onStartMatch: () => void;
  onStartBotRoom?: () => void;
  roomCode: string;
  status: LinkStatus;
  connectionNotice: string | null;
  players: LobbyPlayerInfo[];
  localSlot: number;
  localName: string;
  localReady: boolean;
  onSelectSlot: (slot: number) => void;
  onOpenGuide: (tab?: GuideTab) => void;
  onSetReady: (ready: boolean) => void;
  onSetName: (name: string) => void;
  onStartOfflineDemo: () => void;
  onReconnect: () => void;
}

function portraitSrc(slot: number): string {
  const num = Math.max(0, Math.min(7, slot)) + 1;
  return `/portraits/op-${String(num).padStart(2, "0")}.png`;
}

const STATUS_LABELS: Record<LinkStatus, string> = {
  connecting: "BAĞLANIYOR",
  online: "BAĞLANDIN",
  offline: "ALIŞTIRMA",
};

export function LobbyOverlay({
  localId,
  hostId,
  onStartMatch,
  onStartBotRoom,
  roomCode,
  status,
  connectionNotice,
  players,
  localSlot,
  localName,
  localReady,
  onSelectSlot,
  onOpenGuide,
  onSetReady,
  onSetName,
  onStartOfflineDemo,
  onReconnect,
}: LobbyOverlayProps) {
  const [streamerMode, setStreamerMode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const pendingName = useRef<string | null>(null);
  const [savedName, setSavedName] = useState<string | null>(null);
  const confirmedName = status === "online" ? players.find(p => p.isLocal)?.name : localName;

  useEffect(() => {
    if (!confirmedName || confirmedName !== pendingName.current) return;
    pendingName.current = null;
    setNameDraft(current => current === confirmedName ? null : current);
    setSavedName(confirmedName);
  }, [confirmedName, nameDraft]);

  useEffect(() => {
    if (!savedName) return;
    const timer = window.setTimeout(() => setSavedName(null), 1800);
    return () => window.clearTimeout(timer);
  }, [savedName]);

  const isHost = status === "online" && Boolean(hostId) && hostId === localId;
  const readyCount = players.filter(p => p.ready).length;
  const minPlayers = balance.players.min;
  const maxPlayers = balance.players.max;
  const displayCode = streamerMode ? "••••-••••" : (roomCode || "S07-KUYU");

  const handleCopyInvite = async () => {
    const inviteUrl = `${location.origin}${location.pathname}?oda=${encodeURIComponent(roomCode || "S07")}`;
    try {
      await navigator.clipboard.writeText(inviteUrl);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = inviteUrl;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const saveName = () => {
    if (nameDraft === null) return;
    const cleaned = nameDraft.normalize("NFC").replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/ +/g, " ");
    if (Array.from(cleaned).length < 2) {
      setNameDraft(pendingName.current);
      return;
    }
    if (pendingName.current === cleaned) return;
    if (!pendingName.current && cleaned === confirmedName) {
      setNameDraft(null);
      return;
    }
    pendingName.current = cleaned;
    setNameDraft(cleaned);
    onSetName(cleaned);
  };

  const slotMap = new Map(players.map(player => [player.slot, player]));
  const selectedProfile = getOperatorProfile(localSlot);
  const selectedAccent = `#${selectedProfile.accentHex.toString(16).padStart(6, "0")}`;

  return (
    <section className="overlay-backdrop" aria-label="Lobi">
      <div className="lobby-panel">
        <div className="lobby-top">
          <div className="lobby-brand">
            <svg className="brand-mark" aria-hidden="true" viewBox="0 0 48 52" fill="currentColor">
              <path fillRule="evenodd" d="M24 0 47 13v26L24 52 1 39V13ZM24 6 6 16v20l18 10 18-10V16Z" />
              <path d="m11 19 10-6v19l-10-6Zm26 0-10-6v19l10-6ZM11 31l13 8 13-8v5l-13 7-13-7Z" />
            </svg>
            <div>
              <h1 className="lobby-title">
                OKSİJEN PROTOKOLÜ <span>// SON KIZAK</span>
              </h1>
              <div className="build-row">
                <span className="tag-amber">LOBİ</span>
                <span className="hazard-bar" aria-hidden="true" />
                <span>KARAKTERİNİ SEÇ</span>
              </div>
            </div>
          </div>

          <div className="lobby-net">
            <div role="status" className={`status-pill status-${status}`}>
              <span className="led-dot" aria-hidden="true" />
              {STATUS_LABELS[status]}
            </div>
            <small className="net-sub">
              {status === "online"
                ? `${players.length} / ${maxPlayers} OYUNCU`
                : status === "offline" ? "TEK KİŞİLİK" : "LOBİYE GİRİLİYOR"}
            </small>
          </div>
        </div>

        {connectionNotice && (
          <div className="lobby-notice" role="status" aria-live="polite">
            <span className="led-dot" aria-hidden="true" />
            <span>{connectionNotice}</span>
          </div>
        )}

        <div className="lobby-grid">
          <div className="lobby-left">
            <div className="panel-block room-code-block">
              <div className="block-label">ODA KODU</div>
              <div className="room-code-row">
                <strong className={`room-code-value ${streamerMode ? "masked" : ""}`}>
                  {displayCode}
                </strong>
                <div className="room-code-actions">
                  <button
                    type="button"
                    className={`btn-secondary ${streamerMode ? "is-active" : ""}`}
                    onClick={() => setStreamerMode(v => !v)}
                    aria-pressed={streamerMode}
                  >
                    {streamerMode ? "KODU GÖSTER" : "KODU GİZLE"}
                  </button>
                  <button
                    type="button"
                    className={`btn-secondary ${copied ? "is-cyan" : ""}`}
                    onClick={() => void handleCopyInvite()}
                  >
                    {copied ? "DAVET KOPYALANDI" : "DAVETİ KOPYALA"}
                  </button>
                </div>
              </div>
            </div>

            <form className="panel-block name-block" onSubmit={event => { event.preventDefault(); saveName(); }}>
              <label className="block-label" htmlFor="operator-name-input">
                OYUNCU ADIN
                <span className="name-saved" role="status">{savedName && !nameDraft && "KAYDEDİLDİ ✓"}</span>
              </label>
              <div className="name-form-row">
                <input
                  id="operator-name-input"
                  className="brutal-input"
                  type="text"
                  minLength={2}
                  maxLength={16}
                  value={nameDraft ?? confirmedName ?? localName}
                  placeholder="En az 2 karakter"
                  onChange={event => {
                    setSavedName(null);
                    setNameDraft(event.target.value);
                  }}
                  onBlur={saveName}
                />
                <button type="submit" className="btn-secondary">
                  KAYDET
                </button>
              </div>
            </form>

            <div
              className="panel-block briefing-block lobby-perk-block"
              style={{ "--op-accent": selectedAccent } as CSSProperties}
            >
              <div className="lobby-perk-head">
                <div className="block-label">KARAKTERİN</div>
                <span className="roster-perk-tag">{selectedProfile.perk.shortTag}</span>
              </div>
              <div className="lobby-perk-hero">
                <div className="op-portrait-frame op-portrait-lg">
                  <img
                    src={portraitSrc(selectedProfile.slot)}
                    alt={`${selectedProfile.code} ${selectedProfile.name}`}
                    className="op-portrait-img"
                    width={72}
                    height={72}
                  />
                </div>
                <div className="lobby-perk-hero-copy">
                  <div className="lobby-perk-identity">
                    <span className="roster-code">{selectedProfile.code}</span>
                    <strong className="lobby-perk-opname">{selectedProfile.name}</strong>
                  </div>
                  <div className="lobby-perk-title">{selectedProfile.perk.title}</div>
                  <p className="lobby-perk-desc">{selectedProfile.perk.description}</p>
                </div>
              </div>
              <div className="lobby-guide-actions">
                <button
                  type="button"
                  className="btn-secondary lobby-guide-btn"
                  onClick={() => onOpenGuide("overview")}
                >
                  NASIL OYNANIR?
                </button>
                <button
                  type="button"
                  className="btn-secondary lobby-all-ops-btn"
                  onClick={() => onOpenGuide("operators")}
                >
                  TÜM KARAKTERLER
                </button>
              </div>
            </div>
          </div>

          <div className="panel-block roster-block">
            <div className="roster-header">
              <div className="block-label">
                OYUNCULAR ({players.length}/{maxPlayers})
              </div>
              <div className="roster-ready-count">
                HAZIR: <b>{readyCount}</b> / {players.length}
              </div>
            </div>

            <div className={`roster-pick-hint ${localReady ? "is-locked" : ""}`}>
              {localReady
                ? "Karakter değiştirmek için önce hazır durumunu kaldır."
                : "Boş bir karaktere tıklayarak onu seçebilirsin."}
            </div>

            <div className="roster-list" role="list">
              {OP_ROSTER.map(profile => {
                const occupant = slotMap.get(profile.slot);
                const isLocal = Boolean(occupant?.isLocal) || (!occupant && profile.slot === localSlot);
                const selectable = !localReady && !occupant;
                const accentColor = occupant
                  ? occupant.accentColor
                  : `#${profile.accentHex.toString(16).padStart(6, "0")}`;

                const rowInner = (
                  <>
                    <span
                      className="roster-accent"
                      style={{ backgroundColor: accentColor }}
                      aria-hidden="true"
                    />
                    <span
                      className="op-portrait-frame op-portrait-row"
                      style={{ "--op-accent": accentColor } as CSSProperties}
                    >
                      <img
                        src={portraitSrc(profile.slot)}
                        alt=""
                        aria-hidden="true"
                        className="op-portrait-img"
                        width={38}
                        height={38}
                      />
                    </span>
                    <span className="roster-code">{profile.code}</span>
                    <div className="roster-identity">
                      <span className="roster-name">
                        {occupant
                          ? formatOperatorName(profile.code, occupant.name)
                          : profile.name}
                        {isLocal && <span className="self-pill">SEN</span>}
                      </span>
                      <span className="roster-meta-row">
                        <span className="roster-role">
                          {occupant ? occupant.role : profile.role}
                        </span>
                        <span className="roster-perk-tag">{profile.perk.shortTag}</span>
                      </span>
                    </div>
                    <div className="roster-status">
                      {status === "online" && hostId && occupant?.id === hostId ? (
                        <span className="ready-badge host-pill">★ KURUCU</span>
                      ) : occupant ? (
                        <span className={`ready-badge ${occupant.ready ? "is-ready" : "is-wait"}`}>
                          <span className="led-dot" aria-hidden="true" />
                          {occupant.ready ? "HAZIR" : "BEKLİYOR"}
                        </span>
                      ) : selectable ? (
                        <span className="select-slot-pill">SEÇ</span>
                      ) : (
                        <span className="ready-badge is-vacant">BOŞ</span>
                      )}
                    </div>
                  </>
                );

                return (
                  <div key={profile.code} role="listitem" className="roster-item">
                    {selectable ? (
                      <button
                        type="button"
                        className="roster-row is-empty is-selectable"
                        aria-label={`${profile.code} ${profile.name} karakterini seç (${profile.perk.shortTag})`}
                        onClick={() => onSelectSlot(profile.slot)}
                      >
                        {rowInner}
                      </button>
                    ) : (
                      <div
                        className={`roster-row ${occupant ? "is-occupied" : "is-empty"} ${isLocal ? "is-local" : ""}`}
                      >
                        {rowInner}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="lobby-footer">
          <div className="lobby-hint">
            {status === "online" ? (
              <span>{isHost
                ? "İstersen arkadaşlarını davet et. Hazırsan hemen başla."
                : "Oda kurucusu oyunu başlattığında maç başlar."}</span>
            ) : (
              <span>{status === "offline" ? "Bağlantı yok. Tek başına alıştırma yapabilirsin." : "Lobiye bağlanıyorsun…"}</span>
            )}
          </div>

          <div className="lobby-cta-group">
            {status === "offline" && (
              <>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={onReconnect}
                >
                  YENİDEN BAĞLAN
                </button>
                <button
                  type="button"
                  className="btn-primary btn-cyan"
                  onClick={onStartOfflineDemo}
                >
                  ALIŞTIRMAYA BAŞLA
                </button>
              </>
            )}
            {ENABLE_BOT_ROOM && status === "online" && onStartBotRoom && (
              <button type="button" className="btn-secondary is-cyan" onClick={onStartBotRoom}>
                BOTLU ODA AÇ
              </button>
            )}
            {status === "online" && isHost && (
              <button type="button" className="btn-primary btn-amber" onClick={onStartMatch}>
                OYUNU BAŞLAT{players.length < minPlayers && ` (+${minPlayers - players.length} BOT)`}
              </button>
            )}
            {status === "online" && (!isHost || localReady) && (
              <button
                type="button"
                className={isHost ? "btn-secondary" : `btn-primary ${localReady ? "btn-ready-on" : "btn-amber"}`}
                onClick={() => onSetReady(!localReady)}
              >
                {localReady ? "HAZIR DEĞİLİM" : "HAZIRIM"}
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
