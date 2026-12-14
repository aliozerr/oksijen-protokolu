import { useMemo, useState } from "react";
import { balance, formatOperatorName, formatRoomName, type SensorLogEntry } from "@oksijen/shared";
import type { OperatorStatusInfo } from "../engine/IsometricScene";

type SensorFilter = "all" | SensorLogEntry["kind"];

const STATION_LABELS: Record<string, string> = {
  reactor: "REAKTÖR",
  bank: "OKSİJEN DEPOSU",
  pump: "POMPA",
  bus: "ELEKTRİK PANOSU",
  "cart-west": "BATI KIZAĞI",
  "cart-east": "DOĞU KIZAĞI",
  "brake-west": "BATI FREN KOLU",
  "brake-east": "DOĞU FREN KOLU",
  pod: "KAPSÜL",
  lever: "SARI KOL",
  radar: "RADAR",
  "air-A": "HAVA KİLİDİ A",
  "air-B": "HAVA KİLİDİ B",
};

function formatStationLabel(stationId: string): string {
  if (STATION_LABELS[stationId]) return STATION_LABELS[stationId]!;
  if (stationId.startsWith("fuse-")) {
    return "SİGORTA KUTUSU";
  }
  return stationId.toUpperCase();
}

function formatTickClock(tick: number): string {
  const safeTick = Math.max(0, Math.floor(tick));
  const secs = Math.floor(safeTick / balance.simulation.hz);
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function resolveOperatorLabel(
  playerId: string,
  operatorById: Map<string, OperatorStatusInfo>,
): string {
  const op = operatorById.get(playerId);
  if (op) return `${op.code} ${formatOperatorName(op.code, op.name)}`;
  return playerId.slice(0, 8).toUpperCase();
}

function describeSensorEntry(
  entry: SensorLogEntry,
  operatorById: Map<string, OperatorStatusInfo>,
): { kindLabel: string; toneClass: string; detail: string } {
  switch (entry.kind) {
    case "doorTransition":
      return {
        kindLabel: "KAPI GEÇİŞİ",
        toneClass: "kind-door",
        detail: `KAPI ${entry.doorId.toUpperCase()} · ${resolveOperatorLabel(entry.playerId, operatorById)}`,
      };
    case "pressureDrop": {
      const signed = entry.deltaKpa > 0 ? `-${entry.deltaKpa}` : `${entry.deltaKpa}`;
      return {
        kindLabel: "BASINÇ DÜŞÜŞÜ",
        toneClass: "kind-pressure",
        detail: `${signed} kPa`,
      };
    }
    case "biometricStress":
      return {
        kindLabel: "YÜKSEK NABIZ",
        toneClass: "kind-stress",
        detail: `${resolveOperatorLabel(entry.playerId, operatorById)} · ${Math.round(entry.pulseBpm)} atım/dk`,
      };
    case "overrideZone":
      return {
        kindLabel: "SABOTAJ",
        toneClass: "kind-override",
        detail: `${formatStationLabel(entry.stationId)} · KİŞİ BİLİNMİYOR`,
      };
  }
}

interface SensorLogTableProps {
  entries: SensorLogEntry[];
  operators: OperatorStatusInfo[];
  compact?: boolean;
}

export function SensorLogTable({ entries, operators, compact = false }: SensorLogTableProps) {
  const operatorById = useMemo(
    () => new Map(operators.map(op => [op.id, op])),
    [operators],
  );

  const ordered = useMemo(() => [...entries].reverse(), [entries]);

  if (ordered.length === 0) {
    return (
      <div className="sensor-empty-state" role="status">
        Henüz kayıt yok.
      </div>
    );
  }

  return (
    <div className={`sensor-table-wrap ${compact ? "is-compact" : ""}`}>
      <table className="sensor-table">
        <thead>
          <tr>
            <th>ZAMAN</th>
            <th>ODA</th>
            <th>OLAY</th>
            <th>DETAY</th>
          </tr>
        </thead>
        <tbody>
          {ordered.map((entry, idx) => {
            const info = describeSensorEntry(entry, operatorById);
            const roomLabel = formatRoomName(entry.roomId);
            return (
              <tr key={`${entry.tick}-${entry.kind}-${idx}`} className={`sensor-row ${info.toneClass}`}>
                <td className="sensor-tick-cell">
                  <span className="sensor-clock">{formatTickClock(entry.tick)}</span>
                </td>
                <td className="sensor-room-cell">{roomLabel}</td>
                <td>
                  <span className={`sensor-kind-pill ${info.toneClass}`}>{info.kindLabel}</span>
                </td>
                <td className="sensor-detail-cell">{info.detail}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface SensorLogModalProps {
  open: boolean;
  entries: SensorLogEntry[];
  operators: OperatorStatusInfo[];
  onRefresh: () => void;
  onClose: () => void;
}

const FILTER_OPTIONS: readonly { id: SensorFilter; label: string }[] = [
  { id: "all", label: "TÜMÜ" },
  { id: "doorTransition", label: "KAPI GEÇİŞİ" },
  { id: "pressureDrop", label: "BASINÇ DÜŞÜŞÜ" },
  { id: "biometricStress", label: "YÜKSEK NABIZ" },
  { id: "overrideZone", label: "SABOTAJ" },
];

export function SensorLogModal({
  open,
  entries,
  operators,
  onRefresh,
  onClose,
}: SensorLogModalProps) {
  const [filter, setFilter] = useState<SensorFilter>("all");

  const filteredEntries = useMemo(() => {
    if (filter === "all") return entries;
    return entries.filter(e => e.kind === filter);
  }, [entries, filter]);

  if (!open) return null;

  return (
    <div
      className="overlay-backdrop sensor-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Olay kayıtları"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="sensor-panel">
        <header className="sensor-header">
          <div>
            <div className="sensor-kicker">SIĞINAK</div>
            <h2 className="sensor-title">KAYITLAR</h2>
          </div>
          <div className="sensor-header-actions">
            <span className="sensor-count-pill">KAYIT: {entries.length}</span>
            <button type="button" className="btn-secondary is-cyan" onClick={onRefresh}>
              YENİLE
            </button>
            <button type="button" className="btn-secondary" onClick={onClose}>
              [L] / [ESC] KAPAT
            </button>
          </div>
        </header>

        <div className="sensor-filter-bar" role="tablist" aria-label="Olay türü">
          {FILTER_OPTIONS.map(opt => (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={filter === opt.id}
              className={`sensor-filter-btn ${filter === opt.id ? "is-active" : ""}`}
              onClick={() => setFilter(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <SensorLogTable entries={filteredEntries} operators={operators} />

        <footer className="sensor-footer">
          <span>
            Kayıtlar sabotajın nerede olduğunu gösterir. Kimin yaptığını sen bulmalısın.
          </span>
          <span className="sensor-footer-note">CANLI</span>
        </footer>
      </section>
    </div>
  );
}
