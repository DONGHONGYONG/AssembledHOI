const stateText = {
  queued: "任务已提交",
  running: "正在优化",
  evaluating: "正在评估",
  complete: "生成完成",
  failed: "任务中断",
};

async function readJSON(url, options) {
  const response = await fetch(url, options);
  if (!response.headers.get("Content-Type")?.includes("application/json")) {
    throw new Error("生成服务暂不可用。");
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "生成服务请求失败。");
  return data;
}

export async function mount(container) {
  const scenes = await readJSON("./shared/scenes.json");
  const presetConfig = await readJSON("./online_generation/presets.json");
  container.className = "online-layout";
  container.innerHTML = `
    <form class="panel generation-form">
      <h2>场景设置</h2>
      <label for="generation-prompt">预设文本</label>
      <select id="generation-prompt" required></select>
      <div class="conditioning" id="generation-conditioning" lang="en"></div>
      <button id="generation-submit" type="submit" class="button primary" disabled>提交生成 <span aria-hidden="true">→</span></button>
      <p id="generation-availability" class="note">正在连接生成服务…</p>
      <p id="generation-error" class="notice" role="status" hidden></p>
    </form>
    <section class="panel generation-output" aria-labelledby="generation-preview-title">
      <div class="generation-heading">
        <h2 id="generation-preview-title">生成预览</h2>
        <span id="generation-state" class="job-state" role="status">待提交</span>
      </div>
      <div class="media-box live-preview">
        <p class="media-error" id="generation-placeholder">提交预设文本后，迭代预览将在此显示。</p>
        <img id="generation-frame" alt="当前迭代的场景渲染" hidden>
        <video id="generation-video" controls playsinline preload="metadata" aria-label="生成结果环绕视频" hidden></video>
      </div>
      <div class="progress-row" id="generation-progress" hidden>
        <progress aria-label="优化进度" id="generation-bar" max="1" value="0"></progress>
        <span id="generation-step" class="note"></span>
      </div>
      <section class="generation-metrics" id="generation-results" aria-labelledby="generation-results-title" hidden>
        <div class="generation-heading">
          <h2 id="generation-results-title">结果与评估</h2>
          <a id="generation-download" class="button secondary" download>下载 PLY</a>
        </div>
        <dl>
          <div><dt>CLIP Score ↑</dt><dd id="metric-clip">—</dd></div>
          <div><dt>评估视角</dt><dd id="metric-views">—</dd></div>
          <div><dt>生成耗时</dt><dd id="metric-time">—</dd></div>
        </dl>
      </section>
    </section>`;
  const form = container.querySelector("form");
  const preset = container.querySelector("#generation-prompt");
  const submit = container.querySelector("#generation-submit");
  const availability = container.querySelector("#generation-availability");
  const conditioning = container.querySelector("#generation-conditioning");
  const errorBox = container.querySelector("#generation-error");
  const state = container.querySelector("#generation-state");
  const player = container.querySelector("#generation-video");
  const frame = container.querySelector("#generation-frame");
  const placeholder = container.querySelector("#generation-placeholder");
  const progress = container.querySelector("#generation-progress");
  const bar = container.querySelector("#generation-bar");
  const step = container.querySelector("#generation-step");
  const results = container.querySelector("#generation-results");
  const download = container.querySelector("#generation-download");
  const storageKey = "assembledhoi-latest-job";
  let available = null;
  let jobId = null;
  let pending = false;
  let retries = 0;

  for (const scene of scenes) preset.add(new Option(scene.label, scene.id));

  function updateSelection() {
    conditioning.textContent = presetConfig[preset.value]?.conditioning.i || "";
    submit.disabled = pending || !available?.available || !available.presets.includes(preset.value);
  }

  function showMessage(message) {
    errorBox.hidden = !message;
    errorBox.textContent = message || "";
  }

  function setMedia(element, url) {
    if (url && element.getAttribute("src") !== url) element.src = url;
    if (!url && element.hasAttribute("src")) {
      element.removeAttribute("src");
      if (element === player) player.load();
    }
    element.hidden = !url;
  }

  function display(job) {
    state.textContent = stateText[job.state];
    state.dataset.state = job.state;
    const active = ["queued", "running", "evaluating"].includes(job.state);
    pending = active;
    progress.hidden = false;
    bar.max = job.steps;
    bar.value = Math.min(job.step, job.steps);
    step.textContent = `${job.step.toLocaleString()} / ${job.steps.toLocaleString()} 次迭代`;
    setMedia(player, job.video);
    setMedia(frame, job.video ? null : job.preview);
    placeholder.hidden = Boolean(job.video || job.preview);
    placeholder.textContent = job.state === "failed" ? "任务未生成可用的预览。" : "等待首个迭代预览…";
    results.hidden = !job.asset;
    if (job.asset) {
      download.href = job.asset;
      container.querySelector("#metric-clip").textContent = job.metrics ? job.metrics.clip_score.toFixed(4) : "—";
      container.querySelector("#metric-views").textContent = job.metrics?.views ?? "—";
      container.querySelector("#metric-time").textContent = job.elapsed === undefined ? "—" : `${job.elapsed.toFixed(1)} 秒`;
    }
    showMessage(job.message);
    updateSelection();
    if (active) window.setTimeout(poll, 2500);
  }

  async function poll() {
    try {
      const job = await readJSON(`./api/jobs/${jobId}`);
      retries = 0;
      display(job);
    } catch (error) {
      if (error.message === "任务不存在。") {
        localStorage.removeItem(storageKey);
        pending = false;
        updateSelection();
        return;
      }
      retries += 1;
      showMessage("生成状态暂时无法读取，平台将自动重试。");
      window.setTimeout(poll, Math.min(retries * 2500, 15000));
    }
  }

  preset.addEventListener("change", updateSelection);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    pending = true;
    updateSelection();
    showMessage();
    try {
      const job = await readJSON("./api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scene: preset.value }),
      });
      jobId = job.id;
      localStorage.setItem(storageKey, jobId);
      display(job);
    } catch (error) {
      pending = false;
      updateSelection();
      showMessage(error.message);
    }
  });

  try {
    available = await readJSON("./api/online");
    availability.textContent = available.available
      ? `AssembledHOI · 标准 SDS · ${available.steps.toLocaleString()} 步上限`
      : "生成环境尚未就绪。";
    for (const option of preset.options) option.disabled = !available.presets.includes(option.value);
    const firstAvailable = [...preset.options].find(option => !option.disabled);
    if (firstAvailable) preset.value = firstAvailable.value;
    jobId = localStorage.getItem(storageKey);
    if (jobId) {
      const saved = await readJSON(`./api/jobs/${jobId}`).catch(() => null);
      if (saved) {
        preset.value = saved.scene;
        display(saved);
      }
    }
  } catch {
    availability.textContent = "请通过平台服务器访问以启用在线生成。";
  }
  updateSelection();
}
