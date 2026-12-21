import { BrowserWindow, IpcMain } from "electron";
import log from "electron-log";
import { isAppIpcSender, isAppPageUrl } from "main/helpers/ipc-sender.helpers";
import { IpcService } from "main/services/ipc.service";
import { resolveHtmlPath } from "main/util";
import { IpcChannels } from "shared/models/ipc/ipc-routes";
import { IPC_ROUTES } from "shared/models/ipc/ipc-channel-allow-list";
import { isFrameFeatureEnabled } from "shared/frame-features";

jest.mock("electron", () => ({
    ipcMain: { on: jest.fn(), removeListener: jest.fn() },
    BrowserWindow: { fromWebContents: jest.fn() },
}));
jest.mock("electron-log", () => ({ warn: jest.fn(), error: jest.fn() }));
jest.mock("serialize-error", () => ({ serializeError: (error: unknown) => error }));

const ID = "3b241101-e2bb-4255-8caf-4136c566a962";
const appWindow = { id: 1 };
const appPage = resolveHtmlPath("index.html");
const previewPage = "https://allpoland.github.io/ArcViewer/?id=abc";

function buildEvent(url: string, { subframe = false, frame = true } = {}) {
    const mainFrame = { url: subframe ? appPage : url };
    const senderFrame = subframe ? { url } : mainFrame;
    return {
        sender: { id: 7, mainFrame },
        senderFrame: frame ? senderFrame : null,
    } as any;
}

describe("isAppPageUrl", () => {
    const packaged = "file:///opt/bs-manager/resources/app.asar/dist/renderer/";
    const appImage = "file:///tmp/.mount_BSManaQx7Lk2/resources/app.asar/dist/renderer/";
    const devServer = "http://localhost:1212/";

    it.each([
        `${packaged}index.html`,
        `${packaged}index.html#/bs-version`,
        `${packaged}shortcut-launch.html?x=1`,
        `${packaged}assets/../index.html`,
    ])("accepts the packaged page %s", url => {
        expect(isAppPageUrl(url, packaged, "linux")).toBe(true);
    });

    it("accepts a page of the mounted AppImage", () => {
        expect(isAppPageUrl(`${appImage}index.html#/bs-version`, appImage, "linux")).toBe(true);
        expect(isAppPageUrl("file:///tmp/.mount_BSManaOther/resources/app.asar/dist/renderer/index.html", appImage, "linux")).toBe(false);
    });

    it.each([
        previewPage,
        packaged,
        "file:///opt/bs-manager/resources/app.asar/dist/renderer-evil/index.html",
        "file:///opt/bs-manager/resources/app.asar/dist/renderer/../../evil.html",
        "file:///opt/bs-manager/resources/app.asar/dist/renderer/%2e%2e/evil.html",
        "file:///opt/bs-manager/resources/app.asar/dist/renderer/..%2F..%2Fevil.html",
        "file:///home/user/Downloads/index.html",
        "file://remote-host/opt/bs-manager/resources/app.asar/dist/renderer/index.html",
        `${devServer}index.html`,
        "devtools://devtools/bundled/inspector.html",
        "about:blank",
        "not a url",
        "",
        undefined,
    ])("refuses %s for the packaged app", url => {
        expect(isAppPageUrl(url, packaged, "linux")).toBe(false);
    });

    it("compares Windows paths regardless of drive-letter case and percent-encoding", () => {
        const windowsRoot = "file:///C:/Program%20Files/BSManager/resources/app.asar/dist/renderer/";

        expect(isAppPageUrl("file:///c:/Program%20Files/BSManager/resources/app.asar/dist/renderer/index.html", windowsRoot, "win32")).toBe(true);
        expect(isAppPageUrl("file:///C:/Program Files/BSManager/resources/app.asar/dist/renderer/index.html", windowsRoot, "win32")).toBe(true);
        expect(isAppPageUrl("file:///D:/Program%20Files/BSManager/resources/app.asar/dist/renderer/index.html", windowsRoot, "win32")).toBe(false);
        expect(isAppPageUrl("file:///C:/Program%20Files/BSManager/resources/app.asar/dist/renderer%5C..%5C..%5Cevil.html", windowsRoot, "win32")).toBe(false);
        expect(isAppPageUrl("file:///C:/Users/me/Downloads/index.html", windowsRoot, "win32")).toBe(false);
    });

    it("compares Linux paths with spaces whatever their encoding", () => {
        const spacedRoot = "file:///home/me/My%20Apps/BSManager/resources/app.asar/dist/renderer/";

        expect(isAppPageUrl("file:///home/me/My Apps/BSManager/resources/app.asar/dist/renderer/index.html", spacedRoot, "linux")).toBe(true);
        expect(isAppPageUrl("file:///home/me/My%20Apps/BSManager/resources/app.asar/dist/renderer/index.html", spacedRoot, "linux")).toBe(true);
        expect(isAppPageUrl("file:///home/me/my%20apps/BSManager/resources/app.asar/dist/renderer/index.html", spacedRoot, "linux")).toBe(false);
    });

    it("accepts only the dev server's origin in development", () => {
        expect(isAppPageUrl(`${devServer}index.html`, devServer)).toBe(true);
        expect(isAppPageUrl("http://localhost:1213/index.html", devServer)).toBe(false);
        expect(isAppPageUrl("http://localhost.evil.example:1212/index.html", devServer)).toBe(false);
        expect(isAppPageUrl("https://localhost:1212/index.html", devServer)).toBe(false);
    });
});

