// Unisce tastiera e controlli touch in un unico input analogico [mx, my, kick].
// Lo schermo e il campo hanno gli stessi assi: destra = +x, giù = +y.

import { Keyboard } from "@typeonce/ritmo-browser";

export type InputTuple = [number, number, 0 | 1];

const bindings = {
  up: [Keyboard.code("KeyW"), Keyboard.code("ArrowUp")],
  down: [Keyboard.code("KeyS"), Keyboard.code("ArrowDown")],
  left: [Keyboard.code("KeyA"), Keyboard.code("ArrowLeft")],
  right: [Keyboard.code("KeyD"), Keyboard.code("ArrowRight")],
  kick: [Keyboard.code("Space"), Keyboard.code("KeyX")],
  team: [Keyboard.code("KeyT")],
} as const;

export class Controls {
  private keyboard: Keyboard.Actions<typeof bindings> | null = null;
  private stick = { x: 0, y: 0 };
  private touchKick = false;
  private last = "";
  private onChange: (input: InputTuple) => void;
  private onTeamSwitch: () => void;

  constructor(onChange: (input: InputTuple) => void, onTeamSwitch: () => void) {
    this.onChange = onChange;
    this.onTeamSwitch = onTeamSwitch;
    window.addEventListener("blur", () => this.reset());
    window.addEventListener("pagehide", () => this.reset());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.reset();
    });
  }

  get enabled() { return this.keyboard !== null; }
  set enabled(active: boolean) {
    if (this.enabled === active) return;
    if (active) {
      this.keyboard = Keyboard.actions(window, bindings);
      // Campiona subito dopo Ritmo: pressione e rilascio tra due frame
      // devono arrivare entrambi alla coda dei comandi.
      window.addEventListener("keydown", this.update);
      window.addEventListener("keyup", this.update);
    } else {
      window.removeEventListener("keydown", this.update);
      window.removeEventListener("keyup", this.update);
      this.keyboard?.dispose();
      this.keyboard = null;
    }
  }

  setStick(x: number, y: number) {
    this.stick = { x, y };
    this.update();
  }

  setKick(down: boolean) {
    this.touchKick = down;
    this.update();
  }

  reset() {
    if (this.enabled) {
      this.enabled = false;
      this.enabled = true;
    }
    this.stick = { x: 0, y: 0 };
    this.touchKick = false;
    this.update();
  }

  private update = () => {
    const keys = this.keyboard?.snapshot().actions;
    if (keys?.team.pressed) this.onTeamSwitch();
    let x = keys ? Number(keys.right.held) - Number(keys.left.held) : 0;
    let y = keys ? Number(keys.down.held) - Number(keys.up.held) : 0;
    if (x === 0 && y === 0) {
      x = this.stick.x;
      y = this.stick.y;
    }
    const kick = this.touchKick || keys?.kick.held;
    const input: InputTuple = [Math.round(clamp(x) * 100), Math.round(clamp(y) * 100), kick ? 1 : 0];
    const key = input.join();
    if (key !== this.last) {
      this.last = key;
      this.onChange(input);
    }
  };
}

const clamp = (v: number) => Math.max(-1, Math.min(1, v));
