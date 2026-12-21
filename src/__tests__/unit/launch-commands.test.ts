import os from "os";
import path from "path";
import { mkdtemp, readFile, rm, stat, writeFile } from "fs-extra";
import {
    LaunchCommandStore,
    MAX_LAUNCH_COMMAND_LENGTH,
    isStorableLaunchCommand,
    launchCommandKey,
} from "main/services/bs-launcher/launch-commands";

jest.mock("electron-log", () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));

describe("launch command keys", () => {
    it("keys Steam and Oculus by store and other versions by folder name", () => {
        expect(launchCommandKey({ BSVersion: "1.44.1", steam: true, name: "x" })).toBe("steam");
        expect(launchCommandKey({ BSVersion: "1.44.1", oculus: true })).toBe("oculus");
        expect(launchCommandKey({ BSVersion: "1.44.1", name: "Modded" })).toBe("folder:Modded");
        expect(launchCommandKey({ BSVersion: "1.44.1" })).toBe("folder:1.44.1");
    });
});

describe("storable launch commands", () => {
    it.each([
        ["", true],
        ["gamemoderun %command%", true],
        ["a".repeat(MAX_LAUNCH_COMMAND_LENGTH), true],
        ["a".repeat(MAX_LAUNCH_COMMAND_LENGTH + 1), false],
        [" padded", false],
        ["tab\there", false],
        ["bidi\u202Eoverride", false],
        ["zero\u200Bwidth", false],
        ["line\u2028separator", false],
        ["no-break\u00A0space", false],
        ["ideographic\u3000space", false],
        ["braille\u2800blank", false],
        ["hangul\u115Ffiller", false],
        ["hangul\u1160filler", false],
        ["halfwidth\uFFA0filler", false],
        [42, false],
        [undefined, false],
    ])("%j -> %s", (value, storable) => {
        expect(isStorableLaunchCommand(value)).toBe(storable);
    });
});

describe("LaunchCommandStore", () => {
    let folder: string;
    let file: string;

    beforeEach(async () => {
        folder = await mkdtemp(path.join(os.tmpdir(), "bsm-launch-commands-"));
        file = path.join(folder, "launch-commands.json");
    });

    afterEach(async () => {
        await rm(folder, { recursive: true, force: true });
    });

    it("saves commands per version, reads them back and removes an empty one", async () => {
        const store = new LaunchCommandStore(file);

        await Promise.all([store.set("steam", "gamemoderun %command%"), store.set("folder:Modded", "MANGOHUD=1 %command%")]);

        await expect(new LaunchCommandStore(file).get("steam")).resolves.toBe("gamemoderun %command%");
        await expect(new LaunchCommandStore(file).get("folder:Modded")).resolves.toBe("MANGOHUD=1 %command%");
        await expect(store.get("oculus")).resolves.toBeUndefined();

        await store.set("steam", "");
        await expect(store.get("steam")).resolves.toBeUndefined();
        expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ schema: 1, commands: { "folder:Modded": "MANGOHUD=1 %command%" } });
    });

    it("keeps the file private to the user", async () => {
        if (process.platform === "win32") { return; }
        await new LaunchCommandStore(file).set("steam", "gamemoderun %command%");

        expect((await stat(file)).mode & 0o777).toBe(0o600);
    });

    it("refuses invalid keys and commands", async () => {
        const store = new LaunchCommandStore(file);

        await expect(store.set("../evil", "id")).rejects.toThrow();
        await expect(store.set("steam", "a\u202Eb")).rejects.toThrow();
        await expect(readFile(file)).rejects.toThrow();
    });

    it("ignores unreadable files and invalid entries", async () => {
        await writeFile(file, "not json");
        await expect(new LaunchCommandStore(file).get("steam")).resolves.toBeUndefined();

        await writeFile(file, JSON.stringify({ schema: 1, commands: { steam: "ok %command%", oculus: "a\nb", other: "y" } }));
        const store = new LaunchCommandStore(file);
        await expect(store.get("steam")).resolves.toBe("ok %command%");
        await expect(store.get("oculus")).resolves.toBeUndefined();
        await expect(store.get("other")).resolves.toBeUndefined();
    });
});
