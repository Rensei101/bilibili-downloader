function configureLauncherPlacement(host, launcher, panel, closePanel) {
  const key = "launcherPosition";
  const edge = 8;
  const gap = 10;
  let savedPosition;
  let drag;
  let discardClick = false;
  let positionChanged = false;

  const clamp = value => Math.min(1, Math.max(0, value));
  const validPosition = value => Number.isFinite(value?.x) && Number.isFinite(value?.y)
    ? { x: clamp(value.x), y: clamp(value.y) } : null;

  function geometry() {
    const { clientWidth: width, clientHeight: height } = document.documentElement;
    const { offsetWidth: buttonWidth, offsetHeight: buttonHeight } = launcher;
    return {
      spanX: Math.max(0, width - buttonWidth - 2 * edge),
      spanY: Math.max(0, height - buttonHeight - 2 * edge)
    };
  }

  function positionAt(left, top) {
    const { spanX, spanY } = geometry();
    return {
      x: spanX ? clamp((left - edge) / spanX) : 0,
      y: spanY ? clamp((top - edge) / spanY) : 0
    };
  }

  function positionPanel() {
    if (panel.hidden) return;
    const { clientWidth: width, clientHeight: height } = document.documentElement;
    const button = launcher.getBoundingClientRect();
    const panelWidth = Math.min(506, Math.max(0, width - 2 * edge));
    const panelRight = Math.max(edge + panelWidth, Math.min(button.right, width - edge));
    const above = Math.max(0, button.top - gap - edge);
    const below = Math.max(0, height - button.bottom - gap - edge);
    const cramped = Math.max(above, below) < 210;
    const openAbove = !cramped && above >= below;
    const offset = cramped ? edge - button.bottom : gap;

    panel.style.width = `${panelWidth}px`;
    panel.style.right = `${button.right - panelRight}px`;
    panel.style.top = openAbove ? "auto" : `${offset}px`;
    panel.style.bottom = openAbove ? `${button.height + gap}px` : "auto";
    panel.style.maxHeight = `${cramped ? Math.max(0, height - 2 * edge) : Math.max(above, below)}px`;
  }

  function layout() {
    if (!host.isConnected || launcher.hidden) return;
    const position = drag?.position ?? savedPosition;
    if (position) {
      const fromEdge = (fraction, size) => {
        const remaining = 1 - fraction;
        const adjustment = edge - remaining * (size + 2 * edge);
        return `max(${edge}px, calc(${remaining * 100}% + (${adjustment}px)))`;
      };
      host.style.setProperty("--launcher-right", fromEdge(position.x, launcher.offsetWidth));
      host.style.setProperty("--launcher-bottom", fromEdge(position.y, launcher.offsetHeight));
    } else {
      host.style.removeProperty("--launcher-right");
      host.style.removeProperty("--launcher-bottom");
    }
    positionPanel();
  }

  function remember(position) {
    positionChanged = true;
    savedPosition = position;
    layout();
    void chrome.storage.local.set({ [key]: position }).catch(() => {});
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !Object.hasOwn(changes, key)) return;
    positionChanged = true;
    savedPosition = validPosition(changes[key].newValue);
    if (!drag) layout();
  });
  void chrome.storage.local.get(key).then(settings => {
    if (!positionChanged) {
      savedPosition = validPosition(settings[key]);
      if (!drag) layout();
    }
  }).catch(() => {});
  window.addEventListener("resize", layout);

  launcher.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    const { left, top } = launcher.getBoundingClientRect();
    discardClick = false;
    const listeners = new AbortController();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top, listeners };
    const options = { capture: true, signal: listeners.signal };
    window.addEventListener("pointermove", moveDrag, options);
    window.addEventListener("pointerup", endDrag, options);
    window.addEventListener("pointercancel", endDrag, options);
    window.addEventListener("blur", cancelDrag, { signal: listeners.signal });
    launcher.setPointerCapture(event.pointerId);
  });

  function moveDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.position && Math.hypot(dx, dy) < 5) return;
    if (!drag.position) {
      closePanel();
      launcher.setAttribute("data-dragging", "");
    }
    event.preventDefault();
    drag.position = positionAt(drag.left + dx, drag.top + dy);
    layout();
  }

  function endDrag(event) {
    if (drag?.id !== event.pointerId) return;
    if (event.type === "pointerup") moveDrag(event);
    finishDrag(event.type === "pointerup");
  }

  function finishDrag(commit) {
    const { position, listeners } = drag;
    drag = null;
    listeners.abort();
    launcher.removeAttribute("data-dragging");
    if (position && commit) {
      discardClick = true;
      remember(position);
    } else {
      layout();
    }
  }

  function cancelDrag() {
    finishDrag(false);
  }
  launcher.addEventListener("click", event => {
    if (!discardClick || !event.detail) return;
    discardClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  const directions = new Map([
    ["ArrowLeft", [-1, 0]], ["ArrowRight", [1, 0]],
    ["ArrowUp", [0, -1]], ["ArrowDown", [0, 1]]
  ]);
  launcher.addEventListener("keydown", event => {
    if (!event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || drag) return;
    const direction = directions.get(event.key);
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    const { left, top } = launcher.getBoundingClientRect();
    const [x, y] = direction;
    remember(positionAt(left + x * 16, top + y * 16));
  });

  return layout;
}
