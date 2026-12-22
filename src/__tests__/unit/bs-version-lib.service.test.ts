import path from "path";
import { readJSON } from "fs-extra";
import { Observable, lastValueFrom, toArray } from "rxjs";
import { BSVersionLibService } from "main/services/bs-version-lib.service";
import { BSVersion } from "shared/bs-version.interface";

jest.mock("electron-log", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("fs-extra", () => ({ readJSON: jest.fn() }));
jest.mock("main/services/utils.service", () => ({
    UtilsService: { getInstance: () => ({ getAssestsJsonsPath: () => "C:/assets" }) },
}));
// The copy an earlier BSManager stored in the user's data
jest.mock("main/services/static-configuration.service", () => ({
    StaticConfigurationService: { getInstance: () => ({ get: () => [{ BSVersion: "1.0.0" }] }) },
}));

const readJSONMock = readJSON as unknown as jest.Mock;

const PACKAGED_VERSIONS: BSVersion[] = [
    { BSVersion: "1.40.8", ReleaseDate: "2025-04-10" },
];

function collect<T>(stream: Observable<T>): Promise<T[]> {
    return lastValueFrom(stream.pipe(toArray()));
}

describe("BSVersionLibService", () => {
    let service: BSVersionLibService;

    beforeEach(() => {
        readJSONMock.mockReset();
        (BSVersionLibService as any).instance = undefined;
        service = BSVersionLibService.getInstance();
    });

    it("uses the packaged list, not an older copy in the user's data", async () => {
        readJSONMock.mockResolvedValue(PACKAGED_VERSIONS);

        await expect(collect(service.getAvailableVersions$())).resolves.toEqual([PACKAGED_VERSIONS]);
        await expect(service.getVersionDetails("1.40.8")).resolves.toBe(PACKAGED_VERSIONS[0]);
        expect(readJSONMock).toHaveBeenCalledTimes(1);
        expect(readJSONMock).toHaveBeenCalledWith(path.join("C:/assets", "bs-versions.json"));
    });

    it("reads the list once for concurrent streams", async () => {
        readJSONMock.mockResolvedValue(PACKAGED_VERSIONS);

        await expect(Promise.all([
            collect(service.getAvailableVersions$()),
            collect(service.getAvailableVersions$()),
        ])).resolves.toEqual([[PACKAGED_VERSIONS], [PACKAGED_VERSIONS]]);
        expect(readJSONMock).toHaveBeenCalledTimes(1);
    });

    it("normalizes an invalid list", async () => {
        readJSONMock.mockResolvedValue([{ ReleaseDate: "2025-04-10" }]);

        await expect(collect(service.getAvailableVersions$())).resolves.toEqual([[]]);
    });

    it("continues with an empty list after a read failure", async () => {
        readJSONMock.mockRejectedValue(new Error("corrupted list"));

        await expect(collect(service.getAvailableVersions$())).resolves.toEqual([[]]);
    });
});
