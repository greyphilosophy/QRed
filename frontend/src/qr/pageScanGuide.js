import "./pageScanGuide.css";

function paperRatio(corners, width, height) {
  const length = (a, b) => Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
  const [tl, tr, br, bl] = corners;
  return (length(tl, tr) + length(bl, br)) / (length(tl, bl) + length(tr, br));
}

export function observePageScanGuide(video, area, guide) {
  let measured = null, candidate = null, misses = 0;
  let sourceWidth, sourceHeight;
  function update() {
    if (sourceWidth !== video.videoWidth || sourceHeight !== video.videoHeight) {
      sourceWidth = video.videoWidth;
      sourceHeight = video.videoHeight;
      measured = candidate = null;
    }
    const view = video.getBoundingClientRect(), available = area.getBoundingClientRect();
    if (!video.videoWidth || !video.videoHeight || !view.width || !view.height) {
      guide.hidden = true;
      return;
    }
    const scale = Math.min(view.width / video.videoWidth, view.height / video.videoHeight);
    const imageWidth = video.videoWidth * scale, imageHeight = video.videoHeight * scale;
    const imageLeft = view.left + (view.width - imageWidth) / 2;
    const imageTop = view.top + (view.height - imageHeight) / 2;
    // Leave some visible background around the paper for edge detection.
    const margin = Math.min(imageWidth, imageHeight) * 0.04;
    const left = Math.max(available.left, imageLeft + margin), top = Math.max(available.top, imageTop + margin);
    const right = Math.min(available.right, imageLeft + imageWidth - margin);
    const bottom = Math.min(available.bottom, imageTop + imageHeight - margin);
    const ratio = measured ?? (imageWidth > imageHeight ? 11 / 8.5 : 8.5 / 11);
    const width = Math.max(0, Math.min(right - left, (bottom - top) * ratio));
    const height = width / ratio;
    guide.hidden = !width || !height;
    Object.assign(guide.style, {
      left: `${left - available.left + (right - left - width) / 2}px`,
      top: `${top - available.top + (bottom - top - height) / 2}px`,
      width: `${width}px`, height: `${height}px`,
    });
  }
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
  observer?.observe(video);
  observer?.observe(area);
  video.addEventListener("loadedmetadata", update);
  video.addEventListener("resize", update);
  window.addEventListener("resize", update);
  update();
  const stop = () => {
    observer?.disconnect();
    video.removeEventListener("loadedmetadata", update);
    video.removeEventListener("resize", update);
    window.removeEventListener("resize", update);
  };
  stop.observeQuality = quality => {
    if (quality?.corners?.length !== 4 || quality.state === "framing") {
      candidate = null;
      if (++misses >= 3 && measured) {
        measured = null;
        update();
      }
      return;
    }
    misses = 0;
    const ratio = paperRatio(quality.corners, video.videoWidth, video.videoHeight);
    if (!(ratio > .35 && ratio < 3)) return;
    if (measured && (quality.state === "hold" || quality.state === "ready" || quality.state === "captured")
        && Math.abs(ratio / measured - 1) < .12) return;
    if (candidate && Math.abs(ratio / candidate - 1) < .05) {
      if (!measured || Math.abs(ratio / measured - 1) > .06) {
        measured = (candidate + ratio) / 2;
        update();
      }
    }
    candidate = ratio;
  };
  return stop;
}
