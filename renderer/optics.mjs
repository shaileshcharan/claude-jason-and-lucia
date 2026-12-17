// Liquid glass for Lucia, drawn by the vendored engine from github.com/bilalgursen/liquid-glass (MIT).
// A transparent Electron window cannot sample the desktop behind it, so the lens refracts
// Lucia's own painted backing (her ribbon colours) — the bevel, rim light, dispersion and
// frost all come from the engine's shader. Settings › Liquid glass drives every parameter.
import { getGlassEngine } from "./vendor/liquid-glass.mjs";

const host = document.querySelector("main");
const kind = new URLSearchParams(location.search).get("kind");
let engine = null;
try {
  if (host && kind !== "snip") engine = getGlassEngine();
} catch (error) {
  console.warn("Liquid glass unavailable, using CSS glass:", error.message);
}
const surfaces = new Map();
let settings = {};

function hex(color, alpha) {
  return color + Math.round(alpha * 255).toString(16).padStart(2, "0");
}

function paint(ctx, width, height, primary) {
  const radians = ((settings.angle ?? 125) - 90) * Math.PI / 180;
  const x = Math.cos(radians), y = Math.sin(radians);
  const radius = (width * Math.abs(x) + height * Math.abs(y)) / 2;
  const base = ctx.createLinearGradient(width / 2 - radius * x, height / 2 - radius * y, width / 2 + radius * x, height / 2 + radius * y);
  if (primary) {
    base.addColorStop(0, "#fde6f1");
    base.addColorStop(0.55, "#eedcff");
    base.addColorStop(1, "#ffe0d5");
  } else if (settings.start) {
    base.addColorStop(0, settings.start);
    base.addColorStop(1, settings.gradient ? settings.end : settings.start);
  } else {
    base.addColorStop(0, "#2a2136");
    base.addColorStop(0.55, "#17131f");
    base.addColorStop(1, "#261b2a");
  }
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, width, height);
  if (!primary && !settings.start) {
    // Lucia's ribbon glows faintly through the glass from the top-left and bottom-right.
    const a = ctx.createRadialGradient(width * 0.08, -height * 0.2, 0, width * 0.08, -height * 0.2, width * 0.5);
    a.addColorStop(0, hex(settings.tint || "#b65cd6", 0.42));
    a.addColorStop(1, hex(settings.tint || "#b65cd6", 0));
    ctx.fillStyle = a;
    ctx.fillRect(0, 0, width, height);
    const b = ctx.createRadialGradient(width * 0.95, height * 1.15, 0, width * 0.95, height * 1.15, width * 0.45);
    b.addColorStop(0, "#f0443a33");
    b.addColorStop(1, "#f0443a00");
    ctx.fillStyle = b;
    ctx.fillRect(0, 0, width, height);
  }
  if (!primary && settings.start) {
    // Preserve contrast when a very bright custom color is selected.
    ctx.fillStyle = "#0b07174d";
    ctx.fillRect(0, 0, width, height);
  }
}

function add(element) {
  const canvas = document.createElement("canvas");
  canvas.className = "lens";
  canvas.setAttribute("aria-hidden", "true");
  element.prepend(canvas);
  const isButton = element !== host;
  const primary = element.matches(".primary, .chips button:first-child");
  const view = {
    canvas,
    ctx: canvas.getContext("2d"),
    dirty: true,
    visible: true,
    button: isButton,
    pull: isButton,
    step: () => false,
    drawn: () => element.classList.add("lit"),
    lost: () => element.classList.remove("lit"),
    lens() {
      const { width, height, x, y } = element.getBoundingClientRect();
      if (width < 2 || height < 2) return null;
      const radius = Math.min(height / 2, parseFloat(getComputedStyle(element).borderTopLeftRadius) || 20);
      return {
        left: 0, top: 0, width, height, cx: width / 2, cy: height / 2, hx: width / 2, hy: height / 2,
        radius, screenX: x + width / 2, screenY: y + height / 2,
        unit: Math.min(height, 75) / 120, bodyX: 0, bevel: 18, shadow: 0, shadowSoftness: 2, shadowOffset: 0,
        strength: (settings.light ?? 44) / 100,
        color: primary ? [0.97, 0.9, 0.99] : [0.1, 0.08, 0.14],
        surface: [0.1, 0.08, 0.13], edgeClear: 0.12,
        border: [0.82, 0.68, 0.9], borderAlpha: (settings.rim ?? 40) / 220, borderWidth: 1, cursorLight: true,
        refraction: {
          paint: (ctx) => paint(ctx, width, height, primary),
          refract: (settings.bend ?? 11) / 2, magnify: 0.02, dispersion: 0.03, blurCenter: 0, blurEdge: 1,
          frost: isButton ? 0.22 : 0.46, blur: settings.blur ?? 6,
          bezel: { depth: Math.min(18, radius), bend: settings.bend ?? 11, split: (settings.split ?? 12) / 100, shine: (settings.light ?? 44) / 100 },
        },
        tune: { saturation: 1.35, rim: (settings.rim ?? 40) / 85 },
      };
    },
  };
  surfaces.set(element, view);
  observer.observe(element);
  engine.add(view);
}

const observer = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const view = surfaces.get(target);
    if (view) view.dirty = true;
  }
  engine?.wake();
});

function render() {
  if (!engine || host.hidden) return;
  try {
    settings = JSON.parse(host.dataset.optics || "{}");
  } catch {
    settings = {};
  }
  for (const [element, view] of surfaces) {
    if (!element.isConnected || !element.contains(view.canvas)) {
      observer.unobserve(element);
      engine.remove(view);
      surfaces.delete(element);
    } else {
      view.dirty = true;
      view.repaint = true;
    }
  }
  for (const element of [host, ...host.querySelectorAll(".chips button, .primary")]) {
    if (!surfaces.has(element)) add(element);
  }
  engine.wake();
}

if (host) {
  host.addEventListener("material", render);
  if (host.dataset.optics) render();
}
