import { OP_ROSTER, formatOperatorName, type CyclePriorityDoc, type CycleWinner, type PublicMatchSnapshot, type SledSide } from "@oksijen/shared";

interface PriorityDocModalProps {
  open: boolean;
  doc: CyclePriorityDoc | null;
  localSlot: number;
  localName: string;
  match: PublicMatchSnapshot;
  onClose: () => void;
}

function sideLabel(side: SledSide): string {
  return side === "west" ? "◀ BATI" : "DOĞU ▶";
}

export function PriorityDocModal({
  open,
  doc,
  localSlot,
  localName,
  match,
  onClose,
}: PriorityDocModalProps) {
  if (!open || !doc) return null;

  const profile = OP_ROSTER[localSlot % OP_ROSTER.length]!;
  const winners: readonly [CycleWinner, CycleWinner, CycleWinner] = [
    match.cycleWinner1,
    match.cycleWinner2,
    match.cycleWinner3,
  ];

  return (
    <div
      className="doc-modal-wrap"
      role="dialog"
      aria-modal="true"
      aria-label="Gizli hedefin"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="wrist-crt-card">
        <div className="wrist-secret-banner">
          <span className="led-dot" aria-hidden="true" />
          SADECE SEN GÖREBİLİRSİN
        </div>

        <div className="wrist-header">
          <div>
            <div className="wrist-kicker">SON KIZAK</div>
            <h2 className="wrist-title">GİZLİ HEDEFİN</h2>
          </div>
          <div className="wrist-operator">
            <span className="roster-code">{profile.code}</span>
            <span>{formatOperatorName(profile.code, localName || profile.name)}</span>
          </div>
        </div>

        <div className="wrist-cycles" role="list">
          {doc.priorities.map((side, index) => {
            const cycleNum = index + 1;
            const winner = winners[index]!;
            const isCurrent = match.phase !== "evacuation" && match.phase !== "result" && match.cycle === cycleNum;
            const resolved = winner !== "none";
            const matched = resolved && winner === side;

            return (
              <div
                key={cycleNum}
                role="listitem"
                className={`wrist-cycle-row side-${side} ${isCurrent ? "is-current" : ""} ${resolved ? (matched ? "is-matched" : "is-missed") : ""}`}
              >
                <div className="wrist-cycle-num">
                  <span>TUR {cycleNum}</span>
                  {isCurrent && <span className="active-tag">ŞİMDİ</span>}
                </div>

                <strong className={`wrist-side-badge side-${side}`}>
                  {sideLabel(side)}
                </strong>

                <div className="wrist-cycle-outcome">
                  {resolved ? (
                    <span className={matched ? "outcome-hit" : "outcome-miss"}>
                      {matched ? "TUTTU ✓" : "KAÇTI ×"}
                    </span>
                  ) : (
                    <span className="outcome-pending">BEKLENİYOR</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <p className="wrist-footnote">
          Her turda burada yazan kızağı destekliyorsun.
          Maç bitene kadar hedeflerini başkaları göremez.
        </p>

        <div className="wrist-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            <span className="desktop-kbd">[B] / [ESC] </span>KAPAT
          </button>
        </div>
      </div>
    </div>
  );
}
