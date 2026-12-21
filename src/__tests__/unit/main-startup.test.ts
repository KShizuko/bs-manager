// main.ts at startup, for the features the Frame build switches off (shared/frame-features.ts): it
// must not create their services (their constructors add OneClick and .bplist handlers, and the
// song-details cache starts its download), hand OneClick links and .bplist files to anything, or
// open the updater's window.

const mockApp = {
    requestSingleInstanceLock: jest.fn(() => true),
    on: jest.fn(),
    whenReady: jest.fn(() => Promise.resolve()),
    setAppUserModelId: jest.fn(),
    getPath: jest.fn(() => "/nonexistent/bsm-logs"),
    getVersion: jest.fn(() => "0.0.0"),
    disableHardwareAcceleration: jest.fn(),
    quit: jest.fn(),
};
const mockLog = { transports: { file: {} }, hooks: [] as unknown[], catchErrors: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const mockService = <T extends object>(instance: T = {} as T) => ({ getInstance: jest.fn(() => instance) });

const mockMaps = mockService();
const mockSongDetails = mockService();
const mockPlaylists = mockService();
const mockModels = mockService();
const mockDeepLinkInstance = { isDeepLink: jest.fn(() => true), dispatchLinkOpened: jest.fn(() => Promise.resolve(true)) };
const mockDeepLinks = mockService(mockDeepLinkInstance);
const mockFileAssociationInstance = { isFileAssociated: jest.fn(() => true), handleFileAssociation: jest.fn() };
const mockFileAssociations = mockService(mockFileAssociationInstance);
const mockWindowsInstance = { openWindow: jest.fn(), openWindowOrFocus: jest.fn(() => Promise.resolve()) };
const mockWindows = mockService(mockWindowsInstance);
const mockLauncher = mockService({ openLaunchShortcut: jest.fn() });
const mockLiv = mockService();
const mockStaticConfigInstance = { take: jest.fn(), get: jest.fn(), set: jest.fn() };
const mockStaticConfig = mockService(mockStaticConfigInstance);

jest.mock("electron", () => ({ app: mockApp, BrowserWindow: { getAllWindows: () => [] }, ipcMain: { on: jest.fn() } }));
jest.mock("electron-log", () => mockLog);
jest.mock("fs-extra", () => ({ readdirSync: jest.fn(() => []) }));
jest.mock("main/ipcs", () => ({}));
jest.mock("main/constants", () => ({ APP_NAME: "BSManager" }));
jest.mock("main/helpers/proxy.helpers", () => ({ configureProxy: jest.fn() }));
jest.mock("main/helpers/fs.helpers", () => ({ deleteFileSync: jest.fn(), deleteFolderSync: jest.fn() }));
jest.mock("main/helpers/ipc-sender.helpers", () => ({ isAppIpcSender: jest.fn(), logDroppedIpc: jest.fn() }));
jest.mock("main/services/bs-launcher/launch-shortcuts", () => ({
    findLaunchShortcutRequest: () => ({ requested: false }),
    isLegacyBsmLink: () => false,
}));
jest.mock("main/services/additional-content/maps/local-maps-manager.service", () => ({ LocalMapsManagerService: mockMaps }));
jest.mock("main/services/additional-content/maps/song-details-cache.service", () => ({ SongDetailsCacheService: mockSongDetails }));
jest.mock("main/services/additional-content/local-playlists-manager.service", () => ({ LocalPlaylistsManagerService: mockPlaylists }));
jest.mock("main/services/additional-content/local-models-manager.service", () => ({ LocalModelsManagerService: mockModels }));
jest.mock("main/services/deep-link.service", () => ({ DeepLinkService: mockDeepLinks }));
jest.mock("main/services/file-association.service", () => ({ FileAssociationService: mockFileAssociations }));
jest.mock("main/services/window-manager.service", () => ({ WindowManagerService: mockWindows }));
jest.mock("main/services/bs-launcher/bs-launcher.service", () => ({ BSLauncherService: mockLauncher }));
jest.mock("main/services/liv/liv-shortcut.service", () => ({ LivShortcut: mockLiv }));
jest.mock("main/services/static-configuration.service", () => ({ StaticConfigurationService: mockStaticConfig }));

const LINKS = ["beatsaver://1a2b", "bsplaylist://playlist/https://example.com/a.bplist", "modelsaber://saber/1", "web+bsmap://0123", "/home/steamos/list.bplist"];

describe("main process startup in the Frame build", () => {
    const originalArgv = process.argv;

    beforeAll(async () => {
        process.argv = [...originalArgv, ...LINKS];
        jest.isolateModules(() => {
            require("main/main");
        });
        // app.whenReady().then(...) runs the startup itself
        await new Promise<void>(resolve => { setImmediate(() => resolve()); });
    });

    afterAll(() => {
        process.argv = originalArgv;
    });

    it("starts and opens a window", () => {
        expect(mockLog.error).not.toHaveBeenCalled();
        expect(mockLauncher.getInstance).toHaveBeenCalled();
        expect(mockLiv.getInstance).toHaveBeenCalled();
        expect(mockWindowsInstance.openWindow).toHaveBeenCalled();
    });

    it("creates none of the map, playlist and model services, so nothing registers a link or file handler or fetches the song-details cache", () => {
        expect(mockMaps.getInstance).not.toHaveBeenCalled();
        expect(mockSongDetails.getInstance).not.toHaveBeenCalled();
        expect(mockPlaylists.getInstance).not.toHaveBeenCalled();
        expect(mockModels.getInstance).not.toHaveBeenCalled();
    });

    it("ignores OneClick links and .bplist files on its command line", () => {
        expect(mockDeepLinkInstance.dispatchLinkOpened).not.toHaveBeenCalled();
        expect(mockFileAssociationInstance.handleFileAssociation).not.toHaveBeenCalled();
    });

    it("ignores OneClick links and .bplist files passed on by a second instance", () => {
        const [, onSecondInstance] = mockApp.on.mock.calls.find(([event]: unknown[]) => event === "second-instance");
        mockWindowsInstance.openWindowOrFocus.mockClear();

        onSecondInstance({}, ["/home/steamos/Applications/BSManager.AppImage", ...LINKS]);

        expect(mockDeepLinkInstance.dispatchLinkOpened).not.toHaveBeenCalled();
        expect(mockFileAssociationInstance.handleFileAssociation).not.toHaveBeenCalled();
        expect(mockWindowsInstance.openWindowOrFocus).not.toHaveBeenCalled();
    });
});

// launcher.html checks for, downloads and installs an update as soon as it opens.
describe("the first window at startup", () => {
    const originalPlatform = process.platform;

    // As win32: on Linux main.ts never opens launcher.html, whether or not there is an updater.
    const startWithAutoUpdate = async (autoUpdate: string) => {
        Object.defineProperty(process, "platform", { value: "win32" });
        mockStaticConfigInstance.get.mockReturnValue(autoUpdate);
        jest.isolateModules(() => {
            require("main/main");
        });
        await new Promise<void>(resolve => { setImmediate(() => resolve()); });
    };

    beforeEach(() => {
        mockWindowsInstance.openWindow.mockClear();
        mockStaticConfigInstance.set.mockClear();
    });

    afterEach(() => {
        Object.defineProperty(process, "platform", { value: originalPlatform });
        mockStaticConfigInstance.get.mockReset();
        jest.dontMock("shared/frame-features");
    });

    it.each(["always", "once", "never"])("is BSManager itself in the Frame build, with auto-update stored as %j", async autoUpdate => {
        await startWithAutoUpdate(autoUpdate);

        expect(mockWindowsInstance.openWindow.mock.calls).toEqual([["index.html"]]);
        expect(mockStaticConfigInstance.set).not.toHaveBeenCalled();
    });

    it.each<[string, string, string[][]]>([
        ["always", "launcher.html", []],
        ["once", "launcher.html", [["auto-update", "never"]]],
        ["never", "index.html", []],
    ])("follows auto-update %j if the updater is switched on", async (autoUpdate, page, saved) => {
        jest.doMock("shared/frame-features", () => ({
            isFrameFeatureEnabled: (...features: string[]) => features.every(feature => feature === "updater"),
        }));

        await startWithAutoUpdate(autoUpdate);

        expect(mockWindowsInstance.openWindow.mock.calls).toEqual([[page]]);
        expect(mockStaticConfigInstance.set.mock.calls).toEqual(saved);
    });
});
