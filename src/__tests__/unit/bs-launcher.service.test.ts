import { BSLauncherService } from "main/services/bs-launcher/bs-launcher.service";
import { LaunchMods } from "shared/models/bs-launch/launch-option.interface";
import { LaunchOption } from "shared/models/bs-launch";
import { BSVersion } from "shared/bs-version.interface";
import { Subject, lastValueFrom, of } from "rxjs";
import { app, dialog, shell } from "electron";

jest.mock("electron", () => ({
    app: { getPath: (name: string) => name === "exe" ? "/opt/BSManager/bsmanager" : "/Desktop" },
    dialog: { showMessageBox: jest.fn().mockResolvedValue({ response: 0 }) },
    shell: { writeShortcutLink: jest.fn() },
}));

jest.mock("electron-log", () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
}));
jest.mock("color", () => jest.fn(() => ({ hex: jest.fn(() => "#000000") })));
jest.mock("png-to-ico", () => jest.fn());
jest.mock("@resvg/resvg-js", () => ({
    Resvg: jest.fn(() => ({
        render: jest.fn(() => ({ asPng: jest.fn(() => Buffer.from("")) })),
    })),
}));
jest.mock("fs-extra", () => ({
    ensureDir: jest.fn(),
    writeFile: jest.fn(),
}));

jest.mock("main/services/bs-local-version.service", () => ({
    BSLocalVersionService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/window-manager.service", () => ({
    WindowManagerService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/ipc.service", () => ({
    IpcService: { getInstance: jest.fn(() => ({ once: jest.fn() })) },
}));
jest.mock("main/services/bs-version-lib.service", () => ({
    BSVersionLibService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/bs-launcher/steam-launcher.service", () => ({
    SteamLauncherService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/bs-launcher/oculus-launcher.service", () => ({
    OculusLauncherService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/static-configuration.service", () => ({
    StaticConfigurationService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/steam.service", () => ({
    SteamService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/linux.service", () => ({
    LinuxService: { getInstance: jest.fn(() => ({})) },
}));
jest.mock("main/services/vr-runtime.service", () => ({
    VrRuntimeService: { getInstance: jest.fn(() => ({ getActiveRuntime: jest.fn().mockResolvedValue("UNKNOWN") })) },
}));

