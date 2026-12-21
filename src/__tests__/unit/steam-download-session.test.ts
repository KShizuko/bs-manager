import { createHash } from "crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { clearSteamDownloadSessions, loadSteamDownloadSession, loadSteamUsername, saveSteamDownloadSession, saveSteamUsername, steamSessionStorage } from "main/services/bs-version-download/steam-download-session";

let mockDirectory: string;
const mockAvailable = jest.fn(() => true);
const mockBackend = jest.fn(() => "gnome_libsecret");
jest.mock("electron", () => ({
    app: { getPath: () => mockDirectory },
    safeStorage: {
        isEncryptionAvailable: () => mockAvailable(),
        getSelectedStorageBackend: () => mockBackend(),
        encryptString: (value: string) => Buffer.from(value).map(byte => byte ^ 0x55),
        decryptString: (value: Buffer) => value.map(byte => byte ^ 0x55).toString(),
    },
}));

describe("remembered Steam downloader sessions", () => {
    beforeEach(async () => { mockDirectory = await mkdtemp(path.join(os.tmpdir(), "bs-session-test-")); mockAvailable.mockReturnValue(true); mockBackend.mockReturnValue("gnome_libsecret"); });
    afterEach(async () => { await rm(mockDirectory, { recursive: true, force: true }); });

    it("stores encrypted tokens atomically and finds accounts regardless of case", async () => {
        await saveSteamDownloadSession({ username: "Account", refreshToken: "first-secret" });
        await saveSteamDownloadSession({ username: "Account", refreshToken: "second-secret" });
        const files = await readdir(path.join(mockDirectory, "steam-sessions"));
        expect(files).toHaveLength(1);
        expect(files[0]).toMatch(/^[0-9a-f]{64}\.bin$/);
        expect((await readFile(path.join(mockDirectory, "steam-sessions", files[0]))).toString()).not.toContain("second-secret");
        expect(await loadSteamDownloadSession("account")).toEqual({ username: "Account", refreshToken: "second-secret" });
        expect(await loadSteamDownloadSession("another-account")).toBeUndefined();
    });

    it("falls back to interactive login if secure storage is unavailable", async () => {
        mockAvailable.mockReturnValue(false);
        await expect(saveSteamDownloadSession({ username: "account", refreshToken: "secret" })).rejects.toThrow("Secure credential storage unavailable");
        expect(await loadSteamDownloadSession("account")).toBeUndefined();
        expect(await readdir(mockDirectory)).toEqual([]);
    });

    it("remembers the username and forgets it with every token on clear", async () => {
        expect(await loadSteamUsername()).toBeUndefined();
        await saveSteamUsername("Account");
        await saveSteamDownloadSession({ username: "Account", refreshToken: "secret" });
        await saveSteamDownloadSession({ username: "Other", refreshToken: "other-secret" });
        expect(await loadSteamUsername()).toBe("Account");

        await clearSteamDownloadSessions();

        expect(await loadSteamUsername()).toBeUndefined();
        expect(await loadSteamDownloadSession("Account")).toBeUndefined();
        expect(await loadSteamDownloadSession("Other")).toBeUndefined();
        expect(await readdir(mockDirectory)).toEqual([]);
        await expect(clearSteamDownloadSessions()).resolves.toBeUndefined();
    });

    it("treats only a missing or undecryptable token as gone and rethrows other read errors", async () => {
        const directory = path.join(mockDirectory, "steam-sessions");
        const file = path.join(directory, `${createHash("sha256").update("account").digest("hex")}.bin`);
        expect(await loadSteamDownloadSession("account")).toBeUndefined();

        await mkdir(directory, { recursive: true });
        await writeFile(file, "not a session");
        expect(await loadSteamDownloadSession("account")).toBeUndefined();
        await writeFile(file, Buffer.from("null").map(byte => byte ^ 0x55));
        expect(await loadSteamDownloadSession("account")).toBeUndefined();

        // A directory in its place fails with EISDIR, standing in for EACCES or EIO.
        await rm(file);
        await mkdir(file);
        await expect(loadSteamDownloadSession("account")).rejects.toThrow();
    });

    it("reports whether a token could be saved securely", () => {
        expect(steamSessionStorage.canSave()).toBe(true);
        mockAvailable.mockReturnValue(false);
        expect(steamSessionStorage.canSave()).toBe(false);
        mockAvailable.mockReturnValue(true);
        mockBackend.mockReturnValue("basic_text");
        expect(steamSessionStorage.canSave()).toBe(process.platform !== "linux");
    });
});
