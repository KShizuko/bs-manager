import { mkdir, mkdtemp, realpath, rm } from "fs/promises";
import os from "os";
import path from "path";
import { DownloadVersionSources, resolveDownloadVersion } from "main/services/bs-version-download/download-version";
import { resolveSteamDownloadDestination } from "main/services/bs-version-download/steam-download-destination";
import { resolveVersionFolder } from "main/helpers/version-folder.helpers";
import { BSVersion } from "shared/bs-version.interface";

jest.mock("electron", () => ({ app: { getPath: () => "", getName: () => "" } }));
jest.mock("electron-log", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const catalog: BSVersion[] = [
    { BSVersion: "1.44.1", BSManifest: "11111111111111111111", OculusBinaryId: "123" },
    { BSVersion: "1.40.8", BSManifest: "22222222222222222222" },
];

function sources(installed: BSVersion[] = []): DownloadVersionSources & { catalogEntry: jest.Mock; installedVersions: jest.Mock } {
    return {
        catalogEntry: jest.fn(async (version: string) => catalog.find(entry => entry.BSVersion === version)),
        installedVersions: jest.fn(async () => installed),
    };
}

describe("resolveDownloadVersion", () => {
    it("takes the build ids from the catalog and nothing else from the renderer", async () => {
        const requested = { BSVersion: "1.44.1", BSManifest: "99999999999999999999", OculusBinaryId: "666", name: "../../Documents", path: "/home/user", steam: true, oculus: true, metadata: { store: "steam", id: "x" } };

        const version = await resolveDownloadVersion(requested, false, sources());

        expect(version).toEqual(catalog[0]);
        expect(version).not.toBe(catalog[0]);
    });

    it("refuses a version that isn't in the catalog", async () => {
        await expect(resolveDownloadVersion({ BSVersion: "1.47.0", BSManifest: "1" }, false, sources())).rejects.toMatchObject({ code: "UnknownVersion" });
    });

    it.each([["no object", "1.44.1"], ["no BSVersion", { BSManifest: "1" }], ["null", null]])("refuses %s", async (_label, requested) => {
        await expect(resolveDownloadVersion(requested, false, sources())).rejects.toMatchObject({ code: "InvalidIpcArgument" });
    });

    it("verifies an installed version in its own folder, with the catalog's manifest", async () => {
        const installed: BSVersion[] = [{ BSVersion: "1.44.1", name: "Modded", path: "/versions/Modded", BSManifest: "11111111111111111111" }];

        const version = await resolveDownloadVersion({ BSVersion: "1.44.1", name: "Modded", BSManifest: "99999999999999999999" }, true, sources(installed));

        expect(version).toEqual({ ...catalog[0], name: "Modded" });
    });

    it("refuses to verify a version main doesn't find installed", async () => {
        const installed: BSVersion[] = [{ BSVersion: "1.44.1", path: "/versions/1.44.1" }];

        await expect(resolveDownloadVersion({ BSVersion: "1.44.1", name: "../../Documents" }, true, sources(installed))).rejects.toMatchObject({ code: "VersionNotFound" });
        await expect(resolveDownloadVersion({ BSVersion: "1.40.8" }, true, sources(installed))).rejects.toMatchObject({ code: "VersionNotFound" });
    });

    it.each([["Steam's", { steam: true }], ["Oculus'", { oculus: true }]])("refuses to verify %s own install", async (_label, store) => {
        const installed: BSVersion[] = [{ BSVersion: "1.44.1", ...store, path: "/store/Beat Saber" }];
        const fromSources = sources(installed);

        await expect(resolveDownloadVersion({ BSVersion: "1.44.1", ...store }, true, fromSources)).rejects.toMatchObject({ code: "CantVerifyOfficialVersion" });
        expect(fromSources.catalogEntry).not.toHaveBeenCalled();
    });
});

describe("Steam download destination of a resolved version", () => {
    let temp: string;
    let versionsDirectory: string;

    beforeEach(async () => {
        temp = await realpath(await mkdtemp(path.join(os.tmpdir(), "bs-manager-download-version-")));
        versionsDirectory = path.join(temp, "BSInstances");
        await mkdir(versionsDirectory, { recursive: true });
    });

    afterEach(async () => {
        await rm(temp, { recursive: true, force: true });
    });

    it("downloads a renderer's hostile request into the versions directory", async () => {
        const bsVersion = await resolveDownloadVersion({ BSVersion: "1.44.1", name: "../../Documents", steam: true }, false, sources());

        const { directory, version } = await resolveSteamDownloadDestination({ bsVersion, isVerification: false }, {
            depot: "620981",
            versionPath: requested => resolveVersionFolder(versionsDirectory, requested.name ?? requested.BSVersion),
            versionsDirectory: () => versionsDirectory,
        });

        expect(directory).toBe(path.join(versionsDirectory, "1.44.1"));
        expect(version).toMatchObject({ BSVersion: "1.44.1", BSManifest: catalog[0].BSManifest });
        expect(version.steam).toBeUndefined();
    });
});