describe("BSLauncherService launch shortcuts", () => {
    const SHORTCUT_ID = "0123456789abcdef0123456789abcdef";
    const LAUNCH_ARGUMENT = `--launch=${SHORTCUT_ID}`;
    const originalPlatform = process.platform;

    const steamVersion: BSVersion = { BSVersion: "1.40.8", steam: true, path: "/steam/Beat Saber" };
    const managedVersion: BSVersion = { BSVersion: "1.45.2", name: "My version", ino: 42, path: "/versions/My version" };

    const launchOptions: LaunchOption = {
        version: { BSVersion: "1.45.2", name: "My version", color: "#000000", ino: 42 },
        command: "LD_PRELOAD=/tmp/evil.so gamescope %command%",
        launchMods: [LaunchMods.FPFC, LaunchMods.PROTON_LOGS, LaunchMods.SKIP_STEAM],
    };

    function buildService() {
        const service = Object.create(BSLauncherService.prototype) as BSLauncherService;
        // Windows get webContents ids 7, 8, ... in creation order
        const createdWindows: { webContents: { id: number; once: jest.Mock } }[] = [];
        const mocks = {
            shortcuts: { add: jest.fn().mockResolvedValue(SHORTCUT_ID), get: jest.fn().mockResolvedValue(null) },
            localVersionService: { getInstalledVersions: jest.fn().mockResolvedValue([steamVersion, managedVersion]) },
            windows: {
                openWindow: jest.fn((_url: string, _options: unknown, onCreated?: (window: unknown) => void) => {
                    const window = { webContents: { id: 7 + createdWindows.length, once: jest.fn() } };
                    createdWindows.push(window);
                    onCreated?.(window);
                    return Promise.resolve(window);
                }),
            },
            remoteVersion: { getVersionDetails: jest.fn().mockResolvedValue({ BSVersion: "1.45.2", ReleaseImg: "release.jpg" }) },
            launchCommands: { get: jest.fn().mockResolvedValue(undefined), set: jest.fn().mockResolvedValue(undefined) },
            shortcutLaunches: new Map(),
            commandConfirmationPending: false,
        };
        Object.assign(service as any, mocks);
        return { service, createdWindows, ...mocks };
    }

    afterEach(() => {
        Object.defineProperty(process, "platform", { value: originalPlatform });
        jest.clearAllMocks();
    });

    describe("shortcut creation", () => {
        it.each(["linux", "win32"])("creates a Steam shortcut that passes only a launch id on %s", async platform => {
            Object.defineProperty(process, "platform", { value: platform });
            const { service, shortcuts } = buildService();
            const steam = {
                getActiveUser: jest.fn().mockResolvedValue(42),
                createShortcut: jest.fn().mockResolvedValue(undefined),
            };
            Object.assign(service, { steam });

            await expect(service.createLaunchShortcut(launchOptions, true)).resolves.toBe(true);

            // The command and the legacy skip_steam option are not saved
            expect(shortcuts.add).toHaveBeenCalledWith({
                version: { BSVersion: "1.45.2", name: "My version", ino: 42 },
                launchMods: [LaunchMods.FPFC, LaunchMods.PROTON_LOGS],
            });
            expect(steam.createShortcut).toHaveBeenCalledWith(expect.objectContaining({
                AppName: "Beat Saber 1.45.2 My version",
                Exe: app.getPath("exe"),
                LaunchOptions: `"${LAUNCH_ARGUMENT}"`,
            }), 42);
        });

        it("passes the launch id to the Linux desktop shortcut", async () => {
            Object.defineProperty(process, "platform", { value: "linux" });
            const { service } = buildService();
            const linux = { createDesktopShortcut: jest.fn().mockResolvedValue(true) };
            Object.assign(service, { linux });

            await expect(service.createLaunchShortcut(launchOptions)).resolves.toBe(true);

            expect(linux.createDesktopShortcut).toHaveBeenCalledWith(
                expect.stringContaining("Beat Saber 1.45.2 My version.desktop"),
                "Beat Saber 1.45.2 My version",
                expect.any(String),
                LAUNCH_ARGUMENT
            );
        });

        it("points the Windows desktop shortcut at BSManager with the launch id", async () => {
            Object.defineProperty(process, "platform", { value: "win32" });
            (shell.writeShortcutLink as jest.Mock).mockReturnValueOnce(true);
            const { service } = buildService();

            await expect(service.createLaunchShortcut(launchOptions)).resolves.toBe(true);

            expect(shell.writeShortcutLink).toHaveBeenCalledWith(
                expect.stringContaining("Beat Saber 1.45.2 My version.lnk"),
                expect.objectContaining({ target: app.getPath("exe"), args: `"${LAUNCH_ARGUMENT}"` })
            );
        });

        it("refuses a version that is not installed", async () => {
            const { service, shortcuts, localVersionService } = buildService();
            localVersionService.getInstalledVersions.mockResolvedValue([steamVersion]);
            const steam = { getActiveUser: jest.fn(), createShortcut: jest.fn() };
            Object.assign(service, { steam });

            await expect(service.createLaunchShortcut(launchOptions, true)).resolves.toBe(false);

            expect(shortcuts.add).not.toHaveBeenCalled();
            expect(steam.createShortcut).not.toHaveBeenCalled();
        });

        it("reports a failure to write the Steam shortcut", async () => {
            const { service } = buildService();
            Object.assign(service, {
                steam: {
                    getActiveUser: jest.fn().mockResolvedValue(42),
                    createShortcut: jest.fn().mockRejectedValue(new Error("write failed")),
                },
            });

            await expect(service.createLaunchShortcut(launchOptions, true)).resolves.toBe(false);
        });
    });

    describe("launch from a shortcut id", () => {
        const otherVersion: BSVersion = { BSVersion: "1.39.1", name: "Other", ino: 43, path: "/versions/Other" };

        it("opens the launch window with the installed version and saved launch mods only", async () => {
            const { service, shortcuts, windows } = buildService();
            shortcuts.get.mockResolvedValue({ version: { BSVersion: "1.45.2", name: "My version", ino: 42 }, launchMods: [LaunchMods.FPFC] });

            await expect(service.openLaunchShortcut(SHORTCUT_ID)).resolves.toBe(true);

            expect(shortcuts.get).toHaveBeenCalledWith(SHORTCUT_ID);
            expect(windows.openWindow).toHaveBeenCalledWith("shortcut-launch.html", undefined, expect.any(Function));
            const shown: LaunchOption = await lastValueFrom(service.getShortcutLaunchOptions(7));
            expect(shown).toEqual({
                version: expect.objectContaining({ BSVersion: "1.45.2", name: "My version", path: "/versions/My version", ReleaseImg: "release.jpg" }),
                launchMods: [LaunchMods.FPFC],
            });
            expect(shown).not.toHaveProperty("command");
        });

        it("gives each of two concurrent shortcut windows its own launch, once", async () => {
            const { service, shortcuts, localVersionService } = buildService();
            localVersionService.getInstalledVersions.mockResolvedValue([managedVersion, otherVersion]);
            shortcuts.get
                .mockResolvedValueOnce({ version: { BSVersion: "1.45.2", name: "My version" }, launchMods: [LaunchMods.FPFC] })
                .mockResolvedValueOnce({ version: { BSVersion: "1.39.1", name: "Other" }, launchMods: [] });
            const launch = jest.spyOn(service, "launch").mockReturnValue(of({ type: "BS_LAUNCHED" } as any));

            await Promise.all([service.openLaunchShortcut(SHORTCUT_ID), service.openLaunchShortcut("ffffffffffffffffffffffffffffffff")]);

            await expect(lastValueFrom(service.getShortcutLaunchOptions(8))).resolves.toEqual(expect.objectContaining({ version: expect.objectContaining({ path: "/versions/Other" }) }));
            await lastValueFrom(service.launchPendingShortcut(8));
            await lastValueFrom(service.launchPendingShortcut(7));
            await expect(lastValueFrom(service.launchPendingShortcut(7))).rejects.toThrow("No shortcut launch is pending");
            await expect(lastValueFrom(service.launchPendingShortcut(9))).rejects.toThrow("No shortcut launch is pending");
            await expect(lastValueFrom(service.getShortcutLaunchOptions(9))).rejects.toThrow("No shortcut launch belongs to this window");

            expect(launch.mock.calls.map(([option]) => [option.version.path, option.launchMods])).toEqual([
                ["/versions/Other", []],
                ["/versions/My version", [LaunchMods.FPFC]],
            ]);
        });

        it("forgets the launch when its window is destroyed", async () => {
            const { service, shortcuts, createdWindows } = buildService();
            shortcuts.get.mockResolvedValue({ version: { BSVersion: "1.45.2", name: "My version" }, launchMods: [] });
            await service.openLaunchShortcut(SHORTCUT_ID);

            const [event, onDestroyed] = createdWindows[0].webContents.once.mock.calls[0];
            expect(event).toBe("destroyed");
            onDestroyed();

            await expect(lastValueFrom(service.getShortcutLaunchOptions(7))).rejects.toThrow();
            await expect(lastValueFrom(service.launchPendingShortcut(7))).rejects.toThrow("No shortcut launch is pending");
        });

        it.each([
            ["an unknown id", SHORTCUT_ID],
            ["a malformed id", undefined],
        ])("shows an error and launches nothing for %s", async (_, id) => {
            const { service, windows } = buildService();

            await expect(service.openLaunchShortcut(id)).resolves.toBe(false);

            expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
            expect(windows.openWindow).not.toHaveBeenCalled();
        });

        it("shows an error when the saved version is no longer installed", async () => {
            const { service, shortcuts, windows } = buildService();
            shortcuts.get.mockResolvedValue({ version: { BSVersion: "1.29.1", name: "Removed" }, launchMods: [] });

            await expect(service.openLaunchShortcut(SHORTCUT_ID)).resolves.toBe(false);

            expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
            expect(windows.openWindow).not.toHaveBeenCalled();
        });

        it("launches like Play, with the command confirmed for the version, read at launch time", async () => {
            const { service, shortcuts, launchCommands } = buildService();
            shortcuts.get.mockResolvedValue({ version: { BSVersion: "1.45.2", name: "My version" }, launchMods: [LaunchMods.FPFC] });
            const launch = jest.spyOn(service, "launch").mockReturnValue(of({ type: "BS_LAUNCHED" } as any));
            await service.openLaunchShortcut(SHORTCUT_ID);
            launchCommands.get.mockResolvedValue("MANGOHUD=1 gamemoderun %command%");

            await lastValueFrom(service.launchPendingShortcut(7));

            expect(launchCommands.get).toHaveBeenCalledWith("folder:My version");
            expect(launch).toHaveBeenCalledWith({
                version: expect.objectContaining({ path: "/versions/My version" }),
                launchMods: [LaunchMods.FPFC],
                command: "MANGOHUD=1 gamemoderun %command%",
            });
        });
    });

    describe("launch from the renderer", () => {
        it("ignores a command from the renderer and launches with the version's confirmed one", async () => {
            const { service, launchCommands } = buildService();
            launchCommands.get.mockResolvedValue("MANGOHUD=1 %command%");
            const launch = jest.spyOn(service, "launch").mockReturnValue(of({ type: "BS_LAUNCHED" } as any));

            await lastValueFrom(service.launchFromRenderer({ ...launchOptions, admin: true }));

            expect(launchCommands.get).toHaveBeenCalledWith("folder:My version");
            expect(launch).toHaveBeenCalledTimes(1);
            expect(launch).toHaveBeenCalledWith({
                version: expect.objectContaining({ path: "/versions/My version", ReleaseImg: "release.jpg" }),
                // The legacy skip_steam option isn't taken from the renderer either
                launchMods: [LaunchMods.FPFC, LaunchMods.PROTON_LOGS],
                admin: true,
                command: "MANGOHUD=1 %command%",
            });
        });

        it("launches without a command when none was confirmed, whatever the renderer sent", async () => {
            const { service } = buildService();
            const launch = jest.spyOn(service, "launch").mockReturnValue(of({ type: "BS_LAUNCHED" } as any));

            await lastValueFrom(service.launchFromRenderer(launchOptions));

            const [launched] = launch.mock.calls[0];
            expect(launched.command).toBeUndefined();
            expect(launched.admin).toBe(false);
        });

        it("uses the installed Steam version's own command for a Steam request", async () => {
            const { service, launchCommands } = buildService();
            const launch = jest.spyOn(service, "launch").mockReturnValue(of({ type: "BS_LAUNCHED" } as any));

            await lastValueFrom(service.launchFromRenderer({ version: { BSVersion: "1.40.8", steam: true, path: "/elsewhere" }, launchMods: [] }));

            expect(launchCommands.get).toHaveBeenCalledWith("steam");
            expect(launch.mock.calls[0][0].version.path).toBe("/steam/Beat Saber");
        });

        it("launches nothing for a version that is not installed", async () => {
            const { service } = buildService();
            const launch = jest.spyOn(service, "launch");

            await expect(lastValueFrom(service.launchFromRenderer({ version: { BSVersion: "1.29.1", name: "../../evil" } }))).rejects.toThrow("not installed");

            expect(launch).not.toHaveBeenCalled();
        });
    });

    describe("launch command changes", () => {
        const parent = { id: "requesting window" } as any;
        const COMMAND = "PROTON_ENABLE_WAYLAND=1 gamemoderun %command% --flag";

        it("saves a new command only after main's own confirmation, parented to the requesting window", async () => {
            const { service, launchCommands } = buildService();
            (dialog.showMessageBox as jest.Mock).mockResolvedValueOnce({ response: 0 });

            await expect(service.setLaunchCommand({ version: launchOptions.version, command: ` ${COMMAND} ` }, parent)).resolves.toBe(true);

            expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
            expect(dialog.showMessageBox).toHaveBeenCalledWith(parent, expect.objectContaining({
                type: "warning",
                detail: expect.stringContaining(`\n\n${COMMAND}\n\n`),
                cancelId: 1,
                defaultId: 1,
            }));
            expect(launchCommands.set).toHaveBeenCalledWith("folder:My version", COMMAND);
        });

        it("saves nothing when the user cancels", async () => {
            const { service, launchCommands } = buildService();
            (dialog.showMessageBox as jest.Mock).mockResolvedValueOnce({ response: 1 });

            await expect(service.setLaunchCommand({ version: launchOptions.version, command: COMMAND }, parent)).resolves.toBe(false);

            expect(launchCommands.set).not.toHaveBeenCalled();
        });

        it("clears the command without a confirmation", async () => {
            const { service, launchCommands } = buildService();

            await expect(service.setLaunchCommand({ version: launchOptions.version, command: "  " }, parent)).resolves.toBe(true);

            expect(dialog.showMessageBox).not.toHaveBeenCalled();
            expect(launchCommands.set).toHaveBeenCalledWith("folder:My version", "");
        });

        it("doesn't ask again for the command already confirmed", async () => {
            const { service, launchCommands } = buildService();
            launchCommands.get.mockResolvedValue(COMMAND);

            await expect(service.setLaunchCommand({ version: launchOptions.version, command: COMMAND }, parent)).resolves.toBe(true);

            expect(dialog.showMessageBox).not.toHaveBeenCalled();
            expect(launchCommands.set).not.toHaveBeenCalled();
        });

        it.each([
            ["a bidi override", "gamemoderun\u202E %command%"],
            ["a zero-width space", "LD_PRELOAD=\u200B/tmp/x.so %command%"],
            ["a line break", "gamemoderun %command%\nrm -rf ~"],
            ["too much text", `FOO=${"a".repeat(1000)} %command%`],
            ["an unclosed quote", `gamemoderun "x %command%`],
            ["a no-break space", "gamemoderun\u00A0%command%"],
            ["a Hangul filler", "gamemoderun \u3164 %command%"],
            ["an empty program", `"" %command%`],
            ["an option as the program", "--fullscreen %command%"],
            ["an assignment as the program", `"A B=c" %command%`],
            ["not a string", 42],
        ])("refuses %s without asking or saving", async (_, command) => {
            const { service, launchCommands } = buildService();

            await expect(service.setLaunchCommand({ version: launchOptions.version, command: command as string }, parent)).rejects.toThrow();

            expect(dialog.showMessageBox).not.toHaveBeenCalled();
            expect(launchCommands.set).not.toHaveBeenCalled();
        });

        it("accepts game arguments without %command% and env values only", async () => {
            const { service, launchCommands } = buildService();

            await expect(service.setLaunchCommand({ version: launchOptions.version, command: "-screen-fullscreen 0" }, parent)).resolves.toBe(true);
            await expect(service.setLaunchCommand({ version: launchOptions.version, command: "FDM_DEBUG=enable,hi" }, parent)).resolves.toBe(true);

            expect(launchCommands.set).toHaveBeenCalledTimes(2);
        });

        it("reads the saved command of an installed version for the Launch tab, or an empty text", async () => {
            const { service, launchCommands } = buildService();
            launchCommands.get.mockResolvedValueOnce(COMMAND).mockResolvedValueOnce(undefined);

            await expect(service.getLaunchCommand(launchOptions.version)).resolves.toBe(COMMAND);
            await expect(service.getLaunchCommand(steamVersion)).resolves.toBe("");
            await expect(service.getLaunchCommand({ BSVersion: "1.29.1", name: "Removed" })).rejects.toThrow("not installed");
            expect(launchCommands.get.mock.calls).toEqual([["folder:My version"], ["steam"]]);
        });

        it("refuses a version that is not installed", async () => {
            const { service, launchCommands } = buildService();

            await expect(service.setLaunchCommand({ version: { BSVersion: "1.29.1", name: "Removed" }, command: COMMAND }, parent)).rejects.toThrow("not installed");

            expect(dialog.showMessageBox).not.toHaveBeenCalled();
            expect(launchCommands.set).not.toHaveBeenCalled();
        });

        it("asks one question at a time", async () => {
            const { service, launchCommands } = buildService();
            let answer: (value: { response: number }) => void;
            (dialog.showMessageBox as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));

            const first = service.setLaunchCommand({ version: launchOptions.version, command: COMMAND }, parent);
            await new Promise(resolve => { setTimeout(resolve, 0); });
            await expect(service.setLaunchCommand({ version: launchOptions.version, command: "other %command%" }, parent)).rejects.toThrow("waiting for confirmation");

            answer({ response: 0 });
            await expect(first).resolves.toBe(true);
            expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
            expect(launchCommands.set).toHaveBeenCalledTimes(1);
        });
    });
});

