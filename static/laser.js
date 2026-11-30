const DURATION = 1500;
const DELAY = 260;
const STAGE_WIDTH = 1600;
const STAGE_HEIGHT = 900;

export function createLaser({ stage, exportMode = false } = {}) {
  let enabled = true;
  let dot = null;
  let timer = null;
  let frame = null;
  let generation = 0;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  function stop() {
    generation += 1;
    if (timer !== null) clearTimeout(timer);
    if (frame !== null) cancelAnimationFrame(frame);
    timer = frame = null;
    if (dot) {
      dot.hidden = true;
      dot.style.opacity = "0";
    }
  }

  function setEnabled(value) {
    enabled = Boolean(value) && !exportMode;
    if (!enabled) stop();
  }

  function isActive(slide) {
    return enabled && !document.hidden && slide.isConnected && slide.classList.contains("is-active");
  }

  function targetBox(target) {
    const box = target.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    if (!(target instanceof HTMLImageElement) || getComputedStyle(target).objectFit !== "contain") return box;
    if (!target.naturalWidth || !target.naturalHeight) return null;
    const scale = Math.min(box.width / target.naturalWidth, box.height / target.naturalHeight);
    const width = target.naturalWidth * scale;
    const height = target.naturalHeight * scale;
    return {
      left: box.left + (box.width - width) / 2,
      top: box.top + (box.height - height) / 2,
      width,
      height,
    };
  }

  function draw(slide, target, cue, startedAt, token, stationary) {
    const tick = now => {
      if (token !== generation || !isActive(slide)) return stop();
      const elapsed = now - startedAt;
      const progress = stationary ? 0 : elapsed / DURATION;
      const targetRect = targetBox(target);
      const stageRect = stage.getBoundingClientRect();
      if (!targetRect || !stageRect.width || !stageRect.height || progress >= 1) return stop();

      const sx = stageRect.width / STAGE_WIDTH;
      const sy = stageRect.height / STAGE_HEIGHT;
      const angle = stationary ? -Math.PI / 2 : -Math.PI / 2 + progress * 3 * Math.PI;
      const x = (targetRect.left - stageRect.left + targetRect.width * ((cue.x ?? 0.5) + (cue.rx ?? 0.1) * Math.cos(angle))) / sx;
      const y = (targetRect.top - stageRect.top + targetRect.height * ((cue.y ?? 0.5) + (cue.ry ?? 0.1) * Math.sin(angle))) / sy;
      dot.style.transform = `translate(${x - 4.5}px, ${y - 4.5}px)`;
      dot.style.opacity = stationary ? String(Math.min(1, elapsed / 100, (700 - elapsed) / 180))
        : String(Math.min(1, progress * 12, (1 - progress) * 5));
      dot.hidden = false;
      if (elapsed >= (stationary ? 700 : DURATION)) return stop();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  function trigger(slide, cue) {
    stop();
    if (!enabled || exportMode || !stage || !slide || !cue?.selector || !isActive(slide)) return;
    let target;
    try { target = slide.querySelector(cue.selector); } catch { return; }
    if (!target) return;
    const box = targetBox(target);
    if (!box) return;
    const token = generation;
    timer = setTimeout(() => {
      timer = null;
      if (token !== generation || !isActive(slide)) return stop();
      draw(slide, target, cue, performance.now(), token, reducedMotion.matches);
    }, DELAY);
  }

  if (!exportMode && stage) {
    dot = document.createElement("div");
    dot.className = "pyslides-laser";
    dot.setAttribute("aria-hidden", "true");
    dot.hidden = true;
    dot.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;z-index:10;will-change:transform,opacity;opacity:0";
    stage.append(dot);
    document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); });
    reducedMotion.addEventListener("change", stop);
  }

  if (exportMode) enabled = false;
  return { trigger, stop, setEnabled, isSettled: () => timer === null && frame === null };
}

// Manual laser pointer: a red dot that follows the mouse or pen while the mode is on, with the system cursor hidden.
// L held down shows it for as long as the key is held; a short tap of L (under TAP_MS) turns the mode on or off,
// and so does the on-screen button. Escape and leaving the page turn it off.
// While it is on, the slide itself receives no pointer input: buttons are not pressed and 3D views do not turn.
// While the mode is on, dragging on the slide draws red lines (scribbles, underlines, circles). The lines are kept in
// the 1600 x 900 slide frame, so they stay in place when the window is resized. Turning the mode off, or moving to
// another slide, clears them. A plain click (no drag) still reaches the slide and the buttons.
const TAP_MS = 300;
const DRAG_PX = 4;
const LINE_WIDTH = 5;
// Presenter UI that keeps working while the pointer is on. Everything else on the slide (buttons, sliders, charts,
// 3D views, links) gets no mouse, pen, touch or wheel input until the pointer is turned off.
const NO_DRAW = ".stage-controls,#chooser,.sections";
const SLIDE_AREA = "#slides";
const BLOCKED = ["pointerdown", "pointerup", "pointermove", "pointerover", "pointerout", "pointerenter", "pointerleave",
  "mousedown", "mouseup", "mousemove", "mouseover", "mouseout", "mouseenter", "mouseleave", "click", "dblclick",
  "auxclick", "contextmenu", "wheel", "touchstart", "touchmove", "touchend", "gotpointercapture"];

