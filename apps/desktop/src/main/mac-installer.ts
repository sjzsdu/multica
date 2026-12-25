import { net, shell } from "electron";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

// macOS builds in this repository are ad-hoc signed, so Squirrel.Mac refuses
// to apply electron-updater's downloaded zip: it validates the new bundle
// against the running app's cdhash-bound designated requirement, which can
// never match a different build. The installer flow therefore downloads the
// release DMG itself and opens it, so the user finishes by dragging Multica
// into Applications.

export interface AppUpdateConfig {
  owner: string;
  repo: string;
  updaterCacheDirName?: string;
}

export interface MacInstallerAsset {
  fileName: string;
  url: string;
  sha512?: string;
  size?: number;
}

export interface UpdateFileLike {
  url: string;
  sha512?: string;
  size?: number;
}

export interface UpdateInfoLike {
  version: string;
  tag?: string;
  files?: readonly UpdateFileLike[];
  releaseNotes?: unknown;
}

export interface DownloadMacInstallerOptions {
  destDir: string;
  onProgress?: (percent: number) => void;
}

export function parseAppUpdateConfig(raw: string): Partial<AppUpdateConfig> {
  // electron-builder writes a flat `key: value` file. Only top-level keys are
  // read here; nested provider blocks are not part of that generated shape.
  const values = new Map<string, string>();
  for (const line of raw.split("\n")) {
    if (!line || line.startsWith(" ") || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z0-9_]+):\s*(.*?)\s*$/);
    if (!match?.[2]) continue;
    values.set(match[1], match[2].replace(/^["']|["']$/g, ""));
  }
  return {
    owner: values.get("owner"),
    repo: values.get("repo"),
    updaterCacheDirName: values.get("updaterCacheDirName"),
  };
}

export async function readAppUpdateConfig(
  resourcesPath: string,
): Promise<AppUpdateConfig | null> {
  try {
    const raw = await readFile(join(resourcesPath, "app-update.yml"), "utf-8");
    const parsed = parseAppUpdateConfig(raw);
    if (!parsed.owner || !parsed.repo) return null;
    return {
      owner: parsed.owner,
      repo: parsed.repo,
      updaterCacheDirName: parsed.updaterCacheDirName,
    };
  } catch {
    return null;
  }
}

export function resolveMacInstallerAsset(
  info: UpdateInfoLike,
  repo: Pick<AppUpdateConfig, "owner" | "repo">,
): MacInstallerAsset {
  const dmg = (info.files ?? []).find((file) => /\.dmg$/i.test(file.url));
  if (!dmg) {
    throw new Error("update metadata has no .dmg asset");
  }
  const fileName = dmg.url.split("/").pop() ?? "";
  if (!fileName) {
    throw new Error("update metadata has an empty .dmg asset name");
  }
  // The channel file lists asset names relative to the release. Resolve them
  // against the same GitHub release the metadata came from.
  const url = /^https?:\/\//i.test(dmg.url)
    ? dmg.url
    : `https://github.com/${repo.owner}/${repo.repo}/releases/download/${
        info.tag ?? `v${info.version}`
      }/${fileName}`;
  return { fileName, url, sha512: dmg.sha512, size: dmg.size };
}

async function existingSize(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size;
  } catch {
    return null;
  }
}

async function sha512Base64(path: string): Promise<string> {
  const hash = createHash("sha512");
  await pipeline(createReadStream(path), hash);
  return hash.digest("base64");
}

export async function downloadMacInstaller(
  asset: MacInstallerAsset,
  options: DownloadMacInstallerOptions,
): Promise<string> {
  const dest = join(options.destDir, asset.fileName);
  const existing = await existingSize(dest);
  if (existing !== null && (asset.size === undefined || existing === asset.size)) {
    if (!asset.sha512 || (await sha512Base64(dest)) === asset.sha512.trim()) {
      return dest;
    }
  }

  await mkdir(options.destDir, { recursive: true });
  const partial = `${dest}.part`;
  const response = await net.fetch(asset.url, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(
      `installer download failed: ${response.status} ${response.statusText}`,
    );
  }

  const total =
    Number(response.headers.get("content-length")) || asset.size || 0;
  let received = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (total > 0) {
        options.onProgress?.(
          Math.min(100, Math.round((received / total) * 100)),
        );
      }
      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(
        response.body as Parameters<typeof Readable.fromWeb>[0],
      ),
      counter,
      createWriteStream(partial),
    );
    if (asset.sha512 && (await sha512Base64(partial)) !== asset.sha512.trim()) {
      throw new Error("installer download checksum mismatch");
    }
    await rename(partial, dest);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }

  return dest;
}

export async function openMacInstaller(path: string): Promise<string> {
  return shell.openPath(path);
}

// electron-updater's Squirrel cache holds a zip this build can never install.
// Remove it so the banner does not keep advertising an update that only the
// DMG flow can finish.
export async function removeLegacySquirrelCache(
  cacheRoot: string,
  cacheDirName: string,
): Promise<void> {
  await rm(join(cacheRoot, cacheDirName), { recursive: true, force: true });
}
