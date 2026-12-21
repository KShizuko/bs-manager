import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { Subject } from "rxjs";
import { BSLocalVersionService } from "main/services/bs-local-version.service";
import { BSVersion } from "shared/bs-version.interface";

jest.mock("electron", () => ({
    app: { getPath: jest.fn(() => "") },
}));
jest.mock("electron-log", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("main/services/bs-version-lib.service", () => ({
    BSVersionLibService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/installation-location.service", () => ({
    InstallationLocationService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/steam.service", () => ({
    SteamService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/oculus.service", () => ({
    OculusService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/configuration.service", () => ({
    ConfigurationService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/folder-linker.service", () => ({
    FolderLinkerService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/static-configuration.service", () => ({
    StaticConfigurationService: { getInstance: jest.fn(() => ({})) },
}));

type BSLocalVersionServiceInternals = {
    versionLibService: {
        getCachedVersions: jest.Mock<Promise<BSVersion[]>, []>;
    };
    getVersionFromGlobalGameManagerFile(versionFilePath: string): Promise<BSVersion>;
};

describe("BSLocalVersionService local version detection", () => {
    let tempDirectory: string;

    beforeEach(async () => {
        tempDirectory = await mkdtemp(path.join(os.tmpdir(), "bs-manager-version-detection-"));
    });

    afterEach(async () => {
        await rm(tempDirectory, { recursive: true, force: true });
    });

    it("checks recent versions first without mutating the shared cached catalog", async () => {
        const versionFilePath = path.join(tempDirectory, "globalgamemanagers");
        await writeFile(versionFilePath, "metadata 1.2.10 metadata\n", "utf-8");

        const cachedVersions = [
            { BSVersion: "1.2" },
            { BSVersion: "1.2.10" },
        ] as BSVersion[];
        Object.freeze(cachedVersions);

        const service = Object.create(BSLocalVersionService.prototype) as BSLocalVersionService;
        const internals = service as unknown as BSLocalVersionServiceInternals;
        internals.versionLibService = {
            getCachedVersions: jest.fn().mockResolvedValue(cachedVersions),
        };

        await expect(internals.getVersionFromGlobalGameManagerFile(versionFilePath)).resolves.toEqual(cachedVersions[1]);
        expect(cachedVersions.map(version => version.BSVersion)).toEqual(["1.2", "1.2.10"]);
    });

    it("builds a detected version from catalog fields only", async () => {
        const versionFilePath = path.join(tempDirectory, "globalgamemanagers");
        await writeFile(versionFilePath, "metadata 1.40.8 metadata\n", "utf-8");

        const service = Object.create(BSLocalVersionService.prototype) as BSLocalVersionService;
        const internals = service as unknown as BSLocalVersionServiceInternals;
        internals.versionLibService = {
            getCachedVersions: jest.fn().mockResolvedValue([
                { BSVersion: "1.40.8", BSManifest: "8437413909225671968", name: "../../../Documents", steam: true, path: "/" },
            ]),
        };

        await expect(internals.getVersionFromGlobalGameManagerFile(versionFilePath)).resolves.toEqual({
            BSVersion: "1.40.8",
            BSManifest: "8437413909225671968",
        });
    });

    it.each([
        ["1.40.10", "\0 1.40.10_8100", ["1.40.10", "1.40.1"]],
        ["0.10.2p1", "\0 0.10.2p1", ["0.10.2p1", "0.10.2"]],
    ])("detects %p as a whole version, not a shorter one it starts with", async (expected, contents, catalog) => {
        const versionFilePath = path.join(tempDirectory, "globalgamemanagers");
        await writeFile(versionFilePath, `${contents}\n`, "utf-8");

        const service = Object.create(BSLocalVersionService.prototype) as BSLocalVersionService;
        const internals = service as unknown as BSLocalVersionServiceInternals;
        // Entries are checked newest-first (the catalog lists them oldest-first). Each table lists
        // the shorter (prefix) version last, so a plain `includes` would match it first.
        internals.versionLibService = {
            getCachedVersions: jest.fn().mockResolvedValue(catalog.map(bsVersion => ({ BSVersion: bsVersion }))),
        };

        await expect(internals.getVersionFromGlobalGameManagerFile(versionFilePath)).resolves.toEqual({ BSVersion: expected });
    });
});

const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

type BSLocalVersionPathInternals = {
    installLocationService: { versionsDirectory: () => string };
    steamService: { getGameFolder: jest.Mock<Promise<string>, [string, string]> };
};

describe("BSLocalVersionService version folder confinement", () => {
    let tempDirectory: string;
    let versionsDirectory: string;
    let documentsDirectory: string;
    let service: BSLocalVersionService;
    let internals: BSLocalVersionPathInternals;

    beforeEach(async () => {
        tempDirectory = await realpath(await mkdtemp(path.join(os.tmpdir(), "bs-manager-version-confinement-")));
        versionsDirectory = path.join(tempDirectory, "BSManager", "BSInstances");
        documentsDirectory = path.join(tempDirectory, "Documents");
        await mkdir(versionsDirectory, { recursive: true });
        await mkdir(documentsDirectory);
        await writeFile(path.join(documentsDirectory, "keep.txt"), "user data", "utf-8");

        service = Object.create(BSLocalVersionService.prototype) as BSLocalVersionService;
        // Object.create skips the field initializers. Without METADATA_FILE every metadata read and
        // write throws and is swallowed, so a scan would never persist an id.
        Object.assign(service, { METADATA_FILE: "metadata.config", CUSTOM_VERSIONS_KEY: "custom-versions" });
        internals = service as unknown as BSLocalVersionPathInternals;
        internals.installLocationService = { versionsDirectory: () => versionsDirectory };
        internals.steamService = { getGameFolder: jest.fn().mockResolvedValue(path.join(tempDirectory, "Steam", "Beat Saber")) };
    });

    afterEach(async () => {
        await rm(tempDirectory, { recursive: true, force: true });
    });

    it("refuses to uninstall a version whose name leaves the versions directory", async () => {
        const hostile: BSVersion = { BSVersion: "1.40.8", name: path.join("..", "..", "Documents") };

        await expect(service.deleteVersion(hostile)).rejects.toMatchObject({ code: "InvalidVersionFolder" });
        await expect(readFile(path.join(documentsDirectory, "keep.txt"), "utf-8")).resolves.toBe("user data");
    });

    it("refuses to rename a version whose name leaves the versions directory", async () => {
        const hostile: BSVersion = { BSVersion: "1.40.8", name: "../../Documents" };

        await expect(service.editVersion(hostile, "Renamed", undefined)).rejects.toMatchObject({ code: "InvalidVersionFolder" });
        await expect(readFile(path.join(documentsDirectory, "keep.txt"), "utf-8")).resolves.toBe("user data");
    });

    it("uninstalls a version inside the versions directory", async () => {
        await mkdir(path.join(versionsDirectory, "1.40.8"));

        await service.deleteVersion({ BSVersion: "1.40.8" });

        await expect(stat(path.join(versionsDirectory, "1.40.8"))).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("refuses an inode match on a link that leaves the versions directory", async () => {
        const link = path.join(versionsDirectory, "linked");
        await symlink(documentsDirectory, link, LINK_TYPE);
        const { ino } = await lstat(link);

        await expect(service.getInstalledVersionPath({ BSVersion: "1.40.8", name: "renamed", ino })).rejects.toMatchObject({ code: "InvalidVersionFolder" });
    });

    it("finds a renamed version inside the versions directory by inode", async () => {
        const folder = path.join(versionsDirectory, "My 1.40.8");
        await mkdir(folder);
        const { ino } = await lstat(folder);

        await expect(service.getInstalledVersionPath({ BSVersion: "1.40.8", name: "renamed", ino })).resolves.toBe(folder);
    });

    it("skips a listed folder whose link leaves the versions directory and writes nothing there", async () => {
        const gameData = "\0 1.40.8_7400\n";
        await mkdir(path.join(documentsDirectory, "Beat Saber_Data"));
        await writeFile(path.join(documentsDirectory, "Beat Saber_Data", "globalgamemanagers"), gameData, "utf-8");
        await symlink(documentsDirectory, path.join(versionsDirectory, "linked"), LINK_TYPE);
        const inside = path.join(versionsDirectory, "1.40.8");
        await mkdir(path.join(inside, "Beat Saber_Data"), { recursive: true });
        await writeFile(path.join(inside, "Beat Saber_Data", "globalgamemanagers"), gameData, "utf-8");

        const scanInternals = service as unknown as Record<string, unknown>;
        scanInternals.oculusService = { tryGetGameFolder: jest.fn().mockResolvedValue(null) };
        scanInternals.versionLibService = { getCachedVersions: jest.fn().mockResolvedValue([{ BSVersion: "1.40.8" }]) };
        scanInternals.configService = { get: jest.fn(() => []), set: jest.fn() };
        scanInternals._loadedVersions$ = new Subject<BSVersion[]>();

        const versions = await service.getInstalledVersions();

        expect(versions.map(version => version.path)).toEqual([inside]);
        await expect(stat(path.join(documentsDirectory, "metadata.config"))).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("resolves parallel IPC arguments with one scan, and parallel scans write one metadata id", async () => {
        const inside = path.join(versionsDirectory, "1.40.8");
        await mkdir(path.join(inside, "Beat Saber_Data"), { recursive: true });
        await writeFile(path.join(inside, "Beat Saber_Data", "globalgamemanagers"), "\0 1.40.8_7400\n", "utf-8");

        const scanInternals = service as unknown as Record<string, unknown>;
        scanInternals.oculusService = { tryGetGameFolder: jest.fn().mockResolvedValue(null) };
        scanInternals.versionLibService = { getCachedVersions: jest.fn().mockResolvedValue([{ BSVersion: "1.40.8" }]) };
        scanInternals.configService = { get: jest.fn(() => []), set: jest.fn() };
        scanInternals._loadedVersions$ = new Subject<BSVersion[]>();
        // Object.create skips the field initializers.
        scanInternals.resolveCacheGeneration = 0;

        const scans = await Promise.all([service.getInstalledVersions(), service.getInstalledVersions()]);
        const ids = scans.flat().map(version => version.metadata.id);
        expect(new Set(ids).size).toBe(1);
        expect(JSON.parse(await readFile(path.join(inside, "metadata.config"), "utf-8")).id).toBe(ids[0]);

        const scan = jest.spyOn(service, "getInstalledVersions");
        service.forgetResolveCache();
        const resolved = await Promise.all([1, 2, 3].map(() => service.resolveInstalledVersion({ BSVersion: "1.40.8", path: "/home/user" })));

        expect(scan).toHaveBeenCalledTimes(1);
        expect(resolved.map(version => version.path)).toEqual([inside, inside, inside]);
        await expect(service.resolveInstalledVersion({ BSVersion: "1.40.8", name: "../.." })).rejects.toMatchObject({ code: "VersionNotFound" });
        expect(scan).toHaveBeenCalledTimes(1);
    });

    it("keeps refusing to uninstall the Steam version", async () => {
        await expect(service.deleteVersion({ BSVersion: "1.40.8", steam: true })).rejects.toMatchObject({ code: "CantDeleteOfficialVersion" });
        expect(internals.steamService.getGameFolder).not.toHaveBeenCalled();
    });
});