describe("isAppIpcSender", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (BrowserWindow.fromWebContents as jest.Mock).mockReturnValue(appWindow);
    });

    it("accepts the top frame of an app window on an app page", () => {
        expect(isAppIpcSender(buildEvent(appPage))).toBe(true);
    });

    it("refuses a subframe, even on an app page", () => {
        expect(isAppIpcSender(buildEvent(previewPage, { subframe: true }))).toBe(false);
        expect(isAppIpcSender(buildEvent(appPage, { subframe: true }))).toBe(false);
    });

    it("refuses a top frame showing a foreign page", () => {
        expect(isAppIpcSender(buildEvent(previewPage))).toBe(false);
    });

    it("refuses web contents that aren't an app window", () => {
        (BrowserWindow.fromWebContents as jest.Mock).mockReturnValue(null);
        expect(isAppIpcSender(buildEvent(appPage))).toBe(false);
    });

    it("refuses a frame that is already gone", () => {
        expect(isAppIpcSender(buildEvent(appPage, { frame: false }))).toBe(false);
    });

    it("refuses a disposed frame that throws on access", () => {
        const event = buildEvent(appPage);
        Object.defineProperty(event.senderFrame, "url", { get: () => { throw new Error("Render frame was disposed"); } });

        expect(isAppIpcSender(event)).toBe(false);
    });
});

describe("IpcService dispatch", () => {
    const ipc = { on: jest.fn(), removeListener: jest.fn() };
    const fakeIpc = ipc as unknown as IpcMain;

    beforeEach(() => {
        jest.clearAllMocks();
        (BrowserWindow.fromWebContents as jest.Mock).mockReturnValue(appWindow);
    });

    // Drop logging is rate-limited per channel, reason and origin for the whole module, so tests
    // that count warnings use a route no other test drops on.
    function register(route: IpcChannels = "bs.uninstall", once = false) {
        const listener = jest.fn();
        if (once) {
            IpcService.getInstance().once(route, listener, fakeIpc);
        } else {
            IpcService.getInstance().on(route, listener, fakeIpc);
        }
        const [[channel, proxy]] = ipc.on.mock.calls;
        expect(channel).toBe(route);
        return { listener, proxy };
    }

    const request = { args: { path: "SECRET-ARGUMENT" }, responceChannel: `bs.uninstall_responce_${ID}` };

    it("hands a message from the app window to the handler", () => {
        const { listener, proxy } = register();

        proxy(buildEvent(appPage), request);

        expect(listener).toHaveBeenCalledWith(request.args, expect.any(Function), expect.objectContaining({ id: 7 }));
    });

    it("drops a message from a foreign frame and logs it without its content", () => {
        const { listener, proxy } = register("bs-arm64.uninstall");

        proxy(buildEvent(previewPage, { subframe: true }), request);

        expect(listener).not.toHaveBeenCalled();
        expect(log.warn).toHaveBeenCalledTimes(1);
        const logged = JSON.stringify((log.warn as jest.Mock).mock.calls);
        expect(logged).toContain("bs-arm64.uninstall");
        expect(logged).not.toContain("SECRET-ARGUMENT");
        expect(logged).not.toContain("ArcViewer");
    });

    it.each([
        undefined,
        `delete-maps_responce_${ID}`,
        `bs.uninstall_responce_${ID}_complete`,
        "close-window",
        `bs.uninstall_responce_${ID}`.padEnd(300, "x"),
    ])("drops a request whose reply channel is %j", responceChannel => {
        const { listener, proxy } = register();

        proxy(buildEvent(appPage), { ...request, responceChannel });

        expect(listener).not.toHaveBeenCalled();
    });

    it("logs the first drop per channel and origin, not every one", () => {
        const { proxy } = register("bs-mods.uninstall-all-mods");

        for (let i = 0; i < 50; i++) {
            proxy(buildEvent(previewPage), request);
        }

        expect(log.warn).toHaveBeenCalledTimes(1);
    });

    it("doesn't let a dropped message use up a once listener", () => {
        const { listener, proxy } = register("bs.uninstall", true);

        proxy(buildEvent(previewPage), request);
        expect(ipc.removeListener).not.toHaveBeenCalled();

        proxy(buildEvent(appPage), request);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(ipc.removeListener).toHaveBeenCalledWith("bs.uninstall", proxy);
    });

    it("registers no handler for the routes of features the Frame build doesn't have", () => {
        const disabled = (Object.keys(IPC_ROUTES) as IpcChannels[]).filter(route => !isFrameFeatureEnabled(...IPC_ROUTES[route]));
        expect(disabled).toEqual(expect.arrayContaining(["delete-maps", "delete-playlist", "search-models", "register-maps-deep-link", "check-update", "install-update"]));

        for (const route of disabled) {
            IpcService.getInstance().on(route, jest.fn(), fakeIpc);
            IpcService.getInstance().once(route, jest.fn(), fakeIpc);
        }
        expect(ipc.on).not.toHaveBeenCalled();

        IpcService.getInstance().on("bs-mods.install-mods", jest.fn(), fakeIpc);
        expect(ipc.on).toHaveBeenCalledWith("bs-mods.install-mods", expect.any(Function));
    });
});
