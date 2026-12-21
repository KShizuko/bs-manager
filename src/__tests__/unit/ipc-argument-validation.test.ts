import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { Observable, lastValueFrom, of } from "rxjs";
import { findInstalledVersion } from "main/helpers/ipc-arguments.helpers";
import { BSVersion } from "shared/bs-version.interface";
import { CustomError } from "shared/models/exceptions/custom-error.class";

const mockOn = jest.fn();
const mockLocalVersions = {
    resolveInstalledVersion: jest.fn(),
    resolveOptionalInstalledVersion: jest.fn(),
    getInstalledVersions: jest.fn(),
    getVersionPath: jest.fn(),
    deleteVersion: jest.fn(),
    importVersion: jest.fn(),
};
const mockMaps = { getMapsFolderPath: jest.fn(), deleteMaps: jest.fn(), exportMaps: jest.fn(), downloadMap: jest.fn() };
const mockPlaylists = { getPlaylistsFolder: jest.fn(), writeBPListFile: jest.fn(), getLocalBPListDetails: jest.fn() };
const mockModels = { downloadModel: jest.fn(), deleteModels: jest.fn() };
const mockMods = { getAvailableMods: jest.fn(), getInstalledMods: jest.fn(), installMods: jest.fn(), uninstallMods: jest.fn() };
const mockLinker = { doAction: jest.fn() };
const mockInstallLocation = { sharedContentPath: jest.fn(), installationDirectory: jest.fn() };
const mockShell = { openExternal: jest.fn(), openPath: jest.fn(), showItemInFolder: jest.fn() };
const mockDialog = { showSaveDialog: jest.fn(), showOpenDialog: jest.fn() };
const mockLog = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

jest.mock("electron", () => ({ shell: mockShell, dialog: mockDialog, app: {}, BrowserWindow: {} }));
jest.mock("electron-log", () => mockLog);
jest.mock("main/services/ipc.service", () => ({ IpcService: { getInstance: () => ({ on: mockOn }) } }));
jest.mock("main/services/bs-local-version.service", () => ({ BSLocalVersionService: { getInstance: () => mockLocalVersions } }));
jest.mock("main/services/bs-version-lib.service", () => ({ BSVersionLibService: { getInstance: jest.fn() } }));
jest.mock("main/services/additional-content/maps/local-maps-manager.service", () => ({ LocalMapsManagerService: { getInstance: () => mockMaps } }));
jest.mock("main/services/additional-content/maps/song-details-cache.service", () => ({ SongDetailsCacheService: { getInstance: jest.fn() } }));
jest.mock("main/services/additional-content/local-playlists-manager.service", () => ({ LocalPlaylistsManagerService: { getInstance: () => mockPlaylists } }));
jest.mock("main/services/version-folder-linker.service", () => ({ VersionFolderLinkerService: { getInstance: () => mockLinker } }));
jest.mock("main/services/folder-linker.service", () => ({ FolderLinkerService: { getInstance: jest.fn() } }));
jest.mock("main/services/notification.service", () => ({ NotificationService: { getInstance: jest.fn() } }));
jest.mock("main/services/installation-location.service", () => ({ InstallationLocationService: { getInstance: () => mockInstallLocation } }));
jest.mock("main/services/additional-content/local-models-manager.service", () => ({ LocalModelsManagerService: { getInstance: () => mockModels } }));
jest.mock("main/services/mods/bs-mods-manager.service", () => ({ BsModsManagerService: { getInstance: () => mockMods } }));
jest.mock("main/services/mods/beat-mods-api.service", () => ({ BeatModsApiService: { getInstance: jest.fn() } }));
jest.mock("main/services/bs-version-download/bs-steam-downloader.service", () => ({ BsSteamDownloaderService: { getInstance: jest.fn() } }));
jest.mock("main/services/bs-version-download/bs-oculus-downloader.service", () => ({ BsOculusDownloaderService: { getInstance: jest.fn() } }));
jest.mock("main/helpers/fs.helpers", () => ({}));

const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";
const invalid = { code: "InvalidIpcArgument" };

// Captured once: jest.clearAllMocks() empties mockOn.mock.calls before each test.
const handlers = new Map<string, (args: unknown, reply: jest.Mock) => void>();

function call(channel: string, args: unknown): Observable<unknown> {
    const reply = jest.fn();
    handlers.get(channel)(args, reply);
    return reply.mock.calls[0][0];
}

