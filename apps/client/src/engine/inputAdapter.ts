const codes = {
  interact: "KeyE", sabotage: "KeyF", toggleDoc: "KeyB",
  toggleSensor: "KeyL", confirmHearing: "KeyG", toggleCamera: "KeyC",
} as const;
export type Action = keyof typeof codes;

export class PlatformInputAdapter {
  private readonly keyboard = new Set<string>();
  private readonly touches = new Set<string>();
  private moveX = 0;
  private moveZ = 0;
  private lookDeltaX = 0;
  private lookDeltaY = 0;
  private canvas?: HTMLCanvasElement;
  private drag?: { id: number; x: number; y: number };

  constructor(private readonly press: (code: string, repeat: boolean) => boolean) {}

  keyDown(code: string, repeat: boolean): boolean {
    if (this.press(code, repeat)) return true;
    this.keyboard.add(code);
    return false;
  }

  keyUp(code: string): void {
    this.keyboard.delete(code);
  }

  action(action: Action, down = true): void {
    const code = codes[action];
    if (!down) this.touches.delete(code);
    else if (!this.press(code, false) && (action === "interact" || action === "sabotage")) {
      this.touches.add(code);
    }
  }

  has(code: string): boolean {
    return this.keyboard.has(code) || this.touches.has(code);
  }

  stick(x: number, forward: number): void {
    this.moveX = x;
    this.moveZ = forward;
  }

  movement(fps: boolean) {
    const axis = (key: string, arrow: string) => Number(this.has(key) || (!fps && this.has(arrow)));
    return {
      right: this.moveX + axis("KeyD", "ArrowRight") - axis("KeyA", "ArrowLeft"),
      forward: this.moveZ + axis("KeyW", "ArrowUp") - axis("KeyS", "ArrowDown"),
    };
  }

  bindLook(canvas: HTMLCanvasElement, enabled: () => boolean, allowLock: () => boolean = enabled): () => void {
    this.canvas = canvas;
    const abort = new AbortController();
    const options = { signal: abort.signal };
    const locked = () => document.pointerLockElement === canvas;
    canvas.addEventListener("click", e => {
      if (!enabled() || !allowLock() || locked() || e.button !== 0 ||
          ("pointerType" in e && e.pointerType === "touch")) return;
      try {
        // Older implementations return void, others reject if permission is denied.
        canvas.requestPointerLock?.()?.catch(() => {});
      } catch {
        // Drag and arrow look remain available.
      }
    }, options);
    document.addEventListener("pointerlockchange", () => {
      this.drag = undefined;
      this.lookDeltaX = this.lookDeltaY = 0;
      if (locked() && (!enabled() || !allowLock())) this.clearLook();
    }, options);
    document.addEventListener("mousemove", e => {
      if (!locked() || !enabled()) return;
      this.lookDeltaX += e.movementX;
      this.lookDeltaY += e.movementY;
    }, options);
    canvas.addEventListener("pointerdown", e => {
      if (!enabled() || locked() || this.drag || e.button !== 0) return;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Pointer capture may be rejected in embedded WebViews or synthetic pointer events.
      }
      this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    }, options);
    canvas.addEventListener("pointermove", e => {
      if (this.drag?.id !== e.pointerId || locked() || !enabled()) return;
      this.lookDeltaX += e.clientX - this.drag.x;
      this.lookDeltaY += e.clientY - this.drag.y;
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
    }, options);
    const endDrag = (e: PointerEvent) => {
      if (this.drag?.id === e.pointerId) this.drag = undefined;
    };
    canvas.addEventListener("pointerup", endDrag, options);
    canvas.addEventListener("pointercancel", endDrag, options);
    canvas.addEventListener("lostpointercapture", endDrag, options);
    window.addEventListener("pointerup", endDrag, options);
    window.addEventListener("pointercancel", endDrag, options);
    return () => {
      this.clearLook();
      abort.abort();
      this.canvas = undefined;
    };
  }

  consumeLook(dt: number) {
    const yaw = (Number(this.has("ArrowLeft")) - Number(this.has("ArrowRight"))) * dt * 2.2
      - this.lookDeltaX * 0.005;
    const pitch = (Number(this.has("ArrowUp")) - Number(this.has("ArrowDown"))) * dt * 1.4
      - this.lookDeltaY * 0.005;
    this.lookDeltaX = this.lookDeltaY = 0;
    return { yaw, pitch };
  }

  clearTouch(): void {
    this.stick(0, 0);
    this.touches.clear();
  }

  clearLook(): void {
    if (this.canvas && document.pointerLockElement === this.canvas) document.exitPointerLock?.();
    this.drag = undefined;
    this.lookDeltaX = this.lookDeltaY = 0;
  }

  clear(): void {
    this.keyboard.clear();
    this.clearTouch();
    this.clearLook();
  }
}
