const pages = {
  overview: null,
  online: () => import("../online_generation/online.js"),
  samples: () => import("../sample_display_video/gallery.js"),
  comparison: () => import("../comparative_validation/comparison.js"),
};

const loading = new Map();
const video = document.querySelector("#hero-video");
const play = document.querySelector("#hero-play");

play.addEventListener("click", async () => {
  if (!video.paused) {
    video.pause();
    return;
  }
  if (!video.getAttribute("src")) video.src = "./sample_display_video/video_and_gsply/riding_a_horse.mp4";
  if (video.error) video.load();
  await video.play().catch(() => {
    play.title = "加载失败，请重试";
  });
});

function updateHeroControl() {
  const label = video.paused ? "播放骑马样例" : "暂停骑马样例";
  play.textContent = video.paused ? "▶" : "Ⅱ";
  play.setAttribute("aria-label", label);
  play.title = label;
}

video.addEventListener("play", updateHeroControl);
video.addEventListener("pause", updateHeroControl);

function route(focus = false) {
  const key = location.hash.slice(1);
  if (key === "main-content") return;
  const page = Object.hasOwn(pages, key) ? key : "overview";
  for (const name of Object.keys(pages)) {
    document.getElementById(name).hidden = name !== page;
    const link = document.querySelector(`nav a[href="#${name}"]`);
    if (name === page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (page !== "overview") video.pause();
  for (const media of document.querySelectorAll(".view[hidden] video")) media.pause();
  const load = pages[page];
  if (load && !loading.has(page)) {
    const container = document.getElementById(`${page}-content`);
    container.textContent = "正在加载…";
    const pending = load().then(({ mount }) => mount(container)).catch(() => {
      loading.delete(page);
      container.replaceChildren();
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "button secondary";
      retry.textContent = "加载失败，点击重试";
      retry.addEventListener("click", () => route());
      container.append(retry);
    });
    loading.set(page, pending);
  }
  if (focus) {
    const heading = document.getElementById(page).querySelector("h1");
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", () => route(true));
route();
