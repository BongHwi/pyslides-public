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
// another slide, clears them. A plain click (no drag) draws nothing and, like a drag, does not reach the slide.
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
  // Finished strokes are drawn once into `ink`, an offscreen canvas of the same size and transform; a frame copies it
  // and strokes only the line still being drawn. Pointer moves only record points; paint runs at most once per frame.
  const ink = document.createElement("canvas");
  const inkCtx = ink.getContext("2d");
  let baked = 0;
  let layout = "";
  let pending = 0;
  function style(c, ratio, f) {
    c.setTransform(ratio * f.k, 0, 0, ratio * f.k, ratio * f.left, ratio * f.top);
    c.lineCap = c.lineJoin = "round";
    c.strokeStyle = "#ff2424";
    c.lineWidth = LINE_WIDTH;
    c.shadowColor = "#ff242488";
    c.shadowBlur = 6 * ratio * f.k;
  }
  function trace(c, points) {
    c.beginPath();
    c.moveTo(points[0][0], points[0][1]);
    if (points.length === 1) c.lineTo(points[0][0] + 0.01, points[0][1]);
    for (let i = 1; i < points.length; i += 1) c.lineTo(points[i][0], points[i][1]);
    c.stroke();
  }
  function paint() {
    if (pending) cancelAnimationFrame(pending);
    pending = 0;
    const ratio = window.devicePixelRatio || 1, w = Math.round(innerWidth * ratio), h = Math.round(innerHeight * ratio);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.shadowBlur = 0;
    canvas.hidden = !strokes.length;
    if (!strokes.length) {
      ctx.clearRect(0, 0, w, h);
      if (baked) { ink.width = ink.height = 0; baked = 0; layout = ""; }
      return;
    }
    const f = frame();
    const settled = strokes.length - (stroke ? 1 : 0);
    const key = `${w} ${h} ${ratio} ${f.left} ${f.top} ${f.k}`;
    if (key === layout && baked === settled && stroke) {
      // Only the line being drawn changed: repaint the box around it. It only grows, so the box also covers the
      // pixels it left in the previous frame; the clip keeps its glow from piling up outside the box.
      const m = ratio * f.k, pad = (LINE_WIDTH / 2 + 18) * m + 2;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [px, py] of stroke) { x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py); }
      const left = Math.max(0, Math.floor(ratio * f.left + x0 * m - pad)), top = Math.max(0, Math.floor(ratio * f.top + y0 * m - pad));
      const right = Math.min(w, Math.ceil(ratio * f.left + x1 * m + pad)), bottom = Math.min(h, Math.ceil(ratio * f.top + y1 * m + pad));
      if (right <= left || bottom <= top) return;
      ctx.clearRect(left, top, right - left, bottom - top);
      if (baked) ctx.drawImage(ink, left, top, right - left, bottom - top, left, top, right - left, bottom - top);
      ctx.save();
      ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
      style(ctx, ratio, f);
      trace(ctx, stroke);
      ctx.restore();
      return;
    }
    ctx.clearRect(0, 0, w, h);
    if (key !== layout || baked > settled) {
      // New size, position or pixel ratio (or strokes removed): redraw the finished strokes from their points.
      ink.width = w; ink.height = h; layout = key; baked = 0;
    }
    if (baked < settled) {
      style(inkCtx, ratio, f);
      while (baked < settled) trace(inkCtx, strokes[baked++]);
    }
    if (baked) ctx.drawImage(ink, 0, 0);
    if (baked < strokes.length) {
      style(ctx, ratio, f);
      for (let i = baked; i < strokes.length; i += 1) trace(ctx, strokes[i]);
    }
  }
  function schedule() { if (!pending) pending = requestAnimationFrame(paint); }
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
      if (stroke) schedule();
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
    if (stroke) { swallowClick = true; schedule(); }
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
    window.addEventListener("resize", schedule);
    // The deck fits the stage from a ResizeObserver on its parent, created before this one, so this callback sees the
    // new stage position and repaints in the same frame.
    if (stage) {
      const observer = new ResizeObserver(paint);
      observer.observe(stage);
      if (stage.parentElement) observer.observe(stage.parentElement);
    }
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", () => { if (document.hidden) reset(); });
    button?.addEventListener("click", () => setOn(!toggled));
  }
  if (button) button.hidden = exportMode;
  return { keyDown, keyUp, setOn, clear, isOn, isToggled: () => toggled, isDrawing: () => Boolean(start), strokeCount: () => strokes.length };
}
