import { put } from "@vercel/blob";

const ALLOWED_IMAGE_TYPES: Record<string, string> = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/avif": "avif",
};

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isAssetStorageConfigured(): boolean {
  return Boolean(String(process.env.BLOB_READ_WRITE_TOKEN || "").trim());
}

function sanitizeSegment(raw: string, fallback = "asset"): string {
  const clean = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return clean && SLUG_RE.test(clean) ? clean : fallback;
}

export async function uploadCardAssetBlob(params: {
  collectionId: string;
  filename: string;
  contentType: string;
  data: Uint8Array | Buffer;
  folder?: "cards" | "packs" | "banners";
}): Promise<{ url: string; pathname: string; provider: "vercel_blob" }> {
  const token = String(process.env.BLOB_READ_WRITE_TOKEN || "").trim();
  if (!token) {
    throw new Error(
      "BLOB_READ_WRITE_TOKEN is not configured. Connect Vercel Blob (or set BLOB_READ_WRITE_TOKEN) to upload card assets via API.",
    );
  }

  const normalizedMime = String(params.contentType || "").trim().toLowerCase();
  const ext = ALLOWED_IMAGE_TYPES[normalizedMime];
  if (!ext) {
    throw new Error(
      `Unsupported contentType "${params.contentType}". Allowed: ${Object.keys(ALLOWED_IMAGE_TYPES).join(", ")}.`,
    );
  }

  if (!params.data || params.data.byteLength === 0) {
    throw new Error("Image payload is empty.");
  }
  if (params.data.byteLength > MAX_UPLOAD_BYTES) {
    throw new Error(`Image exceeds maximum upload size of ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`);
  }

  const colSlug = sanitizeSegment(params.collectionId, "misc");
  const rawBase = String(params.filename || "card")
    .split(/[/\\]/)
    .pop()!
    .replace(/\.[a-z0-9]+$/i, "");
  const fileSlug = sanitizeSegment(rawBase, "card");
  const folder = params.folder ?? "cards";
  const pathname =
    folder === "cards"
      ? `cards/${colSlug}/${fileSlug}.${ext}`
      : `${folder}/${colSlug}-${fileSlug}.${ext}`;

  const blob = await put(pathname, Buffer.from(params.data), {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: normalizedMime,
    token,
  });

  return {
    url: blob.url,
    pathname: blob.pathname,
    provider: "vercel_blob",
  };
}
