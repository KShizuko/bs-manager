import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { bsmSpawn } from "main/helpers/os.helpers";
import { BsModsManagerService } from "main/services/mods/bs-mods-manager.service";
import { BbmFullMod } from "shared/models/mods/mod.interface";
import { BSVersion } from "shared/bs-version.interface";

jest.mock("electron", () => ({ app: { getPath: () => "", getName: () => "" } }));
jest.mock("electron-log", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("main/services/mods/beat-mods-api.service", () => ({ BeatModsApiService: { getInstance: jest.fn() } }));
jest.mock("main/services/bs-local-version.service", () => ({ BSLocalVersionService: { getInstance: jest.fn() } }));
jest.mock("main/services/request.service", () => ({ RequestService: { getInstance: jest.fn() } }));
jest.mock("main/services/linux.service", () => ({ LinuxService: { getInstance: jest.fn() } }));
jest.mock("main/services/steam.service", () => ({ SteamService: { getInstance: jest.fn() } }));
jest.mock("main/helpers/os.helpers", () => ({ bsmSpawn: jest.fn() }));
jest.mock("main/helpers/dotnet.helpers", () => ({ setDotNet32BitRequired: jest.fn() }));
jest.mock("main/models/bsm-zip-extractor.class", () => ({ BsmZipExtractor: {} }));
jest.mock("main/services/bs-launcher/launch-plan", () => ({ planPrefixCommand: jest.fn() }));

type InstallInternals = {
    bsLocalService: { getVersionPath: () => Promise<string> };
    linuxService: { isArm64Wine: jest.Mock };
    downloadZip: jest.Mock;
    executeIPA: jest.Mock;
    getBsipaInstalled: jest.Mock;
    installMod(mod: BbmFullMod, version: BSVersion): Promise<boolean>;
    refreshIpaBackups(versionPath: string): Promise<void>;
};

describe("BsModsManagerService BSIPA install", () => {
    const VERSION: BSVersion = { BSVersion: "1.44.1" };
    const originalPlatform = process.platform;
    let versionPath: string;
    let service: InstallInternals;

    const mod = (name: string, modVersion = "4.3.8") => ({
        mod: { id: 1, name },
        version: { id: 10, modId: 1, modVersion, zipHash: "0", contentHashes: [] },
    }) as unknown as BbmFullMod;

    const setPlatform = (value: string) => {
        Object.defineProperty(process, "platform", { value });
    };

    beforeEach(async () => {
        setPlatform("linux");
        versionPath = await mkdtemp(path.join(os.tmpdir(), "bs-manager-mods-bsipa-"));

        service = Object.create(BsModsManagerService.prototype) as InstallInternals;
        service.bsLocalService = { getVersionPath: async () => versionPath };
        service.linuxService = { isArm64Wine: jest.fn(() => true) };
        service.executeIPA = jest.fn().mockResolvedValue(true);
        service.getBsipaInstalled = jest.fn().mockResolvedValue({ modVersion: "4.3.7" });
        service.downloadZip = jest.fn().mockResolvedValue({
            entries: () => [] as object[], // no files, like the mod's contentHashes
            extract: async () => [] as string[],
            close: jest.fn(),
        });
    });

    afterEach(async () => {
        setPlatform(originalPlatform);
        await rm(versionPath, { recursive: true, force: true });
    });

    it("runs IPA.exe for a first install", async () => {
        await expect(service.installMod(mod("BSIPA"), VERSION)).resolves.toBe(true);
        expect(service.executeIPA).toHaveBeenCalledWith(VERSION, ["-n"]);
    });

    it("reports a failed IPA.exe", async () => {
        service.executeIPA.mockRejectedValue(new Error("IPA.exe failed"));
        await expect(service.installMod(mod("BSIPA"), VERSION)).resolves.toBe(false);
    });

    it("doesn't run it for other mods", async () => {
        await expect(service.installMod(mod("SongCore"), VERSION)).resolves.toBe(true);
        expect(service.executeIPA).not.toHaveBeenCalled();
    });

    describe("with BSIPA already installed", () => {
        beforeEach(async () => {
            await writeFile(path.join(versionPath, "winhttp.dll"), "");
        });

        it("runs IPA.exe for an update on ARM64 Wine, where BSIPA can't", async () => {
            await expect(service.installMod(mod("BSIPA"), VERSION)).resolves.toBe(true);
            expect(service.executeIPA).toHaveBeenCalledWith(VERSION, ["-n"]);
        });

        it("runs it when the installed version isn't known", async () => {
            service.getBsipaInstalled.mockResolvedValue(undefined);
            await expect(service.installMod(mod("BSIPA"), VERSION)).resolves.toBe(true);
            expect(service.executeIPA).toHaveBeenCalledTimes(1);
        });

        it.each(["4.3.7", "4.3.6"])("doesn't run it for the same or an older version (%s)", async modVersion => {
            await expect(service.installMod(mod("BSIPA", modVersion), VERSION)).resolves.toBe(true);
            expect(service.executeIPA).not.toHaveBeenCalled();
        });

        it("leaves an update to BSIPA itself where that works", async () => {
            service.linuxService.isArm64Wine.mockReturnValue(false);
            await expect(service.installMod(mod("BSIPA"), VERSION)).resolves.toBe(true);
            setPlatform("win32");
            await expect(service.installMod(mod("BSIPA"), VERSION)).resolves.toBe(true);
            expect(service.executeIPA).not.toHaveBeenCalled();
        });
    });

    describe("refreshIpaBackups", () => {
        const CORE_MODULE = path.join("Beat Saber_Data", "Managed", "UnityEngine.CoreModule.dll");
        const PATCHED = "MZ patched, references IPA.Injector";

        const write = async (file: string, content: string) => {
            await mkdir(path.dirname(file), { recursive: true });
            await writeFile(file, content);
        };
        const backupOf = (name: string) => path.join(versionPath, "IPA", "Backups", "Beat Saber", name);
        const read = (file: string) => readFile(file, "utf8");

        it("replaces the backup of a game that was updated since", async () => {
            await write(path.join(versionPath, CORE_MODULE), "MZ new game");
            await write(path.join(backupOf("2026-01-01_1-00-00"), CORE_MODULE), "MZ old game");
            await write(path.join(backupOf("2026-01-01_1-00-00"), "$manifest$.txt"), "winhttp.dll");

            await service.refreshIpaBackups(versionPath);

            await expect(read(path.join(backupOf("2026-01-01_1-00-00"), CORE_MODULE))).resolves.toBe("MZ new game");
            await expect(read(path.join(backupOf("2026-01-01_1-00-00"), "$manifest$.txt"))).resolves.toBe("winhttp.dll");
        });

        it("keeps the backup while the game's file is patched", async () => {
            await write(path.join(versionPath, CORE_MODULE), PATCHED);
            await write(path.join(backupOf("2026-01-01_1-00-00"), CORE_MODULE), "MZ original");

            await service.refreshIpaBackups(versionPath);

            await expect(read(path.join(backupOf("2026-01-01_1-00-00"), CORE_MODULE))).resolves.toBe("MZ original");
        });

        it.each(["", "MZ orig"])("keeps the backup when restoring it was cut off (%j)", async partial => {
            await write(path.join(versionPath, CORE_MODULE), partial);
            await write(path.join(backupOf("2026-01-01_1-00-00"), CORE_MODULE), "MZ original");

            await service.refreshIpaBackups(versionPath);

            await expect(read(path.join(backupOf("2026-01-01_1-00-00"), CORE_MODULE))).resolves.toBe("MZ original");
        });

        it("runs before IPA.exe, which doesn't start if it fails", async () => {
            await write(path.join(versionPath, "IPA.exe"), "");
            await write(path.join(versionPath, "Beat Saber.exe"), "");
            service.refreshIpaBackups = jest.fn().mockRejectedValue(new Error("disk full"));
            const { executeIPA } = BsModsManagerService.prototype as unknown as InstallInternals;

            await expect(executeIPA.call(service, VERSION, ["-n"])).rejects.toThrow("disk full");
            expect(service.refreshIpaBackups).toHaveBeenCalledWith(versionPath);
            expect(bsmSpawn).not.toHaveBeenCalled();
        });

        it("adds nothing to a backup without the file, or without any backup", async () => {
            await write(path.join(versionPath, CORE_MODULE), "MZ new game");
            await expect(service.refreshIpaBackups(versionPath)).resolves.toBeUndefined();

            await write(path.join(backupOf("2026-01-01_1-00-00"), "$manifest$.txt"), "winhttp.dll");
            await service.refreshIpaBackups(versionPath);
            await expect(readdir(backupOf("2026-01-01_1-00-00"))).resolves.toEqual(["$manifest$.txt"]);
        });

        it("doesn't write through a link that leads out of the version", async () => {
            const outside = await mkdtemp(path.join(os.tmpdir(), "bs-manager-outside-"));
            try {
                await write(path.join(versionPath, CORE_MODULE), "MZ new game");
                await write(path.join(outside, CORE_MODULE), "user data");
                await mkdir(path.dirname(backupOf("link")), { recursive: true });
                await symlink(outside, backupOf("link"), originalPlatform === "win32" ? "junction" : "dir");

                await expect(service.refreshIpaBackups(versionPath)).rejects.toBeDefined();
                await expect(read(path.join(outside, CORE_MODULE))).resolves.toBe("user data");
            } finally {
                await rm(outside, { recursive: true, force: true });
            }
        });
    });
});
