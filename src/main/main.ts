/**
 * This module executes inside of electron's main process. You can start
 * electron renderer process from here and communicate with the other processes
 * through IPC.
 *
 * electron-vite bundles this file as the Electron main-process entry point.
 */
import path from "path";
import { app, BrowserWindow, ipcMain } from "electron";
import log from "electron-log";
import "./ipcs";
import { WindowManagerService } from "./services/window-manager.service";
import { DeepLinkService } from "./services/deep-link.service";
import { AppWindow } from "shared/models/window-manager/app-window.model";
import { LocalMapsManagerService } from "./services/additional-content/maps/local-maps-manager.service";
import { LocalPlaylistsManagerService } from "./services/additional-content/local-playlists-manager.service";
import { LocalModelsManagerService } from "./services/additional-content/local-models-manager.service";
import { APP_NAME } from "./constants";
import { BSLauncherService } from "./services/bs-launcher/bs-launcher.service";
import { LaunchShortcutRequest, findLaunchShortcutRequest, isLegacyBsmLink } from "./services/bs-launcher/launch-shortcuts";
import { IpcRequest } from "shared/models/ipc";
import { LivShortcut } from "./services/liv/liv-shortcut.service";
import { FileAssociationService } from "./services/file-association.service";
import { SongDetailsCacheService } from "./services/additional-content/maps/song-details-cache.service";
import { Dirent, readdirSync } from "fs-extra";
import { StaticConfigurationService } from "./services/static-configuration.service";
import { configureProxy } from './helpers/proxy.helpers';
import { deleteFileSync, deleteFolderSync } from "./helpers/fs.helpers";
import { tryit } from "shared/helpers/error.helpers";
import { AutoUpdate } from "shared/models/config";
import { IPC_LOG_ERROR_CHANNEL } from "shared/models/ipc/ipc-channel-allow-list";
import { isAppIpcSender, logDroppedIpc } from "./helpers/ipc-sender.helpers";
import { isFrameFeatureEnabled } from "shared/frame-features";

const isDebug = process.env.NODE_ENV === "development" || process.env.DEBUG_PROD === "true";
const staticConfig = StaticConfigurationService.getInstance();

// Log filters are main-only, never exposed to the renderer: a secret sent as a filter would stay in
// main for the app's lifetime, its masking shows where it occurs, and a renderer pattern could hide
// any log line (a non-global RegExp even makes the log hook throw).
export const filterStrings = new Set<string>();
export const filterPatterns = new Set<RegExp>();

// Filter all occulus tokens
filterPatterns.add(/(FRL|OC)\S{10,}/g);

initLogger();
deleteOldestLogs();
deleteOldLogs();

staticConfig.take("disable-hadware-acceleration", disabled => {
    if(disabled === true){ // strictly check for true
        log.info("Disabling hardware acceleration");
        app.disableHardwareAcceleration();
    }
});

configureProxy();

if (isDebug) {
    require("electron-debug")();
}

const installExtensions = async () => {
    const installer = require("electron-devtools-installer");
    const forceDownload = !!process.env.UPGRADE_EXTENSIONS;
    const extensions = ["REACT_DEVELOPER_TOOLS"];

    return installer
        .default(
            extensions.map(name => installer[name]),
            forceDownload
        )
        .catch(log.error);
};

const createWindow = async (window: AppWindow) => {
    if (isDebug) {
        await installExtensions();
    }
    WindowManagerService.getInstance().openWindow(window);
};

// The content services add OneClick link and .bplist handlers in their constructors, and the
// song-details cache starts its download in its own, so the Frame build creates only those of the
// features it has (shared/frame-features.ts).
const initServicesMustBeInitialized = () => {
    if (isFrameFeatureEnabled("maps")) {
        LocalMapsManagerService.getInstance();
        SongDetailsCacheService.getInstance();
    }
    if (isFrameFeatureEnabled("maps", "playlists")) {
        LocalPlaylistsManagerService.getInstance();
    }
    if (isFrameFeatureEnabled("models")) {
        LocalModelsManagerService.getInstance();
    }
    LivShortcut.getInstance();
    BSLauncherService.getInstance();
}

// OneClick links and .bplist files only start content downloads; without oneClick they are ignored
// like any other argument.
const findDeepLinkInArgs = (args: string[]): string => {
    if (!isFrameFeatureEnabled("oneClick")) { return undefined; }
    return args.find(arg => DeepLinkService.getInstance().isDeepLink(arg));
}

const findAssociatedFileInArgs = (args: string[]): string => {
    if (!isFrameFeatureEnabled("oneClick")) { return undefined; }
    return args.find(arg => FileAssociationService.getInstance().isFileAssociated(arg));
}

const findLaunchShortcutInArgs = (args: string[]): LaunchShortcutRequest => {
    if (args.some(isLegacyBsmLink)) {
        // The link itself isn't logged: it may come from a web page.
        log.warn("Ignored a bsmanager:// link: shortcuts from older versions of BSManager must be created again");
    }
    return findLaunchShortcutRequest(args);
}

const gotTheLock = app.requestSingleInstanceLock();

const init = () => {
    initServicesMustBeInitialized();
}

