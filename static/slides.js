import { readSteps, runStep, captureState, restoreState, finishSteps, cancelSteps } from "/steps.js";
import { createLaser, createPointer } from "/laser.js";
// LaTeX that KaTeX cannot parse stays as red source with the error as tooltip; `check` reports it.
const typeset = (el, displayMode) => {
  const source = el.textContent;
  try {
    window.katex?.render(source, el, { displayMode, throwOnError: true });
  } catch (error) {
    el.textContent = source;
    el.classList.add("katex-error");
    el.title = error.message;
  }
};
document.querySelectorAll(".equation [data-tex]").forEach((el) => typeset(el, true));
document.querySelectorAll("[data-tex-inline]").forEach((el) => typeset(el, false));
const slides = [...document.querySelectorAll(".slide")],
  stage = document.querySelector("#stage"),
  root = document.querySelector("#presentation");
let index = 0,
  step = 0,
  booted = false;
const snapshots = new Map(),
  exportMode = new URLSearchParams(location.search).has("export");
// Stage fitting (see fitStage): CSS zoom on WebKit for slides with a canvas, video or iframe.
const fitMode = new URLSearchParams(location.search).get("stage"),
  ua = navigator.userAgent;
let zoomOk = fitMode
  ? fitMode === "zoom"
  : !exportMode && /AppleWebKit/.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua) && CSS.supports("zoom", "1.5");
const LAYERED = "canvas,video,iframe,embed,object";
const hasLaser = slides.some((s) => s.dataset.laser),
  hasRelated = slides.some((s) => s.dataset.related);
const laser = hasLaser ? createLaser({ stage, exportMode }) : null;
let relatedNav = null,
  returnTarget = null;
