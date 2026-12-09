function readPoints(data, format) {
  const isPly = format === "ply";
  const colorOffset = isPly ? 24 : 6;
  const recordSize = colorOffset + 3;
  let offset = 0;
  let count = data.byteLength / recordSize;
  if (isPly) {
    const terminator = "end_header\n";
    const prefix = new TextDecoder().decode(data.slice(0, 1024));
    const end = prefix.indexOf(terminator);
    const header = prefix.slice(0, end);
    const vertexCount = header.match(/\nelement vertex (\d+)\n/);
    if (end < 0 || !prefix.startsWith("ply\nformat binary_little_endian 1.0\n") || !vertexCount) {
      throw new Error("Invalid preview PLY header");
    }
    // The exported preview stores Float64 XYZ positions followed by Uint8 RGB.
    offset = end + terminator.length;
    count = Number(vertexCount[1]);
  }
  if (!Number.isInteger(count) || count < 1 || offset + count * recordSize !== data.byteLength) {
    throw new Error("Invalid point cloud");
  }
  const view = new DataView(data);
  const coordinateSize = isPly ? 8 : 2;
  const coordinate = isPly
    ? (pos) => view.getFloat64(pos, true)
    : (pos) => view.getInt16(pos, true) / 10000;
  const points = Array.from({ length: count }, (_, index) => {
    const pos = offset + index * recordSize;
    const rgb = pos + colorOffset;
    return {
      x: coordinate(pos),
      y: coordinate(pos + coordinateSize),
      z: coordinate(pos + 2 * coordinateSize),
      color: `rgb(${view.getUint8(rgb)},${view.getUint8(rgb + 1)},${view.getUint8(rgb + 2)})`,
      depth: 0,
    };
  });
  if (isPly) normalizePoints(points);
  return points;
}

function normalizePoints(points) {
  const axes = ["x", "y", "z"];
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    axes.forEach((axis, i) => {
      low[i] = Math.min(low[i], point[axis]);
      high[i] = Math.max(high[i], point[axis]);
    });
  }
  const center = low.map((value, i) => (value + high[i]) / 2);
  let radius = 0;
  for (const point of points) {
    axes.forEach((axis, i) => { point[axis] -= center[i]; });
    radius = Math.max(radius, Math.hypot(point.x, point.y, point.z));
  }
  if (!Number.isFinite(radius)) throw new Error("Invalid point coordinates");
  const scale = 10000 / (radius || 1);
  for (const point of points) {
    axes.forEach((axis) => { point[axis] = Math.round(point[axis] * scale) / 10000; });
  }
}

export function drawCloud(canvas, data, signal, initialAzimuth = 0, format = "bin") {
  const points = readPoints(data, format);
  const ctx = canvas.getContext("2d");
  let yaw = initialAzimuth * Math.PI / 180;
  let pitch = 0;
  let zoom = 1;
  let pointer;
  let scheduled = 0;

  function paint() {
    scheduled = 0;
    if (signal.aborted) return;
    const { width, height } = canvas;
    const scale = Math.min(width, height) * .43 * zoom;
    ctx.fillStyle = "#101b14";
    ctx.fillRect(0, 0, width, height);
    const sinYaw = Math.sin(yaw), cosYaw = Math.cos(yaw);
    const sinPitch = Math.sin(pitch), cosPitch = Math.cos(pitch);
    for (const point of points) {
      // The archived orbit starts at +X with +Z up.
      const towardCamera = point.x * cosYaw - point.y * sinYaw;
      point.sx = point.x * sinYaw + point.y * cosYaw;
      point.sy = point.z * cosPitch - towardCamera * sinPitch;
      point.depth = point.z * sinPitch + towardCamera * cosPitch;
    }
    points.sort((a, b) => a.depth - b.depth);
    const size = Math.max(1.3, 2.7 * zoom);
    for (const point of points) {
      ctx.fillStyle = point.color;
      ctx.fillRect(width / 2 + point.sx * scale, height / 2 - point.sy * scale, size, size);
    }
  }

  function redraw() {
    if (!scheduled) scheduled = requestAnimationFrame(paint);
  }

  function zoomBy(factor) {
    zoom = Math.max(.5, Math.min(3, zoom * factor));
    redraw();
  }

  canvas.addEventListener("pointerdown", event => {
    if (pointer) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(pointer.id);
  }, { signal });
  canvas.addEventListener("pointermove", event => {
    if (event.pointerId !== pointer?.id) return;
    yaw += (event.clientX - pointer.x) * .012;
    pitch = Math.max(-1.5, Math.min(1.5, pitch + (event.clientY - pointer.y) * .012));
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    redraw();
  }, { signal });
  canvas.addEventListener("lostpointercapture", event => {
    if (event.pointerId === pointer?.id) pointer = undefined;
  }, { signal });
  canvas.addEventListener("wheel", event => {
    event.preventDefault();
    zoomBy(event.deltaY > 0 ? .9 : 1.1);
  }, { signal, passive: false });
  canvas.addEventListener("keydown", event => {
    const keys = { ArrowLeft: [-.13, 0], ArrowRight: [.13, 0], ArrowUp: [0, -.13], ArrowDown: [0, .13] };
    if (event.key === "+" || event.key === "=" || event.key === "-") {
      event.preventDefault();
      zoomBy(event.key === "-" ? .9 : 1.1);
    } else if (Object.hasOwn(keys, event.key)) {
      event.preventDefault();
      const [x, y] = keys[event.key];
      yaw += x;
      pitch = Math.max(-1.5, Math.min(1.5, pitch + y));
      redraw();
    }
  }, { signal });
  paint();
}
