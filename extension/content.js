(() => {
  const host = document.createElement("bili-download-extension");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <link rel="stylesheet" href="${chrome.runtime.getURL("panel.css")}">
    <button class="launch" type="button" aria-haspopup="dialog" aria-expanded="false"
      title="单击打开下载面板，按住拖动可移动按钮"
      aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight" hidden>
      <span class="download-icon" aria-hidden="true"></span>下载
    </button>
    <section class="panel" role="dialog" id="bili-download-panel" aria-labelledby="dialog-title" hidden>
      <header class="heading">
        <div class="heading-copy">
          <h2 id="dialog-title">下载视频</h2>
          <p class="video-title"></p>
        </div>
        <button type="button" class="close" aria-label="关闭">×</button>
      </header>
      <div class="panel-body">
        <div class="notice" role="status" hidden></div>
        <button type="button" class="reload secondary" hidden>重新加载</button>
        <div class="options" hidden>
          <fieldset>
            <legend>文件格式</legend>
            <div class="formats">
              <label><input type="radio" name="format" value="1080p" checked><span><b>1080p</b><small>MP4</small></span></label>
              <label><input type="radio" name="format" value="720p"><span><b>720p</b><small>MP4</small></span></label>
              <label><input type="radio" name="format" value="480p"><span><b>480p</b><small>MP4</small></span></label>
              <label><input type="radio" name="format" value="mp3"><span><b>MP3</b><small>仅音频</small></span></label>
            </div>
            <p class="quality-note" hidden></p>
          </fieldset>
          <section class="parts-section" aria-labelledby="parts-title">
            <div class="section-head">
              <h3 id="parts-title">分 P</h3>
              <div class="part-actions">
                <span class="part-count"></span>
                <button type="button" class="select-all text-button">全选</button>
              </div>
            </div>
            <div class="parts"></div>
          </section>
        </div>
        <section class="queue" aria-labelledby="queue-title" hidden>
          <div class="section-head">
            <h3 id="queue-title">本批下载</h3>
            <button type="button" class="select-failed text-button" hidden>仅选失败项</button>
          </div>
          <div class="summary" role="status"></div>
          <ul class="items"></ul>
        </section>
      </div>
      <footer hidden>
        <span class="target-folder">下载目录 / Bilibili</span>
        <button type="button" class="start">开始下载</button>
      </footer>
    </section>`;

  const get = selector => shadow.querySelector(selector);
  const launch = get(".launch");
  const panel = get(".panel");
  const partList = get(".parts");
  const queue = get(".queue");
  const queueItems = get(".items");
  const start = get(".start");
  const all = get(".select-all");
  const formats = [...shadow.querySelectorAll('input[name="format"]')];
  const probeResults = new Map();
  let videoId;
  let video;
  let selected = new Set();
  let state;
  let submitting = false;
  let loading = false;
  let formError = "";
  let locationVersion = 0;

  const placeLauncher = configureLauncherPlacement(host, launch, panel, closePanel);
  const stylesheet = get("link");
  function showLauncher() {
    if (!host.isConnected) return;
    launch.hidden = false;
    placeLauncher();
  }
  stylesheet.addEventListener("load", showLauncher);
  launch.setAttribute("aria-controls", panel.id);

  function formatTime(duration) {
    const seconds = Math.floor(duration);
    const minutes = Math.floor(seconds / 60);
    const rest = String(seconds % 60).padStart(2, "0");
    if (minutes < 60) return `${minutes}:${rest}`;
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${rest}`;
  }

  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function formatChoice() {
    return formats.find(input => input.checked);
  }

  function updateForm() {
    get(".options").hidden = !video;
    get("footer").hidden = !video;
    get(".video-title").textContent = video?.title || "";
    const message = formError || (loading ? "正在读取分 P…" : "");
    get(".notice").hidden = !message;
    get(".notice").classList.toggle("error", Boolean(formError));
    get(".notice").textContent = message;
    get(".reload").hidden = loading || Boolean(video) || !formError;
    if (!video) return;

    const onlySelected = selected.size === 1 ? selected.values().next().value : null;
    const available = probeResults.get(onlySelected);
    for (const input of formats) {
      input.disabled = available?.[input.value] === false;
      const caption = input.nextElementSibling.querySelector("small");
      caption.textContent = input.disabled ? "不可用" : input.value === "mp3" ? "仅音频" : "MP4";
    }
    const qualityNote = get(".quality-note");
    qualityNote.hidden = !available?.warning && !formatChoice().disabled;
    qualityNote.textContent = qualityNote.hidden ? "" : available?.warning || "所选分 P 暂无此画质，请选择其他画质。";
    get(".part-count").textContent = `已选 ${selected.size} / ${video.pages.length}`;
    all.textContent = selected.size === video.pages.length ? "取消全选" : "全选";
    all.hidden = video.pages.length < 2;
    start.disabled = !selected.size || formatChoice().disabled || submitting || Boolean(state && !state.done);
    start.textContent = submitting ? "正在提交…" :
      state && !state.done ? "下载进行中" : selected.size > 1 ? `下载 ${selected.size} 个分 P` : "开始下载";
  }

  function renderParts() {
    const fragment = document.createDocumentFragment();
    for (const part of video.pages) {
      const row = make("label", "part-row");
      const check = make("input");
      check.type = "checkbox";
      check.value = part.cid;
      check.checked = selected.has(part.cid);
      const number = make("span", "number", `P${part.page}`);
      const title = make("span", "part-title", part.title || (video.pages.length === 1 ? video.title : `第 ${part.page} P`));
      title.title = title.textContent;
      row.append(check, number, title);
      if (part.duration > 0) row.append(make("span", "duration", formatTime(part.duration)));
      fragment.append(row);
    }
    partList.replaceChildren(fragment);
  }

  function applyState(next) {
    state = next;
    queue.hidden = !state;
    if (state) {
      const success = state.items.filter(item => item.phase === "complete").length;
      const failed = state.items.filter(item => item.phase === "failed").length;
      const format = state.format === "mp3" ? "MP3" : `MP4 · ${state.format}`;
      const summary = `${format} · 已保存 ${success}/${state.items.length}${failed ? ` · 失败 ${failed}` : ""}`;
      const summaryNode = get(".summary");
      if (summaryNode.textContent !== summary) summaryNode.textContent = summary;
      get(".select-failed").hidden = !state.done || !failed;
      const oldScroll = queueItems.scrollTop;
      queueItems.replaceChildren(...state.items.map(item => {
        const row = make("li", item.phase);
        const title = make("div", "item-title", `P${item.page}${item.title ? " · " + item.title : ""}`);
        title.title = title.textContent;
        row.append(title, make("div", "item-status", item.text));
        if (item.phase === "working") {
          const progress = make("progress");
          progress.max = 100;
          progress.value = item.progress;
          progress.setAttribute("aria-label", `P${item.page} 下载进度`);
          row.append(progress);
        }
        return row;
      }));
      queueItems.scrollTop = oldScroll;
    }
    updateForm();
  }

  function request(kind, details = {}) {
    return chrome.runtime.sendMessage({ target: "background", kind, videoId, ...details }).then(result => {
      if (!result || result.error) throw new Error(result?.error || "扩展连接已失效，请刷新视频页。");
      return result;
    });
  }

  async function probe() {
    if (selected.size !== 1) return;
    const cid = selected.values().next().value;
    if (probeResults.has(cid)) return;
    const version = locationVersion;
    probeResults.set(cid, null);
    try {
      const { available } = await request("PROBE", { cid });
      if (version === locationVersion) probeResults.set(cid, available);
    } catch {
      if (version === locationVersion) probeResults.delete(cid);
    }
    if (version === locationVersion) updateForm();
  }

  async function loadVideo() {
    if (video || loading) return;
    const version = locationVersion;
    loading = true;
    formError = "";
    updateForm();
    try {
      const result = await request("METADATA");
      if (version !== locationVersion) return;
      video = result.video;
      const page = Number(new URL(location.href).searchParams.get("p")) || 1;
      selected = new Set([(video.pages.find(part => part.page === page) ?? video.pages[0]).cid]);
      renderParts();
      void probe();
    } catch (error) {
      if (version === locationVersion) formError = error.message;
    } finally {
      if (version === locationVersion) {
        loading = false;
        updateForm();
      }
    }
  }

  function syncPage() {
    const match = /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/i.exec(location.pathname);
    const nextId = match?.[1] ?? null;
    if (videoId !== nextId) {
      closePanel();
      videoId = nextId;
      locationVersion += 1;
      video = null;
      loading = false;
      submitting = false;
      formError = "";
      selected.clear();
      probeResults.clear();
      formats[0].checked = true;
      applyState(null);
    }
    if (!videoId) {
      if (host.isConnected) {
        launch.hidden = true;
        host.remove();
      }
      return;
    }
    // Keep the launcher outside Bilibili's application and its layout.
    if (host.parentNode !== document.body) {
      document.body.append(host);
      if (stylesheet.sheet) showLauncher();
    }
  }

  function closeFromOutside(event) {
    if (!event.composedPath().includes(host)) closePanel();
  }

  function closePanel(restoreFocus = false) {
    if (panel.hidden) return;
    panel.hidden = true;
    launch.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", closeFromOutside, true);
    if (restoreFocus) launch.focus({ preventScroll: true });
  }

  launch.addEventListener("click", () => {
    syncPage();
    if (!videoId) return;
    if (!panel.hidden) {
      closePanel(true);
      return;
    }
    const version = locationVersion;
    const previousState = state;
    panel.hidden = false;
    placeLauncher();
    launch.setAttribute("aria-expanded", "true");
    get(".close").focus({ preventScroll: true });
    document.addEventListener("pointerdown", closeFromOutside, true);
    void request("STATUS").then(({ state: restored }) => {
      if (version === locationVersion && previousState === state && restored) applyState(restored);
    }).catch(() => {});
    void loadVideo();
  });
  get(".close").addEventListener("click", () => closePanel(true));
  shadow.addEventListener("keydown", event => {
    if (event.key === "Escape" && !panel.hidden) {
      event.stopPropagation();
      closePanel(true);
    }
  });
  get(".reload").addEventListener("click", loadVideo);
  partList.addEventListener("change", event => {
    const check = event.target;
    const cid = Number(check.value);
    if (check.checked) selected.add(cid);
    else selected.delete(cid);
    formError = "";
    updateForm();
    void probe();
  });
  all.addEventListener("click", () => {
    selected = selected.size === video.pages.length ? new Set() : new Set(video.pages.map(part => part.cid));
    formError = "";
    renderParts();
    updateForm();
    void probe();
  });
  for (const input of formats) {
    input.addEventListener("change", () => {
      formError = "";
      updateForm();
    });
  }
  get(".select-failed").addEventListener("click", () => {
    if (!video) return;
    selected = new Set(state.items.filter(item => item.phase === "failed").map(item => item.cid));
    formError = "";
    renderParts();
    updateForm();
    void probe();
  });
  start.addEventListener("click", async () => {
    const version = locationVersion;
    submitting = true;
    formError = "";
    updateForm();
    const oldState = state;
    try {
      for (const cid of selected) {
        if (probeResults.get(cid)?.warning) probeResults.delete(cid);
      }
      const result = await request("START", { format: formatChoice().value, cids: [...selected] });
      if (version === locationVersion && oldState === state) applyState(result.state);
    } catch (error) {
      if (version === locationVersion) formError = error.message;
    } finally {
      if (version === locationVersion) {
        submitting = false;
        updateForm();
      }
    }
  });
  chrome.runtime.onMessage.addListener(message => {
    if (message?.target !== "panel" || message.videoId !== videoId || message.kind !== "UPDATE") return;
    applyState(message.state);
  });
  window.navigation.addEventListener("currententrychange", syncPage);
  syncPage();
})();