if (exportMode) document.documentElement.classList.add("is-export");
// Deck plugins: ES modules listed in Deck.scripts. Hooks: init({exportMode,slides}), onLeave(slide,{to,direction}), onShow(slide,{from,direction}), isSettled().
// A plugin that fails to load is reported and skipped; the deck itself keeps working.
const plugins = (await Promise.allSettled(JSON.parse(document.body.dataset.plugins || "[]").map((src) => import(src)))).flatMap((r) => {
  if (r.status === "fulfilled") return [r.value.default || r.value];
  console.error("plugin failed to load:", r.reason?.message || r.reason);
  return [];
});
function closeTableOverlays(slide) {
  slide?.querySelectorAll("details[open]").forEach((d) => {
    if (d.querySelector(".table-scroll")) d.open = false;
  });
}
function show(next, { hash = true, entry = "jump" } = {}) {
  laser?.stop();
  next = Math.max(0, Math.min(slides.length - 1, next));
  if (next !== index) pointer.clear();
  const changed = next !== index || !booted,
    from = booted && next !== index ? slides[index] : null,
    direction = next < index ? -1 : 1;
  booted = true;
  if (from)
    plugins.forEach((p) => {
      try {
        p.onLeave?.(from, { to: slides[next], direction });
      } catch (error) {
        console.error(error);
      }
    });
  if (next !== index) {
    closeTableOverlays(slides[index]);
    finishSteps();
  }
  index = next;
  slides.forEach((s, i) => {
    const active = i === index;
    s.hidden = !active;
    s.inert = !active;
    s.classList.toggle("is-active", active);
  });
  const active = slides[index];
  if (hash && location.hash !== "#" + active.id) history.replaceState(null, "", "#" + active.id);
  sectionTabs.forEach((t) => t.setAttribute("aria-current", String(t.textContent === active.dataset.section)));
  frameDots.forEach((d) => d.setAttribute("aria-current", String(d.dataset.goto === active.dataset.slideId)));
  sectionBoxes.forEach((box) => {
    const dots = [...box.querySelectorAll(".mf-dot")],
      idx = dots.map((d) => +d.dataset.index),
      k = idx.indexOf(index);
    box.dataset.state = k >= 0 ? "current" : idx[idx.length - 1] < index ? "done" : "todo";
    box.style.setProperty("--fill", k >= 0 ? (k + 1) / idx.length : box.dataset.state === "done" ? 1 : 0);
  });
  stage.classList.toggle("is-plain", active.dataset.plain === "true");
  plugins.forEach((p) => {
    try {
      p.onShow?.(active, { from, direction });
    } catch (error) {
      console.error(error);
    }
  });
  fitStage();
  if (changed) enterSteps(entry);
  updateNavState();
  updateRelated(active);
}
// Steps: snapshots.get(id)[k] is the slide state before step k, so ← restores it exactly instead of replaying
// earlier steps. Entry 0 is taken the first time the slide is entered, before any step or manual change, so a slide
// entered forward or by a jump always starts from its first-visit state; entered backward it shows its final step.
function snapshot(slide) {
  finishSteps();
  return {
    dom: captureState(slide),
    plugins: plugins.map((p) => {
      try {
        return p.saveState?.(slide);
      } catch (error) {
        console.error(error);
      }
    }),
  };
}
function restore(slide, snap) {
  if (!snap) return;
  restoreState(snap.dom);
  plugins.forEach((p, i) => {
    try {
      p.restoreState?.(slide, snap.plugins[i]);
    } catch (error) {
      console.error(error);
    }
  });
}
function playStep(slide, steps, instant) {
  const id = slide.dataset.slideId;
  if (!snapshots.has(id)) snapshots.set(id, []);
  const taken = snapshots.get(id);
  if (step > 0 || !taken[0]) taken[step] = snapshot(slide);
  runStep(slide, steps[step], { instant });
  step += 1;
  if (!instant) {
    const cue = JSON.parse(slide.dataset.laser || "[]").find((c) => c.step === step);
    if (cue) laser?.trigger(slide, cue);
  }
}
function enterSteps(entry) {
  const slide = slides[index],
    steps = readSteps(slide),
    id = slide.dataset.slideId;
  step = 0;
  if (!steps.length) return;
  let first = snapshots.get(id)?.[0];
  if (first) restore(slide, first);
  else first = snapshot(slide);
  snapshots.set(id, [first]);
  if (entry === "backward") while (step < steps.length) playStep(slide, steps, true);
}
function updateNavState() {
  const steps = readSteps(slides[index]);
  slides[index].querySelectorAll(".stepdots i").forEach((d, i) => d.classList.toggle("on", i < step));
  document.querySelector("#previous").disabled = index === 0 && step === 0;
  document.querySelector("#next").disabled = index === slides.length - 1 && step >= steps.length;
}
function advance(direction, { instant = exportMode } = {}) {
  laser?.stop();
  const slide = slides[index],
    steps = readSteps(slide);
  if (direction > 0) {
    if (step < steps.length) {
      playStep(slide, steps, instant);
      updateNavState();
    } else if (index < slides.length - 1) show(index + 1, { entry: "forward" });
    return;
  }
  if (step > 0) {
    step -= 1;
    restore(slide, snapshots.get(slide.dataset.slideId)[step]);
    updateNavState();
  } else if (index > 0) show(index - 1, { entry: "backward" });
}
function goTo(value) {
  const i = typeof value === "number" ? value : slides.findIndex((s) => s.dataset.slideId === value || s.id === value);
  if (i >= 0) show(i);
}
window.PySlides = {
  goTo,
  next: (options) => advance(1, options),
  previous: (options) => advance(-1, options),
  getSnapshot: () => ({
    slideId: slides[index].dataset.slideId,
    index,
    step,
    stepCount: readSteps(slides[index]).length,
    count: slides.length,
    manifest: slides.map((s) => ({
      id: s.dataset.slideId,
      title: s.dataset.title,
      section: s.dataset.section,
      components: s.dataset.components ? s.dataset.components.split(",") : [],
    })),
  }),
  isSettled: () =>
    plugins.every((p) => {
      try {
        return p.isSettled ? p.isSettled() : true;
      } catch {
        return true;
      }
    }) &&
    (!laser || laser.isSettled()),
};
function updateRelated(slide) {
  if (!relatedNav) return;
  relatedNav.replaceChildren();
  const id = slide.dataset.slideId;
  if (returnTarget && id === returnTarget.id) returnTarget = null;
  if (returnTarget) {
    const back = document.createElement("button");
    back.type = "button";
    back.textContent = document.body.dataset.returnLabel;
    back.dataset.relatedReturn = "";
    back.addEventListener("click", () => {
      const saved = returnTarget;
      returnTarget = null;
      goTo(saved.id);
      snapshots.set(saved.id, saved.history);
      restore(slides[index], saved.state);
      step = saved.step;
      updateNavState();
      updateRelated(slides[index]);
      root.focus({ preventScroll: true });
    });
    relatedNav.append(back);
  }
  for (const [target, label] of JSON.parse(slide.dataset.related || "[]")) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.relatedTarget = target;
    button.addEventListener("click", () => {
      if (!returnTarget) {
        laser?.stop();
        const id = slides[index].dataset.slideId;
        returnTarget = { id, step, state: snapshot(slides[index]), history: [...(snapshots.get(id) || [])] };
      }
      goTo(target);
      root.focus({ preventScroll: true });
    });
    relatedNav.append(button);
  }
  relatedNav.hidden = !relatedNav.childElementCount;
}
if (!exportMode && (hasLaser || hasRelated)) {
  const controls = document.querySelector(".stage-controls");
  if (hasRelated) {
    relatedNav = document.createElement("nav");
    relatedNav.className = "presenter-related";
    relatedNav.setAttribute("aria-label", document.body.dataset.relatedLabel);
    relatedNav.hidden = true;
    controls.prepend(relatedNav);
  }
  if (hasLaser) {
    const label = document.createElement("label"),
      input = document.createElement("input");
    label.className = "presenter-laser-option";
    input.type = "checkbox";
    let enabled = true;
    try {
      enabled = localStorage.getItem("pyslides.laser.enabled") !== "false";
    } catch {}
    input.checked = enabled;
    laser.setEnabled(enabled);
    input.addEventListener("change", () => {
      laser.setEnabled(input.checked);
      try {
        localStorage.setItem("pyslides.laser.enabled", String(input.checked));
      } catch {}
    });
    label.append(input, document.body.dataset.laserLabel);
    controls.insertBefore(label, document.querySelector("#previous"));
  }
}
// Fitting the 1600 x 900 frame to the window. Safari (and every iOS browser) draws a GPU layer at its unscaled size and then
// stretches the bitmap. A slide with a canvas (3D, WebGL), video or iframe puts the whole frame on such a layer, so with
// transform: scale() its text and figures turn soft. On those slides WebKit fits the frame with CSS zoom instead, which lays
// it out and draws it at the final size. Zoom can move a line break by rounding font metrics, so other slides keep the
// transform, whose layout is the same at every window size (as in `check` and the PDF). getBoundingClientRect is in window
// pixels in both modes; a browser that reports otherwise falls back to transform. ?stage=zoom|transform forces one mode.
function fitStage() {
  const shell = document.querySelector(".stage-shell"),
    scale = Math.min(shell.clientWidth / 1600, shell.clientHeight / 900),
    zoom = zoomOk && (fitMode === "zoom" || !!slides[index]?.querySelector(LAYERED));
  if (zoom) {
    stage.style.transform = "none";
    stage.style.zoom = scale;
    if (Math.abs(stage.getBoundingClientRect().width - 1600 * scale) > 2) {
      zoomOk = false;
      return fitStage();
    }
  } else {
    stage.style.zoom = "";
    stage.style.transform = "scale(" + scale + ")";
  }
  stage.dataset.fit = zoom ? "zoom" : "transform";
  stage.style.setProperty("--stage-scale", scale);
}
if (zoomOk && fitMode !== "zoom")
  new MutationObserver(() => {
    if ((stage.dataset.fit === "zoom") !== !!slides[index]?.querySelector(LAYERED)) fitStage();
  }).observe(stage, { childList: true, subtree: true });
