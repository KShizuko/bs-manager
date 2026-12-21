import { Observable, lastValueFrom, toArray } from "rxjs";
import { BSVersionLibService } from "main/services/bs-version-lib.service";
import { BSVersion } from "shared/bs-version.interface";

jest.mock("electron-log", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("main/services/utils.service", () => ({
    UtilsService: { getInstance: jest.fn(() => ({ getAssestsJsonsPath: jest.fn(() => "C:/assets") })) },
}));

type BSVersionLibInternals = {
    getLocalVersions: () => Promise<unknown>;
};

const BUNDLED_VERSIONS: BSVersion[] = [
    { BSVersion: "1.40.8", BSManifest: "8437413909225671968", ReleaseDate: "1753369967", year: "2025", recommended: true },
    { BSVersion: "1.41.1", BSManifest: "1234567890123456789", ReleaseDate: "1756000000", year: "2025" },
];

function collect<T>(stream: Observable<T>): Promise<T[]> {
    return lastValueFrom(stream.pipe(toArray()));
}

function createHarness(localResult: unknown | Promise<unknown> = BUNDLED_VERSIONS) {
    (BSVersionLibService as any).instance = undefined;
    const service = BSVersionLibService.getInstance();
    const internals = service as unknown as BSVersionLibInternals;
    const getLocalVersions = jest.spyOn(internals, "getLocalVersions").mockImplementation(() => Promise.resolve(localResult));

    return { service, getLocalVersions };
}

describe("BSVersionLibService bundled catalog", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (BSVersionLibService as any).instance = undefined;
    });

    afterEach(() => {
        jest.restoreAllMocks();
        (BSVersionLibService as any).instance = undefined;
    });

    it("emits the bundled catalog once and caches it", async () => {
        const { service, getLocalVersions } = createHarness();

        await expect(collect(service.getAvailableVersions$())).resolves.toEqual([BUNDLED_VERSIONS]);
        await expect(service.getCachedVersions()).resolves.toEqual(BUNDLED_VERSIONS);
        expect(getLocalVersions).toHaveBeenCalledTimes(1);
    });

    it("reads the catalog once for concurrent callers", async () => {
        const { service, getLocalVersions } = createHarness();

        const results = await Promise.all([service.getCachedVersions(), service.getCachedVersions(), collect(service.getAvailableVersions$())]);

        expect(results).toEqual([BUNDLED_VERSIONS, BUNDLED_VERSIONS, [BUNDLED_VERSIONS]]);
        expect(getLocalVersions).toHaveBeenCalledTimes(1);
    });

    it("rebuilds entries without injected fields and leaves out invalid ones", async () => {
        const { service } = createHarness([
            { ...BUNDLED_VERSIONS[0], name: "../../../Documents", steam: true, path: "/home/user" },
            { BSVersion: "../../../Documents" },
            BUNDLED_VERSIONS[1],
        ]);

        await expect(service.getCachedVersions()).resolves.toEqual(BUNDLED_VERSIONS);
    });

    it.each([
        ["a catalog that is not an array", () => Promise.resolve({ versions: BUNDLED_VERSIONS })],
        ["a read failure", () => Promise.reject(new Error("missing bundled catalog"))],
    ])("falls back to an empty catalog after %s", async (_label, localResult) => {
        const { service } = createHarness(localResult());

        await expect(collect(service.getAvailableVersions$())).resolves.toEqual([[]]);
        await expect(service.getCachedVersions()).resolves.toEqual([]);
    });

    it("finds version details in the bundled catalog", async () => {
        const { service } = createHarness();

        await expect(service.getVersionDetails("1.41.1")).resolves.toEqual(BUNDLED_VERSIONS[1]);
        await expect(service.getVersionDetails("../1.41.1")).resolves.toBeUndefined();
    });
});
