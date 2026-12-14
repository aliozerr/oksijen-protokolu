import { useEffect, useRef } from "react";
import type { GameSettings } from "../audio/settingsStore";
import "../styles/settings.css";

export interface SettingsModalProps {
  open: boolean;
  settings: GameSettings;
  firstPerson: boolean;
  touch: boolean;
  status: "connecting" | "online" | "offline";
  inMatch: boolean;
  onChangeSettings: (next: GameSettings) => void;
  onResetSettings: () => void;
  onToggleCamera: () => void;
  onToggleTouch: () => void;
  onTestSound: () => void;
  onReconnect: () => void;
  onOpenGuide?: () => void;
  onClose: () => void;
}

const shortcuts = [
  ["WASD", "Yürü"], ["E", "Tamir / İt / Bin"], ["F", "Sabotaj"], ["B", "Gizli hedef"],
  ["L", "Kayıtlar"], ["G", "Oylamayı onayla"], ["C", "Kamera"], ["ESC", "Ayarlar"],
] as const;

function Toggle({ label, active, onToggle }: {
  label: string;
  active: boolean;
  onToggle: () => void;
}) {
  return (
    <button type="button" className="settings-toggle" aria-pressed={active}
      aria-label={label} onClick={onToggle}>
      {label}
      <span>{active ? "AÇIK" : "KAPALI"}</span>
    </button>
  );
}

export function SettingsModal({
  open, settings, firstPerson, touch, status, inMatch, onChangeSettings,
  onResetSettings, onToggleCamera, onToggleTouch, onTestSound, onReconnect, onOpenGuide, onClose,
}: SettingsModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);

  if (!open) return null;

  function slider(
    field: Exclude<keyof GameSettings, "muted" | "crtScanlines">,
    label: string, min = 0, max = 100,
  ) {
    const value = settings[field];
    const display = field === "lookSensitivity"
      ? (value / 100).toFixed(value % 10 ? 2 : 1) + "x"
      : "%" + value;
    const fill = ((value - min) / (max - min)) * 100;
    return (
      <label className="settings-range">
        {label}<span>{display}</span>
        <input className="settings-slider" type="range" min={min} max={max} value={value}
          aria-describedby={field === "ambientVolume" ? "ambient-description" : undefined}
          aria-label={label} aria-valuetext={display}
          style={{ backgroundSize: fill + "% 4px, 100% 4px" }}
          onChange={(event) => onChangeSettings({ ...settings, [field]: event.target.valueAsNumber })} />
      </label>
    );
  }

  return (
    <dialog ref={ref} className="settings-backdrop" role="dialog" aria-modal="true"
      aria-labelledby="settings-heading" lang="tr"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="settings-dialog">
        <header>
          <h2 id="settings-heading">AYARLAR</h2>
          <button type="button" onClick={onClose}>[ESC] KAPAT ✕</button>
        </header>
        <div className="settings-grid">
          <section className="settings-section settings-audio">
            <h3>SES</h3>
            {slider("masterVolume", "ANA SES")}
            {slider("sfxVolume", "EFEKT SESLERİ")}
            {slider("ambientVolume", "ORTAM SESİ")}
            <small id="ambient-description">Sığınak uğultusu, oksijen alarmları ve tahliye gerilim müziği</small>
            <Toggle label="SESSİZ MOD" active={settings.muted}
              onToggle={() => onChangeSettings({ ...settings, muted: !settings.muted })} />
            <button type="button" className="settings-test" onClick={onTestSound}>SESİ DENE</button>
          </section>
          <section className="settings-section">
            <h3>KONTROLLER</h3>
            <button type="button" className="settings-camera" onClick={onToggleCamera}
              aria-label="Birinci şahıs kamerası" aria-pressed={firstPerson}>
              <span>ÜSTTEN</span><span>BİRİNCİ ŞAHIS [C]</span>
            </button>
            {slider("lookSensitivity", "BAKIŞ HIZI", 40, 220)}
            <Toggle label="DOKUNMATİK KONTROLLER" active={touch} onToggle={onToggleTouch} />
          </section>
          <section className="settings-section">
            <h3>GÖRÜNTÜ</h3>
            <Toggle label="EKRAN ÇİZGİLERİ" active={settings.crtScanlines}
              onToggle={() => onChangeSettings({ ...settings, crtScanlines: !settings.crtScanlines })} />
            {slider("brightness", "EKRAN PARLAKLIĞI", 80, 125)}
          </section>
        </div>
        <aside className="settings-keys" aria-label="Klavye kısayolları">
          {shortcuts.map(([key, action]) => <span key={key}><kbd>{key}</kbd>{action}</span>)}
        </aside>
        <footer>
          <button type="button" onClick={onResetSettings}>AYARLARI SIFIRLA</button>
          {onOpenGuide && (
            <button
              type="button"
              className="settings-guide-btn"
              onClick={() => {
                onClose();
                onOpenGuide();
              }}
            >
              NASIL OYNANIR?
            </button>
          )}
          {status !== "online" && (
            <button type="button" onClick={onReconnect}>YENİDEN BAĞLAN</button>
          )}
          <button type="button" className="settings-return" onClick={onClose}>
            {inMatch ? "OYUNA DÖN" : "LOBİYE DÖN"} [ESC]
          </button>
        </footer>
      </div>
    </dialog>
  );
}
