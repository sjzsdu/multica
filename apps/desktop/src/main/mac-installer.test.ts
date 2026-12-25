// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  net: { fetch: vi.fn() },
  shell: { openPath: vi.fn() },
}));

import {
  parseAppUpdateConfig,
  resolveMacInstallerAsset,
} from "./mac-installer";

describe("parseAppUpdateConfig", () => {
  it("reads the flat keys electron-builder writes", () => {
    const raw = [
      "owner: sjzsdu",
      "repo: multica",
      "provider: github",
      "releaseType: release",
      "updaterCacheDirName: '@multicadesktop-updater'",
    ].join("\n");

    expect(parseAppUpdateConfig(raw)).toEqual({
      owner: "sjzsdu",
      repo: "multica",
      updaterCacheDirName: "@multicadesktop-updater",
    });
  });

  it("ignores indented and comment lines", () => {
    const raw = [
      "# generated",
      "owner: someone",
      "  nested: ignored",
      "repo: repo-name",
    ].join("\n");

    expect(parseAppUpdateConfig(raw)).toEqual({
      owner: "someone",
      repo: "repo-name",
      updaterCacheDirName: undefined,
    });
  });
});

describe("resolveMacInstallerAsset", () => {
  const repo = { owner: "sjzsdu", repo: "multica" };

  it("picks the dmg and resolves it against the release tag", () => {
    expect(
      resolveMacInstallerAsset(
        {
          version: "10.14.3",
          tag: "v10.14.3",
          files: [
            {
              url: "multica-desktop-10.14.3-mac-arm64.zip",
              sha512: "zip-hash",
              size: 1,
            },
            {
              url: "multica-desktop-10.14.3-mac-arm64.dmg",
              sha512: "dmg-hash",
              size: 2,
            },
          ],
        },
        repo,
      ),
    ).toEqual({
      fileName: "multica-desktop-10.14.3-mac-arm64.dmg",
      url: "https://github.com/sjzsdu/multica/releases/download/v10.14.3/multica-desktop-10.14.3-mac-arm64.dmg",
      sha512: "dmg-hash",
      size: 2,
    });
  });

  it("keeps an already absolute dmg url", () => {
    expect(
      resolveMacInstallerAsset(
        {
          version: "1.0.0",
          tag: "v1.0.0",
          files: [{ url: "https://example.test/Multica.dmg" }],
        },
        repo,
      ).url,
    ).toBe("https://example.test/Multica.dmg");
  });

  it("falls back to the version when no tag is present", () => {
    expect(
      resolveMacInstallerAsset(
        { version: "1.2.3", files: [{ url: "Multica.dmg" }] },
        repo,
      ).url,
    ).toBe(
      "https://github.com/sjzsdu/multica/releases/download/v1.2.3/Multica.dmg",
    );
  });

  it("rejects metadata without a dmg", () => {
    expect(() =>
      resolveMacInstallerAsset(
        { version: "1.0.0", files: [{ url: "Multica.zip" }] },
        repo,
      ),
    ).toThrow("no .dmg asset");
  });
});