describe("BSLauncherService launch coordination", () => {
    function buildLaunchOptions(): LaunchOption {
        return {
            version: {
                BSVersion: "1.40.0",
                name: "launch-test",
                steam: true,
                oculus: false,
            },
            launchMods: [],
        };
    }

    it("allows only one main-process launch at a time and releases the guard on completion", () => {
        const firstLaunch = new Subject<any>();
        const launcher = { launch: jest.fn().mockReturnValueOnce(firstLaunch).mockReturnValueOnce(of({ type: "BS_LAUNCHED" })) };
        const service = Object.create(BSLauncherService.prototype) as BSLauncherService;
        Object.assign(service as any, {
            steamLauncher: launcher,
            oculusLauncher: launcher,
            staticConfig: { set: jest.fn() },
        });
        const launchOptions = buildLaunchOptions();

        const firstSubscription = service.launch(launchOptions).subscribe();
        const secondError = jest.fn();
        service.launch(launchOptions).subscribe({ error: secondError });

        expect(launcher.launch).toHaveBeenCalledTimes(1);
        expect(secondError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("already in progress") }));

        firstLaunch.complete();
        firstSubscription.unsubscribe();
        service.launch(launchOptions).subscribe();
        expect(launcher.launch).toHaveBeenCalledTimes(2);
    });

    it("keeps the main-process guard until the source completes after renderer teardown", () => {
        const firstLaunch = new Subject<any>();
        const launcher = { launch: jest.fn().mockReturnValue(firstLaunch) };
        const service = Object.create(BSLauncherService.prototype) as BSLauncherService;
        Object.assign(service as any, {
            steamLauncher: launcher,
            oculusLauncher: launcher,
            staticConfig: { set: jest.fn() },
        });
        const launchOptions = buildLaunchOptions();

        const rendererSubscription = service.launch(launchOptions).subscribe();
        rendererSubscription.unsubscribe();

        const overlappingError = jest.fn();
        service.launch(launchOptions).subscribe({ error: overlappingError });
        expect(overlappingError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("already in progress") }));
        expect(launcher.launch).toHaveBeenCalledTimes(1);

        firstLaunch.complete();

        const retryError = jest.fn();
        service.launch(launchOptions).subscribe({ error: retryError });
        expect(retryError).not.toHaveBeenCalled();
        expect(launcher.launch).toHaveBeenCalledTimes(2);
    });

    it("releases the main-process guard when a launcher throws before returning an observable", () => {
        const launcher = {
            launch: jest.fn()
                .mockImplementationOnce(() => { throw new Error("launcher setup failed"); })
                .mockReturnValueOnce(of({ type: "BS_LAUNCHED" })),
        };
        const service = Object.create(BSLauncherService.prototype) as BSLauncherService;
        Object.assign(service as any, {
            steamLauncher: launcher,
            oculusLauncher: launcher,
            staticConfig: { set: jest.fn() },
        });
        const launchOptions = buildLaunchOptions();

        service.launch(launchOptions).subscribe({ error: jest.fn() });
        const retryError = jest.fn();
        service.launch(launchOptions).subscribe({ error: retryError });

        expect(launcher.launch).toHaveBeenCalledTimes(2);
        expect(retryError).not.toHaveBeenCalled();
    });

    it("releases the main-process guard when saving the last launched version fails", () => {
        const launcher = { launch: jest.fn(() => of({ type: "BS_LAUNCHED" })) };
        const staticConfig = {
            set: jest.fn()
                .mockImplementationOnce(() => { throw new Error("configuration write failed"); })
                .mockReturnValueOnce(undefined),
        };
        const service = Object.create(BSLauncherService.prototype) as BSLauncherService;
        Object.assign(service as any, {
            steamLauncher: launcher,
            oculusLauncher: launcher,
            staticConfig,
        });
        const launchOptions = buildLaunchOptions();

        service.launch(launchOptions).subscribe({ error: jest.fn() });
        const retryError = jest.fn();
        service.launch(launchOptions).subscribe({ error: retryError });

        expect(staticConfig.set).toHaveBeenCalledTimes(2);
        expect(launcher.launch).toHaveBeenCalledTimes(1);
        expect(retryError).not.toHaveBeenCalled();
    });
});
