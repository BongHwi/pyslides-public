// Small helpers for deck plugins. Presenter steps drive these controls through ordinary DOM events,
// so a control wired here works for both a manual click and a scripted step(move(...)) / step(choose(...)).

/** A range input with id `id`; shows its value in <output id="{id}Out"> and calls onInput(number). */
export function slider(id, onInput = () => {}, format = v => String(v)) {
  const input = document.getElementById(id), out = document.getElementById(id + "Out");
  const update = () => { const v = Number(input.value); if (out) out.textContent = format(v); onInput(v); };
  input.addEventListener("input", update);
  update();
  return () => Number(input.value);
}

/** A group (id `id`) of buttons with data-v and aria-pressed; exactly one is pressed. Calls onChange(value). */
export function segmented(id, onChange = () => {}) {
  const group = document.getElementById(id);
  group.addEventListener("click", event => {
    const button = event.target.closest("button[data-v]");
    if (!button) return;
    group.querySelectorAll("button[data-v]").forEach(b => b.setAttribute("aria-pressed", String(b === button)));
    onChange(button.dataset.v);
  });
  return () => group.querySelector('button[aria-pressed="true"]')?.dataset.v;
}

// Helpers for transitions that carry an object from one slide to the next (see "Continuous transitions"
// in AUTHORING.md). Pair them with the onLeave(slide, {to}) and onShow(slide, {from}) hooks.

/** The element's box in the logical 1600 x 900 slide frame, whatever the window size. Measure it while
 * the element's slide is visible: in onLeave for the slide being left, in onShow for the new one. */
export function rectIn(el) {
  const stage = document.querySelector(".stage"), s = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
  const k = s.width / 1600 || 1;
  return { x: (r.left - s.left) / k, y: (r.top - s.top) / k, width: r.width / k, height: r.height / k };
}

/** FLIP: make `el` appear to move from `from` (a rectIn box measured earlier) to where it is now.
 * Returns the Animation, or null when there is nothing to animate (export mode, zero size). */
export function flyFrom(el, from, { duration = 450, easing = "cubic-bezier(.2,.7,.2,1)" } = {}) {
  const to = rectIn(el);
  if (!from || !to.width || !to.height || new URLSearchParams(location.search).has("export")) return null;
  const dx = from.x - to.x, dy = from.y - to.y, sx = from.width / to.width, sy = from.height / to.height;
  return el.animate([{ transformOrigin: "0 0", transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})` },
                     { transformOrigin: "0 0", transform: "none" }], { duration, easing });
}
