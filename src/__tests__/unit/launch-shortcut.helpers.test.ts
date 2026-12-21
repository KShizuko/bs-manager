import path from "path";
import { app } from "electron";
import { buildLinuxDesktopEntry, buildSteamShortcutData, buildWindowsShortcutLink } from "main/helpers/launch-shortcut.helpers";

jest.mock("electron", () => ({
    app: {
        getPath: jest.fn(() => "/opt/BS Manager/bsmanager"),
        getAppPath: jest.fn(() => "/home/user/BS Manager/release/app"),
    },
}));
jest.mock("main/constants", () => ({
    get IS_FLATPAK() { return process.env.container === "flatpak"; },
}));

describe("BSManager shortcut targets", () => {
    const originalEnv = process.env;
    const originalPlatform = process.platform;
    const originalDefaultApp = Object.getOwnPropertyDescriptor(process, "defaultApp");
    const launchArgument = "--launch=0123456789abcdef0123456789abcdef";

    beforeEach(() => {
        jest.clearAllMocks();
        process.env = { ...originalEnv };
        delete process.env.APPIMAGE;
        delete process.env.FLATPAK_ID;
        delete process.env.FLATPAK_BINARY;
        delete process.env.container;
        Object.defineProperty(process, "platform", { value: "linux" });
        Object.defineProperty(process, "defaultApp", { value: false, configurable: true, writable: true });
        (app.getPath as jest.Mock).mockReturnValue("/opt/BS Manager/bsmanager");
        (app.getAppPath as jest.Mock).mockReturnValue("/home/user/BS Manager/release/app");
    });

    afterEach(() => {
        process.env = originalEnv;
        Object.defineProperty(process, "platform", { value: originalPlatform });
        if (originalDefaultApp) {
            Object.defineProperty(process, "defaultApp", originalDefaultApp);
        } else {
            Reflect.deleteProperty(process, "defaultApp");
        }
    });

    it.each(["linux", "win32"])("starts BSManager with the launch shortcut argument from Steam on %s", platform => {
        Object.defineProperty(process, "platform", { value: platform });

        expect(buildSteamShortcutData("Beat Saber", "/icon.png", launchArgument)).toEqual({
            AppName: "Beat Saber",
            Exe: "/opt/BS Manager/bsmanager",
            StartDir: path.dirname("/opt/BS Manager/bsmanager"),
            icon: "/icon.png",
            OpenVR: "\x01",
            LaunchOptions: `"${launchArgument}"`,
        });
    });

    it.each([
        [String.raw`C:\BS Manager\release\app`, String.raw`"C:\BS Manager\release\app"`],
        ["C:\\BS Manager\\", String.raw`"C:\BS Manager\\"`],
        [String.raw`version "custom"`, String.raw`"version \"custom\""`],
        [String.raw`path\\"quoted`, String.raw`"path\\\\\"quoted"`],
    ])("preserves Windows argument characters: %s", (entryPoint, quotedEntryPoint) => {
        Object.defineProperty(process, "platform", { value: "win32" });
        Object.defineProperty(process, "defaultApp", { value: true });
        (app.getAppPath as jest.Mock).mockReturnValue(entryPoint);

        expect(buildSteamShortcutData("Beat Saber", "/icon.png", launchArgument).LaunchOptions)
            .toBe(`${quotedEntryPoint} "${launchArgument}"`);
    });

    it("preserves long Windows arguments with backslash runs", () => {
        Object.defineProperty(process, "platform", { value: "win32" });
        Object.defineProperty(process, "defaultApp", { value: true });
        const entryPoint = `C:${"\\".repeat(50_000)}app`;
        (app.getAppPath as jest.Mock).mockReturnValue(entryPoint);

        expect(buildSteamShortcutData("Beat Saber", "/icon.png", launchArgument).LaunchOptions)
            .toBe(`"${entryPoint}" "${launchArgument}"`);
    });

    it("quotes native desktop commands and escapes percent signs in arguments", () => {
        expect(buildLinuxDesktopEntry("Beat Saber", "/icon.png", launchArgument)).toContain(
            'Exec="/opt/BS Manager/bsmanager" "--launch=0123456789abcdef0123456789abcdef"'
        );
        expect(buildLinuxDesktopEntry("Beat Saber", "/icon.png", "100%")).toContain(
            'Exec="/opt/BS Manager/bsmanager" "100%%"'
        );
    });

    it("points Windows desktop shortcuts at the BSManager executable with the launch argument", () => {
        Object.defineProperty(process, "platform", { value: "win32" });
        (app.getPath as jest.Mock).mockReturnValue(String.raw`C:\Program Files\BSManager\BSManager.exe`);

        expect(buildWindowsShortcutLink(launchArgument)).toEqual({
            target: String.raw`C:\Program Files\BSManager\BSManager.exe`,
            args: `"${launchArgument}"`,
            cwd: path.dirname(String.raw`C:\Program Files\BSManager\BSManager.exe`),
        });
    });

    it("uses the host Flatpak launcher and app ID for Steam and desktop shortcuts", () => {
        process.env.container = "flatpak";
        process.env.FLATPAK_ID = "io.bsmanager.bsmanager";
        (app.getPath as jest.Mock).mockReturnValue("/app/bin/bsmanager");

        expect(buildSteamShortcutData("Beat Saber", "/icon.png", launchArgument)).toEqual(expect.objectContaining({
            Exe: "/usr/bin/flatpak",
            StartDir: "/",
            LaunchOptions: `"run" "io.bsmanager.bsmanager" "${launchArgument}"`,
        }));
        expect(buildLinuxDesktopEntry("Beat Saber", "/icon.png", launchArgument)).toContain(
            'Exec="/usr/bin/flatpak" "run" "io.bsmanager.bsmanager" "--launch=0123456789abcdef0123456789abcdef"'
        );
    });

    it("supports a custom Flatpak installation ID and host binary", () => {
        process.env.container = "flatpak";
        process.env.FLATPAK_ID = "io.bsmanager.bsmanager.Devel";
        process.env.FLATPAK_BINARY = "/custom/bin/flatpak";

        expect(buildSteamShortcutData("Beat Saber", "/icon.png", launchArgument)).toEqual(expect.objectContaining({
            Exe: "/custom/bin/flatpak",
            LaunchOptions: `"run" "io.bsmanager.bsmanager.Devel" "${launchArgument}"`,
        }));
    });

    it("uses the packaged app ID when Flatpak does not expose it", () => {
        process.env.container = "flatpak";

        expect(buildSteamShortcutData("Beat Saber", "/icon.png", launchArgument).LaunchOptions)
            .toBe(`"run" "io.bsmanager.bsmanager" "${launchArgument}"`);
    });

    it("stores the persistent AppImage path instead of its temporary mount", () => {
        process.env.APPIMAGE = "/home/user/Applications/BS Manager.AppImage";
        (app.getPath as jest.Mock).mockReturnValue("/tmp/.mount_bsmanager/bsmanager");

        expect(buildSteamShortcutData("Beat Saber", "/icon.png", launchArgument)).toEqual(expect.objectContaining({
            Exe: process.env.APPIMAGE,
            StartDir: path.dirname(process.env.APPIMAGE),
            LaunchOptions: `"${launchArgument}"`,
        }));
        expect(buildLinuxDesktopEntry("Beat Saber", "/icon.png", launchArgument)).toContain(
            'Exec="/home/user/Applications/BS Manager.AppImage" "--launch=0123456789abcdef0123456789abcdef"'
        );
    });

    it("includes the application entry point when running from Electron in development", () => {
        Object.defineProperty(process, "defaultApp", { value: true });

        expect(buildSteamShortcutData("Beat Saber", "/icon.png", launchArgument).LaunchOptions)
            .toBe(`"/home/user/BS Manager/release/app" "${launchArgument}"`);
        expect(buildLinuxDesktopEntry("Beat Saber", "/icon.png", launchArgument)).toContain(
            'Exec="/opt/BS Manager/bsmanager" "/home/user/BS Manager/release/app" "--launch=0123456789abcdef0123456789abcdef"'
        );
    });

    it("escapes newlines in desktop metadata", () => {
        const desktopEntry = buildLinuxDesktopEntry("Beat Saber\nOther", "/icon.png", launchArgument);

        expect(desktopEntry).toContain("Name=Beat Saber\\nOther\n");
        expect(desktopEntry).not.toContain("\nOther\n");
    });

    it("lets desktop launchers resolve executable paths containing a percent sign", () => {
        (app.getPath as jest.Mock).mockReturnValue("/home/user/100%/bsmanager");

        expect(buildLinuxDesktopEntry("Beat Saber", "/icon.png", launchArgument)).toContain(
            'Exec="/usr/bin/env" "/home/user/100%%/bsmanager" "--launch=0123456789abcdef0123456789abcdef"'
        );
    });
});
