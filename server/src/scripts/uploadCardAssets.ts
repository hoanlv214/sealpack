import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { CONFIG, REPO_ROOT } from "../config.js";
import { isAssetStorageConfigured, uploadCardAssetBlob } from "../services/assetStorage.js";

function parseArgs(argv: string[]) {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function convertToWebpWithPythonOrFfmpeg(
  inputPath: string,
  outputPath: string,
  maxWidth: number,
  quality: number,
): void {
  const py = spawnSync(
    "python",
    [
      "-c",
      `import sys; from PIL import Image; im = Image.open(sys.argv[1]); w, h = im.size; mw = int(sys.argv[3]); im = im.resize((mw, round(h * mw / w)), Image.Resampling.LANCZOS) if w > mw else im; im = im.convert('RGBA') if im.mode not in ('RGB', 'RGBA') else im; im.save(sys.argv[2], format='WEBP', quality=int(sys.argv[4]), method=6)`,
      inputPath,
      outputPath,
      String(maxWidth),
      String(quality),
    ],
    { encoding: "utf8" },
  );
  if (py.status === 0) return;

  const ff = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      inputPath,
      "-vf",
      `scale='min(${maxWidth},iw)':-1`,
      "-c:v",
      "libwebp",
      "-quality",
      String(quality),
      outputPath,
    ],
    { encoding: "utf8" },
  );
  if (ff.status === 0) return;

  throw new Error(
    `Failed to convert ${inputPath} to WebP. Ensure Python Pillow or ffmpeg is installed.\nPython stderr: ${py.stderr}\nffmpeg stderr: ${ff.stderr}`,
  );
}

async function main() {
  // Reference CONFIG so .env/.env.local is loaded
  void CONFIG.publicApiBaseUrl;

  const args = parseArgs(process.argv.slice(2));
  const srcDirRaw = String(args.dir || "").trim();
  const collection = String(args.collection || "").trim().toLowerCase();
  const maxWidth = Number(args["max-width"] || 768);
  const quality = Number(args.quality || 82);
  const shouldUpload = Boolean(args.upload);

  if (!srcDirRaw || !collection) {
    console.error(
      "Usage: bun run server/src/scripts/uploadCardAssets.ts --dir <folder> --collection <slug> [--max-width 768] [--quality 82] [--upload]",
    );
    process.exit(1);
  }
  if (!/^[a-z0-9][a-z0-9_-]{1,47}$/.test(collection)) {
    console.error(`Invalid --collection slug "${collection}". Use lowercase alphanumeric, '-' or '_'.`);
    process.exit(1);
  }

  const srcDir = resolve(process.cwd(), srcDirRaw);
  if (!existsSync(srcDir)) {
    console.error(`Source directory does not exist: ${srcDir}`);
    process.exit(1);
  }

  const entries = readdirSync(srcDir).filter((f) =>
    [".png", ".jpg", ".jpeg", ".webp"].includes(extname(f).toLowerCase()),
  );
  if (entries.length === 0) {
    console.error(`No supported images (.png/.jpg/.jpeg/.webp) found in ${srcDir}`);
    process.exit(1);
  }

  if (shouldUpload && !isAssetStorageConfigured()) {
    console.error("BLOB_READ_WRITE_TOKEN is missing; cannot run with --upload.");
    process.exit(1);
  }

  const outDir = shouldUpload
    ? resolve(REPO_ROOT, ".tmp-webp-upload", collection)
    : resolve(REPO_ROOT, "web", "public", "cards", collection);
  mkdirSync(outDir, { recursive: true });

  const urlMap: Record<string, string> = {};
  for (const file of entries.sort()) {
    const stem = basename(file, extname(file))
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const inputPath = join(srcDir, file);
    const outPath = join(outDir, `${stem}.webp`);
    convertToWebpWithPythonOrFfmpeg(inputPath, outPath, maxWidth, quality);

    if (shouldUpload) {
      const buf = readFileSync(outPath);
      const uploaded = await uploadCardAssetBlob({
        collectionId: collection,
        filename: `${stem}.webp`,
        contentType: "image/webp",
        data: buf,
        folder: "cards",
      });
      urlMap[file] = uploaded.url;
    } else {
      urlMap[file] = `/cards/${collection}/${stem}.webp`;
    }
  }

  if (shouldUpload) {
    rmSync(resolve(REPO_ROOT, ".tmp-webp-upload"), { recursive: true, force: true });
  }

  console.log(JSON.stringify({ ok: true, collection, uploadedToBlob: shouldUpload, assets: urlMap }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
