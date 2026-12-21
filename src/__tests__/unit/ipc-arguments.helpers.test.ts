import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { DialogChoices, INVALID_IPC_ARGUMENT_CODE, filterUserPickedFiles, findInstalledVersion, isHttpsUrl, resolvePathInRoots, resolveRelativeFolder } from "main/helpers/ipc-arguments.helpers";
import { BSVersion } from "shared/bs-version.interface";
import { isShareableVersionFolder } from "shared/constants";

const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";
const invalid = { code: INVALID_IPC_ARGUMENT_CODE };

describe("isHttpsUrl", () => {
    it.each(["https://github.com/owner/mod", "https://www.patreon.com/bsmanager"])("accepts %p", url => {
        expect(isHttpsUrl(url)).toBe(true);
    });

    it.each([
        ["http", "http://example.com"],
        ["file", "file:///etc/passwd"],
        ["smb", "smb://host/share"],
        ["steam", "steam://run/620980"],
        ["credentials", "https://user:pass@example.com"],
        ["not a URL", "example.com"],
        ["not a string", 42],
    ])("refuses %s", (_label, url) => {
        expect(isHttpsUrl(url)).toBe(false);
    });

    it("checks the host and its subdomains when hosts are given", () => {
        expect(isHttpsUrl("https://r2cdn.beatsaver.com/abc.zip", ["beatsaver.com"])).toBe(true);
        expect(isHttpsUrl("https://beatsaver.com/abc.zip", ["beatsaver.com"])).toBe(true);
        expect(isHttpsUrl("https://evilbeatsaver.com/abc.zip", ["beatsaver.com"])).toBe(false);
        expect(isHttpsUrl("https://beatsaver.com.evil.net/abc.zip", ["beatsaver.com"])).toBe(false);
        expect(isHttpsUrl("https://r2cdn.beatsaver.com:8443/abc.zip", ["beatsaver.com"])).toBe(false);
        expect(isHttpsUrl("https://r2cdn.beatsaver.com:443/abc.zip", ["beatsaver.com"])).toBe(true);
        expect(isHttpsUrl("http://r2cdn.beatsaver.com/abc.zip", ["beatsaver.com"])).toBe(false);
    });
});

describe("findInstalledVersion", () => {
    const steam: BSVersion = { BSVersion: "1.40.8", steam: true, path: "/steam/Beat Saber" };
    const plain: BSVersion = { BSVersion: "1.40.8", path: "/versions/1.40.8" };
    const named: BSVersion = { BSVersion: "1.40.8", name: "Modded", path: "/versions/Modded" };
    const installed = [steam, plain, named];

    it("returns main's entry, not the renderer's object", () => {
        const found = findInstalledVersion({ BSVersion: "1.40.8", name: "Modded", path: "/home/user", BSManifest: "1" }, installed);
        expect(found).toBe(named);
    });

    it("selects by store flags among main's versions", () => {
        expect(findInstalledVersion({ BSVersion: "1.40.8", steam: true }, installed)).toBe(steam);
        expect(findInstalledVersion({ BSVersion: "1.40.8" }, installed)).toBe(plain);
        expect(findInstalledVersion({ BSVersion: "1.40.8", oculus: true }, installed)).toBeUndefined();
    });

    it.each([
        ["an unknown folder name", { BSVersion: "1.40.8", name: "../../Documents" }],
        ["an unknown version", { BSVersion: "1.39.1" }],
        ["a non-string name", { BSVersion: "1.40.8", name: 3 }],
        ["no object", "1.40.8"],
        ["null", null],
    ])("refuses %s", (_label, requested) => {
        expect(findInstalledVersion(requested, installed)).toBeUndefined();
    });
});

