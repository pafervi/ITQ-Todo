// Images attached to project log entries.
//
// They are stored inside the entry as data URLs (entry.images = ["data:image/..."]),
// so they travel with the IndexedDB record and with the .wtdb backup without any
// new store or migration. To keep the backup small every image is scaled down and
// recompressed before it is saved.
//
// The pure helpers (fitSize, isDataUrl, dataUrlBytes, sanitizeImages) have no DOM
// access and are unit-tested. compressImageFile is the only function that needs a
// browser (canvas).

export const MAX_EDGE = 1200; // longest side in px after scaling
export const QUALITY = 0.82; // WebP/JPEG quality
export const MAX_IMAGES_PER_ENTRY = 6;
export const MAX_DATA_URL_BYTES = 600 * 1024; // hard cap per stored image
const IMAGE_DATA_URL = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/;

// Scale (width, height) so the longest side is at most maxEdge. Never upscales.
export function fitSize(width, height, maxEdge) {
  let limit = maxEdge || MAX_EDGE;
  let w = Math.max(1, Math.round(width || 0));
  let h = Math.max(1, Math.round(height || 0));
  let longest = Math.max(w, h);
  if (longest <= limit) return { width: w, height: h };
  let ratio = limit / longest;
  return { width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)) };
}

export function isDataUrl(value) {
  return typeof value === "string" && IMAGE_DATA_URL.test(value);
}

// Approximate decoded size of a base64 data URL.
export function dataUrlBytes(dataUrl) {
  if (typeof dataUrl !== "string") return 0;
  let comma = dataUrl.indexOf(",");
  if (comma < 0) return 0;
  let b64 = dataUrl.slice(comma + 1);
  let padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

// Keeps only valid image data URLs that fit the limits. Used on everything that
// enters an entry from outside (paste, file picker, inbox JSON).
export function sanitizeImages(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => isDataUrl(item) && dataUrlBytes(item) <= MAX_DATA_URL_BYTES)
    .slice(0, MAX_IMAGES_PER_ENTRY);
}

function loadBitmap(file) {
  if (typeof createImageBitmap === "function") return createImageBitmap(file);
  return new Promise((resolve, reject) => {
    let url = URL.createObjectURL(file);
    let img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("unreadable-image"));
    };
    img.src = url;
  });
}

// Browser only. Resolves to a data URL (WebP, or JPEG where WebP is not
// available) scaled to MAX_EDGE. Rejects with Error("not-an-image") or
// Error("too-large") so the caller can show a message.
export async function compressImageFile(file) {
  if (!file || !/^image\//.test(file.type || "")) throw new Error("not-an-image");
  let bitmap = await loadBitmap(file);
  let size = fitSize(bitmap.width || bitmap.naturalWidth, bitmap.height || bitmap.naturalHeight, MAX_EDGE);
  let canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  let ctx = canvas.getContext("2d");
  // Flatten transparency on white so JPEG does not turn it black.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.drawImage(bitmap, 0, 0, size.width, size.height);
  if (typeof bitmap.close === "function") bitmap.close();
  let out = canvas.toDataURL("image/webp", QUALITY);
  if (!out.startsWith("data:image/webp")) out = canvas.toDataURL("image/jpeg", QUALITY);
  if (dataUrlBytes(out) > MAX_DATA_URL_BYTES) {
    // Very detailed screenshot: one more pass at lower quality before giving up.
    out = canvas.toDataURL(out.startsWith("data:image/webp") ? "image/webp" : "image/jpeg", 0.6);
    if (dataUrlBytes(out) > MAX_DATA_URL_BYTES) throw new Error("too-large");
  }
  return out;
}

export default {
  MAX_EDGE,
  QUALITY,
  MAX_IMAGES_PER_ENTRY,
  MAX_DATA_URL_BYTES,
  fitSize,
  isDataUrl,
  dataUrlBytes,
  sanitizeImages,
  compressImageFile,
};
