import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ENABLE_BOT_ROOM, OP_ROSTER, balance } from "@oksijen/shared";

function portraitSrc(slot: number): string {
  const num = Math.max(0, Math.min(7, slot)) + 1;
  return `/portraits/op-${String(num).padStart(2, "0")}.png`;
}

export type GuideTab = "overview" | "winning" | "operators" | "sabotage" | "controls";

export interface GuideOverlayProps {
  open: boolean;
  mode: "landing" | "modal";
  online: boolean;
  localSlot: number;
  onSelectSlot: (slot: number) => void;
  initialTab?: GuideTab;
  onEnterLobby: () => void;
  onStartBotRoom: () => void;
  onStartOfflineDemo: () => void;
  onClose: () => void;
}

interface TabDef {
  id: GuideTab;
  index: string;
  label: string;
}

const GUIDE_TABS: readonly TabDef[] = [
  { id: "overview", index: "01", label: "GENEL BAKIŞ" },
  { id: "winning", index: "02", label: "NASIL KAZANILIR?" },
  { id: "operators", index: "03", label: "KARAKTERLER" },
  { id: "sabotage", index: "04", label: "SABOTAJ & OYLAMA" },
  { id: "controls", index: "05", label: "KONTROLLER" },
] as const;

interface SabotageItem {
  code: string;
  name: string;
  station: string;
  effect: string;
  counter: string;
  tone: "crimson" | "amber" | "cyan";
}

const SABOTAGE_ITEMS: readonly SabotageItem[] = [
  {
    code: "S-01",
    name: "KIZAK KAYMASI",
    station: "Kızak rayı",
    effect: "Kızak 3 sn sonra 2 m geri kayar.",
    counter: "Freni 3 sn tut.",
    tone: "crimson",
  },
  {
    code: "S-02",
    name: "SOĞUTMA ARIZASI",
    station: "Reaktör",
    effect: "Sığınağın havası azalır.",
    counter: "Reaktörü tamir et.",
    tone: "amber",
  },
  {
    code: "S-03",
    name: "BASINÇ KAYBI",
    station: "Pompa Odası",
    effect: "Kızaklar yavaşlar.",
    counter: "Pompayı tamir et.",
    tone: "amber",
  },
  {
    code: "S-04",
    name: "KIZAK KİLİDİ",
    station: "Kızak",
    effect: "Kızak 8 sn durur.",
    counter: "Kızağın kilidini aç.",
    tone: "amber",
  },
  {
    code: "S-05",
    name: "KAPI GECİKMESİ",
    station: "Hava kilidi A / B",
    effect: "Kapı geç açılır.",
    counter: "Kapıdaki basıncı dengele.",
    tone: "cyan",
  },
  {
    code: "S-06",
    name: "ELEKTRİK ARIZASI",
    station: "Elektrik Odası",
    effect: "Makineler yavaşlar.",
    counter: "Elektrik panosunu tamir et.",
    tone: "amber",
  },
  {
    code: "S-07",
    name: "HAVA KAÇAĞI",
    station: "Oyuncunun arkasında 1,5 sn [F]",
    effect: "Tüpten hava sızar.",
    counter: "Vanayı 3 sn sık.",
    tone: "crimson",
  },
  {
    code: "S-08",
    name: "KARARTMA",
    station: "Sigorta kutusu",
    effect: "Işıklar söner, fenerin açılır.",
    counter: "Sigortayı yerine tak.",
    tone: "crimson",
  },
] as const;

interface KeybindItem {
  keys: readonly string[];
  title: string;
  detail: string;
  tone?: "amber" | "cyan" | "crimson";
}

