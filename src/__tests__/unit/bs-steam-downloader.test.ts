import { Subject } from "rxjs";
import { BSVersion } from "shared/bs-version.interface";
import { BsStore } from "shared/models/bs-store.enum";
import type { SteamDownloadSession } from "main/models/bs-downloader.class";
import { SteamDownloader, SteamDownloadProcess, SteamDownloadProcessOptions } from "main/services/bs-version-download/steam-downloader";
import type { SteamSessionStorage } from "main/services/bs-version-download/steam-download-session";
import { CustomError } from "shared/models/exceptions/custom-error.class";
import { DepotDownloaderErrorEvent, DepotDownloaderEventType, DepotDownloaderEvent, DepotDownloaderInfoEvent, DepotDownloaderWarningEvent } from "shared/models/bs-version-download/depot-downloader.model";
import { SteamDownloadEvent, SteamDownloadRequest } from "shared/models/bs-version-download/steam-download.model";

class FakeProcess implements SteamDownloadProcess {
    public readonly events = new Subject<DepotDownloaderEvent>();
    public readonly inputs: string[] = [];
    public stopped = false;
    public closed: Promise<void> = Promise.resolve();

    public constructor(public readonly options: SteamDownloadProcessOptions, public readonly onSession?: (session: SteamDownloadSession) => Promise<void>) {}

    public $events() { return this.events.asObservable(); }
    public sendInput(value: string) { this.inputs.push(value); return true; }
    public stop() { this.stopped = true; this.events.complete(); return this.closed; }

    public info(subType: DepotDownloaderInfoEvent, data = "") { this.events.next({ type: DepotDownloaderEventType.Info, subType, data }); }
    public finish() { this.info(DepotDownloaderInfoEvent.Finished); this.events.complete(); }
    public fail(code: DepotDownloaderErrorEvent) { this.events.next({ type: DepotDownloaderEventType.Error, subType: code, data: "" }); }
}

function memoryStorage(saved?: SteamDownloadSession): SteamSessionStorage & { username?: string; secure: boolean; sessions: Map<string, SteamDownloadSession> } {
    const sessions = new Map<string, SteamDownloadSession>(saved ? [[saved.username.toLowerCase(), saved]] : []);
    const storage = {
        username: saved?.username,
        secure: true,
        sessions,
        loadUsername: async () => storage.username,
        saveUsername: async (username: string) => { storage.username = username; },
        loadSession: async (username?: string) => sessions.get(username?.toLowerCase()),
        saveSession: async (session: SteamDownloadSession) => { sessions.set(session.username.toLowerCase(), session); },
        clear: async () => { storage.username = undefined; sessions.clear(); },
        canSave: (): boolean => storage.secure,
    };
    return storage;
}

const version: BSVersion = { BSVersion: "1.40.0", BSManifest: "12345678901234567890" };
const installed: BSVersion = { ...version, metadata: { store: BsStore.STEAM, id: "" } };
const flush = async () => { for (let i = 0; i < 10; i++) { await new Promise<void>(resolve => { setImmediate(resolve); }); } };

function setup(saved?: SteamDownloadSession) {
    const processes: FakeProcess[] = [];
    const storage = memoryStorage(saved);
    const commitVersion = jest.fn(async (): Promise<void> => undefined);
    const logger = { info: jest.fn(), warn: jest.fn() };
    let ids = 0;
    const downloader = new SteamDownloader({
        createProcess: (options, _, onSession) => {
            const process = new FakeProcess(options, onSession);
            processes.push(process);
            return process;
        },
        resolveDestination: async () => ({ directory: "/versions/1.40.0", version: installed }),
        commitVersion,
        storage,
        createId: () => `download-${++ids}`,
        logger,
    });

    const start = (request: SteamDownloadRequest = { bsVersion: version }) => {
        const run = { events: [] as SteamDownloadEvent[], types: () => run.events.map(event => event.type), error: undefined as CustomError, completed: false };
        downloader.download(request).subscribe({ next: event => run.events.push(event), error: error => { run.error = error; }, complete: () => { run.completed = true; } });
        return run;
    };

    return { downloader, processes, storage, commitVersion, logger, start };
}

