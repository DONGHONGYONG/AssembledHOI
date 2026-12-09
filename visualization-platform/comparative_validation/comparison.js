const models = {
  AssembledHOI: {
    source: "AssembledHOI 本地对照实验 · 随机种子 0 · 第 2,400 步",
    table: "表 3",
    rows: [
      ["CLIP Score ↑", "0.3835", "0.3888"],
      ["GPT-4V 选择率 ↑", "46.5%", "53.5%"],
      ["生成耗时 ↓", "25 分钟", "26 分钟"],
    ],
  },
  GaussianDreamer: {
    source: "中期报告图 8 · 定性对照截图",
    scenes: {
      "golden-retriever": "A golden retriever with a blue bowtie",
      spiderman: "Spiderman standing",
    },
    table: "表 4",
    rows: [
      ["single_obj_quality ↑", "50.3870", "50.4255"],
      ["single_obj_gpt ↑", "55.750", "58.875"],
      ["single_obj 平均 ↑", "53.0685", "54.6503"],
      ["CLIP Score ↑", "0.3164", "0.3230"],
    ],
  },
};
const methods = [["sds", "标准 SDS"], ["vpa", "VPA-SDS"]];

export async function mount(container) {
  const response = await fetch("./comparative_validation/assembledhoi-runs.json");
  if (!response.ok) throw new Error("runs");
  const runs = await response.json();
  container.className = "comparison";
  container.innerHTML = `
    <div class="control-row panel">
      <label>生成框架
        <select id="compare-model"><option>AssembledHOI</option><option>GaussianDreamer</option></select>
      </label>
      <label>预设文本<select id="compare-prompt"></select></label>
      <label>监督方法
        <select id="compare-method">
          <option value="">并排对比</option><option value="sds">标准 SDS</option><option value="vpa">VPA-SDS</option>
        </select>
      </label>
    </div>
    <section class="panel compare-visual" aria-labelledby="qualitative-title">
      <div class="comparison-heading">
        <div><h2 id="qualitative-title">定性对照</h2><p class="note" id="comparison-source"></p></div>
        <button type="button" class="button secondary" id="sync-compare">同步播放</button>
      </div>
      <p class="comparison-prompt" id="comparison-text" lang="en"></p>
      <div class="comparison-grid" id="comparison-grid"></div>
      <p id="comparison-status" class="note" role="status"></p>
      <div class="table-wrap" id="scene-metrics" hidden><table>
        <caption>当前场景 · 120 个渲染视角的平均 CLIP Score</caption>
        <thead><tr><th scope="col">指标</th><th scope="col">标准 SDS</th><th scope="col">VPA-SDS</th></tr></thead>
        <tbody><tr><th scope="row">CLIP Score ↑</th><td></td><td></td></tr></tbody>
      </table></div>
    </section>
    <section class="panel" aria-labelledby="quantitative-title">
      <h2 id="quantitative-title">量化指标</h2>
      <p id="metric-source" class="note"></p>
      <div class="table-wrap"><table>
        <thead><tr><th scope="col">指标</th><th scope="col">标准 SDS</th><th scope="col">VPA-SDS</th></tr></thead>
        <tbody id="compare-metrics"></tbody>
      </table></div>
    </section>`;
  const model = container.querySelector("#compare-model");
  const prompt = container.querySelector("#compare-prompt");
  const method = container.querySelector("#compare-method");
  const grid = container.querySelector("#comparison-grid");
  const sync = container.querySelector("#sync-compare");
  const status = container.querySelector("#comparison-status");
  const isHOI = () => model.value === "AssembledHOI";
  let synced = [];
  const guitarLabels = {
    playing_a_guitar: "playing a guitar · red cap",
    playing_a_guitar2: "playing a guitar · white hoodie",
  };

  function stopSync() {
    for (const video of synced) video.pause();
    synced = [];
    sync.textContent = "同步播放";
  }

  function updatePrompts() {
    const sceneList = isHOI()
      ? Object.keys(runs).map(key => [key, guitarLabels[key] ?? key.replaceAll("_", " ").replace(/(\D)(\d+)$/, "$1 $2")])
      : Object.entries(models.GaussianDreamer.scenes);
    prompt.replaceChildren(...sceneList.map(([id, label]) => new Option(label, id)));
    if (isHOI() && runs.playing_a_guitar) prompt.value = "playing_a_guitar";
  }

  function render() {
    stopSync();
    const config = models[model.value];
    container.querySelector("#comparison-source").textContent = config.source;
    container.querySelector("#comparison-text").textContent = isHOI()
      ? runs[prompt.value].prompt
      : config.scenes[prompt.value];
    status.textContent = "";
    const sceneMetrics = container.querySelector("#scene-metrics");
    const scores = isHOI() ? runs[prompt.value].metrics?.clip_score : null;
    sceneMetrics.hidden = !scores;
    if (scores) sceneMetrics.querySelectorAll("td").forEach((cell, index) => {
      cell.textContent = scores[index].toFixed(4);
    });
    grid.replaceChildren();
    const shown = methods.filter(([id]) => !method.value || id === method.value);
    grid.classList.toggle("single-result", shown.length === 1);
    sync.hidden = !isHOI() || shown.length < 2;
    for (const [id, title] of shown) {
      const figure = document.createElement("figure");
      figure.className = "comparison-result";
      const caption = document.createElement("figcaption");
      caption.textContent = title;
      const box = document.createElement("div");
      box.className = "media-box result-box";
      const base = `./comparative_validation/media/${prompt.value}-${id}`;
      const media = document.createElement(isHOI() ? "video" : "img");
      if (isHOI()) {
        media.controls = true;
        media.muted = true;
        media.playsInline = true;
        media.loop = true;
        media.preload = "none";
        media.poster = `${base}.webp`;
        media.src = `${base}.mp4`;
        media.setAttribute("aria-label", `${title}环绕视频`);
        media.addEventListener("pause", () => { if (synced.includes(media)) stopSync(); });
        media.addEventListener("seeked", () => {
          if (!synced.includes(media)) return;
          for (const other of synced) {
            if (other !== media && Math.abs(other.currentTime - media.currentTime) > .15) other.currentTime = media.currentTime;
          }
        });
      } else {
        media.src = `${base}.webp`;
        media.alt = `${title}定性对照结果`;
      }
      media.addEventListener("error", () => {
        const message = document.createElement("p");
        message.className = "media-error";
        message.textContent = "对照素材加载失败。";
        box.replaceChildren(message);
        sync.hidden = true;
        stopSync();
      });
      box.append(media);
      figure.append(caption, box);
      grid.append(figure);
    }
    const source = container.querySelector("#metric-source");
    source.replaceChildren(`以下为 ${model.value} 的整体实验指标。来源 `);
    const report = document.createElement("a");
    report.className = "text-button";
    report.href = "./基于2D先验的零样本人物交互生成算法.pdf#page=14";
    report.target = "_blank";
    report.rel = "noopener";
    report.textContent = `中期报告${config.table} ↗`;
    source.append(report);
    const tbody = container.querySelector("#compare-metrics");
    tbody.replaceChildren();
    for (const [name, baseline, adaptive] of config.rows) {
      const row = tbody.insertRow();
      const header = document.createElement("th");
      header.scope = "row";
      header.textContent = name;
      row.append(header);
      row.insertCell().textContent = baseline;
      row.insertCell().textContent = adaptive;
    }
  }

  sync.addEventListener("click", async () => {
    if (synced.length) {
      stopSync();
      return;
    }
    const pair = [...grid.querySelectorAll("video")];
    synced = pair;
    try {
      for (const video of pair) video.currentTime = 0;
      await Promise.all(pair.map(video => video.play()));
      if (synced === pair) {
        const time = Math.min(...pair.map(video => video.currentTime));
        for (const video of pair) video.currentTime = time;
        sync.textContent = "暂停对照";
      }
    } catch {
      if (synced === pair) {
        stopSync();
        status.textContent = "无法同步播放，可分别使用视频控件。";
      }
    }
  });
  model.addEventListener("change", () => { updatePrompts(); render(); });
  prompt.addEventListener("change", render);
  method.addEventListener("change", render);
  updatePrompts();
  render();
}