const KEYBIND_ITEMS: readonly KeybindItem[] = [
  {
    keys: ["W", "A", "S", "D"],
    title: "YÜRÜ",
    detail: "Yönünü seç.",
  },
  {
    keys: ["1 – 5"],
    title: "Hızlı Mesaj / İşaret",
    detail: "Bulunduğun odayı ekibe tek tuşla bildir (Arıza, Kızak, Kapsül, Yardım, Sabotaj).",
  },
  {
    keys: ["E"],
    title: "BASILI TUT",
    detail: "Tamir et / İt / Bin",
    tone: "amber",
  },
  {
    keys: ["F"],
    title: "SABOTAJ YAP",
    detail: "Hedefe yaklaş.",
    tone: "crimson",
  },
  {
    keys: ["B"],
    title: "GİZLİ HEDEFİM",
    detail: "Kızağını öğren.",
    tone: "cyan",
  },
  {
    keys: ["L"],
    title: "KAYITLAR",
    detail: "Kim nereden geçmiş, kontrol et.",
    tone: "cyan",
  },
  {
    keys: ["G"],
    title: "OYLAMAYI ONAYLA",
    detail: "Sarı Kol çekilince onay ver.",
    tone: "amber",
  },
  {
    keys: ["C"],
    title: "KAMERA DEĞİŞTİR",
    detail: "İki açı arasında geçiş yap.",
  },
  {
    keys: ["ESC"],
    title: "AYARLAR",
    detail: "Ayarları aç veya pencereyi kapat.",
  },
  {
    keys: ["DOKUNMATİK"],
    title: "DOKUNMATİK",
    detail: "Yürümek için kolu, bakmak için ekranı sürükle.",
  },
] as const;

