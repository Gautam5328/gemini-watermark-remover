/**
 * Gemini Watermark Remover (client-side)
 *
 * Beginner-friendly notes:
 * - We NEVER upload your image anywhere. Everything happens in your browser.
 * - We draw images onto a <canvas>, edit pixels, then show the result.
 * - The math is "Reverse Alpha Blending":
 *
 *   watermarked = α * logo + (1 - α) * original
 *   original   = (watermarked - α * logo) / (1 - α)
 *
 * Gemini's visible watermark is basically a semi-transparent white logo.
 *
 * Features:
 *  1. Batch processing (unlimited with queue)
 *  2. Quality selector (100%, 85%, 70%)
 *  3. Format selector (PNG / JPEG / WebP)
 *  4. Clipboard paste support (Ctrl+V / Cmd+V)
 *  5. Before/After comparison slider
 *  6. Micro-animation status updates
 */

// ---------------------------
// DOM (page elements)
// ---------------------------
const uploadArea = document.getElementById("uploadArea");
const fileInput = document.getElementById("fileInput");
const fileNameEl = document.getElementById("fileName");
const statusEl = document.getElementById("status");

// Batch UI
const batchBar = document.getElementById("batchBar");
const progressText = document.getElementById("progressText");
const thumbGrid = document.getElementById("thumbGrid");
const downloadAllBtn = document.getElementById("downloadAllBtn");
// Quality
const qualitySelect = document.getElementById("qualitySelect");
// Format radios
const formatRadios = document.querySelectorAll('input[name="formatSelect"]');
const resetBtn = document.getElementById("resetBtn");

// Before/After comparison
const compareSection = document.getElementById("compareSection");
const compareWrap = document.getElementById("compareWrap");
const compareBefore = document.getElementById("compareBefore");
const compareAfter = document.getElementById("compareAfter");
const compareAfterWrap = document.getElementById("compareAfterWrap");
const compareHandle = document.getElementById("compareHandle");
const compareClose = document.getElementById("compareClose");

// ---------------------------
// Watermark algorithm helpers
// ---------------------------

const ALPHA_THRESHOLD = 0.002;
const MAX_ALPHA = 0.99;
const LOGO_VALUE = 255;

/**
 * Gemini watermark rules:
 * - If both width and height > 1024 => watermark is 96×96, margin 64px
 * - Otherwise => watermark is 48×48, margin 32px
 */
function detectWatermarkConfig(imageWidth, imageHeight) {
  if (imageWidth > 1024 && imageHeight > 1024) {
    return { logoSize: 96, marginRight: 64, marginBottom: 64 };
  }
  return { logoSize: 48, marginRight: 32, marginBottom: 32 };
}

function calculateWatermarkPosition(imageWidth, imageHeight, config) {
  const { logoSize, marginRight, marginBottom } = config;
  return {
    x: imageWidth - marginRight - logoSize,
    y: imageHeight - marginBottom - logoSize,
    width: logoSize,
    height: logoSize,
  };
}

/**
 * Build alpha map from watermark background image.
 * Each pixel's alpha: max(R,G,B) / 255
 */
function calculateAlphaMap(bgCaptureImageData) {
  const { width, height, data } = bgCaptureImageData;
  const alphaMap = new Float32Array(width * height);

  for (let i = 0; i < alphaMap.length; i++) {
    const idx = i * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const maxChannel = Math.max(r, g, b);
    alphaMap[i] = maxChannel / 255.0;
  }

  return alphaMap;
}

/**
 * Core reverse alpha blending.
 * Modifies the ImageData *in place* in the watermark rectangle.
 */
function removeWatermark(imageData, alphaMap, position) {
  const { x, y, width, height } = position;

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const imgIdx = ((y + row) * imageData.width + (x + col)) * 4;
      const alphaIdx = row * width + col;

      let alpha = alphaMap[alphaIdx];
      if (alpha < ALPHA_THRESHOLD) continue;

      alpha = Math.min(alpha, MAX_ALPHA);
      const oneMinusAlpha = 1.0 - alpha;

      for (let c = 0; c < 3; c++) {
        const watermarked = imageData.data[imgIdx + c];
        const original = (watermarked - alpha * LOGO_VALUE) / oneMinusAlpha;
        imageData.data[imgIdx + c] = Math.max(0, Math.min(255, Math.round(original)));
      }
    }
  }
}