// Presentation clickers (and Kinesis on a neural band) send PageDown/PageUp. These always step, wherever focus is,
// so a slider or button the presenter clicked cannot swallow them. Other keys stay with a focused control.
const clickerKeys = { PageDown: 1, PageUp: -1 };
// Any real pointer or key interaction with a control cancels a running step animation.
stage.addEventListener(
  "pointerdown",
  (e) => {
    if (e.target.closest(".slide input,.slide button,.slide .seg")) cancelSteps();
  },
  true,
);
stage.addEventListener(
  "keydown",
  (e) => {
    if (!(e.key in clickerKeys) && e.target.closest(".slide input,.slide button")) cancelSteps();
  },
  true,
);
new ResizeObserver(fitStage).observe(document.querySelector(".stage-shell"));
fitStage();
const sectionTabs = [...document.querySelectorAll(".sections .section-name")],
  frameDots = [...document.querySelectorAll(".sections .mf-dot")],
  sectionBoxes = [...document.querySelectorAll(".sections .mf-section")];
frameDots.forEach((dot) => dot.addEventListener("click", () => goTo(dot.dataset.goto)));
sectionTabs.forEach((tab) => {
  tab.setAttribute("role", "button");
  tab.tabIndex = 0;
  const activate = () => {
    const target = slides.findIndex((s) => s.dataset.section === tab.textContent);
    if (target >= 0) goTo(target);
  };
  tab.addEventListener("click", activate);
  tab.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activate();
    }
  });
});
document.querySelector("#previous").addEventListener("click", () => advance(-1));
document.querySelector("#next").addEventListener("click", () => advance(1));
const toggleFullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen?.());
document.querySelector("#fullscreen").addEventListener("click", toggleFullscreen);
const pointer = createPointer({ container: root, stage, button: document.querySelector("#laserPointer"), exportMode });
document.querySelector("#laserPointer").addEventListener("click", () => root.focus({ preventScroll: true }));
const isPointerKey = (e) => e.code === "KeyL" || e.key === "l" || e.key === "L";
document.addEventListener("keyup", (e) => {
  if (isPointerKey(e)) pointer.keyUp();
});
// L works wherever the focus is (also on a toolbar button just clicked), except in a text field or a slider.
document.addEventListener("keydown", (e) => {
  if (
    !isPointerKey(e) ||
    e.defaultPrevented ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    !chooser.hidden ||
    e.target.closest?.("input,select,textarea,[contenteditable=true]")
  )
    return;
  e.preventDefault();
  pointer.keyDown(e);
});
// PDF download: `serve` answers /__pyslides__/deck.pdf with a vector PDF of every slide and step (made on the first
// request, then reused until the build changes). The button appears only when a HEAD probe says the server can make one,
// so a deck on static hosting or opened from disk shows no dead button.
const pdfButton = document.querySelector("#downloadPdf"),
  pdfUrl = "/__pyslides__/deck.pdf";