export function GuideOverlay({
  open,
  mode,
  online,
  localSlot,
  onSelectSlot,
  initialTab = "overview",
  onEnterLobby,
  onStartBotRoom,
  onStartOfflineDemo,
  onClose,
}: GuideOverlayProps) {
  const [activeTab, setActiveTab] = useState<GuideTab>(initialTab);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const tabRefs = useRef<Partial<Record<GuideTab, HTMLButtonElement | null>>>({});
  const headingId = useId();

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || mode !== "modal") return;
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      return () => {
        if (dialog.open) {
          dialog.close();
        }
      };
    }
  }, [open, mode]);

  const bodyRef = useRef<HTMLDivElement>(null);
  const [hasMore, setHasMore] = useState(false);

  useEffect(() => {
    const body = bodyRef.current;
    if (!open || !body) return;
    body.scrollTop = 0;
    const update = () => setHasMore(body.scrollHeight - body.clientHeight - body.scrollTop > 1);
    const observer = new ResizeObserver(update);
    observer.observe(body);
    if (body.firstElementChild) observer.observe(body.firstElementChild);
    body.addEventListener("scroll", update);
    update();
    return () => {
      observer.disconnect();
      body.removeEventListener("scroll", update);
    };
  }, [activeTab, open, mode]);

  if (!open) return null;

  const isLanding = mode === "landing";
  const cycleSeconds = balance.match.cycleSeconds;
  const evacuationSeconds = balance.match.evacuationSeconds;
  const totalCycles = balance.match.cycles;
  const podSeats = balance.match.podSeats;
  const maxPlayers = balance.players.max;

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % GUIDE_TABS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + GUIDE_TABS.length) % GUIDE_TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = GUIDE_TABS.length - 1;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      const targetTab = GUIDE_TABS[nextIndex]!.id;
      setActiveTab(targetTab);
      tabRefs.current[targetTab]?.focus();
    }
  };

  const panelContent = (
    <div className={`guide-panel ${isLanding ? "is-landing" : "is-modal"}`}>
      <header className="guide-header">
        <div className="guide-header-main">
          <div className="guide-brand">
            <svg className="guide-brand-mark" aria-hidden="true" viewBox="0 0 48 52" fill="currentColor">
              <path fillRule="evenodd" d="M24 0 47 13v26L24 52 1 39V13ZM24 6 6 16v20l18 10 18-10V16Z" />
              <path d="m11 19 10-6v19l-10-6Zm26 0-10-6v19l10-6ZM11 31l13 8 13-8v5l-13 7-13-7Z" />
            </svg>
            <div className="guide-title-group">
              <div className="guide-kicker">
                <span className="tag-amber">SON KIZAK</span>
                <span className="hazard-bar" aria-hidden="true" />
                <span>OYUN REHBERİ</span>
              </div>
              <h1 id={headingId} className="guide-title">
                {isLanding ? (
                  <>
                    OKSİJEN PROTOKOLÜ <span>// SON KIZAK</span>
                  </>
                ) : (
                  <>
                    SON KIZAK <span>// NASIL OYNANIR?</span>
                  </>
                )}
              </h1>
              {isLanding && (
                <p className="guide-subtitle">Kızağını öne geçir, ekibinle birlikte kaç.</p>
              )}
            </div>
          </div>

          <div className="guide-header-actions">
            {isLanding ? (
              <>
                <button
                  type="button"
                  className="btn-primary btn-amber guide-cta-primary"
                  onClick={onEnterLobby}
                  autoFocus
                >
                  LOBİYE GİR &amp; OYNA
                </button>
                {ENABLE_BOT_ROOM && online ? (
                  <button
                    type="button"
                    className="btn-primary btn-cyan guide-cta-secondary"
                    onClick={onStartBotRoom}
                  >
                    BOTLU ODA (1+3 BOT)
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-primary btn-cyan guide-cta-secondary"
                    disabled={online}
                    onClick={onStartOfflineDemo}
                  >
                    ALIŞTIRMA
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                className="guide-close-btn"
                onClick={onClose}
                autoFocus
              >
                [ESC] KAPAT ✕
              </button>
            )}
          </div>
        </div>

        {isLanding && (
          <div className="guide-stat-strip" aria-label="Oyun özeti">
            <span className="guide-stat-badge is-amber">1–{maxPlayers} OYUNCU</span>
            <span className="guide-stat-badge">~8–10 DAKİKA</span>
            <span className="guide-stat-badge is-cyan">ELEME YOK · {podSeats} KOLTUKLU KAPSÜL</span>
            <span className="guide-stat-badge">2 KAMERA AÇISI</span>
          </div>
        )}
        {isLanding && (
          <div className="preview-slots" role="group" aria-label="Karakter seçimi">
            <strong>{online ? "LOBİ" : "ALIŞTIRMA"} · {OP_ROSTER[localSlot]?.name}</strong>
            {OP_ROSTER.map(profile => (
              <button
                key={profile.code}
                type="button"
                className="preview-slot-btn"
                title={`${profile.code} ${profile.name} — ${profile.perk.shortTag}`}
                aria-pressed={localSlot === profile.slot}
                onClick={() => onSelectSlot(profile.slot)}
              >
                <img
                  src={portraitSrc(profile.slot)}
                  alt=""
                  aria-hidden="true"
                  className="op-portrait-mini"
                  width={22}
                  height={22}
                />
                <span>{profile.code}</span>
              </button>
            ))}
          </div>
        )}
      </header>

      <nav className="guide-tabs" role="tablist" aria-label="Oyun rehberi bölümleri">
        {GUIDE_TABS.map((tab, index) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={el => {
                tabRefs.current[tab.id] = el;
              }}
              id={`guide-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`guide-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className={`guide-tab ${selected ? "is-active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={event => handleTabKeyDown(event, index)}
            >
              <span className="guide-tab-num">{tab.index}{" "}</span>
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      <div
        id={`guide-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`guide-tab-${activeTab}`}
        ref={bodyRef}
        tabIndex={0}
        className="guide-body"
      >
        {activeTab === "overview" && (
          <div className="guide-section-stack">
            <div className="guide-phase-flow" aria-label="Oyun akışı">
              <article className="guide-card guide-card-accent-amber">
                <div className="guide-card-head">
                  <span className="guide-step-badge">ADIM 01</span>
                  <h2>KIZAK YARIŞI</h2>
                </div>
                <p>Oyun <b>{totalCycles} tur</b> sürer. Her turda <strong className="tone-cyan">Batı (Mavi)</strong> ve <strong className="tone-amber">Doğu (Sarı)</strong> kızakları yarışır.</p>
              </article>

              <article className="guide-card guide-card-accent-cyan">
                <div className="guide-card-head">
                  <span className="guide-step-badge is-cyan">ADIM 02</span>
                  <h2>KIZAĞINI İT</h2>
                </div>
                <p><b>[B]</b> ile gizli hedefine bak. Desteklediğin kızağın yanında <b>[E]</b> tuşunu basılı tutarak it.</p>
              </article>

              <article className="guide-card guide-card-accent-crimson">
                <div className="guide-card-head">
                  <span className="guide-step-badge is-crimson">ADIM 03</span>
                  <h2>KAPSÜLE BİN</h2>
                </div>
                <p>Kimse ölmez. Son <b>{evacuationSeconds} saniyede</b> herkes kaçış kapsülüne binebilir.</p>
              </article>
            </div>

            <div className="guide-two-col">
              <article className="guide-card">
                <h3 className="guide-subhead">ODALAR</h3>
                <ul className="guide-bullet-list">
                  <li><b>Reaktör</b> · Sığınağın havasını korumak için tamir et.</li>
                  <li><b>Oksijen Deposu</b> · Yedek hava depola.</li>
                  <li><b>Pompa Odası</b> · Kızakları hızlandırmak için basıncı artır.</li>
                  <li><b>Merkez Oda</b> · Tüpünü doldur veya sarı kolu çek.</li>
                  <li><b>Tahliye Odası</b> · Kapsülü hazırla ve son turdan sonra bin.</li>
                </ul>
              </article>

              <article className="guide-card">
                <h3 className="guide-subhead">İKİ KIZAK, TEK HEDEF</h3>
                <div className="guide-line-compare">
                  <div className="guide-line-box is-west">
                    <span className="guide-line-tag">◀ BATI KIZAĞI</span>
                    <strong>MAVİ</strong>
                    <p>Batı rayından merkeze gider.</p>
                  </div>
                  <div className="guide-line-box is-east">
                    <span className="guide-line-tag">DOĞU KIZAĞI ▶</span>
                    <strong>SARI</strong>
                    <p>Doğu rayından merkeze gider.</p>
                  </div>
                </div>
                <p className="guide-footnote">Merkez Oda’daki asansöre ilk ulaşan kızak kazanır. Her turun başında hedefini kontrol et.</p>
              </article>
            </div>
          </div>
        )}

        {activeTab === "winning" && (
          <div className="guide-section-stack">
            <div className="guide-kpi-grid" aria-label="Süre ve kural özeti">
              <div className="guide-kpi">
                <span>TOPLAM MAÇ SÜRESİ</span>
                <strong>~8–10 DK</strong>
                <small>Oylamalar süreyi uzatır.</small>
              </div>
              <div className="guide-kpi">
                <span>YARIŞ</span>
                <strong>{totalCycles} × {cycleSeconds} SN</strong>
                <small>Hedefin her tur değişebilir.</small>
              </div>
              <div className="guide-kpi">
                <span>KAÇIŞ</span>
                <strong>{evacuationSeconds} SN</strong>
                <small>{podSeats} kişilik kapsül</small>
              </div>
              <div className="guide-kpi">
                <span>ELEME</span>
                <strong>YOK</strong>
                <small>Herkes maç sonuna kadar oyunda</small>
              </div>
            </div>

            <div className="guide-two-col">
              <article className="guide-card guide-card-accent-crimson">
                <div className="guide-card-head">
                  <span className="guide-step-badge is-crimson">1</span>
                  <h2>HAVA BİTMEDEN KAÇ</h2>
                </div>
                <p>Kapsülü %100 hazırla. Son {evacuationSeconds} saniyede Tahliye Odası’na git ve <b>[E]</b> tuşunu basılı tutarak bin.</p>
                <p className="guide-footnote">Tüpünde az hava kalırsa yavaşlarsın. Merkez Oda’da tüpünü doldur.</p>
              </article>

              <article className="guide-card guide-card-accent-amber">
                <div className="guide-card-head">
                  <span className="guide-step-badge">2</span>
                  <h2>EN ÇOK HEDEFİ TUTTUR</h2>
                </div>
                <p>Desteklediğin kızak kazanırsa o turdaki hedefini tutturursun. {totalCycles} turda en çok hedefi tutturan kazanır.</p>
                <p className="guide-footnote">Puanını korumak için kapsüle bin. Maç bitince herkesin hedefleri görünür.</p>
              </article>
            </div>

            <div className="guide-callout-balance" role="note">
              <span className="guide-callout-label">UNUTMA</span>
              <p>Sığınağın havası biterse herkes kaybeder. Yarışırken reaktörü ve oksijen deposunu da kontrol et.</p>
            </div>
          </div>
        )}

        {activeTab === "operators" && (
          <div className="guide-section-stack">
            <p className="guide-intro-line">Her karakterin farklı bir avantajı var. Lobide boş bir karaktere tıklayarak onu seçebilirsin.</p>
            <div className="guide-op-grid">
              {OP_ROSTER.map(profile => {
                const accent = `#${profile.accentHex.toString(16).padStart(6, "0")}`;
                return (
                  <article
                    key={profile.code}
                    className="guide-op-card"
                    style={{ "--op-accent": accent } as CSSProperties}
                  >
                    <span className="guide-op-bar" aria-hidden="true" />
                    <div className="guide-op-content">
                      <div className="guide-op-top">
                        <div className="guide-op-id">
                          <div className="op-portrait-frame op-portrait-card">
                            <img
                              src={portraitSrc(profile.slot)}
                              alt={`${profile.code} ${profile.name}`}
                              className="op-portrait-img"
                              width={68}
                              height={68}
                              loading="lazy"
                            />
                          </div>
                          <div>
                            <div className="guide-op-name-row">
                              <span className="roster-code">{profile.code}</span>
                              <h2 className="guide-op-name">{profile.name}</h2>
                            </div>
                            <span className="guide-op-role">{profile.role}</span>
                          </div>
                        </div>
                        <span className="guide-perk-tag">{profile.perk.shortTag}</span>
                      </div>

                      <div className="guide-op-perk-title">{profile.perk.title}</div>
                      <p className="guide-op-desc">{profile.perk.description}</p>
                      <div className="guide-op-tip">
                        <span>İPUCU</span>
                        <p>{profile.perk.tacticalTip}</p>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === "sabotage" && (
          <div className="guide-section-stack">
            <div className="guide-sabotage-grid">
              {SABOTAGE_ITEMS.map(item => (
                <article key={item.code} className={`guide-sab-card tone-${item.tone}`}>
                  <div className="guide-sab-head">
                    <span className="guide-sab-code">{item.code}</span>
                    <h3>{item.name}</h3>
                  </div>
                  <div className="guide-sab-station">{item.station}</div>
                  <p className="guide-sab-effect">{item.effect}</p>
                  <div className="guide-sab-counter">
                    <span>ÇÖZÜM</span>
                    <strong>{item.counter}</strong>
                  </div>
                </article>
              ))}
            </div>

            <div className="guide-two-col">
              <article className="guide-card guide-card-accent-amber">
                <h3 className="guide-subhead">SABOTAJ NASIL YAPILIR?</h3>
                <ul className="guide-bullet-list">
                  <li>Hedefe yaklaş ve <b>[F]</b> tuşuna bas. Her tur {balance.guardrails.overrideSealsPerPlayerPerCycle} hakkın var.</li>
                  <li>Tamir için <b>[E]</b> tuşunu basılı tut.</li>
                  <li>Son {balance.guardrails.evacuationImmunitySeconds} saniyede sabotaj yapılamaz.</li>
                </ul>
              </article>

              <article className="guide-card guide-card-accent-cyan">
                <h3 className="guide-subhead">SARI KOL VE OYLAMA</h3>
                <ul className="guide-bullet-list">
                  <li>Merkez Oda’da sarı kolu çek ve 15 saniye içinde başka bir oyuncudan <b>[G]</b> ile onay al.</li>
                  <li>Oylamada sabotaj için iki kişi şartı koyabilir, kızakları koruyabilir veya kuralları aynı bırakabilirsiniz.</li>
                </ul>
              </article>
            </div>
          </div>
        )}

        {activeTab === "controls" && (
          <div className="guide-section-stack">
            <div className="guide-keybind-grid">
              {KEYBIND_ITEMS.map(item => (
                <article
                  key={item.title}
                  className={`guide-key-card ${item.tone ? `tone-${item.tone}` : ""}`}
                >
                  <div className="guide-key-caps">
                    {item.keys.map(key => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </div>
                  <div className="guide-key-copy">
                    <h3>{item.title}</h3>
                    <p>{item.detail}</p>
                  </div>
                </article>
              ))}
            </div>

            <div className="guide-callout-balance" role="note">
              <span className="guide-callout-label">KAMERA</span>
              <p>Fareyle etrafa bakmak için karakterinin gözünden oynarken ekrana tıkla. İmleci bırakmak için [ESC] tuşuna bas.</p>
            </div>
          </div>
        )}
      </div>

      <footer className="guide-footer">
        {hasMore && <span className="guide-more" aria-hidden="true">↓ DEVAMI VAR</span>}
        <div className="guide-footer-note">
          {isLanding ? (
            <span>
              {online && ENABLE_BOT_ROOM
                ? "Arkadaşlarınla oynamak için lobiye gir. Tek başına hemen denemek için Botlu Oda’yı seç."
                : online
                  ? "Tek başına oynamak için lobiye girip OYUNU BAŞLAT diyebilirsin. Eksik yerleri botlar doldurur."
                  : "Arkadaşlarınla oynamak için lobiye gir. Haritayı keşfetmek için alıştırmayı seç."}
            </span>
          ) : (
            <span>
              Rehberi lobiden veya ayarlardan açabilirsin.
            </span>
          )}
        </div>

        <div className="guide-footer-actions">
          {isLanding ? (
            <>
              {ENABLE_BOT_ROOM && online ? (
                <button
                  type="button"
                  className="btn-primary btn-cyan"
                  onClick={onStartBotRoom}
                >
                  BOTLU ODA (1+3 BOT)
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-primary btn-cyan"
                  disabled={online}
                  onClick={onStartOfflineDemo}
                >
                  ALIŞTIRMA
                </button>
              )}
              <button
                type="button"
                className="btn-primary btn-amber"
                onClick={onEnterLobby}
              >
                LOBİYE GİR &amp; OYNA
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn-primary btn-amber"
              onClick={onClose}
            >
              REHBERİ KAPAT [ESC]
            </button>
          )}
        </div>
      </footer>
    </div>
  );

  if (mode === "modal") {
    return (
      <dialog
        ref={dialogRef}
        className="guide-dialog-backdrop"
        aria-labelledby={headingId}
        lang="tr"
        onCancel={event => {
          event.preventDefault();
          onClose();
        }}
        onClick={event => {
          if (event.target === event.currentTarget) {
            onClose();
          }
        }}
      >
        {panelContent}
      </dialog>
    );
  }

  return (
    <section className="guide-landing-backdrop" aria-labelledby={headingId} lang="tr">
      {panelContent}
    </section>
  );
}