describe("IPC argument validation", () => {
    let temp: string;
    let versionPath: string;
    let versionMaps: string;
    let versionPlaylists: string;
    let sharedMaps: string;
    let outside: string;
    let installed: BSVersion;

    beforeAll(() => {
        jest.isolateModules(() => {
            require("main/ipcs/bs-uninstall-ipcs");
            require("main/ipcs/bs-maps-ipcs");
            require("main/ipcs/bs-playlist-ipcs");
            require("main/ipcs/bs-version-ipcs");
            require("main/ipcs/os-controls-ipcs");
            require("main/ipcs/bs-model-ipcs");
            require("main/ipcs/bs-mods-ipcs");
            require("main/ipcs/bs-version-download/bs-download-ipcs");
        });
        for (const [channel, handler] of mockOn.mock.calls) {
            handlers.set(channel, handler);
        }
    });

    beforeEach(async () => {
        jest.clearAllMocks();

        temp = await realpath(await mkdtemp(path.join(os.tmpdir(), "bs-manager-ipc-validation-")));
        versionPath = path.join(temp, "BSManager", "BSInstances", "Modded");
        versionMaps = path.join(versionPath, "Beat Saber_Data", "CustomLevels");
        versionPlaylists = path.join(versionPath, "Playlists");
        sharedMaps = path.join(temp, "BSManager", "SharedContent", "SharedMaps", "CustomLevels");
        outside = path.join(temp, "Documents");
        for (const folder of [path.join(versionMaps, "1a2b (Song - Mapper)"), versionPlaylists, sharedMaps, path.join(outside, "victim")]) {
            await mkdir(folder, { recursive: true });
        }
        await writeFile(path.join(versionPlaylists, "mine.bplist"), "{}");
        await writeFile(path.join(outside, "victim.bplist"), "{}");

        installed = { BSVersion: "1.40.8", name: "Modded", path: versionPath };

        // The service's own matching, against main's list of installed versions.
        const resolveInstalledVersion = async (requested: unknown) => {
            const version = findInstalledVersion(requested, [installed]);
            if (!version) { throw new CustomError("Version not found", "VersionNotFound"); }
            return version;
        };
        mockLocalVersions.resolveInstalledVersion.mockImplementation(resolveInstalledVersion);
        mockLocalVersions.resolveOptionalInstalledVersion.mockImplementation(async (requested: unknown) => (requested ? resolveInstalledVersion(requested) : undefined));
        mockLocalVersions.getInstalledVersions.mockResolvedValue([installed]);
        mockLocalVersions.getVersionPath.mockResolvedValue(versionPath);
        mockLocalVersions.deleteVersion.mockResolvedValue(undefined);
        mockMaps.getMapsFolderPath.mockImplementation(async (version?: BSVersion) => (version ? versionMaps : sharedMaps));
        mockMaps.deleteMaps.mockReturnValue(of({ total: 1, deleted: 1 }));
        mockPlaylists.getPlaylistsFolder.mockResolvedValue(versionPlaylists);
        mockPlaylists.writeBPListFile.mockImplementation(({ bpList, dest }) => of({ ...bpList, path: dest }));
        mockPlaylists.getLocalBPListDetails.mockImplementation(playlist => playlist);
        mockMaps.exportMaps.mockResolvedValue(of({ current: 1, total: 1 }));
        mockMaps.downloadMap.mockResolvedValue({});
        mockModels.downloadModel.mockReturnValue(of({ current: 1, total: 1 }));
        mockModels.deleteModels.mockReturnValue(of({ current: 1, total: 1 }));
        mockMods.installMods.mockReturnValue(of({ current: 1, total: 1 }));
        mockMods.uninstallMods.mockReturnValue(of({ current: 1, total: 1 }));
        mockInstallLocation.sharedContentPath.mockReturnValue(path.join(temp, "BSManager", "SharedContent"));
        mockInstallLocation.installationDirectory.mockReturnValue(path.join(temp, "BSManager"));
        mockLinker.doAction.mockResolvedValue(undefined);
        mockShell.openExternal.mockResolvedValue(undefined);
    });

    // Main's own dialogs, as the renderer opens them before an export or a version import.
    async function chooseSaveFile(filePath: string): Promise<void> {
        mockDialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath });
        await lastValueFrom(call("save-file", { filename: "Maps" }));
    }

    async function chooseFolder(folder: string, purpose?: string): Promise<void> {
        mockDialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [folder] });
        await lastValueFrom(call("choose-folder", purpose ? { purpose } : undefined));
    }

    afterEach(async () => {
        await rm(temp, { recursive: true, force: true });
    });

    describe("bs.uninstall", () => {
        it("deletes main's entry for the version, never the renderer's object", async () => {
            await lastValueFrom(call("bs.uninstall", { BSVersion: "1.40.8", name: "Modded", path: "/home/user" }));

            expect(mockLocalVersions.deleteVersion).toHaveBeenCalledWith(installed);
        });

        it.each([
            ["a traversal name", { BSVersion: "1.40.8", name: "../../Documents" }],
            ["an absolute name", { BSVersion: "1.40.8", name: "/home/user" }],
            ["no version", undefined],
        ])("refuses %s", async (_label, requested) => {
            await expect(lastValueFrom(call("bs.uninstall", requested))).rejects.toMatchObject({ code: "VersionNotFound" });
            expect(mockLocalVersions.deleteVersion).not.toHaveBeenCalled();
        });
    });

    describe("delete-maps", () => {
        it("deletes a map folder inside a maps folder main manages", async () => {
            const map = path.join(versionMaps, "1a2b (Song - Mapper)");

            await lastValueFrom(call("delete-maps", [{ path: map }]));

            expect(mockMaps.deleteMaps).toHaveBeenCalledWith([{ path: map }]);
        });

        it.each([
            ["a traversal", () => path.join(versionMaps, "..", "..", "..", "..", "..", "Documents", "victim")],
            ["an absolute path outside", () => path.join(outside, "victim")],
            ["a relative path", () => "1a2b (Song - Mapper)"],
            ["the maps folder itself", () => versionMaps],
        ])("refuses %s, and the whole request", async (_label, candidate) => {
            const request = [{ path: path.join(versionMaps, "1a2b (Song - Mapper)") }, { path: candidate() }];

            await expect(lastValueFrom(call("delete-maps", request))).rejects.toMatchObject(invalid);
            expect(mockMaps.deleteMaps).not.toHaveBeenCalled();
        });

        it("refuses a link that leads out of the maps folder", async () => {
            await symlink(outside, path.join(versionMaps, "evil"), LINK_TYPE);

            await expect(lastValueFrom(call("delete-maps", [{ path: path.join(versionMaps, "evil") }]))).rejects.toMatchObject(invalid);
            await expect(lastValueFrom(call("delete-maps", [{ path: path.join(versionMaps, "evil", "victim") }]))).rejects.toMatchObject(invalid);
            expect(mockMaps.deleteMaps).not.toHaveBeenCalled();
        });
    });

    describe("install-playlist-file", () => {
        const bplist = { playlistTitle: "Mine", playlistAuthor: "me", image: "", songs: [{ hash: "a".repeat(40) }] };

        it("overwrites only an existing playlist of the same version", async () => {
            const dest = path.join(versionPlaylists, "mine.bplist");

            await lastValueFrom(call("install-playlist-file", { bplist, version: installed, dest }));

            expect(mockPlaylists.writeBPListFile).toHaveBeenCalledWith({ bpList: bplist, version: installed, dest });
        });

        it("writes a new playlist when no destination is given", async () => {
            await lastValueFrom(call("install-playlist-file", { bplist, version: installed }));

            expect(mockPlaylists.writeBPListFile).toHaveBeenCalledWith({ bpList: bplist, version: installed, dest: undefined });
        });

        it.each([
            ["an absolute path outside", () => path.join(outside, "victim.bplist")],
            ["a traversal", () => path.join(versionPlaylists, "..", "..", "..", "..", "Documents", "victim.bplist")],
            ["another file type", () => path.join(versionPath, "Beat Saber_Data", "globalgamemanagers")],
            ["a relative path", () => "mine.bplist"],
        ])("refuses %s", async (_label, dest) => {
            await expect(lastValueFrom(call("install-playlist-file", { bplist, version: installed, dest: dest() }))).rejects.toMatchObject(invalid);
            expect(mockPlaylists.writeBPListFile).not.toHaveBeenCalled();
        });

        it("refuses a playlist link that points out", async () => {
            await symlink(path.join(outside, "victim.bplist"), path.join(versionPlaylists, "evil.bplist"));

            await expect(lastValueFrom(call("install-playlist-file", { bplist, version: installed, dest: path.join(versionPlaylists, "evil.bplist") }))).rejects.toMatchObject(invalid);
            expect(mockPlaylists.writeBPListFile).not.toHaveBeenCalled();
        });

        it("refuses content that isn't a playlist and versions main doesn't know", async () => {
            await expect(lastValueFrom(call("install-playlist-file", { bplist: { songs: [] }, version: installed }))).rejects.toMatchObject(invalid);
            await expect(lastValueFrom(call("install-playlist-file", { bplist, version: { BSVersion: "1.40.8", name: "../.." } }))).rejects.toMatchObject({ code: "VersionNotFound" });
            expect(mockPlaylists.writeBPListFile).not.toHaveBeenCalled();
        });
    });

    describe("link-version-folder-action", () => {
        it("links a folder of main's version without renderer options, so its contents are kept", async () => {
            const action = {
                type: "link",
                version: { BSVersion: "1.40.8", name: "Modded", path: "/home/user" },
                relativeFolder: "Beat Saber_Data/CustomLevels",
                options: { keepContents: false, intermediateFolder: "../../..", backup: true },
            };

            await lastValueFrom(call("link-version-folder-action", action));

            expect(mockLinker.doAction).toHaveBeenCalledWith({ type: "link", version: installed, relativeFolder: path.join("Beat Saber_Data", "CustomLevels"), options: {} });
        });

        it("unlinks with only the user's keepContents choice", async () => {
            const action = { type: "unlink", version: installed, relativeFolder: "Playlists", options: { keepContents: false, intermediateFolder: "../../.." } };

            await lastValueFrom(call("link-version-folder-action", action));

            expect(mockLinker.doAction).toHaveBeenCalledWith({ type: "unlink", version: installed, relativeFolder: "Playlists", options: { keepContents: false } });
        });

        it.each(["Playlists", "CustomSabers", "UserData", "Beat Saber_Data/CustomLevels", "Beat Saber_Data/CustomWIPLevels"])("links the content folder %p", async relativeFolder => {
            await lastValueFrom(call("link-version-folder-action", { type: "link", version: installed, relativeFolder }));

            expect(mockLinker.doAction).toHaveBeenCalledWith({ type: "link", version: installed, relativeFolder: path.join(...relativeFolder.split("/")), options: {} });
        });

        it.each(["Plugins", "plugins", "Libs", "IPA", ".bs-download", "Beat Saber_Data", "Beat Saber_Data/Managed", "beat saber_data/StreamingAssets", "MonoBleedingEdge/x"])("refuses to link the game folder %p", async relativeFolder => {
            await mkdir(path.join(versionPath, relativeFolder), { recursive: true });

            await expect(lastValueFrom(call("link-version-folder-action", { type: "link", version: installed, relativeFolder }))).rejects.toMatchObject(invalid);
            expect(mockLinker.doAction).not.toHaveBeenCalled();
        });

        it.each([
            ["the parent", ".."],
            ["a traversal", "../../Documents"],
            ["an absolute path", "/home/user/Documents"],
            ["the version folder itself", "."],
        ])("refuses %s", async (_label, relativeFolder) => {
            await expect(lastValueFrom(call("link-version-folder-action", { type: "unlink", version: installed, relativeFolder }))).rejects.toMatchObject(invalid);
            expect(mockLinker.doAction).not.toHaveBeenCalled();
        });

        it("refuses a folder below a link that leads out of the version", async () => {
            await symlink(outside, path.join(versionPath, "Linked"), LINK_TYPE);

            await expect(lastValueFrom(call("link-version-folder-action", { type: "link", version: installed, relativeFolder: "Linked/victim" }))).rejects.toMatchObject(invalid);
            expect(mockLinker.doAction).not.toHaveBeenCalled();
        });

        it("refuses unknown actions and versions", async () => {
            await expect(lastValueFrom(call("link-version-folder-action", { type: "delete", version: installed, relativeFolder: "UserData" }))).rejects.toMatchObject(invalid);
            await expect(lastValueFrom(call("link-version-folder-action", { type: "link", version: { BSVersion: "1.40.8", steam: true }, relativeFolder: "UserData" }))).rejects.toMatchObject({ code: "VersionNotFound" });
            expect(mockLinker.doAction).not.toHaveBeenCalled();
        });
    });

    describe("new-window", () => {
        it("opens https links", async () => {
            await lastValueFrom(call("new-window", "https://github.com/owner/mod"), { defaultValue: undefined });

            expect(mockShell.openExternal).toHaveBeenCalledWith("https://github.com/owner/mod");
        });

        it.each([
            ["file", "file:///home/user/secret-token.txt"],
            ["http", "http://example.com/secret-token"],
            ["smb", "smb://host/secret-token"],
            ["steam", "steam://run/secret-token"],
            ["not a URL", "/home/user/secret-token"],
        ])("refuses %s links without logging them", async (_label, url) => {
            await expect(lastValueFrom(call("new-window", url))).rejects.toMatchObject(invalid);

            expect(mockShell.openExternal).not.toHaveBeenCalled();
            expect(mockLog.warn).toHaveBeenCalled();
            expect(JSON.stringify(mockLog.warn.mock.calls)).not.toContain("secret-token");
        });
    });

    describe("exports and version imports", () => {
        it("exports maps only to a file the user just chose, and only once", async () => {
            const outPath = path.join(outside, "Maps.zip");
            const request = { version: installed, maps: [] as unknown[], outPath };

            await expect(lastValueFrom(call("export-maps", request))).rejects.toMatchObject(invalid);

            await chooseSaveFile(outPath);
            await lastValueFrom(call("export-maps", request));
            expect(mockMaps.exportMaps).toHaveBeenCalledWith(installed, [], outPath);

            await expect(lastValueFrom(call("export-maps", request))).rejects.toMatchObject(invalid);
            expect(mockMaps.exportMaps).toHaveBeenCalledTimes(1);
        });

        it("doesn't take a folder picked for something else as an export destination", async () => {
            await chooseFolder(outside);
            await chooseFolder(outside, "import-version");

            await expect(lastValueFrom(call("export-playlists", { version: installed, bpLists: [], dest: outside }))).rejects.toMatchObject(invalid);
        });

        it("imports a version only from a folder the user just picked for it", async () => {
            const source = path.join(outside, "victim");
            const request = { fromPath: source, store: "steam" };
            mockLocalVersions.importVersion.mockReturnValue(of({ current: 1, total: 1 }));

            await expect(lastValueFrom(call("import-version", request))).rejects.toMatchObject(invalid);
            await chooseFolder(source, "export");
            await expect(lastValueFrom(call("import-version", request))).rejects.toMatchObject(invalid);

            await chooseFolder(source, "import-version");
            await expect(lastValueFrom(call("import-version", { ...request, store: "itch" }))).rejects.toMatchObject(invalid);
            await lastValueFrom(call("import-version", request));

            expect(mockLocalVersions.importVersion).toHaveBeenCalledTimes(1);
            expect(mockLocalVersions.importVersion).toHaveBeenCalledWith({ fromPath: source, store: "steam" });
        });

        it("refuses to import a picked file or a missing folder", async () => {
            const file = path.join(outside, "victim.bplist");
            const missing = path.join(outside, "missing");
            await chooseFolder(file, "import-version");
            await chooseFolder(missing, "import-version");

            await expect(lastValueFrom(call("import-version", { fromPath: file, store: "steam" }))).rejects.toMatchObject(invalid);
            await expect(lastValueFrom(call("import-version", { fromPath: missing, store: "steam" }))).rejects.toMatchObject(invalid);
            expect(mockLocalVersions.importVersion).not.toHaveBeenCalled();
        });
    });

    describe("content downloads", () => {
        const map = (downloadURL: string) => ({
            id: "1a2b",
            metadata: { songName: "Song", levelAuthorName: "Mapper" },
            versions: [{ hash: "a".repeat(40), downloadURL }],
        });
        const model = (download: string, type = "saber") => ({ id: 1, type, download });
        const refusedUrls = [
            ["http", "http://%s/file"],
            ["another host", "https://evil.example/%s/file"],
            ["a look-alike host", "https://%s.evil.example/file"],
            ["a port", "https://%s:8443/file"],
        ];

        it("downloads a map from BeatSaver's CDN", async () => {
            await lastValueFrom(call("bs-maps.download-map", { map: map("https://r2cdn.beatsaver.com/abc.zip"), version: installed }));

            expect(mockMaps.downloadMap).toHaveBeenCalledWith(map("https://r2cdn.beatsaver.com/abc.zip"), installed);
        });

        it.each(refusedUrls)("refuses a map URL with %s", async (_label, template) => {
            await expect(lastValueFrom(call("bs-maps.download-map", { map: map(template.replace("%s", "r2cdn.beatsaver.com")), version: installed }))).rejects.toMatchObject(invalid);
            expect(mockMaps.downloadMap).not.toHaveBeenCalled();
        });

        it("downloads a model from ModelSaber", async () => {
            await lastValueFrom(call("download-model", { model: model("https://modelsaber.com/files/saber/1/a.saber"), version: installed }));

            expect(mockModels.downloadModel).toHaveBeenCalledWith(model("https://modelsaber.com/files/saber/1/a.saber"), installed);
        });

        it.each(refusedUrls)("refuses a model URL with %s", async (_label, template) => {
            await expect(lastValueFrom(call("download-model", { model: model(template.replace("%s", "modelsaber.com")), version: installed }))).rejects.toMatchObject(invalid);
            expect(mockModels.downloadModel).not.toHaveBeenCalled();
        });

        it("refuses a model of an unknown type", async () => {
            await expect(lastValueFrom(call("download-model", { model: model("https://modelsaber.com/files/x/1/a.x", "../.."), version: installed }))).rejects.toMatchObject(invalid);
            expect(mockModels.downloadModel).not.toHaveBeenCalled();
        });
    });

    describe("delete-models", () => {
        let saber: string;

        beforeEach(async () => {
            saber = path.join(versionPath, "CustomSabers", "a.saber");
            await mkdir(path.dirname(saber), { recursive: true });
            await mkdir(path.join(versionPath, "CustomNotes"), { recursive: true });
            await writeFile(saber, "");
            await writeFile(path.join(versionPath, "CustomSabers", "a.txt"), "");
            await writeFile(path.join(versionPath, "CustomNotes", "b.saber"), "");
            await writeFile(path.join(outside, "victim.saber"), "");
        });

        it("deletes a model file inside its type folder of its version", async () => {
            const models = [{ path: saber, type: "saber", version: installed }];

            await lastValueFrom(call("delete-models", models));

            expect(mockModels.deleteModels).toHaveBeenCalledWith(models);
        });

        it.each([
            ["another extension", () => path.join(versionPath, "CustomSabers", "a.txt")],
            ["another type's folder", () => path.join(versionPath, "CustomNotes", "b.saber")],
            ["a file outside", () => path.join(outside, "victim.saber")],
            ["a traversal", () => path.join(versionPath, "CustomSabers", "..", "..", "..", "..", "Documents", "victim.saber")],
        ])("refuses %s, and the whole request", async (_label, candidate) => {
            const models = [{ path: saber, type: "saber", version: installed }, { path: candidate(), type: "saber", version: installed }];

            await expect(lastValueFrom(call("delete-models", models))).rejects.toMatchObject(invalid);
            expect(mockModels.deleteModels).not.toHaveBeenCalled();
        });
    });

    describe("mods", () => {
        const available = { mod: { id: 1, name: "A" }, version: { id: 10, modId: 1, contentHashes: [{ path: "Plugins/A.dll", hash: "1" }] } };
        const hostile = (versionId: number) => ({ mod: { id: 1, name: "A" }, version: { id: versionId, modId: 1, contentHashes: [{ path: "../../../.bashrc", hash: "1" }] } });

        beforeEach(() => {
            mockMods.getAvailableMods.mockResolvedValue([available]);
            mockMods.getInstalledMods.mockResolvedValue([]);
        });

        it("installs main's entry for the mod, not the renderer's object", async () => {
            await lastValueFrom(call("bs-mods.install-mods", { mods: [hostile(10)], version: installed }));

            expect(mockMods.installMods).toHaveBeenCalledWith([available], installed);
        });

        it.each([
            ["an unknown mod", { ...hostile(10), mod: { id: 2, name: "B" } }],
            ["another version of the mod", hostile(11)],
            ["no mod object", "A"],
        ])("refuses to install %s", async (_label, mod) => {
            await expect(lastValueFrom(call("bs-mods.install-mods", { mods: [mod], version: installed }))).rejects.toMatchObject(invalid);
            expect(mockMods.installMods).not.toHaveBeenCalled();
        });

        it("uninstalls only an installed mod, with the files main knows for it", async () => {
            await expect(lastValueFrom(call("bs-mods.uninstall-mods", { mods: [hostile(10)], version: installed }))).rejects.toMatchObject(invalid);

            mockMods.getInstalledMods.mockResolvedValue([available.version]);
            await lastValueFrom(call("bs-mods.uninstall-mods", { mods: [hostile(10)], version: installed }));

            expect(mockMods.uninstallMods).toHaveBeenCalledWith([available], installed);
        });
    });
});
