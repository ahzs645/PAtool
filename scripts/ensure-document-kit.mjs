// Build the pinned document-kit package before PAtool consumes its dist exports.
// The kit keeps its own build tools and lockfile, outside PAtool's workspaces.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const kit = join(root, "vendor", "document-kit");
const lockPath = join(kit, "package-lock.json");
const buildStamp = join(kit, "dist", ".patool-build.json");
const installStamp = join(kit, "node_modules", ".patool-install.json");

if (!existsSync(join(kit, "package.json")) || !existsSync(lockPath)) {
  console.error(
    "vendor/document-kit is not initialized. From the repository root, run:\n\n" +
      "  git submodule update --init --recursive\n\n" +
      "Then run npm ci again.",
  );
  process.exit(1);
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error("PAtool's pinned build tools require Node 22.13 or newer. Use the current Node 22 or 24 LTS release.");
  process.exit(1);
}
if (process.argv.includes("--check")) process.exit(0);

function readStamp(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function hashFiles(paths) {
  const hash = createHash("sha256");
  function add(relative) {
    const path = join(kit, relative);
    hash.update(relative).update("\0");
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path).sort()) add(join(relative, name));
    } else {
      hash.update(readFileSync(path)).update("\0");
    }
  }
  for (const path of paths) add(path);
  return hash.digest("hex");
}

// Content hashes also catch a submodule rollback and source deletions. A stamp is
// written only after a successful build, so a partial build is retried.
const sourceHash = hashFiles([
  "src",
  "package.json",
  "package-lock.json",
  "vite.config.ts",
  "tsconfig.json",
  "tsconfig.build.json",
]);
const toolchain = `${process.platform}-${process.arch}-node${major}`;
const lockHash = hashFiles(["package.json", "package-lock.json"]);
// npm can rewrite dependencies inside a linked package during a root install
// while leaving the kit's private install stamp intact. Invalidate that stamp
// whenever the parent installation changes, even if its lock bytes are equal.
const rootInstallLock = join(root, "node_modules", ".package-lock.json");
const rootInstallStat = existsSync(rootInstallLock) ? statSync(rootInstallLock, { bigint: true }) : null;
const rootInstall = rootInstallStat
  ? `${rootInstallStat.ino}-${rootInstallStat.mtimeNs}-${rootInstallStat.size}`
  : null;
const requiredEntries = [
  "index.js",
  "docx.js",
  "html.js",
  "types/index.d.ts",
  "types/docx/index.d.ts",
  "types/html/index.d.ts",
];
const built = readStamp(buildStamp);
const installed = readStamp(installStamp);
const toolsReady = installed?.lockHash === lockHash && installed?.toolchain === toolchain
  && installed?.rootInstall === rootInstall
  && existsSync(join(kit, "node_modules", ".package-lock.json"));
if (toolsReady && built?.sourceHash === sourceHash && built?.toolchain === toolchain
  && requiredEntries.every((entry) => existsSync(join(kit, "dist", entry)))) {
  process.exit(0);
}

// npm_execpath is set by npm scripts and avoids PATH/platform ambiguity.
const npm = (args) => process.env.npm_execpath
  ? execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd: kit, stdio: "inherit" })
  : execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", args, { cwd: kit, stdio: "inherit" });

try {
  if (!toolsReady) {
    console.log("Installing document-kit's pinned build dependencies...");
    npm(["ci", "--include=dev", "--no-audit", "--no-fund"]);
    writeFileSync(installStamp, JSON.stringify({ lockHash, toolchain, rootInstall }));
  }
  console.log("Building document-kit...");
  npm(["run", "build"]);
  writeFileSync(buildStamp, JSON.stringify({ sourceHash, toolchain }));
} catch (error) {
  console.error(
    "Could not prepare document-kit. To inspect the build directly, run:\n\n" +
      "  npm --prefix vendor/document-kit ci --include=dev\n" +
      "  npm --prefix vendor/document-kit run build\n",
  );
  process.exit(typeof error.status === "number" ? error.status || 1 : 1);
}
