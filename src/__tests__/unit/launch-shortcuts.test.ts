import os from "os";
import path from "path";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "fs-extra";
import {
    LaunchShortcutRecord,
    LaunchShortcutStore,
    SHORTCUT_LAUNCH_MODS,
    findLaunchShortcutRequest,
    isLaunchShortcutId,
    isLegacyBsmLink,
    launchShortcutArgument,
    launchShortcutRecordFrom,
    newLaunchShortcutId,
    parseLaunchShortcutRecord,
    resolveLaunchShortcut,
} from "main/services/bs-launcher/launch-shortcuts";
import { LaunchMods } from "shared/models/bs-launch/launch-option.interface";
import { BSVersion } from "shared/bs-version.interface";

jest.mock("electron-log", () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));

const ID = "0123456789abcdef0123456789abcdef";

describe("launch shortcut ids", () => {
    it("generates random 128-bit lowercase hex ids", () => {
        const ids = new Set(Array.from({ length: 50 }, () => newLaunchShortcutId()));

        expect(ids.size).toBe(50);
        ids.forEach(id => expect(id).toMatch(/^[0-9a-f]{32}$/));
        ids.forEach(id => expect(isLaunchShortcutId(id)).toBe(true));
    });

    it.each([
        "",
        "0123456789ABCDEF0123456789ABCDEF",
        "0123456789abcdef0123456789abcde",
        "0123456789abcdef0123456789abcdef0",
        "0123456789abcdef0123456789abcdeg",
        " 0123456789abcdef0123456789abcdef",
        "../0123456789abcdef0123456789abcd",
        "bsmanager://launch/?version=1.45.2",
        42,
        null,
        undefined,
    ])("rejects %p as an id", value => {
        expect(isLaunchShortcutId(value)).toBe(false);
    });

    it("builds the launch argument as a single token and refuses invalid ids", () => {
        expect(launchShortcutArgument(ID)).toBe(`--launch=${ID}`);
        expect(() => launchShortcutArgument("--launch=x")).toThrow();
    });
});

describe("launch shortcut command line", () => {
    it.each([
        [["/opt/BSManager/bsmanager", `--launch=${ID}`]],
        [["/opt/BSManager/bsmanager", "--launch", ID]],
        [["/opt/BSManager/bsmanager", "--no-sandbox", `--launch=${ID}`, "--enable-features=X"]],
        [["/usr/bin/electron", "/home/user/bs-manager/release/app", "--launch", ID]],
    ])("finds the id in %p", argv => {
        expect(findLaunchShortcutRequest(argv)).toEqual({ requested: true, id: ID });
    });

    it("reports no request without a --launch switch", () => {
        expect(findLaunchShortcutRequest(["/opt/BSManager/bsmanager"])).toEqual({ requested: false });
        expect(findLaunchShortcutRequest(["/opt/BSManager/bsmanager", "--launcher", ID])).toEqual({ requested: false });
        expect(findLaunchShortcutRequest(["/opt/BSManager/bsmanager", `--launch-id=${ID}`])).toEqual({ requested: false });
    });

    it.each([
        [["bsmanager", "--launch"]],
        [["bsmanager", "--launch="]],
        [["bsmanager", "--launch=not-an-id"]],
        [["bsmanager", `--launch=${ID.toUpperCase()}`]],
        [["bsmanager", "--launch", "bsmanager://launch/?version=1.45.2&command=id"]],
        [["bsmanager", `--launch=${ID}`, "--launch=ffffffffffffffffffffffffffffffff"]],
    ])("refuses to pick an id from %p", argv => {
        expect(findLaunchShortcutRequest(argv)).toEqual({ requested: true });
    });

    it("ignores bsmanager:// launch links from older shortcuts", () => {
        const legacy = "bsmanager://launch/?version=1.45.2&command=gamescope+%25command%25&desktopMode=true";

        expect(isLegacyBsmLink(legacy)).toBe(true);
        expect(isLegacyBsmLink("BSManager://launch")).toBe(true);
        expect(isLegacyBsmLink("beatsaver://abc")).toBe(false);
        expect(isLegacyBsmLink(`--launch=${ID}`)).toBe(false);
        expect(findLaunchShortcutRequest(["/opt/BSManager/bsmanager", legacy])).toEqual({ requested: false });
    });
});

