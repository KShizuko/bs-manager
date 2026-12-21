import { contextBridge, ipcRenderer } from "electron";
import "main/preload";

jest.mock("electron", () => ({
    contextBridge: { exposeInMainWorld: jest.fn() },
    ipcRenderer: { send: jest.fn(), on: jest.fn(), once: jest.fn(), removeListener: jest.fn(), removeAllListeners: jest.fn() },
    webUtils: { getPathForFile: jest.fn() },
}));

const ID = "3b241101-e2bb-4255-8caf-4136c566a962";

// Captured before any mock is cleared: the preload exposes its API once, when it loads.
const [exposedName, exposed] = (contextBridge.exposeInMainWorld as jest.Mock).mock.calls[0];
const api = exposed.ipcRenderer;

describe("preload IPC bridge", () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it("exposes only sending and listening, with no way to drop other listeners", () => {
        expect(exposedName).toBe("electron");
        expect(Object.keys(api).sort()).toEqual(["on", "sendMessage"]);
    });

    it("sends on a typed route, the error log and a teardown", () => {
        api.sendMessage("bs-version.installed-versions", { responceChannel: `bs-version.installed-versions_responce_${ID}` });
        api.sendMessage("log-error", { args: ["boom"] });
        api.sendMessage(`bs.uninstall_responce_${ID}_teardown`, null);

        expect((ipcRenderer.send as jest.Mock).mock.calls.map(([channel]) => channel)).toEqual([
            "bs-version.installed-versions",
            "log-error",
            `bs.uninstall_responce_${ID}_teardown`,
        ]);
    });

    it.each(["evil-channel", `bs.uninstall_responce_${ID}`, "ELECTRON_BROWSER_REQUIRE"])("throws instead of sending on %j", channel => {
        expect(() => api.sendMessage(channel, {})).toThrow("allow-list");
        expect(ipcRenderer.send).not.toHaveBeenCalled();
    });

    it("refuses the routes of features the Frame build doesn't have (shared/frame-features.ts)", () => {
        for (const channel of ["delete-maps", "bsv-search-map", "install-playlist-file", "search-models", "register-maps-deep-link", "get-available-update", "install-update", `delete-maps_responce_${ID}_teardown`]) {
            expect(() => api.sendMessage(channel, {})).toThrow("allow-list");
        }
        expect(() => api.on(`get-version-models_responce_${ID}`, jest.fn())).toThrow("allow-list");

        expect(ipcRenderer.send).not.toHaveBeenCalled();
        expect(ipcRenderer.on).not.toHaveBeenCalled();
    });

    it("listens on a reply channel and removes only that listener", () => {
        const func = jest.fn();
        const remove = api.on(`bs.uninstall_responce_${ID}_complete`, func);

        const [[channel, subscription]] = (ipcRenderer.on as jest.Mock).mock.calls;
        expect(channel).toBe(`bs.uninstall_responce_${ID}_complete`);

        // The IPC event object stays in the preload; the page gets only the arguments.
        subscription({ sender: "event" }, "data");
        expect(func).toHaveBeenCalledWith("data");

        remove();
        expect(ipcRenderer.removeListener).toHaveBeenCalledWith(channel, subscription);
        expect(ipcRenderer.removeAllListeners).not.toHaveBeenCalled();
    });

    it.each(["bs.uninstall", "evil-channel", `bs.uninstall_responce_${ID}_teardown`])("throws instead of listening on %j", channel => {
        expect(() => api.on(channel, jest.fn())).toThrow("allow-list");
        expect(ipcRenderer.on).not.toHaveBeenCalled();
    });
});
