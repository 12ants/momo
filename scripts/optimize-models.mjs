#!/usr/bin/env node
/**
 * Non-intrusive GLB auto-optimizer.
 *
 * Applies lossless EXT_meshopt_compression, UINT32->UINT16 index downcasting,
 * and redundant metadata stripping via src/optimizer.js without altering
 * geometry topology, textures, materials, rigs, or animations.
 *
 * Skips files that are already Draco/Meshopt compressed or do not shrink
 * meaningfully. Writes atomically via a temporary file.
 *
 * Usage:
 *   node scripts/optimize-models.mjs [--dry-run] [--quantize] [--min-savings=5] [paths...]
 */
import { existsSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { compressGLBBuffer } from "../src/optimizer.js";

const GLB_MAGIC = 0x46546c67; // "glTF"
const JSON_CHUNK = 0x4e4f534a; // "JSON"

const args = process.argv.slice(2);
let dryRun = false;
let quantize = false;
let minSavingsPct = 5;
const targets = [];

for (const arg of args) {
  if (arg === "--dry-run") {
    dryRun = true;
  } else if (arg === "--quantize") {
    quantize = true;
  } else if (arg.startsWith("--min-savings=")) {
    const val = Number(arg.slice("--min-savings=".length));
    if (!Number.isNaN(val) && val >= 0) minSavingsPct = val;
  } else if (arg === "-h" || arg === "--help") {
    console.log(
      [
        "Usage: node scripts/optimize-models.mjs [options] [paths...]",
        "",
        "Options:",
        "  --dry-run          Report potential savings without modifying files",
        "  --quantize         Enable KHR_mesh_quantization / attribute filtering",
        "  --min-savings=<N>  Minimum percent size reduction to overwrite (default: 5)",
        "  -h, --help         Show this help",
      ].join("\n"),
    );
    process.exit(0);
  } else {
    targets.push(arg);
  }
}

const ROOT = process.cwd();
const scanRoots = targets.length ? targets.map((t) => resolve(ROOT, t)) : [join(ROOT, "models")];

function collectGlbs(entryPath, out) {
  if (!existsSync(entryPath)) return;
  const st = statSync(entryPath);
  if (st.isFile()) {
    if (entryPath.toLowerCase().endsWith(".glb")) out.push(entryPath);
    return;
  }
  if (!st.isDirectory()) return;
  for (const ent of readdirSync(entryPath, { withFileTypes: true })) {
    collectGlbs(join(entryPath, ent.name), out);
  }
}

function readGlbJson(buf) {
  if (buf.byteLength < 20) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) return null;
  if (view.getUint32(4, true) !== 2) return null;
  const chunkLen = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== JSON_CHUNK || 20 + chunkLen > buf.byteLength) return null;
  const jsonText = new TextDecoder().decode(buf.subarray(20, 20 + chunkLen));
  return JSON.parse(jsonText);
}

function fmtBytes(n) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

const files = [];
for (const r of scanRoots) collectGlbs(r, files);
files.sort((a, b) => a.localeCompare(b));

if (!files.length) {
  console.log("No .glb files found.");
  process.exit(0);
}

let optimized = 0;
let skippedCompressed = 0;
let skippedSmall = 0;
let failed = 0;
let totalBefore = 0;
let totalAfter = 0;

for (const full of files) {
  const rel = relative(ROOT, full).replace(/\\/g, "/");
  let raw;
  try {
    raw = readFileSync(full);
  } catch (err) {
    console.error(`✗ ${rel}: read failed (${err.message})`);
    failed++;
    continue;
  }

  let json;
  try {
    json = readGlbJson(raw);
  } catch {
    json = null;
  }

  if (!json) {
    console.error(`✗ ${rel}: invalid GLB header`);
    failed++;
    continue;
  }

  const used = new Set([...(json.extensionsUsed || []), ...(json.extensionsRequired || [])]);
  if (used.has("KHR_draco_mesh_compression") || used.has("EXT_meshopt_compression")) {
    skippedCompressed++;
    continue;
  }

  // Skip multi-buffer or external-URI GLBs to avoid intrusive layout changes
  if (!Array.isArray(json.buffers) || json.buffers.length !== 1 || json.buffers[0]?.uri) {
    skippedSmall++;
    continue;
  }

  const origSize = raw.byteLength;
  totalBefore += origSize;

  try {
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const outAb = await compressGLBBuffer(ab, { quantize });
    const outBuf = Buffer.from(outAb);

    // Sanity check output GLB before writing
    const checkJson = readGlbJson(outBuf);
    if (!checkJson) throw new Error("Output GLB failed header validation");

    const saved = origSize - outBuf.byteLength;
    const savedPct = (saved / origSize) * 100;

    if (saved < 1024 || savedPct < minSavingsPct) {
      skippedSmall++;
      totalAfter += origSize;
      continue;
    }

    totalAfter += outBuf.byteLength;
    optimized++;

    const tag = dryRun ? "[dry-run]" : "✓";
    console.log(
      `${tag} ${rel}: ${fmtBytes(origSize)} -> ${fmtBytes(outBuf.byteLength)} (-${savedPct.toFixed(1)}%)`,
    );

    if (!dryRun) {
      const tmp = join(dirname(full), `.tmp-${process.pid}-${Date.now()}.glb`);
      try {
        writeFileSync(tmp, outBuf);
        renameSync(tmp, full);
      } catch (writeErr) {
        if (existsSync(tmp)) unlinkSync(tmp);
        throw writeErr;
      }
    }
  } catch (err) {
    console.error(`✗ ${rel}: ${err.message.split("\n")[0]}`);
    totalAfter += origSize;
    failed++;
  }
}

const totalSaved = totalBefore - totalAfter;
console.log(
  `\nSummary: ${optimized} optimized, ${skippedCompressed} already compressed, ${skippedSmall} unchanged, ${failed} failed` +
    (totalSaved > 0 ? ` (saved ${fmtBytes(totalSaved)})` : ""),
);

if (failed > 0) process.exitCode = 1;
