import { app } from "electron";
import path from "node:path";
import { IS_FLATPAK } from "main/constants";
import { SteamShortcutData } from "shared/models/steam/shortcut.model";

function getBSManagerCommand(launchArgument: string) {
    if (process.platform === "linux" && IS_FLATPAK) {
        return {
            executable: process.env.FLATPAK_BINARY || "/usr/bin/flatpak",
            args: ["run", process.env.FLATPAK_ID || "io.bsmanager.bsmanager", launchArgument],
            workingDirectory: "/",
        };
    }

    const appImage = process.platform === "linux" ? process.env.APPIMAGE : undefined;
    const executable = appImage || app.getPath("exe");
    const args = process.defaultApp && !appImage
        ? [app.getAppPath(), launchArgument]
        : [launchArgument];

    return { executable, args, workingDirectory: path.dirname(executable) };
}

function quoteSteamArgument(argument: string): string {
    const escaped = process.platform === "win32"
        ? argument.replaceAll(/\\+|"/g, (match, offset: number) => {
            if (match === '"') return String.raw`\"`;
            const next = offset + match.length;
            return next === argument.length || argument[next] === '"' ? match.repeat(2) : match;
        })
        : argument.replaceAll(/[\\"$`]/g, String.raw`\$&`);
    return `"${escaped}"`;
}

function escapeDesktopValue(value: string): string {
    return value.replaceAll("\\", String.raw`\\`)
        .replaceAll("\n", String.raw`\n`)
        .replaceAll("\r", String.raw`\r`)
        .replaceAll("\t", String.raw`\t`);
}

function quoteDesktopArgument(argument: string): string {
    // Desktop entries decode string escapes before Exec quoting and field codes.
    // https://specifications.freedesktop.org/desktop-entry/latest/exec-variables.html
    const escaped = argument.replaceAll(/[\\"$`]/g, String.raw`\$&`).replaceAll("%", "%%");
    return `"${escaped}"`;
}

export function buildSteamShortcutData(name: string, icon: string, launchArgument: string): SteamShortcutData {
    const command = getBSManagerCommand(launchArgument);
    return {
        AppName: name,
        Exe: command.executable,
        StartDir: command.workingDirectory,
        icon,
        OpenVR: "\x01",
        LaunchOptions: command.args.map(quoteSteamArgument).join(" "),
    };
}

export function buildWindowsShortcutLink(launchArgument: string): { target: string; args: string; cwd: string } {
    const command = getBSManagerCommand(launchArgument);
    return {
        target: command.executable,
        args: command.args.map(quoteSteamArgument).join(" "),
        cwd: command.workingDirectory,
    };
}

export function buildLinuxDesktopEntry(name: string, icon: string, launchArgument: string): string {
    const command = getBSManagerCommand(launchArgument);
    // GIO looks up the executable before expanding %% escapes. Pass such paths
    // as an argument to env so they are expanded before the executable is opened.
    const executable = command.executable.includes("%")
        ? ["/usr/bin/env", command.executable]
        : [command.executable];
    const exec = [...executable, ...command.args].map(quoteDesktopArgument).join(" ");
    return [
        "[Desktop Entry]",
        "Type=Application",
        `Name=${escapeDesktopValue(name)}`,
        `Icon=${escapeDesktopValue(icon)}`,
        `Path=${escapeDesktopValue(command.workingDirectory)}`,
        `Exec=${escapeDesktopValue(exec)}`,
    ].join("\n");
}
