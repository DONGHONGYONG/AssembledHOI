import { drawCloud } from "./point-cloud.js";

const base = "./sample_display_video/";
const downloadBase = document.querySelector('meta[name="sample-ply-download-base"]')?.content;
const humanCategory = "人与人交互";
const frontAzimuthByScene = {
  opening_a_wardrobe: 250, // Keep the person and the wardrobe visible together.
};

export async function mount(container) {
  const response = await fetch("./shared/scenes.json");
  if (!response.ok) throw new Error("scenes");
  const scenes = await response.json();
  container.className = "gallery";
  container.innerHTML = `
    <div class="control-row panel">
      <label>交互类别<select id="sample-category"><option value="">全部类别</option></select></label>
      <label>预设文本<select id="sample-prompt"><option value="">全部样例</option></select></label>
      <p id="sample-count" class="note" role="status"></p>
    </div>
    <div id="main-gallery" class="video-grid"></div>
    <section id="human-gallery" aria-labelledby="human-gallery-title">
      <h2 id="human-gallery-title">人与人交互拓展</h2>
      <div class="video-grid extension-grid"></div>
    </section>
    <dialog id="asset-dialog" aria-labelledby="asset-heading" aria-describedby="asset-preview-note">
      <div class="dialog-heading">
        <div>
          <h2 id="asset-heading"></h2>
          <p id="asset-prompt" class="note" lang="en"></p>
          <p id="asset-preview-note" class="note">
            此处为粗略点云预览。如需交互查看完整的三维高斯场景，请点击「下载 PLY」，再将文件导入 SuperSplat（<a class="text-button" href="https://superspl.at/editor" target="_blank" rel="noopener">https://superspl.at/editor <span aria-hidden="true">↗</span></a>）。
          </p>
        </div>
        <form method="dialog"><button class="button secondary">关闭</button></form>
      </div>
      <canvas class="cloud-canvas" width="720" height="450" tabindex="0" aria-label="可旋转三维点云，方向键旋转，加减键缩放"></canvas>
      <div class="asset-actions">
        <p class="note" id="cloud-status" role="status">拖动旋转，滚轮或加减键缩放。</p>
        <a class="button secondary" id="asset-download" download>下载 PLY</a>
      </div>
    </dialog>`;
  const category = container.querySelector("#sample-category");
  const prompt = container.querySelector("#sample-prompt");
  const counts = container.querySelector("#sample-count");
  const main = container.querySelector("#main-gallery");
  const extension = container.querySelector("#human-gallery");
  const side = extension.querySelector(".video-grid");
  const dialog = container.querySelector("#asset-dialog");
  const canvas = dialog.querySelector("canvas");
  const status = dialog.querySelector("#cloud-status");
  const download = dialog.querySelector("#asset-download");
  let drawing;
  let activeClip;

  for (const name of new Set(scenes.map(scene => scene.category))) category.add(new Option(name, name));

  function updatePrompts() {
    prompt.replaceChildren(new Option("全部样例", ""));
    for (const scene of scenes) {
      if (!category.value || category.value === scene.category) prompt.add(new Option(scene.label, scene.id));
    }
  }

  function render() {
    activeClip?.resetToPoster();
    activeClip = undefined;
    main.replaceChildren();
    side.replaceChildren();
    const filtered = scenes.filter(scene =>
      (!category.value || category.value === scene.category) && (!prompt.value || prompt.value === scene.id)
    );
    for (const scene of filtered) {
      const grid = scene.category === humanCategory ? side : main;
      grid.append(card(scene));
    }
    main.hidden = !main.children.length;
    extension.hidden = !side.children.length;
    counts.textContent = `显示 ${filtered.length} 个样例`;
  }

  function card(scene) {
    const figure = document.createElement("figure");
    figure.className = "gallery-card";
    figure.innerHTML = `
      <button class="media-box sample-box" type="button" aria-label="播放${scene.name}">
        <video playsinline muted preload="none" poster="${base}posters/${scene.id}.webp" aria-hidden="true"></video>
        <span class="sample-play-icon" aria-hidden="true">▶</span>
        <span class="media-error" hidden>视频播放失败，点击重试。</span>
      </button>
      <figcaption>
        <span lang="en">${scene.label}</span>
        <button type="button" class="text-button">查看三维资产 <span aria-hidden="true">↗</span></button>
      </figcaption>`;
    const control = figure.querySelector(".sample-box");
    const video = control.querySelector("video");
    const icon = control.querySelector(".sample-play-icon");
    const error = control.querySelector(".media-error");
    video.muted = true;

    function updateControl() {
      const playing = !video.paused && !video.ended;
      control.setAttribute("aria-label", `${playing ? "暂停" : "播放"}${scene.name}`);
      icon.textContent = playing ? "Ⅱ" : "▶";
    }

    function resetToPoster() {
      video.pause();
      video.removeAttribute("src");
      video.load();
      error.hidden = true;
      updateControl();
    }

    const clip = { video, resetToPoster };
    video.addEventListener("play", updateControl);
    video.addEventListener("pause", updateControl);
    video.addEventListener("ended", () => {
      if (!video.ended) return;
      if (activeClip === clip) activeClip = undefined;
      resetToPoster();
    });
    control.addEventListener("click", () => {
      if (!video.paused && !video.ended) {
        video.pause();
        return;
      }
      if (activeClip !== clip) activeClip?.resetToPoster();
      activeClip = clip;
      error.hidden = true;
      if (!video.hasAttribute("src")) video.src = `${base}video_and_gsply/${scene.id}.mp4`;
      else if (video.error) video.load();
      video.play().catch(reason => {
        if (reason.name !== "AbortError") error.hidden = false;
        updateControl();
      });
    });
    figure.querySelector(".text-button").addEventListener("click", () => openAsset(scene));
    return figure;
  }

  async function openAsset(scene) {
    activeClip?.video.pause();
    dialog.querySelector("#asset-heading").textContent = scene.name;
    dialog.querySelector("#asset-prompt").textContent = scene.label;
    const assetPath = `${base}video_and_gsply/gsply/${scene.id}`;
    const ply = `${assetPath}.ply`;
    download.href = downloadBase ? new URL(`${scene.id}.ply`, downloadBase).href : ply;
    download.hidden = !downloadBase;
    status.textContent = "正在加载三维点云…";
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    dialog.showModal();
    const controller = new AbortController();
    drawing = controller;
    try {
      const options = { signal: controller.signal };
      const preview = await fetch(`${assetPath}_preview.ply`, options);
      const response = preview.ok ? preview : await fetch(`${base}previews/${scene.id}.bin`, options);
      if (!response.ok) throw new Error("cloud");
      const data = await response.arrayBuffer();
      if (controller.signal.aborted) return;
      drawCloud(canvas, data, controller.signal, frontAzimuthByScene[scene.id] ?? 0, preview.ok ? "ply" : "bin");
      status.textContent = "拖动旋转，滚轮或加减键缩放。";
    } catch {
      if (!controller.signal.aborted) status.textContent = "三维点云加载失败。";
    }
    if (downloadBase) return;
    try {
      // Keep downloads available on a running server that predates the packaged PLY route.
      for (const url of [ply, `./api/sample-assets/${scene.id}`]) {
        const response = await fetch(url, { method: "HEAD", signal: controller.signal });
        if (controller.signal.aborted) break;
        if (response.ok) {
          download.href = url;
          download.hidden = false;
          break;
        }
      }
    } catch {
      // The point cloud remains usable on a static host.
    }
  }

  dialog.addEventListener("close", () => drawing?.abort());
  category.addEventListener("change", () => { updatePrompts(); render(); });
  prompt.addEventListener("change", render);
  updatePrompts();
  render();
}
