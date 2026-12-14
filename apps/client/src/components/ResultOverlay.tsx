import { formatOperatorName, type CycleWinner, type MatchResultPayload, type PublicMatchSnapshot, type SledSide } from "@oksijen/shared";

interface ResultOverlayProps {
  match: PublicMatchSnapshot;
  result: MatchResultPayload | null;
  localId: string;
  onRematch: () => void;
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function winnerBadge(winner: CycleWinner): string {
  if (winner === "west") return "◀ BATI";
  if (winner === "east") return "DOĞU ▶";
  return "SONUÇSUZ";
}

function priorityShort(side: SledSide): string {
  return side === "west" ? "◀ BATI" : "DOĞU ▶";
}

export function ResultOverlay({ match, result, localId, onRematch }: ResultOverlayProps) {
  const outcome = result?.outcome ?? match.outcome;
  const isVictory = outcome === "evacuated";
  const oxygenLevel = result?.oxygenLevel ?? Math.round(match.oxygenLevel);
  const banksCompleted = result?.banksCompleted ?? match.banksCompleted;
  const podPrepPercent = result?.podPrepPercent ?? Math.round(match.podPrepPercent);
  const cycleWinners: readonly [CycleWinner, CycleWinner, CycleWinner] = result?.cycleWinners ?? [
    match.cycleWinner1,
    match.cycleWinner2,
    match.cycleWinner3,
  ];
  const revealedPlayers = result?.players ?? [];

  return (
    <section className="overlay-backdrop" aria-label="Maç sonucu">
      <div className={`result-panel ${isVictory ? "is-victory" : "is-defeat"}`}>
        <div className="result-banner">
          <div className="result-kicker">
            MAÇ SONUCU
          </div>
          <h1 className="result-headline">
            {isVictory
              ? "KURTULDUNUZ!"
              : oxygenLevel <= 0
                ? "SIĞINAK ÇÖKTÜ"
                : "SÜRE DOLDU"}
          </h1>
          <p className="result-subline">
            {isVictory
              ? "Kapsül havalandı. Bakalım kim kaç turda hedefini tutturdu?"
              : oxygenLevel <= 0
                ? "Sığınağın havası bitti. Kimse kurtulamadı."
                : "Kapsül zamanında kalkamadı."}
          </p>
        </div>

        <div className="result-metrics">
          <div className="metric-box">
            <span>KALAN HAVA</span>
            <strong className={oxygenLevel <= 0 ? "txt-crimson" : "txt-cyan"}>%{oxygenLevel}</strong>
          </div>
          <div className="metric-box">
            <span>TOPLAM SÜRE</span>
            <strong>{result ? formatDuration(result.totalSeconds) : "--:--"}</strong>
          </div>
          <div className="metric-box">
            <span>DOLU DEPO</span>
            <strong>{banksCompleted}</strong>
          </div>
          <div className="metric-box">
            <span>KAPSÜL HAZIRLIĞI</span>
            <strong>%{podPrepPercent}</strong>
          </div>
        </div>

        <div className="result-cycles">
          <div className="block-label">KAZANAN KIZAKLAR</div>
          <div className="result-cycle-grid">
            {cycleWinners.map((winner, index) => (
              <div key={index} className={`result-cycle-card winner-${winner}`}>
                <span>TUR {index + 1}</span>
                <strong>{winnerBadge(winner)}</strong>
              </div>
            ))}
          </div>
        </div>

        <div className="result-table-wrap">
          <div className="block-label">GİZLİ HEDEFLER · ✓ HEDEF TUTTU</div>
          {revealedPlayers.length > 0 ? (
            <table className="reveal-table">
              <thead>
                <tr>
                  <th>OYUNCU</th>
                  <th>TUR 1</th>
                  <th>TUR 2</th>
                  <th>TUR 3</th>
                  <th>İSABET</th>
                  <th>TAHLİYE</th>
                </tr>
              </thead>
              <tbody>
                {revealedPlayers.map(player => {
                  const isSelf = player.playerId === localId;
                  return (
                    <tr key={player.playerId} className={isSelf ? "is-self-row" : ""}>
                      <td>
                        <div className="reveal-op-cell">
                          <span className="roster-code">{player.code}</span>
                          <strong>{formatOperatorName(player.code, player.name)}</strong>
                          {isSelf && <span className="self-pill">SEN</span>}
                        </div>
                      </td>
                      {player.priorities.map((side, idx) => {
                        const win = cycleWinners[idx];
                        const hit = win !== "none" && win === side;
                        return (
                          <td key={idx}>
                            <span className={`reveal-side side-${side} ${hit ? "is-hit" : ""}`}>
                              {priorityShort(side)} {hit ? "✓" : ""}
                            </span>
                          </td>
                        );
                      })}
                      <td>
                        <strong className="match-score">{player.matchedCycles} / 3</strong>
                      </td>
                      <td>
                        <span className={`board-pill ${player.boarded ? "is-boarded" : "is-left"}`}>
                          {player.boarded ? "KAPSÜLDE" : "BİNEMEDİ"}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="reveal-loading">Sonuçlar yükleniyor…</div>
          )}
        </div>

        <div className="result-footer">
          <button type="button" className="btn-primary btn-amber" onClick={onRematch}>
            YENİDEN OYNA
          </button>
        </div>
      </div>
    </section>
  );
}
