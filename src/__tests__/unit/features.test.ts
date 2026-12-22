import { app } from "electron";
import { autoUpdater } from "electron-updater";
import { AutoUpdaterService } from "main/services/auto-updater.service";
import { BsmProtocolService } from "main/services/bsm-protocol.service";
import { DeepLinkService } from "main/services/deep-link.service";
import { FEATURES } from "shared/features";

jest.mock("electron", () => ({
    app: { isDefaultProtocolClient: jest.fn(() => false), setAsDefaultProtocolClient: jest.fn(() => true) },
}));
jest.mock("electron-log", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("electron-updater", () => ({ autoUpdater: { checkForUpdates: jest.fn() } }));

const { platform } = process;

function createProtocolService(forPlatform: NodeJS.Platform): BsmProtocolService {
    Object.defineProperty(process, "platform", { value: forPlatform });
    (BsmProtocolService as any).instance = undefined;
    (DeepLinkService as any).instance = undefined;
    return BsmProtocolService.getInstance();
}

describe("features of the Steam Frame build", () => {
    beforeEach(() => {
        (app.setAsDefaultProtocolClient as jest.Mock).mockClear();
    });

    afterEach(() => {
        Object.defineProperty(process, "platform", { value: platform });
    });

    it("leaves out maps, playlists, models, OneClick and the updater", () => {
        expect(FEATURES).toEqual({ content: false, oneClick: false, updater: false });
    });

    it("never looks for an update", async () => {
        const updater = AutoUpdaterService.getInstance();

        await expect(updater.isUpdateAvailable()).resolves.toBe(false);
        await expect(updater.getAvailableUpdate()).resolves.toBeNull();
        expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    });

    it("handles a shortcut's link on Linux without registering bsmanager://", () => {
        const onLaunch = jest.fn();
        createProtocolService("linux").on("launch", onLaunch);
        const link = "bsmanager://launch/?version=1.40.8";

        expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
        expect(DeepLinkService.getInstance().isDeepLink(link)).toBe(true);
        DeepLinkService.getInstance().dispatchLinkOpened(link);
        expect(onLaunch.mock.calls[0][0].searchParams.get("version")).toBe("1.40.8");
    });

    it("still registers bsmanager:// on Windows, where desktop shortcuts need it", () => {
        createProtocolService("win32");

        expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith("bsmanager");
    });
});
