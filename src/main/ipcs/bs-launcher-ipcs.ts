
import { BSLauncherService } from "../services/bs-launcher/bs-launcher.service"
import { IpcService } from '../services/ipc.service';
import { from } from "rxjs";
import { SteamService } from "../services/steam.service";
import log from "electron-log";
import isElevated from "is-elevated";
import { BrowserWindow } from "electron";

const ipc = IpcService.getInstance();

// Main takes the version and the allow-listed launch mods from the request; the launch command is
// the one saved for that version, never one from the renderer.
ipc.on('bs-launch.launch', (args, reply) => {
    const bsLauncher = BSLauncherService.getInstance();
    reply(bsLauncher.launchFromRenderer(args));
});

// Read-only: the command saved for an installed version, for the Launch tab's field.
ipc.on("bs-launch.get-command", (version, reply) => {
    const bsLauncher = BSLauncherService.getInstance();
    reply(from(bsLauncher.getLaunchCommand(version)));
});

// Main asks the user to confirm the new command in its own dialog before saving it.
ipc.on("bs-launch.set-command", (args, reply, sender) => {
    const bsLauncher = BSLauncherService.getInstance();
    reply(from(bsLauncher.setLaunchCommand(args, BrowserWindow.fromWebContents(sender))));
});

ipc.on("shortcut-launch-options", (_, reply, sender) => {
    const bsLauncher = BSLauncherService.getInstance();
    reply(bsLauncher.getShortcutLaunchOptions(sender.id));
});

// Takes no arguments: the launch is the one main resolved for this shortcut window.
ipc.on("bs-launch.shortcut", (_, reply, sender) => {
    const bsLauncher = BSLauncherService.getInstance();
    reply(bsLauncher.launchPendingShortcut(sender.id));
});

ipc.on("bs-launch.need-start-as-admin", (_, reply) => {
    const steam = SteamService.getInstance();
    reply(from(isElevated().then(elevated => {
        if(elevated){ return false; }
        return steam.isElevated().catch(e => {
            log.error("Error while checking if Steam is running as admin", e);
            return false;
        });
    })));
});

ipc.on("create-launch-shortcut", (args, reply) => {
    const bsLauncher = BSLauncherService.getInstance();
    reply(from(bsLauncher.createLaunchShortcut(args.options, args.steamShortcut)));
});
