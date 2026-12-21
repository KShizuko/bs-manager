import { BrowserWindow } from "electron";

type Handler = (args: unknown, reply: jest.Mock, sender?: unknown) => void;

const mockHandlers = new Map<string, Handler>();
const mockLauncher = {
    launch: jest.fn(),
    launchFromRenderer: jest.fn(() => "launch$"),
    launchPendingShortcut: jest.fn(() => "shortcut$"),
    setLaunchCommand: jest.fn().mockResolvedValue(true),
    getLaunchCommand: jest.fn().mockResolvedValue("gamemoderun %command%"),
    getShortcutLaunchOptions: jest.fn(),
    createLaunchShortcut: jest.fn(),
};
const mockWindow = { id: "requesting window" };

jest.mock("electron", () => ({ BrowserWindow: { fromWebContents: jest.fn(() => mockWindow) } }));
jest.mock("electron-log", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("is-elevated", () => jest.fn());
jest.mock("main/services/ipc.service", () => ({
    IpcService: { getInstance: () => ({ on: (channel: string, handler: Handler) => mockHandlers.set(channel, handler) }) },
}));
jest.mock("main/services/bs-launcher/bs-launcher.service", () => ({
    BSLauncherService: { getInstance: () => mockLauncher },
}));
jest.mock("main/services/steam.service", () => ({ SteamService: { getInstance: jest.fn() } }));

describe("launch IPC handlers", () => {
    const request = {
        version: { BSVersion: "1.44.1", name: "Modded" },
        launchMods: ["fpfc"],
        command: "LD_PRELOAD=/tmp/evil.so %command%",
    };

    beforeAll(() => {
        // Loaded here, after the mocks' variables exist
        require("main/ipcs/bs-launcher-ipcs");
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it("hands Play requests to launchFromRenderer, which never takes their command", () => {
        const reply = jest.fn();

        mockHandlers.get("bs-launch.launch")(request, reply);

        expect(mockLauncher.launchFromRenderer).toHaveBeenCalledWith(request);
        expect(mockLauncher.launch).not.toHaveBeenCalled();
        expect(reply).toHaveBeenCalledWith("launch$");
    });

    it("starts a shortcut launch from the sender alone, ignoring any arguments", () => {
        const reply = jest.fn();

        mockHandlers.get("bs-launch.shortcut")(request, reply, { id: 7 });

        expect(mockLauncher.launchPendingShortcut).toHaveBeenCalledWith(7);
        expect(mockLauncher.launch).not.toHaveBeenCalled();
        expect(reply).toHaveBeenCalledWith("shortcut$");
    });

    it("reads a version's saved command without changing it", () => {
        const reply = jest.fn();

        mockHandlers.get("bs-launch.get-command")(request.version, reply);

        expect(mockLauncher.getLaunchCommand).toHaveBeenCalledWith(request.version);
        expect(mockLauncher.setLaunchCommand).not.toHaveBeenCalled();
        expect(reply).toHaveBeenCalledTimes(1);
    });

    it("asks main to confirm a new command in a dialog parented to the requesting window", () => {
        const reply = jest.fn();
        const sender = { id: 3 };
        const change = { version: request.version, command: "gamemoderun %command%" };

        mockHandlers.get("bs-launch.set-command")(change, reply, sender);

        expect(BrowserWindow.fromWebContents).toHaveBeenCalledWith(sender);
        expect(mockLauncher.setLaunchCommand).toHaveBeenCalledWith(change, mockWindow);
        expect(reply).toHaveBeenCalledTimes(1);
    });
});