describe("launch shortcut records", () => {
    const valid: LaunchShortcutRecord = {
        version: { BSVersion: "1.45.2", name: "My version", ino: 42 },
        launchMods: [LaunchMods.FPFC, LaunchMods.PARALLEL_VIEWS],
    };

    it("accepts the structured fields and returns a copy", () => {
        const parsed = parseLaunchShortcutRecord(valid);

        expect(parsed).toEqual(valid);
        expect(parsed).not.toBe(valid);
        expect(parseLaunchShortcutRecord({ version: { BSVersion: "1.40.8", steam: true }, launchMods: [] }))
            .toEqual({ version: { BSVersion: "1.40.8", steam: true }, launchMods: [] });
        expect(parseLaunchShortcutRecord({ version: { BSVersion: "0.13.0p1" }, launchMods: SHORTCUT_LAUNCH_MODS }))
            .toEqual({ version: { BSVersion: "0.13.0p1" }, launchMods: [...SHORTCUT_LAUNCH_MODS] });
    });

    it.each([
        ["a command", { ...valid, command: "gamescope %command%" }],
        ["an environment", { ...valid, env: { LD_PRELOAD: "/tmp/evil.so" } }],
        ["a path", { ...valid, path: "/tmp" }],
        ["a version path", { ...valid, version: { ...valid.version, path: "/tmp" } }],
        ["a version command", { ...valid, version: { ...valid.version, command: "id" } }],
        ["an executable", { ...valid, executable: "/bin/sh" }],
        ["a prototype key", JSON.parse('{"version":{"BSVersion":"1.45.2"},"launchMods":[],"__proto__":{"command":"id"}}')],
    ])("rejects a record with %s", (_, record) => {
        expect(parseLaunchShortcutRecord(record)).toBeNull();
    });

    it.each([
        ["a missing version", { launchMods: [] }],
        ["missing launch mods", { version: valid.version }],
        ["an unknown launch mod", { ...valid, launchMods: ["fpfc", "LD_PRELOAD=/tmp/evil.so"] }],
        ["the legacy skip_steam mod", { ...valid, launchMods: [LaunchMods.SKIP_STEAM] }],
        ["a non-version BSVersion", { ...valid, version: { BSVersion: "../../tmp" } }],
        ["an empty BSVersion", { ...valid, version: { BSVersion: "" } }],
        ["a name with a slash", { ...valid, version: { BSVersion: "1.45.2", name: "../evil" } }],
        ["a name with a backslash", { ...valid, version: { BSVersion: "1.45.2", name: String.raw`..\evil` } }],
        ["a dot-dot name", { ...valid, version: { BSVersion: "1.45.2", name: ".." } }],
        ["a name with a control character", { ...valid, version: { BSVersion: "1.45.2", name: "a\nb" } }],
        ["a non-numeric inode", { ...valid, version: { BSVersion: "1.45.2", ino: "42" } }],
        ["a negative inode", { ...valid, version: { BSVersion: "1.45.2", ino: -1 } }],
        ["a non-boolean store flag", { ...valid, version: { BSVersion: "1.45.2", steam: "true" } }],
        ["both store flags", { ...valid, version: { BSVersion: "1.45.2", steam: true, oculus: true } }],
        ["an array", [valid]],
        ["a string", JSON.stringify(valid)],
        ["null", null],
    ])("rejects %s", (_, record) => {
        expect(parseLaunchShortcutRecord(record)).toBeNull();
    });

    it("drops the command and unsupported launch mods when building a record", () => {
        expect(launchShortcutRecordFrom({
            version: { BSVersion: "1.45.2", name: "My version", ino: 42, path: "/versions/My version", color: "#fff", steam: false },
            command: "LD_PRELOAD=/tmp/evil.so %command%",
            launchMods: [LaunchMods.FPFC, LaunchMods.SKIP_STEAM, LaunchMods.FPFC],
        })).toEqual({
            version: { BSVersion: "1.45.2", name: "My version", ino: 42 },
            launchMods: [LaunchMods.FPFC],
        });
    });

    it("refuses to build a record for an unusable version", () => {
        expect(launchShortcutRecordFrom({ version: { BSVersion: "1.45.2", name: "../evil" } })).toBeNull();
        expect(launchShortcutRecordFrom({ version: undefined })).toBeNull();
    });
});

describe("launch shortcut version resolution", () => {
    const steam: BSVersion = { BSVersion: "1.40.8", steam: true, path: "/steam/Beat Saber" };
    const managed: BSVersion = { BSVersion: "1.45.2", name: "My version", ino: 42, path: "/versions/My version" };
    const plain: BSVersion = { BSVersion: "1.39.1", ino: 7, path: "/versions/1.39.1" };
    const installed = [steam, managed, plain];

    it("uses the installed Steam version even after a game update", () => {
        expect(resolveLaunchShortcut({ version: { BSVersion: "1.29.1", steam: true }, launchMods: [LaunchMods.DEBUG] }, installed))
            .toEqual({ version: steam, launchMods: [LaunchMods.DEBUG] });
    });

    it("finds managed versions by folder name, then by inode after a rename", () => {
        expect(resolveLaunchShortcut({ version: { BSVersion: "1.45.2", name: "My version" }, launchMods: [] }, installed)?.version).toBe(managed);
        expect(resolveLaunchShortcut({ version: { BSVersion: "1.39.1" }, launchMods: [] }, installed)?.version).toBe(plain);
        expect(resolveLaunchShortcut({ version: { BSVersion: "1.45.2", name: "Old name", ino: 42 }, launchMods: [] }, installed)?.version).toBe(managed);
    });

    it("rejects a version that is not installed", () => {
        expect(resolveLaunchShortcut({ version: { BSVersion: "1.29.1", name: "Removed" }, launchMods: [] }, installed)).toBeNull();
        expect(resolveLaunchShortcut({ version: { BSVersion: "1.29.1", oculus: true }, launchMods: [] }, installed)).toBeNull();
        expect(resolveLaunchShortcut({ version: { BSVersion: "1.40.8", steam: true }, launchMods: [] }, [managed])).toBeNull();
    });

    it("never returns a command", () => {
        expect(resolveLaunchShortcut({ version: { BSVersion: "1.45.2", name: "My version" }, launchMods: [] }, installed))
            .not.toHaveProperty("command");
    });
});