export function createPointer({ container = document.body, stage = null, button = null, exportMode = false } = {}) {
  let toggled = false;
  let held = false;
  let downAt = 0;
  let wasOn = false;
  let inside = false;
  let x = 0;
  let y = 0;
  let strokes = [];
  let stroke = null;
  let start = null;
  let swallowClick = false;
  const dot = document.createElement("div");
  dot.className = "pyslides-pointer";
  dot.setAttribute("aria-hidden", "true");
  dot.hidden = true;
  const canvas = document.createElement("canvas");
  canvas.className = "pyslides-ink";
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d");

  const isOn = () => toggled || held;
  function frame() {
    const r = stage?.getBoundingClientRect();
    return r && r.width ? { left: r.left, top: r.top, k: r.width / STAGE_WIDTH } : { left: 0, top: 0, k: 1 };
  }
  function toStage(cx, cy) { const f = frame(); return [(cx - f.left) / f.k, (cy - f.top) / f.k]; }
  function paint() {
    const ratio = window.devicePixelRatio || 1, w = innerWidth, h = innerHeight;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.hidden = !strokes.length;
    if (!strokes.length) return;
    const f = frame();
    ctx.setTransform(ratio * f.k, 0, 0, ratio * f.k, ratio * f.left, ratio * f.top);
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.strokeStyle = "#ff2424";
    ctx.lineWidth = LINE_WIDTH;
    ctx.shadowColor = "#ff242488";
    ctx.shadowBlur = 6 * ratio * f.k;
    for (const points of strokes) {
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      if (points.length === 1) ctx.lineTo(points[0][0] + 0.01, points[0][1]);
      for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i][0], points[i][1]);
      ctx.stroke();
    }
  }
  function clear() { strokes = []; stroke = null; start = null; paint(); }
  function render() {
    const on = isOn() && !exportMode;
    if (!on) clear();
    document.documentElement.classList.toggle("is-laser-pointer", on);
    button?.setAttribute("aria-pressed", String(toggled));
    dot.hidden = !(on && inside);
    if (!dot.hidden) dot.style.transform = `translate(${x}px, ${y}px)`;
  }
  function setOn(value) { toggled = Boolean(value) && !exportMode; render(); }
  function move(event) {
    if (event.pointerType === "touch" && !isOn()) return;
    x = event.clientX; y = event.clientY; inside = true;
    if (isOn()) dot.style.transform = `translate(${x}px, ${y}px)`;
    if (dot.hidden && isOn()) render();
    if (start && isOn()) {
      for (const e of event.getCoalescedEvents?.() || [event]) {
        if (!stroke) {
          if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_PX) continue;
          stroke = [toStage(start.x, start.y)];
          strokes.push(stroke);
        }
        stroke.push(toStage(e.clientX, e.clientY));
      }
      if (stroke) paint();
    }
  }
  function down(event) {
    move(event);
    if (!isOn() || event.button !== 0 || event.target.closest?.(NO_DRAW)) return;
    // Keep the drag for the pen: no text selection, no image or link drag, no focus change.
    event.preventDefault();
    document.getSelection()?.removeAllRanges();
    start = { x: event.clientX, y: event.clientY };
    stroke = null;
  }
  function up() {
    if (stroke) swallowClick = true;
    start = null; stroke = null;
  }
  function keyDown(event) {
    if (event.repeat) return;
    held = true; downAt = performance.now(); wasOn = toggled; render();
  }
  function keyUp() {
    if (!held) return;
    held = false;
    if (performance.now() - downAt < TAP_MS) toggled = !wasOn;
    render();
  }
  function reset() { held = false; start = null; stroke = null; render(); }

  if (!exportMode) {
    canvas.hidden = true;
    container.append(canvas, dot);
    document.addEventListener("pointermove", move, { capture: true, passive: true });
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    // A drag that drew a line must not also click whatever is under its end.
    document.addEventListener("click", event => { if (swallowClick) { swallowClick = false; event.stopPropagation(); event.preventDefault(); } }, true);
    // Registered after the handlers above, so they still run; stopping here keeps the event from the slide's elements.
    const block = event => {
      if (!isOn() || !event.target?.closest?.(SLIDE_AREA) || event.target.closest(NO_DRAW)) return;
      event.stopImmediatePropagation();
      if (event.cancelable && event.type !== "pointermove" && event.type !== "touchmove") event.preventDefault();
    };
    for (const type of BLOCKED) document.addEventListener(type, block, { capture: true, passive: false });
    document.addEventListener("dragstart", event => { if (isOn()) event.preventDefault(); }, true);
    document.addEventListener("selectstart", event => { if (isOn() && !event.target.closest?.("input,textarea,[contenteditable=true]")) event.preventDefault(); }, true);
    document.documentElement.addEventListener("pointerleave", () => { inside = false; render(); });
    window.addEventListener("resize", paint);
    if (stage) new ResizeObserver(paint).observe(stage);
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", () => { if (document.hidden) reset(); });
    button?.addEventListener("click", () => setOn(!toggled));
  }
  if (button) button.hidden = exportMode;
  return { keyDown, keyUp, setOn, clear, isOn, isToggled: () => toggled, isDrawing: () => Boolean(start), strokeCount: () => strokes.length };
}