describe("Steam download module", () => {

    it("downloads silently with the remembered session", async () => {
        const { processes, commitVersion, start } = setup({ username: "Account", refreshToken: "token" });
        const run = start();
        await flush();

        expect(processes).toHaveLength(1);
        expect(processes[0].options).toEqual({ directory: "/versions/1.40.0", manifest: version.BSManifest, username: "Account", refreshToken: "token", remember: true });
        expect(processes[0].onSession).toBeDefined();

        processes[0].info(DepotDownloaderInfoEvent.Progress, "50,5");
        processes[0].finish();
        await flush();

        expect(run.events).toEqual([
            { type: "Started", downloadId: "download-1", version: installed, isVerification: false },
            { type: "Progress", progress: 50.5 },
            { type: "Done", version: installed },
        ]);
        expect(commitVersion).toHaveBeenCalledTimes(1);
        expect(run.completed).toBe(true);
    });

    it("asks to log in without a remembered session and completes with the QR code", async () => {
        const { downloader, processes, commitVersion, start } = setup();
        const run = start({ bsVersion: version, isVerification: true });
        await flush();

        expect(processes).toHaveLength(1);
        expect(processes[0].options.qr).toBe(true);
        expect(processes[0].options.remember).toBe(false);
        expect(processes[0].onSession).toBeUndefined();

        processes[0].info(DepotDownloaderInfoEvent.QRCode, "https://s.team/q/1");
        processes[0].info(DepotDownloaderInfoEvent.SteamID, "7656");
        await flush();
        expect(downloader.respond("download-1", { type: "Password", username: "late", password: "late", stay: false })).toBe(false);

        processes[0].finish();
        await flush();

        expect(run.types()).toEqual(["Started", "NeedsLogin", "QrCode", "LoggedIn", "Done"]);
        expect(run.events[0]).toMatchObject({ isVerification: true });
        expect(processes).toHaveLength(1);
        expect(commitVersion).toHaveBeenCalledTimes(1);
        expect(run.completed).toBe(true);
    });

    it("switches to the password, asks for the Steam Guard code and remembers the session", async () => {
        const { downloader, processes, storage, start } = setup();
        const run = start();
        await flush();

        expect(downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: true })).toBe(true);
        await flush();

        expect(processes[0].stopped).toBe(true);
        expect(processes).toHaveLength(2);
        expect(processes[1].options).toMatchObject({ username: "account", password: "secret", remember: true });
        expect(processes[1].options.qr).toBeUndefined();

        processes[1].info(DepotDownloaderInfoEvent.Guard);
        await flush();
        expect(downloader.respond("download-1", { type: "GuardCode", code: "ABCDE" })).toBe(true);
        expect(processes[1].inputs).toEqual(["ABCDE"]);

        await processes[1].onSession({ username: "Account", refreshToken: "token" });
        processes[1].info(DepotDownloaderInfoEvent.SteamID, "7656");
        processes[1].finish();
        await flush();

        expect(run.types()).toEqual(["Started", "NeedsLogin", "NeedsGuardCode", "LoggedIn", "Done"]);
        expect(storage.username).toBe("Account");
        expect(storage.sessions.get("account")).toEqual({ username: "Account", refreshToken: "token" });
        expect(await downloader.session.exists()).toBe(true);
    });

    it("does not remember the session when the user did not ask to stay logged in", async () => {
        const { downloader, processes, start } = setup();
        start();
        await flush();
        downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: false });
        await flush();
        expect(processes[1].onSession).toBeUndefined();
        expect(processes[1].options.remember).toBe(false);
    });

    it("does not ask for a lasting session that secure storage could not keep", async () => {
        const { downloader, processes, storage, logger, start } = setup();
        storage.secure = false;
        start();
        await flush();
        downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: true });
        await flush();
        expect(processes[1].options.remember).toBe(false);
        expect(processes[1].onSession).toBeUndefined();
        expect(logger.info).toHaveBeenCalledWith("Steam login not remembered: secure credential storage unavailable");
    });

    it("keeps a remembered session while the secret store is unavailable", async () => {
        const { downloader, processes, storage, logger, start } = setup({ username: "account", refreshToken: "token" });
        storage.secure = false;
        const run = start();
        await flush();

        expect(processes[0].options.qr).toBe(true);
        expect(logger.info).toHaveBeenCalledWith("Steam remembered session not used: secure credential storage unavailable");

        downloader.respond("download-1", { type: "Password", username: "account", password: "wrong", stay: true });
        await flush();
        processes[1].fail(DepotDownloaderErrorEvent.InvalidCredentials);
        await flush();

        expect(run.error.code).toBe(DepotDownloaderErrorEvent.InvalidCredentials);
        expect(storage.username).toBe("account");
        expect(storage.sessions.get("account")).toEqual({ username: "account", refreshToken: "token" });
    });

    it("forgets a username whose token is missing once the secret store is available", async () => {
        const { storage, start } = setup({ username: "account", refreshToken: "token" });
        storage.sessions.clear();
        start();
        await flush();
        expect(storage.username).toBeUndefined();
    });

    it("keeps the session and fails the download when the token can't be read", async () => {
        const { processes, storage, start } = setup({ username: "account", refreshToken: "token" });
        storage.loadSession = async () => { throw Object.assign(new Error("permission denied"), { code: "EACCES" }); };
        const run = start();
        await flush();

        expect(processes).toHaveLength(0);
        expect(run.error.code).toBe(DepotDownloaderErrorEvent.Unknown);
        expect(storage.username).toBe("account");
        expect(storage.sessions.get("account")).toEqual({ username: "account", refreshToken: "token" });
    });

    it("saves the token before the username so a failed save leaves no login behind", async () => {
        const { downloader, processes, storage, start } = setup();
        storage.saveSession = async () => { throw new Error("Secure credential storage unavailable"); };
        start();
        await flush();
        downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: true });
        await flush();

        await expect(processes[1].onSession({ username: "account", refreshToken: "token" })).rejects.toThrow();
        expect(storage.username).toBeUndefined();
        expect(await downloader.session.exists()).toBe(false);
    });

    it("discards a token that arrives after logging out during the download", async () => {
        const { downloader, processes, storage, start } = setup();
        const run = start();
        await flush();
        downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: true });
        await flush();

        await downloader.session.clear();
        await processes[1].onSession({ username: "account", refreshToken: "token" });
        processes[1].finish();
        await flush();

        expect(run.completed).toBe(true);
        expect(storage.username).toBeUndefined();
        expect(storage.sessions.size).toBe(0);
        expect(await downloader.session.exists()).toBe(false);
    });

    it("remembers a login made after logging out", async () => {
        const { downloader, processes, storage, start } = setup();
        start();
        await flush();
        await downloader.session.clear();

        downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: true });
        await flush();
        await processes[1].onSession({ username: "account", refreshToken: "token" });

        expect(storage.username).toBe("account");
        expect(storage.sessions.get("account")).toEqual({ username: "account", refreshToken: "token" });
    });

    it("ends logged out when the logout lands while the token is being saved", async () => {
        const { downloader, processes, storage, start } = setup();
        let release: () => void;
        const writing = new Promise<void>(resolve => { release = resolve; });
        const saveSession = storage.saveSession;
        storage.saveSession = async session => { await writing; await saveSession(session); };
        start();
        await flush();
        downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: true });
        await flush();

        const saved = processes[1].onSession({ username: "account", refreshToken: "token" });
        await flush();
        const cleared = downloader.session.clear();
        release();
        await Promise.all([saved, cleared]);

        expect(storage.username).toBeUndefined();
        expect(storage.sessions.size).toBe(0);
        expect(await downloader.session.exists()).toBe(false);
    });

    it("asks for the mobile approval", async () => {
        const { processes, start } = setup({ username: "account", refreshToken: "token" });
        const run = start();
        await flush();
        processes[0].info(DepotDownloaderInfoEvent.MobileApp);
        processes[0].info(DepotDownloaderInfoEvent.SteamID, "7656");
        await flush();
        expect(run.types()).toEqual(["Started", "NeedsMobileApproval", "LoggedIn"]);
    });

    it("forgets a remembered session that Steam refused and asks to log in", async () => {
        const { downloader, processes, storage, start } = setup({ username: "account", refreshToken: "expired" });
        const run = start();
        await flush();

        processes[0].info(DepotDownloaderInfoEvent.Password);
        await flush();

        expect(processes[0].stopped).toBe(true);
        expect(processes[1].options.qr).toBe(true);
        expect(run.types()).toEqual(["Started", "NeedsLogin"]);
        expect(run.error).toBeUndefined();
        expect(storage.username).toBeUndefined();
        expect(storage.sessions.size).toBe(0);
        expect(await downloader.session.exists()).toBe(false);
    });

    it("forgets a remembered session whose token Steam rejected and asks to log in", async () => {
        const { processes, storage, start } = setup({ username: "account", refreshToken: "revoked" });
        const run = start();
        await flush();

        processes[0].fail(DepotDownloaderErrorEvent.TokenRejected);
        await flush();

        expect(processes[1].options.qr).toBe(true);
        expect(run.types()).toEqual(["Started", "NeedsLogin"]);
        expect(run.error).toBeUndefined();
        expect(storage.username).toBeUndefined();
        expect(storage.sessions.size).toBe(0);
    });

    it("keeps a remembered session after a network failure and does not ask to log in", async () => {
        const { processes, storage, start } = setup({ username: "account", refreshToken: "token" });
        const run = start();
        await flush();

        processes[0].fail(DepotDownloaderErrorEvent.ConnectionError);
        await flush();

        expect(processes).toHaveLength(1);
        expect(run.types()).toEqual(["Started"]);
        expect(run.error.code).toBe(DepotDownloaderErrorEvent.ConnectionError);
        expect(storage.username).toBe("account");
        expect(storage.sessions.get("account")).toEqual({ username: "account", refreshToken: "token" });
    });

    it.each([DepotDownloaderErrorEvent.ConnectionError, DepotDownloaderErrorEvent._404, DepotDownloaderErrorEvent.DirectoryCreate, DepotDownloaderErrorEvent.UnpinnedManifest])("fails with the bs-downloader error code %s and keeps the session", async code => {
        const { downloader, processes, storage, commitVersion, start } = setup();
        const run = start();
        await flush();
        downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: true });
        await flush();
        await processes[1].onSession({ username: "account", refreshToken: "token" });

        processes[1].info(DepotDownloaderInfoEvent.Progress, "10");
        processes[1].info(DepotDownloaderInfoEvent.Progress, "10");
        processes[1].fail(code);
        await flush();

        expect(run.error).toBeInstanceOf(CustomError);
        expect(run.error.code).toBe(code);
        expect(run.completed).toBe(false);
        expect(storage.username).toBe("account");
        expect(storage.sessions.get("account")).toEqual({ username: "account", refreshToken: "token" });
        expect(commitVersion).not.toHaveBeenCalled();
    });

    it("forgets a new session when Steam then denies access", async () => {
        const { downloader, processes, storage, start } = setup();
        const run = start();
        await flush();
        downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: true });
        await flush();
        await processes[1].onSession({ username: "account", refreshToken: "token" });

        processes[1].fail(DepotDownloaderErrorEvent.AccessDenied);
        await flush();

        expect(run.error.code).toBe(DepotDownloaderErrorEvent.AccessDenied);
        expect(storage.username).toBeUndefined();
        expect(storage.sessions.size).toBe(0);
    });

    it("reports a missing bs-downloader executable", async () => {
        const storage = memoryStorage();
        const downloader = new SteamDownloader({
            createProcess: () => { throw new CustomError("bs-downloader executable not found", DepotDownloaderErrorEvent.ExeNotFoundLinux); },
            resolveDestination: async () => ({ directory: "/versions/1.40.0", version: installed }),
            commitVersion: jest.fn(),
            storage,
            createId: () => "download",
        });
        const error = jest.fn();
        downloader.download({ bsVersion: version }).subscribe({ error });
        await flush();
        expect(error.mock.calls[0][0].code).toBe(DepotDownloaderErrorEvent.ExeNotFoundLinux);
    });

    it("forwards warnings", async () => {
        const { processes, start } = setup({ username: "account", refreshToken: "token" });
        const run = start();
        await flush();
        processes[0].events.next({ type: DepotDownloaderEventType.Warning, subType: DepotDownloaderWarningEvent.ManifestChecksum, data: "" });
        await flush();
        expect(run.events.at(-1)).toEqual({ type: "Warning", code: DepotDownloaderWarningEvent.ManifestChecksum });
    });

    it("stops the download while the user logs in", async () => {
        const { downloader, processes, commitVersion, start } = setup();
        const run = start();
        await flush();

        let release: () => void;
        processes[0].closed = new Promise<void>(resolve => { release = resolve; });
        const stopped = jest.fn();
        downloader.stop().then(stopped);
        await flush();

        expect(processes[0].stopped).toBe(true);
        expect(run.completed).toBe(true);
        expect(stopped).not.toHaveBeenCalled();

        release();
        await flush();
        expect(stopped).toHaveBeenCalled();
        expect(run.types()).toEqual(["Started", "NeedsLogin"]);
        expect(downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: false })).toBe(false);
        expect(processes).toHaveLength(1);
        expect(commitVersion).not.toHaveBeenCalled();
    });

    it("supersedes the running download once its child has exited", async () => {
        const { downloader, processes, start } = setup();
        const first = start();
        await flush();

        let release: () => void;
        processes[0].closed = new Promise<void>(resolve => { release = resolve; });
        const second = start();
        await flush();

        expect(first.completed).toBe(true);
        expect(processes[0].stopped).toBe(true);
        expect(second.events).toEqual([]);
        expect(processes).toHaveLength(1);

        release();
        await flush();

        expect(processes).toHaveLength(2);
        expect(second.events[0]).toMatchObject({ type: "Started", downloadId: "download-2" });
        expect(downloader.respond("download-1", { type: "Password", username: "account", password: "secret", stay: false })).toBe(false);
        expect(downloader.respond("download-2", { type: "Password", username: "account", password: "secret", stay: false })).toBe(true);
    });

    it("clears the remembered username and token", async () => {
        const { downloader, storage } = setup({ username: "account", refreshToken: "token" });
        expect(await downloader.session.exists()).toBe(true);
        expect(await downloader.session.username()).toBe("account");

        await downloader.session.clear();

        expect(await downloader.session.exists()).toBe(false);
        expect(storage.username).toBeUndefined();
        expect(await storage.loadSession("account")).toBeUndefined();
    });

    it("imports the legacy username only once", async () => {
        const { downloader } = setup();
        await downloader.session.importLegacyUsername("legacy");
        await downloader.session.importLegacyUsername("other");
        expect(await downloader.session.username()).toBe("legacy");
    });
});
