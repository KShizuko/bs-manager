import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "fs/promises";
import os from "os";
import path from "path";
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
jest.mock("main/services/bs-arm64.service", () => ({ BsArm64Service: { getInstance: jest.fn() } }));
jest.mock("main/helpers/os.helpers", () => ({ bsmSpawn: jest.fn() }));
jest.mock("main/helpers/dotnet.helpers", () => ({ setDotNet32BitRequired: jest.fn() }));
jest.mock("main/models/bsm-zip-extractor.class", () => ({ BsmZipExtractor: {} }));
jest.mock("main/services/bs-launcher/launch-plan", () => ({ planPrefixCommand: jest.fn() }));

const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

type UninstallInternals = {
    bsLocalService: { getVersionPath: () => Promise<string> };
    executeIPA: jest.Mock;
    uninstallMod(mod: BbmFullMod, version: BSVersion): Promise<void>;
};

const exists = (file: string) => stat(file).then(() => true, () => false);

describe("BsModsManagerService mod uninstall confinement", () => {
    let temp: string;
    let versionPath: string;
    let documents: string;
    let service: UninstallInternals;

    // BeatMods supplies these paths; hostile ones point at the user's files.
    const mod = (name: string, paths: string[]) => ({
        mod: { id: 1, name },
        version: { id: 10, modId: 1, contentHashes: paths.map(file => ({ path: file, hash: "0" })) },
    }) as unknown as BbmFullMod;

    beforeEach(async () => {
        temp = await realpath(await mkdtemp(path.join(os.tmpdir(), "bs-manager-mods-uninstall-")));
        versionPath = path.join(temp, "Instances", "1.40.8");
        documents = path.join(temp, "Documents");
        await mkdir(path.join(versionPath, "Plugins"), { recursive: true });
        await mkdir(path.join(versionPath, "IPA", "Pending", "Plugins"), { recursive: true });
        await mkdir(documents, { recursive: true });
        await writeFile(path.join(versionPath, "Plugins", "A.dll"), "");
        await writeFile(path.join(versionPath, "IPA", "Pending", "Plugins", "B.dll"), "");
        await writeFile(path.join(documents, "keep.txt"), "user data");
        await writeFile(path.join(temp, "keep.dll"), "user data");
        await symlink(documents, path.join(versionPath, "Linked"), LINK_TYPE);

        service = Object.create(BsModsManagerService.prototype) as UninstallInternals;
        service.bsLocalService = { getVersionPath: async () => versionPath };
        service.executeIPA = jest.fn().mockResolvedValue(true);
    });

    afterEach(async () => {
        await rm(temp, { recursive: true, force: true });
    });

    const hostilePaths = () => ["../../Documents/keep.txt", path.join(temp, "keep.dll"), "Linked/keep.txt"];

    async function expectUserFilesKept(): Promise<void> {
        await expect(readFile(path.join(documents, "keep.txt"), "utf-8")).resolves.toBe("user data");
        await expect(readFile(path.join(temp, "keep.dll"), "utf-8")).resolves.toBe("user data");
    }

    it("deletes a mod's files and pending files inside the version, and nothing outside it", async () => {
        await service.uninstallMod(mod("A", ["Plugins/A.dll", "Plugins/B.dll", ...hostilePaths()]), { BSVersion: "1.40.8" });

        await expect(exists(path.join(versionPath, "Plugins", "A.dll"))).resolves.toBe(false);
        await expect(exists(path.join(versionPath, "IPA", "Pending", "Plugins", "B.dll"))).resolves.toBe(false);
        await expectUserFilesKept();
    });

    it("confines the files of a BSIPA uninstall the same way", async () => {
        await writeFile(path.join(versionPath, "IPA.exe"), "");
        await mkdir(path.join(versionPath, "Beat Saber_Data", "Managed"), { recursive: true });
        await writeFile(path.join(versionPath, "Beat Saber_Data", "Managed", "IPA.Loader.dll"), "");

        await service.uninstallMod(mod("BSIPA", ["IPA/Data/Managed/IPA.Loader.dll", ...hostilePaths()]), { BSVersion: "1.40.8" });

        expect(service.executeIPA).toHaveBeenCalled();
        await expect(exists(path.join(versionPath, "Beat Saber_Data", "Managed", "IPA.Loader.dll"))).resolves.toBe(false);
        await expectUserFilesKept();
    });
});