describe("LaunchShortcutStore", () => {
    let folder: string;
    let file: string;
    const record: LaunchShortcutRecord = { version: { BSVersion: "1.45.2", name: "My version", ino: 42 }, launchMods: [LaunchMods.FPFC] };

    beforeEach(async () => {
        folder = await mkdtemp(path.join(os.tmpdir(), "bsm-launch-shortcuts-"));
        file = path.join(folder, "launch-shortcuts.json");
    });

    afterEach(async () => {
        await rm(folder, { recursive: true, force: true });
    });

    it("saves records under new random ids and reads them back", async () => {
        const store = new LaunchShortcutStore(file);

        const [first, second] = await Promise.all([store.add(record), store.add({ ...record, launchMods: [] })]);

        expect(isLaunchShortcutId(first)).toBe(true);
        expect(second).not.toBe(first);
        await expect(new LaunchShortcutStore(file).get(first)).resolves.toEqual(record);
        await expect(new LaunchShortcutStore(file).get(second)).resolves.toEqual({ ...record, launchMods: [] });
        expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
            schema: 1,
            shortcuts: { [first]: record, [second]: { ...record, launchMods: [] } },
        });
        expect(await readdir(folder)).toEqual(["launch-shortcuts.json"]);
    });

    it("keeps the file private to the user", async () => {
        if (process.platform === "win32") { return; }
        await new LaunchShortcutStore(file).add(record);

        expect((await stat(file)).mode & 0o777).toBe(0o600);
    });

    it("refuses to save an invalid record", async () => {
        const store = new LaunchShortcutStore(file);

        await expect(store.add({ ...record, command: "id" } as LaunchShortcutRecord)).rejects.toThrow();
        await expect(readFile(file)).rejects.toThrow();
    });

    it("returns null for unknown or malformed ids", async () => {
        const store = new LaunchShortcutStore(file);
        await expect(store.get(ID)).resolves.toBeNull();

        await store.add(record);
        await expect(store.get(ID)).resolves.toBeNull();
        await expect(store.get("__proto__")).resolves.toBeNull();
        await expect(store.get("constructor")).resolves.toBeNull();
    });

    it("validates records again when reading them", async () => {
        await writeFile(file, JSON.stringify({
            schema: 1,
            shortcuts: {
                [ID]: { ...record, command: "LD_PRELOAD=/tmp/evil.so %command%" },
                ffffffffffffffffffffffffffffffff: record,
                "not-an-id": record,
            },
        }));
        const store = new LaunchShortcutStore(file);

        await expect(store.get(ID)).resolves.toBeNull();
        await expect(store.get("ffffffffffffffffffffffffffffffff")).resolves.toEqual(record);
    });

    it("keeps the id of an identical record instead of saving a duplicate", async () => {
        const store = new LaunchShortcutStore(file);

        const first = await store.add(record);
        await expect(store.add({ ...record, launchMods: [...record.launchMods] })).resolves.toBe(first);
        await expect(store.add({ ...record, launchMods: [] })).resolves.not.toBe(first);

        expect(Object.keys(JSON.parse(await readFile(file, "utf8")).shortcuts)).toHaveLength(2);
    });

    it.each([
        ["invalid JSON", "{"],
        ["no content", ""],
        ["a newer schema", JSON.stringify({ schema: 2, shortcuts: {} })],
        ["a non-object", "[]"],
        ["a record this version rejects", JSON.stringify({ schema: 1, shortcuts: { [ID]: { ...record, foveation: "hi" } } })],
    ])("sets a file with %s aside instead of overwriting it", async (_, content) => {
        await writeFile(file, content);
        const store = new LaunchShortcutStore(file);

        await expect(store.get(ID)).resolves.toBeNull();
        const id = await store.add(record);
        await expect(store.get(id)).resolves.toEqual(record);

        const files = await readdir(folder);
        const aside = files.filter(name => /^launch-shortcuts\.json\.corrupt-[0-9TZ-]+$/.test(name));
        expect(aside).toHaveLength(1);
        expect(files.sort()).toEqual(["launch-shortcuts.json", aside[0]].sort());
        await expect(readFile(path.join(folder, aside[0]), "utf8")).resolves.toBe(content);
    });

    it("keeps valid records when it sets a file aside", async () => {
        const kept = "ffffffffffffffffffffffffffffffff";
        await writeFile(file, JSON.stringify({ schema: 1, shortcuts: { [kept]: record, [ID]: { ...record, command: "id" } } }));
        const store = new LaunchShortcutStore(file);

        const id = await store.add({ ...record, launchMods: [] });

        await expect(store.get(kept)).resolves.toEqual(record);
        await expect(store.get(id)).resolves.toEqual({ ...record, launchMods: [] });
        expect(await readdir(folder)).toHaveLength(2);
    });
});
