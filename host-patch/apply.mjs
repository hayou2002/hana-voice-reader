import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = process.argv[2];
const backupDir = process.argv[3];

if (!root || !backupDir) {
  throw new Error(
    "usage: node host-patch/apply.mjs <hana-server-version-dir> <backup-dir>",
  );
}

const rootPath = path.resolve(root);
const version = path.basename(rootPath);
const bundlePath = path.join(rootPath, "bundle", "index.js");
const appHostPath = path.join(rootPath, "app-host-entry.js");

for (const file of [bundlePath, appHostPath]) {
  if (!fs.existsSync(file)) throw new Error(`missing expected file: ${file}`);
}

const DESCRIPTOR_ORIGINAL = '  "capabilities",\n  "models"';
const DESCRIPTOR_PATCHED = '  "capabilities",\n  "speech",\n  "models"';

function hash(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function replaceOnce(text, from, to, label) {
  const count = text.split(from).length - 1;
  if (count !== 1) {
    throw new Error(`${label}: expected exactly one match, found ${count}`);
  }
  return text.replace(from, to);
}

function patchDescriptor(text, label) {
  if (text.split(DESCRIPTOR_PATCHED).length - 1 === 1) {
    return { text, changed: false };
  }
  const count = text.split(DESCRIPTOR_ORIGINAL).length - 1;
  if (count !== 1) {
    throw new Error(
      `${label}: descriptor is neither pristine nor patched (expected one "${DESCRIPTOR_ORIGINAL.replace(/\n/g, "\\n")}", found ${count}). Restore the backup and retry.`,
    );
  }
  return { text: text.replace(DESCRIPTOR_ORIGINAL, DESCRIPTOR_PATCHED), changed: true };
}

function ensureBackup(file, backup) {
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
}

function writeChecked(file, text) {
  const temp = `${file}.patch-${process.pid}.tmp.js`;
  fs.writeFileSync(temp, text, "utf8");
  try {
    execFileSync(process.execPath, ["--check", temp], { stdio: "pipe" });
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw new Error(`syntax check failed for ${file}: ${error.message}`);
  }
}

const oldCapabilityCheck =
  '    if (typeof r.adapter?.synthesizeStream != "function")\n' +
  '      throw new Error(`Speech adapter "${r.protocolId}" does not support direct streaming`);';

const newCapabilityCheck =
  '    const hasDirectSpeechStream = typeof r.adapter?.synthesizeStream == "function";\n' +
  '    const hasSpeechSubmitFallback = typeof r.adapter?.submit == "function" && r.adapter?.speech?.supportsStreaming === !0;\n' +
  '    if (!hasDirectSpeechStream && !hasSpeechSubmitFallback)\n' +
  '      throw new Error(`Speech adapter "${r.protocolId}" does not support direct streaming`);';

const oldCall =
  '      const h = e.signal && u?.signal ? AbortSignal.any([e.signal, u.signal]) : e.signal ?? u?.signal, p = await r.adapter.synthesizeStream(\n' +
  '        {\n' +
  '          text: e.text ?? e.prompt,\n' +
  '          providerId: r.providerId,\n' +
  '          credentialProviderId: r.credentialProviderId,\n' +
  '          modelId: r.modelId,\n' +
  '          voice: c,\n' +
  '          speed: l,\n' +
  '          format: d,\n' +
  '          ...o ? { providerSettings: o } : {},\n' +
  '          ...h ? { signal: h } : {}\n' +
  '        },\n' +
  '        f ? { credentials: f, log: this._log, attempt: { signal: h } } : { bus: this._bus, log: this._log, attempt: { signal: h } }\n' +
  '      ), m = p.events;';

const newCall =
  '      const h = e.signal && u?.signal ? AbortSignal.any([e.signal, u.signal]) : e.signal ?? u?.signal;\n' +
  '      let p;\n' +
  '      if (hasDirectSpeechStream) {\n' +
  '        p = await r.adapter.synthesizeStream(\n' +
  '          {\n' +
  '            text: e.text ?? e.prompt,\n' +
  '            providerId: r.providerId,\n' +
  '            credentialProviderId: r.credentialProviderId,\n' +
  '            modelId: r.modelId,\n' +
  '            voice: c,\n' +
  '            speed: l,\n' +
  '            format: d,\n' +
  '            ...o ? { providerSettings: o } : {},\n' +
  '            ...h ? { signal: h } : {}\n' +
  '          },\n' +
  '          f ? { credentials: f, log: this._log, attempt: { signal: h } } : { bus: this._bus, log: this._log, attempt: { signal: h } }\n' +
  '        );\n' +
  '      } else {\n' +
  '        const fallbackCtx = this._submitContextForAdapter(r.adapter, {\n' +
  '          credentials: f,\n' +
  '          attempt: { signal: h }\n' +
  '        });\n' +
  '        const result = await r.adapter.submit(\n' +
  '          {\n' +
  '            text: e.text ?? e.prompt,\n' +
  '            providerId: r.providerId,\n' +
  '            credentialProviderId: r.credentialProviderId,\n' +
  '            modelId: r.modelId,\n' +
  '            voice: c,\n' +
  '            speed: l,\n' +
  '            format: d,\n' +
  '            ...o ? { providerSettings: o } : {},\n' +
  '            ...h ? { signal: h } : {}\n' +
  '          },\n' +
  '          fallbackCtx\n' +
  '        );\n' +
  '        const fileName = Array.isArray(result?.files) && result.files.length > 0 ? String(result.files[0]) : "";\n' +
  '        if (!fileName) throw new Error(`Speech adapter "${r.protocolId}" returned no audio file`);\n' +
  '        const generatedDir = fallbackCtx.generatedDir || this._generatedDir;\n' +
  '        const filePath = B.isAbsolute(fileName) ? fileName : B.join(generatedDir, fileName);\n' +
  '        const bytes = Q.readFileSync(filePath);\n' +
  '        const ext = B.extname(filePath).slice(1).toLowerCase();\n' +
  '        const fallbackFormat = ext === "wav" ? "wav" : ext === "ogg" ? "ogg" : ext === "flac" ? "flac" : "mp3";\n' +
  '        const wavSampleRate = fallbackFormat === "wav" && bytes.byteLength >= 28 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE" ? bytes.readUInt32LE(24) : 0;\n' +
  '        const fallbackSampleRate = fallbackFormat === "wav" ? (wavSampleRate > 0 ? wavSampleRate : 24e3) : void 0;\n' +
  '        p = {\n' +
  '          format: fallbackFormat,\n' +
  '          ...fallbackSampleRate ? { sampleRate: fallbackSampleRate } : {},\n' +
  '          events: (async function* () {\n' +
  '            yield {\n' +
  '              type: "start",\n' +
  '              format: fallbackFormat,\n' +
  '              ...fallbackSampleRate ? { sampleRate: fallbackSampleRate } : {}\n' +
  '            };\n' +
  '            for (let offset = 0; offset < bytes.byteLength; offset += 64 * 1024) {\n' +
  '              yield { type: "audio", chunk: bytes.subarray(offset, Math.min(offset + 64 * 1024, bytes.byteLength)) };\n' +
  '            }\n' +
  '            yield { type: "done", requestId: null, usage: null };\n' +
  '          })()\n' +
  '        };\n' +
  '      }\n' +
  '      const m = p.events;';

const oldPreview =
  '        const _ = await l.synthesizeSpeechStream({\n' +
  '          provider: d,\n' +
  '          model: u,\n' +
  '          voice: f,\n' +
  '          text: h,\n' +
  '          format: "mp3",\n' +
  '          ...p ? { signal: p } : {}\n' +
  '        }), v = [];';

const newPreview =
  '        const _ = await l.synthesizeSpeechStream({\n' +
  '          provider: d,\n' +
  '          model: u,\n' +
  '          voice: f,\n' +
  '          text: h,\n' +
  '          preferFormats: ["mp3", "wav", "pcm", "ogg"],\n' +
  '          ...p ? { signal: p } : {}\n' +
  '        }), v = [];';

const bundleSource = fs.readFileSync(bundlePath, "utf8");
const appHostSource = fs.readFileSync(appHostPath, "utf8");

const bundleAlreadyPatched =
  bundleSource.includes("hasSpeechSubmitFallback") &&
  bundleSource.includes('preferFormats: ["mp3", "wav", "pcm", "ogg"]') &&
  bundleSource.includes(DESCRIPTOR_PATCHED);

const appHostAlreadyPatched = appHostSource.includes(DESCRIPTOR_PATCHED);

if (!bundleAlreadyPatched && bundleSource.includes("hasSpeechSubmitFallback")) {
  throw new Error("bundle/index.js is partially patched; restore its backup first");
}

let bundlePatched = bundleSource;
let appHostPatched = appHostSource;

if (!bundleAlreadyPatched) {
  bundlePatched = patchDescriptor(bundlePatched, "bundle descriptor").text;
  bundlePatched = replaceOnce(
    bundlePatched,
    oldCapabilityCheck,
    newCapabilityCheck,
    "streaming capability check",
  );
  bundlePatched = replaceOnce(bundlePatched, oldCall, newCall, "synthesizeSpeechStream call");
  bundlePatched = replaceOnce(bundlePatched, oldPreview, newPreview, "speech preview format");
}

if (!appHostAlreadyPatched) {
  appHostPatched = patchDescriptor(appHostPatched, "app-host descriptor").text;
}

ensureBackup(bundlePath, path.join(backupDir, `index.${version}.before-patch.js`));
ensureBackup(appHostPath, path.join(backupDir, `app-host-entry.${version}.before-patch.js`));

if (!bundleAlreadyPatched) writeChecked(bundlePath, bundlePatched);
if (!appHostAlreadyPatched) writeChecked(appHostPath, appHostPatched);

const recordPath = path.join(backupDir, `patch-record-${version}.json`);
fs.writeFileSync(
  recordPath,
  JSON.stringify(
    {
      root: rootPath,
      version,
      bundle: {
        path: bundlePath,
        before: hash(bundleSource),
        after: hash(bundlePatched),
        changed: !bundleAlreadyPatched,
        backup: path.join(backupDir, `index.${version}.before-patch.js`),
      },
      appHost: {
        path: appHostPath,
        before: hash(appHostSource),
        after: hash(appHostPatched),
        changed: !appHostAlreadyPatched,
        backup: path.join(backupDir, `app-host-entry.${version}.before-patch.js`),
      },
      patchedAt: new Date().toISOString(),
    },
    null,
    2,
  ),
  "utf8",
);

console.log(
  JSON.stringify(
    {
      ok: true,
      bundle: bundleAlreadyPatched
        ? "already patched"
        : { before: hash(bundleSource), after: hash(bundlePatched) },
      appHost: appHostAlreadyPatched
        ? "already patched"
        : { before: hash(appHostSource), after: hash(appHostPatched) },
      record: recordPath,
    },
    null,
    2,
  ),
);