let pdfBusy = false;
async function downloadPdf() {
  if (pdfBusy || pdfButton.hidden) return;
  pdfBusy = true;
  const label = pdfButton.textContent;
  pdfButton.disabled = true;
  pdfButton.textContent = pdfButton.dataset.busy;
  try {
    const response = await fetch(pdfUrl);
    if (!response.ok) throw new Error((await response.text()).trim() || response.statusText);
    const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || "slides.pdf",
      href = URL.createObjectURL(await response.blob()),
      a = document.createElement("a");
    a.href = href;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60000);
    pdfButton.textContent = label;
  } catch (error) {
    console.error("PDF download failed:", error.message);
    pdfButton.textContent = pdfButton.dataset.failed;
    pdfButton.title = error.message;
    setTimeout(() => {
      pdfButton.textContent = label;
    }, 4000);
  } finally {
    pdfBusy = false;
    pdfButton.disabled = false;
  }
}
pdfButton.addEventListener("click", downloadPdf);
if (!exportMode && location.protocol.startsWith("http"))
  fetch(pdfUrl, { method: "HEAD" })
    .then((r) => {
      pdfButton.hidden = !r.ok;
    })
    .catch(() => {});
// Live reload: `serve` rebuilds after a change to the deck, the profile or the engine (and restarts after an engine update).
// The page asks for the build's version every 2 s while it is visible and reloads when it changes; the URL keeps the slide.
// A failed request (the server restarting) is retried; a server without the version address (static hosting) is not asked again.
if (!exportMode && location.protocol.startsWith("http")) {
  let known = null;
  const poll = async () => {
    if (document.visibilityState !== "visible") return true;
    try {
      const r = await fetch("/__pyslides__/version", { cache: "no-store" });
      if (r.status === 404) return false;
      if (!r.ok) return true;
      const v = await r.text();
      if (known === null) known = v;
      else if (v !== known) {
        location.reload();
        return false;
      }
    } catch {}
    return true;
  };
  (async function loop() {
    if (await poll()) setTimeout(loop, 2000);
  })();
}
const chooser = document.querySelector("#chooser"),
  list = chooser.querySelector("ol");
