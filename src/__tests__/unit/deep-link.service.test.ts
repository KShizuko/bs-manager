import { BrowserWindow, dialog } from "electron";
import log from "electron-log";
import { DeepLinkService, displayableLink } from "main/services/deep-link.service";
import { WindowManagerService } from "main/services/window-manager.service";

jest.mock("electron", () => ({
    app: {
        setAsDefaultProtocolClient: jest.fn(),
        removeAsDefaultProtocolClient: jest.fn(),
        isDefaultProtocolClient: jest.fn(),
    },
    BrowserWindow: {
        getFocusedWindow: jest.fn(() => null),
        getAllWindows: jest.fn(() => []),
    },
    dialog: { showMessageBox: jest.fn() },
}));

jest.mock("main/services/window-manager.service", () => {
    const windows = { getWindows: jest.fn((): unknown[] => []) };
    return { WindowManagerService: { getInstance: () => windows } };
});

jest.mock("electron-log", () => ({
    info: jest.fn(),
    error: jest.fn(),
}));

describe("DeepLinkService OneClick confirmation", () => {
    const deepLinks = DeepLinkService.getInstance();
    const listener = jest.fn();
    const link = "beatsaver://1a2b3";

    beforeAll(() => {
        deepLinks.addLinkOpenedListener("beatsaver", listener);
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    it("downloads nothing when the user cancels", async () => {
        (dialog.showMessageBox as jest.Mock).mockResolvedValueOnce({ response: 1 });

        await expect(deepLinks.dispatchLinkOpened(link)).resolves.toBe(false);

        expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
            detail: expect.stringContaining(link),
            cancelId: 1,
            defaultId: 1,
        }));
        expect(listener).not.toHaveBeenCalled();
    });

    it("hands the link to its listener after the user confirms", async () => {
        (dialog.showMessageBox as jest.Mock).mockResolvedValueOnce({ response: 0 });

        await expect(deepLinks.dispatchLinkOpened(link)).resolves.toBe(true);

        expect(listener).toHaveBeenCalledWith(link);
    });

    it("attaches the question to a main window only, the focused one first", async () => {
        const mainA = { id: 1 };
        const mainB = { id: 2 };
        const shortcutWindow = { id: 3 };
        const windows = WindowManagerService.getInstance() as unknown as { getWindows: jest.Mock };
        (dialog.showMessageBox as jest.Mock).mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 1 });

        windows.getWindows.mockReturnValueOnce([mainA, mainB]);
        (BrowserWindow.getFocusedWindow as jest.Mock).mockReturnValueOnce(mainB);
        await deepLinks.dispatchLinkOpened(link);

        windows.getWindows.mockReturnValueOnce([mainA]);
        (BrowserWindow.getFocusedWindow as jest.Mock).mockReturnValueOnce(shortcutWindow);
        await deepLinks.dispatchLinkOpened(link);

        (BrowserWindow.getFocusedWindow as jest.Mock).mockReturnValueOnce(shortcutWindow);
        await deepLinks.dispatchLinkOpened(link);

        expect(windows.getWindows).toHaveBeenCalledWith("index.html");
        const calls = (dialog.showMessageBox as jest.Mock).mock.calls;
        expect(calls.map(([parent]) => parent).slice(0, 2)).toEqual([mainB, mainA]);
        expect(calls[2]).toEqual([expect.objectContaining({ title: "BSManager" })]);
    });

    it("drops links that arrive while a question is open", async () => {
        let answer: (value: { response: number }) => void;
        (dialog.showMessageBox as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));

        const first = deepLinks.dispatchLinkOpened(link);
        await expect(deepLinks.dispatchLinkOpened("beatsaver://other")).resolves.toBe(false);
        answer({ response: 0 });
        await expect(first).resolves.toBe(true);

        expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith(link);
    });

    it("ignores bsmanager:// links without asking", async () => {
        expect(deepLinks.isDeepLink("bsmanager://launch/?version=1.45.2&command=id")).toBe(false);
        await expect(deepLinks.dispatchLinkOpened("bsmanager://launch/?version=1.45.2&command=id")).resolves.toBe(false);

        expect(dialog.showMessageBox).not.toHaveBeenCalled();
    });

    it("doesn't log the link itself", async () => {
        (dialog.showMessageBox as jest.Mock).mockResolvedValueOnce({ response: 1 });

        await deepLinks.dispatchLinkOpened("beatsaver://secret-part");

        expect(JSON.stringify((log.info as jest.Mock).mock.calls)).not.toContain("secret-part");
    });

    it("shows links without control, format or separator characters, shortened", () => {
        expect(displayableLink("bsplaylist://playlist/https://a\u202Eexe.bplist\n")).toBe("bsplaylist://playlist/https://aexe.bplist");
        expect(displayableLink("bsplaylist://a\u2028b\u2029c\uFEFFd\u200Be\u0085f")).toBe("bsplaylist://abcdef");
        expect(displayableLink(`bsplaylist://${"a".repeat(400)}`)).toHaveLength(301);
    });
});
