import { mkdir, mkdtemp, realpath, rm, symlink } from "fs/promises";
import os from "os";
import path from "path";
import { INVALID_VERSION_FOLDER_CODE, isValidVersionFolderName, resolveVersionFolder } from "main/helpers/version-folder.helpers";

const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

describe("isValidVersionFolderName", () => {
    it.each(["1.40.8", "0.10.2p1", "My modded 1.40.8", "1.40.8 (1)", "..hidden"])("accepts %p", name => {
        expect(isValidVersionFolderName(name)).toBe(true);
    });

    it.each([
        [""],
        ["."],
        [".."],
        ["../Documents"],
        ["../../../Documents"],
        ["a/b"],
        ["a\\b"],
        ["/etc"],
        ["C:\\Windows"],
        ["1.40.8\0"],
        [undefined],
        [null],
        [42],
    ])("refuses %p", name => {
        expect(isValidVersionFolderName(name)).toBe(false);
    });
});

describe("resolveVersionFolder", () => {
    let tempDirectory: string;
    let versionsDirectory: string;

    beforeEach(async () => {
        tempDirectory = await realpath(await mkdtemp(path.join(os.tmpdir(), "bs-manager-version-folder-")));
        versionsDirectory = path.join(tempDirectory, "BSManager", "BSInstances");
        await mkdir(versionsDirectory, { recursive: true });
    });

    afterEach(async () => {
        await rm(tempDirectory, { recursive: true, force: true });
    });

    it("returns the folder directly inside the versions directory, installed or not", async () => {
        await mkdir(path.join(versionsDirectory, "1.40.8"));

        await expect(resolveVersionFolder(versionsDirectory, "1.40.8")).resolves.toBe(path.join(versionsDirectory, "1.40.8"));
        await expect(resolveVersionFolder(versionsDirectory, "1.39.1")).resolves.toBe(path.join(versionsDirectory, "1.39.1"));
    });

    it("works before the versions directory exists", async () => {
        const missingDirectory = path.join(tempDirectory, "missing", "BSInstances");

        await expect(resolveVersionFolder(missingDirectory, "1.40.8")).resolves.toBe(path.join(missingDirectory, "1.40.8"));
    });

    it.each([
        ["a traversal", "../../../Documents"],
        ["the parent", ".."],
        ["the versions directory itself", ""],
        ["a nested path", "1.40.8/Beat Saber_Data"],
        ["a backslash path", "..\\Documents"],
        ["an absolute path", "/etc"],
        ["a NUL byte", "1.40.8\0"],
    ])("refuses %s", async (_label, name) => {
        await expect(resolveVersionFolder(versionsDirectory, name)).rejects.toMatchObject({ code: INVALID_VERSION_FOLDER_CODE });
    });

    it("refuses an existing link whose target is outside the versions directory", async () => {
        const outside = path.join(tempDirectory, "Documents");
        await mkdir(outside);
        await symlink(outside, path.join(versionsDirectory, "1.40.8"), LINK_TYPE);

        await expect(resolveVersionFolder(versionsDirectory, "1.40.8")).rejects.toMatchObject({ code: INVALID_VERSION_FOLDER_CODE });
    });

    it("refuses a dangling link, which writes would follow", async () => {
        await symlink(path.join(tempDirectory, "not-yet-created"), path.join(versionsDirectory, "1.40.8"), LINK_TYPE);

        await expect(resolveVersionFolder(versionsDirectory, "1.40.8")).rejects.toMatchObject({ code: INVALID_VERSION_FOLDER_CODE });
    });

    it("accepts a link whose target stays inside the versions directory", async () => {
        await mkdir(path.join(versionsDirectory, "1.40.8"));
        await symlink(path.join(versionsDirectory, "1.40.8"), path.join(versionsDirectory, "alias"), LINK_TYPE);

        await expect(resolveVersionFolder(versionsDirectory, "alias")).resolves.toBe(path.join(versionsDirectory, "alias"));
    });

    it("accepts a versions directory reached through a link", async () => {
        const linkedInstallation = path.join(tempDirectory, "linked");
        await symlink(path.join(tempDirectory, "BSManager"), linkedInstallation, LINK_TYPE);
        const linkedVersions = path.join(linkedInstallation, "BSInstances");
        await mkdir(path.join(versionsDirectory, "1.40.8"));

        await expect(resolveVersionFolder(linkedVersions, "1.40.8")).resolves.toBe(path.join(linkedVersions, "1.40.8"));
    });
});