slides.forEach((s, i) => {
  const li = document.createElement("li");
  li.textContent = String(i + 1).padStart(2, "0") + " · " + s.dataset.title;
  li.setAttribute("role", "button");
  li.tabIndex = 0;
  const choose = () => {
    show(i);
    chooser.hidden = true;
    document.querySelector("#openChooser").focus();
  };
  li.addEventListener("click", choose);
  li.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      choose();
    }
  });
  list.append(li);
});
document.querySelector("#openChooser").addEventListener("click", () => (chooser.hidden = false));
chooser.querySelector(".overlay-close").addEventListener("click", () => (chooser.hidden = true));
// Touch: a horizontal swipe (> 50 px) or a tap in the outer quarter of the screen moves one step. Touches that
// start on a control, a chart, a canvas or a link stay with that element. The tap's click is cancelled.
let touch = null;
root.addEventListener(
  "touchstart",
  (e) => {
    touch =
      !pointer.isOn() &&
      e.touches.length === 1 &&
      !e.target.closest(
        "input,button,select,textarea,a,[role=button],[data-input-region],.chart,.seg,details,canvas,#chooser,[contenteditable=true]",
      )
        ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() }
        : null;
  },
  { passive: true },
);
root.addEventListener(
  "touchmove",
  (e) => {
    if (e.touches.length > 1) touch = null;
  },
  { passive: true },
);
root.addEventListener("touchend", (e) => {
  const start = touch;
  touch = null;
  if (!start || !chooser.hidden) return;
  const p = e.changedTouches[0],
    dx = p.clientX - start.x,
    dy = p.clientY - start.y;
  if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
    e.preventDefault();
    advance(dx < 0 ? 1 : -1);
  } else if (Math.hypot(dx, dy) < 10 && Date.now() - start.t < 500 && (p.clientX < innerWidth / 4 || p.clientX > (innerWidth * 3) / 4)) {
    e.preventDefault();
    advance(p.clientX < innerWidth / 4 ? -1 : 1);
  }
});
root.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!chooser.hidden) {
      e.preventDefault();
      chooser.hidden = true;
      document.querySelector("#openChooser").focus();
      return;
    }
    const openTable = [...slides[index].querySelectorAll("details[open]")].find((d) => d.querySelector(".table-scroll"));
    if (openTable) {
      e.preventDefault();
      openTable.open = false;
      openTable.querySelector("summary")?.focus();
      return;
    }
    if (pointer.isToggled()) {
      e.preventDefault();
      pointer.setOn(false);
      return;
    }
    e.preventDefault();
    root.focus();
    return;
  }
  if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.target.closest("input,button,select,textarea,[role=button],[data-input-region],.chart,details,#chooser,[contenteditable=true]"))
    return;
  if (e.key === " ") {
    e.preventDefault();
    advance(e.shiftKey ? -1 : 1);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    advance(1);
  } else if (["ArrowLeft", "Backspace"].includes(e.key)) {
    e.preventDefault();
    advance(-1);
  } else if (e.key === "Home") {
    e.preventDefault();
    show(0);
  } else if (e.key === "End") {
    e.preventDefault();
    show(slides.length - 1);
  } else if (e.key === "f" || e.key === "F") {
    e.preventDefault();
    if (!e.repeat) toggleFullscreen();
  } else if (e.key === "p" || e.key === "P") {
    if (pdfButton.hidden) return;
    e.preventDefault();
    if (!e.repeat) downloadPdf();
  }
});
document.addEventListener("keydown", (e) => {
  const direction = clickerKeys[e.key];
  if (!direction || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || !chooser.hidden) return;
  e.preventDefault();
  if (document.activeElement !== root) root.focus({ preventScroll: true });
  advance(direction);
});
// A pinch-and-turn dial (Kinesis "slide scrub") sends F17/F16, one key per tick. They step the active slide's data-dial
// target: a range input by its step, a <video> by data-dial-step seconds (default 0.08, so a full-speed turn plays about
// in real time, and turning back plays backward). A dial change is a manual change: it stops a running step animation,
// and ←/PageUp restores the step snapshot.
const dialKeys = { F17: 1, F16: -1 };
document.addEventListener("keydown", (e) => {
  const direction = dialKeys[e.key];
  if (!direction || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || !chooser.hidden) return;
  e.preventDefault();
  const id = slides[index].dataset.dial,
    target = id && slides[index].querySelector("#" + CSS.escape(id));
  if (!target) return;
  cancelSteps();
  if (target.tagName === "VIDEO") {
    target.pause();
    const end = Number.isFinite(target.duration) ? target.duration : Infinity;
    target.currentTime = Math.max(0, Math.min(end, target.currentTime + direction * (Number(target.dataset.dialStep) || 0.08)));
    return;
  }
  const min = Number(target.min || 0),
    max = Number(target.max || 100),
    size = Number(target.step) || (max - min) / 100,
    before = target.value;
  target.value = String(Math.max(min, Math.min(max, Number(target.value) + direction * size)));
  if (target.value !== before) {
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
  }
});
window.addEventListener("hashchange", () => {
  const id = location.hash.slice(1),
    i = slides.findIndex((s) => s.id === id || s.dataset.slideId === id);
  show(i >= 0 ? i : 0);
});
for (const p of plugins) {
  try {
    p.init?.({ exportMode, slides });
  } catch (error) {
    console.error(error);
  }
}
const hash = location.hash.slice(1),
  hashIndex = slides.findIndex((s) => s.id === hash || s.dataset.slideId === hash);
if (hashIndex >= 0) show(hashIndex, { hash: false });
else show(0);
