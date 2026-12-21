import { readFileSync } from "fs";
import path from "path";
import { bsVersionTokenPattern, parseBSVersionCatalog, parseBSVersionCatalogEntry } from "main/helpers/bs-version-catalog.helpers";

const BUNDLED_CATALOG_PATH = path.resolve(__dirname, "..", "..", "..", "assets", "jsons", "bs-versions.json");

const VALID_ENTRY = {
    BSVersion: "1.40.8",
    BSManifest: "8437413909225671968",
    OculusBinaryId: "9637940462972313",
    ReleaseURL: "https://steamcommunity.com/games/620980/announcements/detail/510712822654566578",
    ReleaseImg: "https://clan.fastly.steamstatic.com/images//32055887/5e32755428ba8f737bf7e9cb7cfc58465b72818c.png",
    ReleaseDate: "1753369967",
    year: "2025",
    recommended: true,
};

describe("parseBSVersionCatalogEntry", () => {
    it("keeps every known field of a valid entry", () => {
        expect(parseBSVersionCatalogEntry(VALID_ENTRY)).toEqual(VALID_ENTRY);
    });

    it("returns a new object rather than the parsed one", () => {
        expect(parseBSVersionCatalogEntry(VALID_ENTRY)).not.toBe(VALID_ENTRY);
    });

    it.each(["0.10.2p1", "1.0.0", "1.40.13"])("accepts the version format %s", bsVersion => {
        expect(parseBSVersionCatalogEntry({ BSVersion: bsVersion })).toEqual({ BSVersion: bsVersion });
    });

    it("drops fields that would choose a folder or a store", () => {
        const hostile = {
            ...VALID_ENTRY,
            name: "../../../Documents",
            path: "/home/user",
            steam: true,
            oculus: true,
            ino: 42,
            color: "#fff",
            metadata: { id: "x", store: "steam" },
            unknown: "value",
        };

        expect(parseBSVersionCatalogEntry(hostile)).toEqual(VALID_ENTRY);
    });

    it.each([
        ["a traversal", "../../../Documents"],
        ["a version followed by a path", "1.40.8/../../x"],
        ["a backslash", "1.40.8\\x"],
        ["an absolute path", "/home/user"],
        ["a NUL byte", "1.40.8\0"],
        ["an empty string", ""],
        ["a two-part version", "1.40"],
        ["a suffix other than pN", "1.40.8b1"],
        ["a number", 1.4],
        ["null", null],
    ])("refuses an entry whose BSVersion is %s", (_label, bsVersion) => {
        expect(parseBSVersionCatalogEntry({ ...VALID_ENTRY, BSVersion: bsVersion })).toBeNull();
    });

    it.each([
        ["BSManifest", "84374139092256719a8"],
        ["BSManifest", 1234],
        ["BSManifest", "123456789012345678901"],
        ["OculusBinaryId", "-1"],
        ["OculusBinaryId", ""],
    ])("refuses an entry with a malformed %s %p", (field, value) => {
        expect(parseBSVersionCatalogEntry({ ...VALID_ENTRY, [field]: value })).toBeNull();
    });

    it("drops malformed display fields and keeps the entry", () => {
        const entry = {
            BSVersion: "1.40.8",
            ReleaseURL: "http://steamcommunity.com/games/620980/announcements",
            ReleaseImg: "data:image/svg+xml,<svg/>",
            ReleaseDate: "2025-07-24",
            year: "25",
            recommended: "true",
        };

        expect(parseBSVersionCatalogEntry(entry)).toEqual({ BSVersion: "1.40.8" });
    });

    it.each([[null], [undefined], ["1.40.8"], [42], [[VALID_ENTRY]]])("refuses a non-object entry %p", value => {
        expect(parseBSVersionCatalogEntry(value)).toBeNull();
    });
});

describe("parseBSVersionCatalog", () => {
    it.each([[null], [{}], ["[]"], [{ versions: [VALID_ENTRY] }]])("refuses a catalog that is not an array: %p", value => {
        expect(parseBSVersionCatalog(value)).toBeNull();
    });

    it("leaves out invalid entries and repeated versions, keeping the first", () => {
        const catalog = [
            { BSVersion: "1.39.1", BSManifest: "1" },
            { BSVersion: "../../../Documents" },
            { BSVersion: "1.39.1", BSManifest: "2" },
            { BSVersion: "1.40.0", steam: true },
        ];

        expect(parseBSVersionCatalog(catalog)).toEqual([
            { BSVersion: "1.39.1", BSManifest: "1" },
            { BSVersion: "1.40.0" },
        ]);
    });

    it("keeps every bundled entry unchanged", () => {
        const bundled: unknown[] = JSON.parse(readFileSync(BUNDLED_CATALOG_PATH, "utf-8"));

        expect(bundled.length).toBeGreaterThan(0);
        expect(parseBSVersionCatalog(bundled)).toEqual(bundled);
    });
});

describe("bsVersionTokenPattern", () => {
    it.each([
        ["1.40.8", "\0 1.40.8_7400"],
        ["1.40.8", "1.40.8"],
        ["1.40.10", "\u00011.40.10_8100\u0002"],
        ["0.10.2p1", "metadata 0.10.2p1 metadata"],
        ["0.10.2p1", "\0 0.10.2p1A"],
        ["1.40.8", "\0 1.40.8.x"],
    ])("finds %p in %p", (bsVersion, line) => {
        expect(bsVersionTokenPattern(bsVersion).test(line)).toBe(true);
    });

    it.each([
        ["1.40.1", "\0 1.40.10_8100"],
        ["1.40.1", "\0 1.40.1p1"],
        ["0.40.1", "\0 10.40.1_8100"],
        ["1.40.8", "2022.3.33f1 11.40.8"],
        ["3.33", "2022.3.33f1"],
        ["1.2", "metadata 1.2.10 metadata"],
    ])("does not find %p inside %p", (bsVersion, line) => {
        expect(bsVersionTokenPattern(bsVersion).test(line)).toBe(false);
    });

    it("treats regex metacharacters in the version literally", () => {
        expect(bsVersionTokenPattern("1.40.8").test("\0 1x40x8_7400")).toBe(false);
    });
});
