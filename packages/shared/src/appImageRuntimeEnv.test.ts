import { describe, expect, it } from "vitest";

import { stripAppImageRuntimeEnv } from "./appImageRuntimeEnv";

const appDir = "/tmp/.mount_PiedPiXXXX";
const systemLibraryPath = "/home/ada/lib:/home/ada/.local/lib";

function strip(libraryPath: string, appDirValue = appDir) {
  return stripAppImageRuntimeEnv({
    APPIMAGE: "/home/ada/Pied-Piper.AppImage",
    APPDIR: appDirValue,
    ARGV0: "/home/ada/Pied-Piper.AppImage",
    OWD: "/home/ada",
    PATH: `${appDir}:${appDir}/usr/sbin::/usr/bin`,
    LD_LIBRARY_PATH: libraryPath,
    XDG_DATA_DIRS: `${appDir}/usr/share/:/usr/share`,
    GSETTINGS_SCHEMA_DIR: `${appDir}/usr/share/glib-2.0/schemas`,
  });
}

describe("stripAppImageRuntimeEnv", () => {
  it.each([
    {
      label: "splitting LD_LIBRARY_PATH on semicolons too",
      libraryPath: `${appDir}/usr/lib;${systemLibraryPath}`,
      keptLibraryPath: systemLibraryPath,
    },
    {
      label: "keeping a lone current-directory entry",
      libraryPath: `${appDir}/usr/lib:`,
      keptLibraryPath: ":",
    },
    {
      label: "when mount entries contain redundant separators or dot segments",
      libraryPath: `/tmp/./.mount_PiedPiXXXX//usr/./lib;/tmp/link/../.mount_PiedPiXXXX/lib;${appDir}/../../opt/lib`,
      keptLibraryPath: `/tmp/link/../.mount_PiedPiXXXX/lib:${appDir}/../../opt/lib`,
    },
  ])("drops the AppImage runtime $label", ({ libraryPath, keptLibraryPath }) => {
    expect(strip(libraryPath)).toEqual({
      PATH: ":/usr/bin",
      LD_LIBRARY_PATH: keptLibraryPath,
      XDG_DATA_DIRS: "/usr/share",
    });
  });

  it("matches the mount however APPDIR spells it", () => {
    expect(strip(`${appDir}/usr/lib:${systemLibraryPath}`, "/tmp//./.mount_PiedPiXXXX/")).toEqual({
      PATH: ":/usr/bin",
      LD_LIBRARY_PATH: systemLibraryPath,
      XDG_DATA_DIRS: "/usr/share",
    });
  });

  it("leaves path variables alone when APPDIR names no directory", () => {
    const env = stripAppImageRuntimeEnv({ APPIMAGE: "/a.AppImage", APPDIR: "/", PATH: "/usr/bin" });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("returns the same env when not launched from an AppImage", () => {
    const env = { PATH: "/usr/bin", OWD: "/home/ada/keep" };
    expect(stripAppImageRuntimeEnv(env)).toBe(env);
  });
});
