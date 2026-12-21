
import { BSLauncherService } from "../services/bs-launcher/bs-launcher.service"
import { IpcService } from '../services/ipc.service';
import { from } from "rxjs";
import { SteamService } from "../services/steam.service";
import log from "electron-log";
import isElevated from "is-elevated";

const ipc = IpcService.getInstance();

ipc.on('bs-launch.launch', (args, reply) => {
    const bsLauncher = BSLauncherService.getInstance();
    reply(bsLauncher.launch(args));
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