// ---------------------------
// Load the two watermark maps once
// ---------------------------
const bg48 = new Image();
const bg96 = new Image();
bg48.src = "./assets/bg_48.png";
bg96.src = "./assets/bg_96.png";

let alpha48 = null;
let alpha96 = null;

async function ensureAlphaMapsReady() {
  await Promise.all([
    new Promise((resolve, reject) => {
      if (bg48.complete && bg48.naturalWidth) return resolve();
      bg48.onload = resolve;
      bg48.onerror = reject;
    }),
    new Promise((resolve, reject) => {
      if (bg96.complete && bg96.naturalWidth) return resolve();
      bg96.onload = resolve;
      bg96.onerror = reject;
    }),
  ]);

  if (!alpha48) alpha48 = buildAlphaMapFromImage(bg48, 48);
  if (!alpha96) alpha96 = buildAlphaMapFromImage(bg96, 96);
}

function buildAlphaMapFromImage(img, size) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, size, size);
  return calculateAlphaMap(imageData);
}

// ---------------------------
// UI helpers
// ---------------------------
function setStatus(text, type = "info") {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", type === "error");
}

function formatCountText(done, total, phase = "Processing") {
  return `${phase} ${done} of ${total}…`;
}

function safeFileBaseName(name) {
  return name.replace(/\.[^.]+$/, "").replace(/[^\w\-]+/g, "_").slice(0, 80) || "image";
}