describe("path confinement", () => {
    let temp: string;
    let root: string;
    let outside: string;

    beforeEach(async () => {
        temp = await realpath(await mkdtemp(path.join(os.tmpdir(), "bs-manager-ipc-args-")));
        root = path.join(temp, "BSManager", "SharedContent", "Playlists");
        outside = path.join(temp, "Documents");
        await mkdir(root, { recursive: true });
        await mkdir(outside, { recursive: true });
        await writeFile(path.join(root, "a.bplist"), "{}");
        await writeFile(path.join(outside, "victim.bplist"), "{}");
    });

    afterEach(async () => {
        await rm(temp, { recursive: true, force: true });
    });

    describe("resolvePathInRoots", () => {
        it("accepts an entry inside a root and returns it unchanged", async () => {
            const file = path.join(root, "a.bplist");
            await expect(resolvePathInRoots(file, [root], "file")).resolves.toBe(file);
            await expect(resolvePathInRoots(file, [null, root], "any")).resolves.toBe(file);
        });

        it("accepts an entry of a root reached through a link (a linked version folder)", async () => {
            const linkedRoot = path.join(temp, "linked-playlists");
            await symlink(root, linkedRoot, LINK_TYPE);
            await expect(resolvePathInRoots(path.join(linkedRoot, "a.bplist"), [linkedRoot], "file")).resolves.toBe(path.join(linkedRoot, "a.bplist"));
        });

        it.each([
            ["a traversal", (r: string) => path.join(r, "..", "..", "..", "Documents", "victim.bplist")],
            ["a raw .. path", (r: string) => `${r}/../../../Documents/victim.bplist`],
            ["an absolute path outside", () => path.join(temp, "Documents", "victim.bplist")],
            ["a relative path", () => "a.bplist"],
            ["the root itself", (r: string) => r],
            ["a missing file", (r: string) => path.join(r, "missing.bplist")],
        ])("refuses %s", async (_label, candidate) => {
            await expect(resolvePathInRoots(candidate(root), [root], "any")).rejects.toMatchObject(invalid);
        });

        it("refuses a link inside the root that points out", async () => {
            await symlink(path.join(outside, "victim.bplist"), path.join(root, "evil.bplist"));
            await expect(resolvePathInRoots(path.join(root, "evil.bplist"), [root], "file")).rejects.toMatchObject(invalid);
        });

        it("refuses an entry below a linked folder that points out", async () => {
            await symlink(outside, path.join(root, "linked"), LINK_TYPE);
            await expect(resolvePathInRoots(path.join(root, "linked", "victim.bplist"), [root], "file")).rejects.toMatchObject(invalid);
        });

        it("refuses the wrong kind of entry and non-strings", async () => {
            await mkdir(path.join(root, "folder"));
            await expect(resolvePathInRoots(path.join(root, "folder"), [root], "file")).rejects.toMatchObject(invalid);
            await expect(resolvePathInRoots(path.join(root, "a.bplist"), [root], "directory")).rejects.toMatchObject(invalid);
            await expect(resolvePathInRoots({ path: path.join(root, "a.bplist") }, [root], "any")).rejects.toMatchObject(invalid);
        });
    });

    describe("resolveRelativeFolder", () => {
        let version: string;

        beforeEach(async () => {
            version = path.join(temp, "BSManager", "BSInstances", "1.40.8");
            await mkdir(path.join(version, "Beat Saber_Data", "CustomLevels"), { recursive: true });
        });

        it("returns the normalized relative folder", async () => {
            await expect(resolveRelativeFolder(version, "Beat Saber_Data/CustomLevels")).resolves.toBe(path.join("Beat Saber_Data", "CustomLevels"));
            await expect(resolveRelativeFolder(version, "UserData")).resolves.toBe("UserData");
        });

        it.each([
            ["the parent", ".."],
            ["a traversal", "../../Documents"],
            ["a hidden traversal", "Beat Saber_Data/../../1.39.1"],
            ["the version folder itself", "."],
            ["an empty path", ""],
            ["an absolute path", "/home/user/Documents"],
            ["a Windows absolute path", "C:\\Users"],
            ["a NUL byte", "UserData\0"],
            ["not a string", 1],
        ])("refuses %s", async (_label, relativeFolder) => {
            await expect(resolveRelativeFolder(version, relativeFolder)).rejects.toMatchObject(invalid);
        });

        it("refuses a folder whose parent is a link out of the version", async () => {
            await symlink(outside, path.join(version, "Linked"), LINK_TYPE);
            await expect(resolveRelativeFolder(version, "Linked/Saves")).rejects.toMatchObject(invalid);
        });

        it("accepts a folder that is already a link to the shared folder", async () => {
            await symlink(root, path.join(version, "Playlists"), LINK_TYPE);
            await expect(resolveRelativeFolder(version, "Playlists")).resolves.toBe("Playlists");
        });
    });

    describe("filterUserPickedFiles", () => {
        it("keeps existing regular files of the expected type", async () => {
            const picked = path.join(outside, "victim.bplist");
            await mkdir(path.join(outside, "folder.bplist"));
            const paths = [picked, path.join(outside, "missing.bplist"), path.join(outside, "folder.bplist"), path.join(outside, "notes.txt"), "relative.bplist", 3];

            await expect(filterUserPickedFiles(paths, [".bplist"])).resolves.toEqual([picked]);
        });

        it("refuses a non-array", async () => {
            await expect(filterUserPickedFiles(path.join(outside, "victim.bplist"), [".bplist"])).rejects.toMatchObject(invalid);
        });
    });
});

describe("isShareableVersionFolder", () => {
    it.each(["Playlists", "CustomSabers", "UserData", "Beat Saber_Data/CustomLevels", "Beat Saber_Data\\CustomWIPLevels", "beat saber_data/customlevels/sub"])("allows %p", folder => {
        expect(isShareableVersionFolder(folder)).toBe(true);
    });

    it.each(["", "/", "Plugins", "PLUGINS/x", "Libs", "IPA/Pending", ".bs-download", ".DepotDownloader", "MonoBleedingEdge", "Beat Saber_Data", "Beat Saber_Data/Managed", "Beat Saber_Data/StreamingAssets"])("refuses %p", folder => {
        expect(isShareableVersionFolder(folder)).toBe(false);
    });
});

describe("DialogChoices", () => {
    const chosen = path.resolve("/home/user/Maps.zip");

    it("hands out a destination the user chose once", () => {
        const choices = new DialogChoices();
        choices.remember([chosen], "export");

        expect(choices.take(chosen, "export")).toBe(chosen);
        expect(() => choices.take(chosen, "export")).toThrow(expect.objectContaining(invalid));
    });

    it("refuses a destination the user didn't choose", () => {
        const choices = new DialogChoices();
        choices.remember([chosen], "export");

        expect(() => choices.take(path.resolve("/home/user/.bashrc"), "export")).toThrow(expect.objectContaining(invalid));
        expect(() => choices.take("Maps.zip", "export")).toThrow(expect.objectContaining(invalid));
        expect(() => choices.take(undefined, "export")).toThrow(expect.objectContaining(invalid));
    });

    it("serves a pick only for its purpose", () => {
        const choices = new DialogChoices();
        choices.remember([chosen], "import-version");

        expect(() => choices.take(chosen, "export")).toThrow(expect.objectContaining(invalid));
        expect(choices.take(chosen, "import-version")).toBe(chosen);
    });

    it("forgets a pick after two minutes", () => {
        const choices = new DialogChoices();
        choices.remember([chosen], "export", 1_000);

        expect(() => choices.take(chosen, "export", 1_000 + 2 * 60_000 + 1)).toThrow(expect.objectContaining(invalid));
    });
});