if (!gotTheLock) {
    app.quit();
} else {
    app.on("second-instance", (_, argv) => {
        const launchShortcut = findLaunchShortcutInArgs(argv);
        const deepLink = findDeepLinkInArgs(argv);
        const associatedFile = findAssociatedFileInArgs(argv);

        if (launchShortcut.requested) {
            BSLauncherService.getInstance().openLaunchShortcut(launchShortcut.id).catch(log.error);
        } else if (deepLink) {
            DeepLinkService.getInstance().dispatchLinkOpened(deepLink).catch(log.error);
        } else if (associatedFile) {
            FileAssociationService.getInstance().handleFileAssociation(associatedFile);
        } else if (argv.some(isLegacyBsmLink)) {
            // Likely an old shortcut: show BSManager so that it can be created again
            WindowManagerService.getInstance().openWindowOrFocus("index.html").catch(log.error);
        }

    });

    app.on("window-all-closed", () => {
        if (process.platform === "darwin") { return; }
        app.quit();
    })

    app.whenReady().then(() => {

        app.setAppUserModelId(APP_NAME);
        init();

        const launchShortcut = findLaunchShortcutInArgs(process.argv);
        const deepLink = findDeepLinkInArgs(process.argv);
        const associatedFile = findAssociatedFileInArgs(process.argv);

        if (launchShortcut.requested) {
            BSLauncherService.getInstance().openLaunchShortcut(launchShortcut.id).catch((e): boolean => {
                log.error(e);
                return false;
            }).then(opened => {
                // Opens BSManager itself so that the shortcut can be created again
                if (!opened) { createWindow("index.html"); }
            });
        } else if (deepLink) {
            DeepLinkService.getInstance().dispatchLinkOpened(deepLink).catch((e): boolean => {
                log.error(e);
                return false;
            }).then(opened => {
                // A declined link must not leave BSManager running without a window
                if (!opened && BrowserWindow.getAllWindows().length === 0) { app.quit(); }
            });
        } else if (associatedFile) {
            FileAssociationService.getInstance().handleFileAssociation(associatedFile);
        } else if (process.platform === "linux" || !isFrameFeatureEnabled("updater")) {
            // Without the updater a stored "auto-update" setting is neither followed nor changed
            createWindow("index.html");
        } else {
            const configService =  StaticConfigurationService.getInstance();
            const autoUpdate = configService.get("auto-update", AutoUpdate.ALWAYS);
            const update = autoUpdate !== AutoUpdate.NEVER;
            if (autoUpdate === AutoUpdate.ONCE) {
                configService.set("auto-update", AutoUpdate.NEVER);
            }

            // Skip launcher only if autoUpdate is strictly false
            createWindow(update ? "launcher.html" : "index.html");
        }

        // Log renderer errors
        ipcMain.on(IPC_LOG_ERROR_CHANNEL, (event, args: IpcRequest<unknown>) => {
            if (!isAppIpcSender(event)) {
                logDroppedIpc(IPC_LOG_ERROR_CHANNEL, "sender outside the app", event);
                return;
            }
            log.error(args?.args);
        });

    }).catch(log.error);
}

function convertDateToDateString(date: Date): string {
    const month = (date.getMonth() + 1).toString().padStart(2, "0");
    const day = date.getDate().toString().padStart(2, "0");
    return `${date.getFullYear()}-${month}-${day}`;
}

function getReadableTime(date: Date): string {
    return `${
        date.getHours().toString().padStart(2, "0")
    }-${
        date.getMinutes().toString().padStart(2, "0")
    }-${
        date.getSeconds().toString().padStart(2, "0")
    }`;
}

function initLogger(){
    log.transports.file.level = "info";

    let filepath = "";
    let currentDateString = convertDateToDateString(new Date());
    log.transports.file.resolvePath = () => {
        const now = new Date();
        const nowString = convertDateToDateString(now);
        if (filepath && nowString === currentDateString) {
            return filepath;
        }

        filepath = path.join(
            app.getPath("logs"), nowString,
            `${nowString}_${getReadableTime(now)}_v${app.getVersion()}.log`
        );
        currentDateString = nowString;
        return filepath;
    };

    log.hooks.push((message) => {

        const filterMessage = (filter: string|RegExp, ...param: unknown[]): unknown[] => {
            return param.map(data => {

                if(typeof data === "string"){
                    return data.replaceAll(filter, "****");
                }

                if(data instanceof Error){
                    data.message = data.message?.replaceAll(filter, "****");
                    data.stack = data.stack?.replaceAll(filter, "****");
                }

                if(data instanceof Array){
                    return filterMessage(filter, ...data);
                }

                return data;
            });
        }

        filterStrings.forEach(filter => {
            if(filter && message.data.length){
                message.data = filterMessage(filter, ...message.data);
            }
        });

        filterPatterns.forEach(filter => {
            if(filter && message.data.length){
                message.data = filterMessage(filter, ...message.data);
            }
        });

        return message;
    });

    log.catchErrors();
}

// Keep only the past week (7 days) of logs
function deleteOldLogs(): void {
    let deleteLogFolders: Dirent[] = [];
    try {
        const filterDate = convertDateToDateString(
            new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) // 7 days
        );
        deleteLogFolders = readdirSync(app.getPath("logs"), { withFileTypes: true })
            .filter(folder => folder.isDirectory() && folder.name <= filterDate);
    } catch (error) {
        log.error("Error while deleting old logs:", error);
        return;
    }

    for (const folder of deleteLogFolders) {
        const folderPath = path.join(folder.parentPath, folder.name);
        tryit(() => deleteFolderSync(folderPath));
    }
}

// Obsolete behavior, delete log files that are on the parent log folder
function deleteOldestLogs(): void {
    const logsFolder = app.getPath("logs");
    const logs = readdirSync(logsFolder, { withFileTypes: true })
        .filter(file => file.isFile() && path.extname(file.name) === ".log");

    for (const file of logs) {
        const filepath = path.join(file.parentPath, file.name);
        tryit(() => deleteFileSync(filepath));
    }
}

export function addFilterStringLog(filter: string): void {
    filterStrings.add(filter);
}

export function addFilterPatternLog(filter: RegExp): void {
    filterPatterns.add(filter);
}