function bytesToHuman(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i === 0 ? 0 : 1)}${units[i]}`;
}

function getSelectedQuality() {
  const q = Number(qualitySelect?.value ?? 1);
  if (!Number.isFinite(q)) return 1;
  return Math.max(0.0, Math.min(1.0, q));
}

function getSelectedFormat() {
  const radio = document.querySelector('input[name="formatSelect"]:checked');
  const v = radio?.value;
  if (v === "jpeg" || v === "webp") return v;
  return "png";
}

function setFormatToMatchFileType(fileType) {
  let value = "png";
  if (/image\/jpeg/i.test(fileType)) value = "jpeg";
  else if (/image\/webp/i.test(fileType)) value = "webp";
  const radio = document.querySelector(`input[name="formatSelect"][value="${value}"]`);
  if (radio) radio.checked = true;
}

function getOutputSpec() {
  const q = getSelectedQuality();
  const format = getSelectedFormat();

  if (format === "jpeg") return { mime: "image/jpeg", ext: "jpg", quality: q };
  if (format === "webp") return { mime: "image/webp", ext: "webp", quality: q };
  return { mime: "image/png", ext: "png", quality: q };
}

function getPngColorCountForQuality(q) {
  if (q >= 0.999) return 0;
  if (q >= 0.85) return 256;
  return 192;
}

async function exportResultBlob({ canvas, imageData, mime, quality }) {
  if (mime === "image/jpeg" || mime === "image/webp") {
    const w = canvas.width;
    const h = canvas.height;
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const ctx = off.getContext("2d", { willReadFrequently: false });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(canvas, 0, 0);
    return await new Promise((resolve) => off.toBlob(resolve, mime, quality));
  }

  if (mime === "image/png") {
    const q = Math.max(0, Math.min(1, Number(quality ?? 1)));
    const colors = getPngColorCountForQuality(q);

    if (colors === 0) {
      return await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    }

    const UPNG = window.UPNG;
    if (!UPNG || typeof UPNG.encode !== "function") {
      setStatus("PNG compression library failed to load. Exporting lossless PNG instead.", "info");
      return await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    }

    const w = canvas.width;
    const h = canvas.height;
    const size = w * h * 4;
    const rgba = new Uint8Array(size);
    rgba.set(imageData.data);

    try {
      const pngArrayBuffer = UPNG.encode([rgba.buffer], w, h, colors);
      if (!pngArrayBuffer) throw new Error("UPNG.encode returned null");
      return new Blob([pngArrayBuffer], { type: "image/png" });
    } catch (e) {
      console.warn("UPNG compression failed, falling back to lossless PNG:", e);
      setStatus("PNG compression failed for this image. Exporting lossless PNG instead.", "info");
      return await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    }
  }

  return await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

// ---------------------------
// Batch state
// ---------------------------
let batchItems = [];
let processedCount = 0;
let failedCount = 0;

function resetUI() {
  batchItems.forEach((item) => {
    if (item.resultUrl && item.resultUrl.startsWith("blob:")) URL.revokeObjectURL(item.resultUrl);
  });

  fileInput.value = "";
  fileNameEl.textContent = "No file selected";
  batchBar.classList.add("hidden");
  thumbGrid.classList.add("hidden");
  thumbGrid.innerHTML = "";
  downloadAllBtn.disabled = true;
  resetBtn.disabled = true;
  setStatus("");

  // Hide comparison
  compareSection.classList.add("hidden");

  batchItems = [];
  processedCount = 0;
  failedCount = 0;
}

// ---------------------------
// Image loading
// ---------------------------
function isSupportedImageFile(file) {
  return !!file && /image\/(png|jpeg|webp)/.test(file.type);
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Failed to read the image file."));
    reader.readAsDataURL(file);
  });
}

async function fileToImage(file) {
  const dataUrl = await fileToDataUrl(file);
  const img = new Image();
  img.decoding = "async";
  img.src = dataUrl;
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
  });
  return img;
}

function explainError(err) {
  const msg = (err && typeof err === "object" && "message" in err) ? String(err.message) : String(err);

  if (/getImageData|SecurityError|tainted|origin-clean/i.test(msg)) {
    return (
      "Your browser blocked canvas pixel access (often caused by privacy/canvas protection extensions).\n" +
      "Try disabling extensions like Canvas Fingerprint Defender, then refresh and try again."
    );
  }

  if (/bg_48\.png|bg_96\.png|load|image/i.test(msg) && /failed|error/i.test(msg)) {
    return (
      "The watermark map images failed to load.\n" +
      "Make sure the `assets/` folder (with `bg_48.png` and `bg_96.png`) is next to `index.html`."
    );
  }

  return "Processing failed. Open DevTools → Console to see the exact error.";
}

// ---------------------------
// Thumbnail card creation
// ---------------------------
function createThumbCard(item) {
  const card = document.createElement("div");
  card.className = "thumbCard";
  card.id = `card-${item.id}`;
  // Stagger animation
  card.style.animationDelay = `${0.05 * batchItems.indexOf(item)}s`;

  card.innerHTML = `
    <div class="thumbHeader">
      <div class="thumbName" title="${item.name}">${item.name}</div>
      <div class="thumbStatus" id="status-${item.id}">Queued</div>
    </div>

    <div class="thumbBody">
      <div>
        <p class="thumbRowLabel">Original</p>
        <img class="thumbImg" id="orig-${item.id}" alt="Original ${item.name}" />
      </div>
      <div>
        <p class="thumbRowLabel">Result</p>
        <img class="thumbImg" id="res-${item.id}" alt="Result ${item.name}" />
      </div>
      <div class="thumbRowLabel" id="size-${item.id}"></div>
    </div>

    <div class="thumbFooter">
      <button class="btn" id="compare-${item.id}" type="button" disabled style="font-size:0.82rem;">🔍 Compare</button>
      <button class="btn primary" id="dl-${item.id}" type="button" disabled>Download</button>
    </div>
  `;

  thumbGrid.appendChild(card);
}

function setItemStatus(item, text, type = "info") {
  const el = document.getElementById(`status-${item.id}`);
  if (!el) return;

  // Remove previous state classes
  el.classList.remove("done", "error", "processing");

  if (type === "error") {
    el.classList.add("error");
    el.textContent = text;
  } else if (text === "Done") {
    el.classList.add("done");
    el.innerHTML = `<span class="check-icon">✓</span> Done`;
  } else if (text.includes("…")) {
    el.classList.add("processing");
    el.innerHTML = `<span class="processing-spinner"></span>${text}`;
  } else {
    el.textContent = text;
  }
}

function setProgress(phase = "Processing") {
  const total = batchItems.length;
  const done = processedCount + failedCount;
  progressText.textContent = formatCountText(done, total, phase);
}

function updateDownloadAllEnabled() {
  const anyCompleted = batchItems.some((i) => i.status === "completed" && i.resultBlob);
  const hasZip = typeof window.JSZip !== "undefined";
  downloadAllBtn.disabled = !(anyCompleted && hasZip);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ---------------------------
// Before/After Comparison Slider
// ---------------------------
let compareActive = false;

function showComparison(beforeSrc, afterSrc) {
  compareBefore.src = beforeSrc;
  compareAfter.src = afterSrc;
  compareSection.classList.remove("hidden");

  // Reset slider to 50%
  requestAnimationFrame(() => {
    setComparePosition(0.5);
  });
}

function setComparePosition(fraction) {
  const pct = Math.max(0, Math.min(1, fraction)) * 100;
  compareAfterWrap.style.width = `${pct}%`;
  compareHandle.style.left = `${pct}%`;
}

function handleComparePointer(e) {
  if (!compareActive) return;
  const rect = compareWrap.getBoundingClientRect();
  const x = (e.clientX || e.touches?.[0]?.clientX || 0) - rect.left;
  const fraction = x / rect.width;
  setComparePosition(fraction);
}

compareWrap?.addEventListener("mousedown", (e) => {
  e.preventDefault();
  compareActive = true;
  handleComparePointer(e);
});

compareWrap?.addEventListener("touchstart", (e) => {
  compareActive = true;
  handleComparePointer(e);
}, { passive: true });

document.addEventListener("mousemove", handleComparePointer);
document.addEventListener("touchmove", (e) => handleComparePointer(e), { passive: true });

document.addEventListener("mouseup", () => { compareActive = false; });
document.addEventListener("touchend", () => { compareActive = false; });

compareClose?.addEventListener("click", () => {
  compareSection.classList.add("hidden");
});

// ---------------------------
// Batch Processing
// ---------------------------
async function handleFiles(files) {
  const onlyImages = files.filter(isSupportedImageFile);
  if (onlyImages.length === 0) {
    setStatus("Please upload PNG, JPG, or WebP images.", "error");
    return;
  }

  // Reset any previous run
  resetUI();

  // Prepare UI
  batchItems = onlyImages.map((file, idx) => ({
    id: `${Date.now()}_${idx}`,
    file,
    name: file.name,
    status: "queued",
    originalImg: null,
    originalSrc: null,
    resultBlob: null,
    resultUrl: null,
  }));

  fileNameEl.textContent = `${batchItems.length} image${batchItems.length > 1 ? 's' : ''} selected`;
  thumbGrid.classList.remove("hidden");
  batchBar.classList.remove("hidden");
  resetBtn.disabled = false;
  setStatus("");
  processedCount = 0;
  failedCount = 0;
  setProgress("Processing");

  // Default output format to same as first uploaded file
  setFormatToMatchFileType(onlyImages[0].type);

  // Create cards first (instant visual feedback)
  batchItems.forEach(createThumbCard);

  // Load watermark maps
  try {
    await ensureAlphaMapsReady();
  } catch (err) {
    console.error(err);
    setStatus(`Failed to load watermark maps.\n\n${explainError(err)}`, "error");
    batchItems.forEach((item) => setItemStatus(item, "Failed", "error"));
    return;
  }

  // Process with concurrency
  const concurrency = 2;
  let cursor = 0;

  async function worker() {
    while (cursor < batchItems.length) {
      const i = cursor++;
      const item = batchItems[i];
      await processOneItem(item, i, batchItems.length);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));

  setProgress("Done");
  updateDownloadAllEnabled();

  // Auto-show comparison for the first successful image
  const firstDone = batchItems.find(i => i.status === "completed" && i.originalSrc && i.resultUrl);
  if (firstDone) {
    showComparison(firstDone.originalSrc, firstDone.resultUrl);
  }
}

async function processOneItem(item) {
  try {
    setItemStatus(item, "Loading…");
    setProgress("Processing");

    const img = item.originalImg || (await fileToImage(item.file));
    item.originalImg = img;
    item.originalSrc = img.src;

    const origEl = document.getElementById(`orig-${item.id}`);
    if (origEl) origEl.src = img.src;

    setItemStatus(item, "Removing…");

    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);

    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

    const config = detectWatermarkConfig(canvas.width, canvas.height);
    const position = calculateWatermarkPosition(canvas.width, canvas.height, config);
    const alphaMap = config.logoSize === 96 ? alpha96 : alpha48;

    removeWatermark(imageData, alphaMap, position);
    ctx.putImageData(imageData, 0, 0);

    const { mime, ext, quality } = getOutputSpec();
    const blob = await exportResultBlob({ canvas, imageData, mime, quality });
    if (!blob) throw new Error("Failed to export result image.");

    if (item.resultUrl && item.resultUrl.startsWith("blob:")) {
      URL.revokeObjectURL(item.resultUrl);
    }

    item.resultBlob = blob;
    item.resultUrl = URL.createObjectURL(blob);
    item.resultExt = ext;

    const resEl = document.getElementById(`res-${item.id}`);
    if (resEl) resEl.src = item.resultUrl;

    // Size info
    const sizeEl = document.getElementById(`size-${item.id}`);
    if (sizeEl) {
      const originalText = `Original: ${bytesToHuman(item.file.size)}`;
      const resultText = `Result: ${bytesToHuman(blob.size)}`;
      const qualityPct = Math.round((Number(quality ?? 1) || 1) * 100);
      const qualityText =
        mime === "image/png"
          ? qualityPct >= 100
            ? " (PNG lossless)"
            : ` (PNG ~${qualityPct}%)`
          : ` (${qualityPct}%)`;
      sizeEl.textContent = `${originalText} → ${resultText}${qualityText}`;
    }

    item.status = "completed";
    processedCount++;
    setItemStatus(item, "Done");

    // Download button
    const dlBtn = document.getElementById(`dl-${item.id}`);
    if (dlBtn) {
      dlBtn.disabled = false;
      const formatLabel = ext === "jpg" ? "JPEG" : ext === "webp" ? "WebP" : "PNG";
      dlBtn.textContent = `⬇ ${formatLabel}`;
      dlBtn.onclick = () => {
        const base = safeFileBaseName(item.name);
        downloadBlob(blob, `clean_${base}.${ext}`);
      };
    }

    // Compare button
    const cmpBtn = document.getElementById(`compare-${item.id}`);
    if (cmpBtn) {
      cmpBtn.disabled = false;
      cmpBtn.onclick = () => {
        showComparison(item.originalSrc, item.resultUrl);
        compareSection.scrollIntoView({ behavior: "smooth", block: "center" });
      };
    }

  } catch (err) {
    console.error(err);
    item.status = "error";
    failedCount++;
    setItemStatus(item, "Failed", "error");
    setStatus(`Some images failed.\n\n${explainError(err)}`, "error");
  } finally {
    setProgress("Processing");
    updateDownloadAllEnabled();
  }
}

/**
 * Re-process if user changes quality or format.
 */
async function reprocessCurrentBatch() {
  if (batchItems.length === 0) return;

  const outFormat = getSelectedFormat();
  const q = getSelectedQuality();
  if (outFormat === "png" && q < 1 && (!window.UPNG || typeof window.UPNG.encode !== "function")) {
    setStatus("PNG compression needs UPNG.js, but it didn't load. Refresh and try again.", "error");
    return;
  }

  downloadAllBtn.disabled = true;
  processedCount = 0;
  failedCount = 0;
  setProgress("Re-processing");

  batchItems.forEach((item) => {
    item.status = "queued";
    if (item.resultUrl && item.resultUrl.startsWith("blob:")) URL.revokeObjectURL(item.resultUrl);
    item.resultUrl = null;
    item.resultBlob = null;

    const resEl = document.getElementById(`res-${item.id}`);
    if (resEl) resEl.removeAttribute("src");

    const dlBtn = document.getElementById(`dl-${item.id}`);
    if (dlBtn) dlBtn.disabled = true;

    const cmpBtn = document.getElementById(`compare-${item.id}`);
    if (cmpBtn) cmpBtn.disabled = true;

    setItemStatus(item, "Queued");
  });

  const concurrency = 2;
  let cursor = 0;
  async function worker() {
    while (cursor < batchItems.length) {
      const item = batchItems[cursor++];
      await processOneItem(item);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));

  setProgress("Done");
  updateDownloadAllEnabled();

  // Update comparison
  const firstDone = batchItems.find(i => i.status === "completed" && i.originalSrc && i.resultUrl);
  if (firstDone && !compareSection.classList.contains("hidden")) {
    showComparison(firstDone.originalSrc, firstDone.resultUrl);
  }
}

async function downloadAllAsZip() {
  if (typeof window.JSZip === "undefined") {
    setStatus("JSZip failed to load. Please refresh and try again.", "error");
    return;
  }

  const completed = batchItems.filter((i) => i.status === "completed" && i.resultBlob);
  if (completed.length === 0) return;

  downloadAllBtn.disabled = true;
  setProgress("Zipping");

  try {
    const zip = new window.JSZip();
    completed.forEach((item) => {
      const base = safeFileBaseName(item.name);
      const ext = item.resultExt || "png";
      zip.file(`clean_${base}.${ext}`, item.resultBlob);
    });

    const zipBlob = await zip.generateAsync({ type: "blob" });
    downloadBlob(zipBlob, `gemini_cleaned_${Date.now()}.zip`);
    setStatus("✓ ZIP downloaded successfully.");
  } catch (err) {
    console.error(err);
    setStatus("Failed to create ZIP. Please try again.", "error");
  } finally {
    updateDownloadAllEnabled();
    setProgress("Done");
  }
}

// ---------------------------
// Clipboard Paste Support
// ---------------------------
document.addEventListener("paste", async (e) => {
  const clipboardItems = e.clipboardData?.items;
  if (!clipboardItems) return;

  const imageFiles = [];
  for (const item of clipboardItems) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        // Give pasted files a useful name
        const ext = file.type.split("/")[1] || "png";
        const namedFile = new File([file], `pasted_image_${Date.now()}.${ext}`, { type: file.type });
        imageFiles.push(namedFile);
      }
    }
  }

  if (imageFiles.length > 0) {
    e.preventDefault();
    setStatus("📋 Image pasted from clipboard!");
    await handleFiles(imageFiles);
  }
});

// ---------------------------
// Drag-and-drop + click upload
// ---------------------------
uploadArea.addEventListener("click", () => fileInput.click());

uploadArea.addEventListener("dragover", (e) => {
  e.preventDefault();
  uploadArea.classList.add("dragover");
});

uploadArea.addEventListener("dragleave", () => {
  uploadArea.classList.remove("dragover");
});

uploadArea.addEventListener("drop", (e) => {
  e.preventDefault();
  uploadArea.classList.remove("dragover");
  const files = Array.from(e.dataTransfer?.files || []);
  if (files.length) handleFiles(files);
});

// Keyboard accessibility
uploadArea.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fileInput.click();
  }
});

fileInput.addEventListener("change", () => {
  const files = Array.from(fileInput.files || []);
  if (files.length) handleFiles(files);
});

resetBtn.addEventListener("click", resetUI);
downloadAllBtn.addEventListener("click", downloadAllAsZip);
qualitySelect?.addEventListener("change", reprocessCurrentBatch);
formatRadios?.forEach((radio) => radio.addEventListener("change", reprocessCurrentBatch));

// Start clean
resetUI();
