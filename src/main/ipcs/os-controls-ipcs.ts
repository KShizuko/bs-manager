import { shell, dialog, app, BrowserWindow, OpenDialogOptions } from "electron";
import { NotificationService } from "../services/notification.service";
import { IpcService } from "../services/ipc.service";
import { from, of, throwError } from "rxjs";
import { readFileSync } from "fs-extra";
import log from "electron-log";
import path from "path";
import { DIALOG_PURPOSES, dialogChoices, invalidIpcArgument, isHttpsUrl, resolvePathInRoots } from "../helpers/ipc-arguments.helpers";
import { BSLocalVersionService } from "../services/bs-local-version.service";
import { InstallationLocationService } from "../services/installation-location.service";

// TODO IMPROVE WINDOW CONTROL BY USING WINDOW SERVICE

const ipc = IpcService.getInstance();

ipc.on("new-window", (args, reply) => {
    // Links come from mod authors (BeatMods gitUrl) and other remote data, and openExternal hands
    // other schemes (file:, smb:, steam:...) to local handlers. The log names only the scheme.
    if (!isHttpsUrl(args)) {
        const scheme = typeof args === "string" ? /^([a-z][a-z0-9+.-]{0,31}):/i.exec(args)?.[1]?.toLowerCase() : undefined;
        log.warn("Refused to open a non-https link externally", scheme ? `(scheme ${scheme})` : "(not a URL)");
        reply(throwError(() => invalidIpcArgument("url")));
        return;
    }
    reply(from(shell.openExternal(args)));
});

ipc.on("open-dialog", (args, reply) => {
    // Use this ipc instead of "choose-folder" or "choose-file" to have more control over the dialog
    reply(from(dialog.showOpenDialog(args)));
})

ipc.on("choose-folder", (args, reply) => {
    const options: OpenDialogOptions = {
        properties: ["openDirectory"],
        defaultPath: args?.defaultPath ?? ""
    };

    if (args?.showHidden && process.platform !== "linux") {
        options.properties.push("showHiddenFiles");
    }

    if (args?.parent) {
        options.defaultPath = path.join(app.getPath(args.parent), options.defaultPath);
    }

    // A folder chosen for an export or a version import may be used for that once (dialogChoices).
    const purpose = DIALOG_PURPOSES.find(allowed => allowed === args?.purpose);
    reply(from(dialog.showOpenDialog(options).then(res => {
        if (!res.canceled && purpose) { dialogChoices.remember(res.filePaths ?? [], purpose); }
        return res;
    })));
});

ipc.on("choose-file", async (args, reply) => {
    reply(from(dialog.showOpenDialog({ properties: ["openFile"], defaultPath: args ?? "" })));
});

ipc.on("window.progression",(args, reply, sender) => {
    BrowserWindow.fromWebContents(sender)?.setProgressBar(args / 100);
    reply(of(undefined));
});

ipc.on("save-file", (args, reply) => {
    reply(from(dialog.showSaveDialog({ properties: ["showOverwriteConfirmation"], defaultPath: args.filename, filters: args.filters }).then(res => {
        if (res.canceled || !res.filePath) {
            throw new Error("No file path selected");
        }
        // Exports write only to a file the user chose here.
        dialogChoices.remember([res.filePath], "export");
        return res.filePath;
    })));
});

ipc.on("current-version", (_, reply) => {
    reply(of(app.getVersion()));
});

ipc.on("open-logs", (_, reply) => {
    reply(from(shell.openPath(app.getPath("logs"))));
});

ipc.on("notify-system", (args, reply) => {
    const systemNotification = NotificationService.getInstance();
    reply(of(systemNotification.notify(args)));
});

ipc.on("view-path-in-explorer", (args, reply) => {
    // Shows only entries inside the installation folder or an installed version's folder.
    reply(from((async () => {
        const versions = BSLocalVersionService.getInstance();
        const installed = await versions.getInstalledVersions();
        const versionFolders = await Promise.all(installed.map(version => versions.getVersionPath(version).catch((): string => null)));
        const shown = await resolvePathInRoots(args, [InstallationLocationService.getInstance().installationDirectory(), ...versionFolders], "any");
        shell.showItemInFolder(shown);
    })()));
});

ipc.on("choose-image", (args, reply) => {
    reply(from(dialog.showOpenDialog({ properties: ["openFile", "multiSelections"], filters: [{ name: "Images", extensions: ["jpg", "png", "jpeg"] }] }).then(res => {
        if (res.canceled || !res.filePaths) {
            return [];
        }
        if(args.base64){
            return res.filePaths.map(path => Buffer.from(readFileSync(path)).toString("base64"));
        }
        return res.filePaths;
    })));
});

ipc.on("restart-app", (_, reply) => {
    log.info("App was requested to restart");

    reply(of()); // Reply before restarting to avoid any issue

    app.relaunch();
    app.quit();
});
