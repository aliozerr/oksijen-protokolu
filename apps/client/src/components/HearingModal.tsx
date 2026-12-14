import { useEffect, useMemo } from "react";
import {
  balance,
  formatOperatorName,
  formatRoomName,
  type HearingVoteOption,
  type PublicMatchSnapshot,
  type SensorLogEntry,
} from "@oksijen/shared";
import type { OperatorStatusInfo } from "../engine/IsometricScene";
import { SensorLogTable } from "./SensorLogModal";

interface HearingModalProps {
  open: boolean;
  inputDisabled?: boolean;
  match: PublicMatchSnapshot;
  localId: string;
  localVote: string;
  operators: OperatorStatusInfo[];
  entries: SensorLogEntry[];
  onCastVote: (option: HearingVoteOption) => void;
}

interface VoteCardSpec {
  option: HearingVoteOption;
  hotkey: string;
  title: string;
  durationBadge: string;
  description: string;
  toneClass: string;
}

const VOTE_CARDS: readonly VoteCardSpec[] = [
  {
    option: "dualApproval",
    hotkey: "1",
    title: "ÇİFT KİŞİ KURALI",
    durationBadge: `${balance.hearing.dualApprovalSeconds} SN`,
    description:
      "Makine sabotajı için yan yana 2 kişi gerekir.",
    toneClass: "tone-amber",
  },
  {
    option: "lineProtection",
    hotkey: "2",
    title: "HAT KORUMASI",
    durationBadge: `${balance.hearing.lineProtectionSeconds} SN`,
    description:
      "İki kızağa da sabotaj yapılamaz.",
    toneClass: "tone-cyan",
  },
  {
    option: "continue",
    hotkey: "3",
    title: "DEVAM ET",
    durationBadge: "ŞİMDİ",
    description: "Kurallar değişmez.",
    toneClass: "tone-neutral",
  },
];

export function HearingModal({
  open,
  inputDisabled = false,
  match,
  localId,
  localVote,
  operators,
  entries,
  onCastVote,
}: HearingModalProps) {
  useEffect(() => {
    if (!open || inputDisabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.code === "Digit1" || event.code === "Numpad1") {
        onCastVote("dualApproval");
      } else if (event.code === "Digit2" || event.code === "Numpad2") {
        onCastVote("lineProtection");
      } else if (event.code === "Digit3" || event.code === "Numpad3") {
        onCastVote("continue");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, inputDisabled, onCastVote]);

  const voteCounts = useMemo(() => {
    const counts: Record<HearingVoteOption, number> = {
      dualApproval: 0,
      lineProtection: 0,
      continue: 0,
    };
    for (const op of operators) {
      if (
        op.hearingVote === "dualApproval" ||
        op.hearingVote === "lineProtection" ||
        op.hearingVote === "continue"
      ) {
        counts[op.hearingVote] += 1;
      }
    }
    return counts;
  }, [operators]);

  if (!open) return null;

  const remaining = Math.max(0, Math.ceil(match.hearingRemainingSeconds));
  const urgent = remaining <= 8;
  const totalOps = Math.max(1, operators.length);
  const votedCount = operators.filter(op => op.hearingVote !== "").length;
  const effectiveLocalVote =
    localVote || operators.find(op => op.id === localId || op.isLocal)?.hearingVote || "";

  return (
    <div
      className="overlay-backdrop hearing-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Ekip oylaması"
    >
      <section className={`hearing-panel ${urgent ? "is-urgent" : ""}`}>
        <header className="hearing-header">
          <div className="hearing-title-wrap">
            <div className="hearing-kicker-row">
              <span className="tag-amber">
                OYLAMA {match.hearingsUsed}/{balance.hearing.maxPerMatch}
              </span>
              <span className="hearing-kicker">{formatRoomName("06")} · Sarı Kol</span>
            </div>
            <h1 className="hearing-title">EKİP OYLAMASI</h1>
            <p className="hearing-subtitle">
              Bir kural seç. Kimse elenmez.
            </p>
          </div>

          <div
            className={`hearing-countdown ${urgent ? "is-urgent" : ""}`}
            aria-label={`Kalan oylama süresi ${remaining} saniye`}
          >
            <span className="hearing-countdown-label">KALAN SÜRE</span>
            <strong>{String(remaining).padStart(2, "0")} SN</strong>
          </div>
        </header>

        <div className="hearing-grid">
          <section className="panel-block hearing-log-col" aria-label="Kayıtlar">
            <div className="hearing-col-head">
              <div className="block-label">KAYITLAR</div>
              <span className="sensor-count-pill">KAYIT: {entries.length}</span>
            </div>
            <SensorLogTable entries={entries} operators={operators} compact />
          </section>

          <section className="panel-block hearing-vote-col" aria-label="Oylama seçenekleri">
            <div className="hearing-col-head">
              <div className="block-label">BİRİNİ SEÇ</div>
              <span className="hearing-vote-summary">
                OY: <b>{votedCount}/{operators.length}</b>
              </span>
            </div>

            <div className="vote-cards-stack">
              {VOTE_CARDS.map(card => {
                const count = voteCounts[card.option];
                const pct = Math.round((count / totalOps) * 100);
                const selected = effectiveLocalVote === card.option;

                return (
                  <button
                    key={card.option}
                    type="button"
                    className={`vote-card ${card.toneClass} ${selected ? "is-selected" : ""}`}
                    aria-pressed={selected}
                    onClick={() => onCastVote(card.option)}
                  >
                    <div className="vote-card-top">
                      <div className="vote-card-title-row">
                        <kbd className="vote-hotkey">{card.hotkey}</kbd>
                        <strong className="vote-card-title">{card.title}</strong>
                      </div>
                      <div className="vote-card-badges">
                        <span className="vote-duration-pill">{card.durationBadge}</span>
                        {selected && <span className="vote-selected-pill">SEÇİMİN</span>}
                      </div>
                    </div>

                    <p className="vote-card-desc">{card.description}</p>

                    <div className="vote-tally-row">
                      <div className="vote-tally-track">
                        <div className="vote-tally-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="vote-tally-count">
                        {count} OY
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <footer className="hearing-footer" aria-label="Kimler oy verdi?">
          <div className="hearing-footer-head">
            <span className="block-label">OY DURUMU</span>
            <span className="hearing-footer-tally">
              OY KULLANAN: <b>{votedCount}/{operators.length}</b> · EŞİTLİKTE KURALLAR DEĞİŞMEZ
            </span>
          </div>

          <div className="vote-ops-strip">
            {operators.map(op => {
              const simulated = op.id.startsWith("bot-");
              const name = simulated ? op.name.replace(/\s*\(SİM\)\s*$/, "") : op.name;
              const hasVoted = op.hearingVote !== "";
              return (
                <div
                  key={op.id}
                  className={`vote-op-chip ${op.isLocal ? "is-local" : ""} ${hasVoted ? "is-voted" : "is-waiting"}`}
                >
                  <span className="vote-op-accent" style={{ background: op.accentColor }} aria-hidden="true" />
                  <span className="roster-code">{op.code}</span>
                  <span className="vote-op-name">
                    {formatOperatorName(op.code, name)}
                    {simulated && <span className="vote-sim">BOT</span>}
                    {op.isLocal && <span className="self-pill">SEN</span>}
                  </span>
                  <span className={`vote-op-status ${hasVoted ? "is-voted" : "is-waiting"}`}>
                    <span className="led-dot" aria-hidden="true" />
                    {hasVoted ? "OY VERDİ" : "BEKLENİYOR"}
                  </span>
                </div>
              );
            })}
          </div>
        </footer>
      </section>
    </div>
  );
}
