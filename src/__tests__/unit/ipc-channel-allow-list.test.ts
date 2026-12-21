import { randomUUID } from "crypto";
import { lastValueFrom } from "rxjs";
import {
    IPC_LOG_ERROR_CHANNEL,
    isAllowedReceiveChannel,
    isAllowedSendChannel,
    isIpcRoute,
    isReplyChannelFor,
} from "shared/models/ipc/ipc-channel-allow-list";
import { IpcService } from "renderer/services/ipc.service";

jest.mock("serialize-error", () => ({ deserializeError: (error: unknown) => error }));

const ID = "3b241101-e2bb-4255-8caf-4136c566a962";

describe("IPC channel allow-list", () => {
    it("accepts the typed routes and the error log for sending", () => {
        for (const route of ["bs-version.installed-versions", "bs-launch.launch", "bs.uninstall", "bs-arm64.get-status", "choose-folder"]) {
            expect(isIpcRoute(route)).toBe(true);
            expect(isAllowedSendChannel(route)).toBe(true);
        }
        expect(isAllowedSendChannel(IPC_LOG_ERROR_CHANNEL)).toBe(true);
        expect(isIpcRoute(IPC_LOG_ERROR_CHANNEL)).toBe(false);
    });

    it("accepts a route's reply, error and complete channels for listening, and its teardown for sending", () => {
        const reply = `bs-mods.install-mods_responce_${ID}`;

        expect(isAllowedReceiveChannel(reply)).toBe(true);
        expect(isAllowedReceiveChannel(`${reply}_error`)).toBe(true);
        expect(isAllowedReceiveChannel(`${reply}_complete`)).toBe(true);
        expect(isAllowedReceiveChannel(`${reply}_teardown`)).toBe(false);

        expect(isAllowedSendChannel(`${reply}_teardown`)).toBe(true);
        expect(isAllowedSendChannel(reply)).toBe(false);
        expect(isAllowedSendChannel(`${reply}_error`)).toBe(false);
        expect(isAllowedSendChannel(`${reply}_complete`)).toBe(false);
    });

    it.each([
        "evil-channel",
        "",
        "bs-version.installed-versions ",
        "BS.UNINSTALL",
        "__proto__",
        "toString",
        `unknown-route_responce_${ID}_teardown`,
        `bs.uninstall_responce_${ID}_extra`,
        `bs.uninstall_responce_${ID.toUpperCase()}_teardown`,
        "bs.uninstall_responce_not-a-uuid_teardown",
        `bs.uninstall_responce_${ID}\n_teardown`,
        `${"bs.uninstall".repeat(20)}_responce_${ID}_teardown`,
    ])("refuses to send on %j", channel => {
        expect(isAllowedSendChannel(channel)).toBe(false);
    });

    it.each([
        "bs.uninstall",
        IPC_LOG_ERROR_CHANNEL,
        `unknown-route_responce_${ID}`,
        `bs.uninstall_responce_${ID}_progress`,
        "bs.uninstall_responce_12345",
        `bs.uninstall_responce_${ID}_error_complete`,
    ])("refuses to listen on %j", channel => {
        expect(isAllowedReceiveChannel(channel)).toBe(false);
    });

    it("refuses non-string channels", () => {
        for (const channel of [undefined, null, 42, {}, ["bs.uninstall"]]) {
            expect(isAllowedSendChannel(channel)).toBe(false);
            expect(isAllowedReceiveChannel(channel)).toBe(false);
            expect(isIpcRoute(channel)).toBe(false);
        }
    });

    it("ties a reply channel to the route it was sent on", () => {
        expect(isReplyChannelFor("bs.uninstall", `bs.uninstall_responce_${ID}`)).toBe(true);
        expect(isReplyChannelFor("bs.uninstall", `delete-maps_responce_${ID}`)).toBe(false);
        expect(isReplyChannelFor("bs.uninstall", `bs.uninstall_responce_${ID}_complete`)).toBe(false);
        expect(isReplyChannelFor("bs.uninstall", "close-window")).toBe(false);
        expect(isReplyChannelFor("bs.uninstall", undefined)).toBe(false);
    });
});

describe("renderer IpcService against the allow-list", () => {
    const sendMessage = jest.fn();
    const removers: jest.Mock[] = [];
    const on = jest.fn(() => {
        const remove = jest.fn();
        removers.push(remove);
        return remove;
    });

    beforeAll(() => {
        Object.defineProperty(global, "window", {
            configurable: true,
            value: { electron: { ipcRenderer: { sendMessage, on } } },
        });
        // The renderer's crypto.randomUUID; Node's implementation of the same function if the test
        // environment doesn't expose Web Crypto.
        if (typeof globalThis.crypto?.randomUUID !== "function") {
            Object.defineProperty(global, "crypto", { configurable: true, value: { randomUUID } });
        }
    });

    it("uses only channels the preload allows, and removes exactly its own listeners", () => {
        const ipc = IpcService.getInstance();
        const sub = ipc.sendV2("bs-version.installed-versions").subscribe();

        const [[route, request]] = sendMessage.mock.calls;
        expect(route).toBe("bs-version.installed-versions");
        expect(isAllowedSendChannel(route)).toBe(true);
        expect(isReplyChannelFor(route, request.responceChannel)).toBe(true);

        const listened = on.mock.calls.map(([channel]: unknown[]) => channel);
        expect(listened).toHaveLength(3);
        listened.forEach(channel => expect(isAllowedReceiveChannel(channel)).toBe(true));

        sub.unsubscribe();

        removers.forEach(remove => expect(remove).toHaveBeenCalledTimes(1));
        const [teardown] = sendMessage.mock.calls[1];
        expect(teardown).toBe(`${request.responceChannel}_teardown`);
        expect(isAllowedSendChannel(teardown)).toBe(true);
    });

    it("surfaces a refused channel as the observable's error, without leaking listeners", async () => {
        const before = removers.length;
        sendMessage.mockImplementationOnce(() => { throw new Error("refused"); });

        await expect(lastValueFrom(IpcService.getInstance().sendV2("close-window"))).rejects.toThrow("refused");

        const added = removers.slice(before);
        expect(added).toHaveLength(3);
        added.forEach(remove => expect(remove).toHaveBeenCalledTimes(1));
    });

    it("removes the listeners already added when the preload refuses a later one", async () => {
        const before = removers.length;
        on.mockImplementationOnce(() => {
            const remove = jest.fn();
            removers.push(remove);
            return remove;
        }).mockImplementationOnce(() => { throw new Error("refused"); });

        await expect(lastValueFrom(IpcService.getInstance().sendV2("close-window"))).rejects.toThrow("refused");

        const added = removers.slice(before);
        expect(added).toHaveLength(1);
        expect(added[0]).toHaveBeenCalledTimes(1);
    });
});
