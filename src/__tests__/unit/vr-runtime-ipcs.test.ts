import { lastValueFrom, Observable } from "rxjs";

type Handler = (args: unknown, reply: (data: Observable<unknown>) => void) => void;

const mockHandlers = new Map<string, Handler>();
const mockLauncher = { getLaunchCommand: jest.fn() };
const mockVrRuntime = { getActiveRuntime: jest.fn().mockResolvedValue("STEAM") };

jest.mock("electron-log", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("main/services/ipc.service", () => ({
    IpcService: { getInstance: () => ({ on: (channel: string, handler: Handler) => mockHandlers.set(channel, handler) }) },
}));
jest.mock("main/services/bs-launcher/bs-launcher.service", () => ({
    BSLauncherService: { getInstance: () => mockLauncher },
}));
jest.mock("main/services/vr-runtime.service", () => ({
    VrRuntimeService: { getInstance: () => mockVrRuntime },
}));

describe("vr-runtime.get-active", () => {
    const version = { BSVersion: "1.44.1", name: "Modded" };

    beforeAll(() => {
        // Loaded here, after the mocks' variables exist
        require("main/ipcs/vr-runtime.ipcs");
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    function activeRuntime(request: unknown): Promise<unknown> {
        let result: Observable<unknown>;
        mockHandlers.get("vr-runtime.get-active")(request, data => { result = data; });
        return lastValueFrom(result);
    }

    it("applies the environment of the version's saved command, read by main", async () => {
        mockLauncher.getLaunchCommand.mockResolvedValue("XR_RUNTIME_JSON=/vd/vdxr.json %command%");

        await expect(activeRuntime(version)).resolves.toBe("STEAM");

        expect(mockLauncher.getLaunchCommand).toHaveBeenCalledWith(version);
        expect(mockVrRuntime.getActiveRuntime).toHaveBeenCalledWith({ XR_RUNTIME_JSON: "/vd/vdxr.json" });
    });

    it("uses no overrides for command text or an unknown version", async () => {
        mockLauncher.getLaunchCommand.mockRejectedValue(new Error("The requested Beat Saber version is not installed"));

        await activeRuntime("XR_RUNTIME_JSON=/tmp/evil.json %command%");

        expect(mockVrRuntime.getActiveRuntime).toHaveBeenCalledWith({});
    });
});
