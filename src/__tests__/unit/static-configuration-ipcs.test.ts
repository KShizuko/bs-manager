import { lastValueFrom } from "rxjs";

const mockOn = jest.fn();
const mockSet = jest.fn();

jest.mock("main/services/ipc.service", () => ({
    IpcService: {
        getInstance: () => ({ on: mockOn }),
    },
}));
jest.mock("main/services/static-configuration.service", () => ({
    StaticConfigurationService: {
        getInstance: () => ({
            delete: jest.fn(),
            get: jest.fn(),
            set: mockSet,
        }),
    },
}));

describe("static configuration IPCs", () => {
    beforeAll(() => {
        jest.isolateModules(() => {
            require("main/ipcs/static-configuration.ipcs");
        });
    });

    it("rejects Proton folder writes through the generic setter", async () => {
        mockSet.mockResolvedValue(undefined);
        const handler = mockOn.mock.calls.find(([channel]) => channel === "static-configuration.set")[1];
        const reply = jest.fn();

        handler({ key: "proton-folder", value: "/unverified/proton" }, reply);

        expect(mockSet).not.toHaveBeenCalled();
        await expect(lastValueFrom(reply.mock.calls[0][0])).rejects.toMatchObject({
            code: "PROTON_FOLDER_WRITE_FORBIDDEN",
        });
    });

    const call = (channel: string, args: unknown) => {
        const handler = mockOn.mock.calls.find(([registered]) => registered === channel)[1];
        const reply = jest.fn();
        handler(args, reply);
        return reply.mock.calls[0][0];
    };

    it.each([
        ["the installation folder", { key: "installation-folder", value: "/" }],
        ["main's own cache etag", { key: "song-details-cache-etag", value: "x" }],
        ["an unknown key", { key: "custom-launch-command", value: "sh -c id" }],
        ["a toggle with a non-boolean", { key: "use-symlinks", value: "yes" }],
        ["an unknown auto-update mode", { key: "auto-update", value: "sometimes" }],
        ["the last launched version (main's own)", { key: "last-version-launched", value: { BSVersion: "1.40.8", name: "Modded" } }],
        ["no object", undefined],
    ])("refuses to write %s", async (_label, args) => {
        mockSet.mockClear();

        await expect(lastValueFrom(call("static-configuration.set", args))).rejects.toMatchObject({ code: "STATIC_CONFIG_WRITE_FORBIDDEN" });
        expect(mockSet).not.toHaveBeenCalled();
    });

    it.each([
        { key: "use-symlinks", value: true },
        { key: "close-bs-manager-on-launch", value: false },
        { key: "auto-update", value: "once" },
    ])("writes the setting $key", async args => {
        mockSet.mockClear();
        mockSet.mockResolvedValue(undefined);

        await lastValueFrom(call("static-configuration.set", args), { defaultValue: undefined });
        expect(mockSet).toHaveBeenCalledWith(args.key, args.value);
    });

    it("deletes only settings the renderer may write, and the last launched version", async () => {
        await expect(lastValueFrom(call("static-configuration.delete", "installation-folder"))).rejects.toMatchObject({ code: "STATIC_CONFIG_WRITE_FORBIDDEN" });
        await expect(lastValueFrom(call("static-configuration.delete", "proton-folder"))).rejects.toMatchObject({ code: "STATIC_CONFIG_WRITE_FORBIDDEN" });
        await expect(lastValueFrom(call("static-configuration.delete", "last-version-launched"))).resolves.toBeUndefined();
    });
});
