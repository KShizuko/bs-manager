import path from "path";
import { LaunchOption, BSLaunchEventData, BSLaunchError } from "../../../shared/models/bs-launch";
import { IMAGE_CACHE_PATH } from "../../constants";
import { BSLocalVersionService } from "../bs-local-version.service";
import log from "electron-log";
import { Observable, Subject, defer, finalize, of, switchMap, throwError } from "rxjs";
import { app, BrowserWindow, dialog, MessageBoxOptions, shell} from "electron";
import Color from "color";
import { ensureDir, writeFile } from "fs-extra";
import toIco from "png-to-ico";
import { WindowManagerService } from "../window-manager.service";
import { BSVersionLibService } from "../bs-version-lib.service";
import { execOnOs, parseEnvString } from "../../helpers/env.helpers";
import { Resvg } from "@resvg/resvg-js";
import { StoreLauncherInterface } from "./store-launcher.interface";
import { SteamLauncherService } from "./steam-launcher.service";
import { OculusLauncherService } from "./oculus-launcher.service";
import { BSVersion } from "shared/bs-version.interface";
import { BsStore } from "../../../shared/models/bs-store.enum";
import { StaticConfigurationService } from "../static-configuration.service";
import { SteamService } from "../steam.service";
import { tryit } from "shared/helpers/error.helpers";
import { LinuxService } from "../linux.service";
import { VrRuntimeService } from "../vr-runtime.service";
import { buildSteamShortcutData, buildWindowsShortcutLink } from "main/helpers/launch-shortcut.helpers";
import {
    LaunchShortcutStore,
    launchShortcutArgument,
    launchShortcutRecordFrom,
    resolveLaunchShortcut,
} from "./launch-shortcuts";
import { isStorableLaunchCommand, LaunchCommandStore, launchCommandKey, MAX_LAUNCH_COMMAND_LENGTH } from "./launch-commands";
import { parseLaunchOptions } from "main/helpers/launchOptions.helper";
import { displayableText } from "main/helpers/displayable-text.helpers";
import { CustomError } from "shared/models/exceptions/custom-error.class";

export type SetLaunchCommandRequest = { version: BSVersion; command: string };

// Stands for the game in a trial parse; a saved command can't contain a control character
const GAME_COMMAND_PLACEHOLDER = "\u0000game";

export class BSLauncherService {
    private static instance: BSLauncherService;

    private readonly localVersionService: BSLocalVersionService;
    private readonly windows: WindowManagerService;
    private readonly remoteVersion: BSVersionLibService;
    private readonly steamLauncher: SteamLauncherService;
    private readonly steam: SteamService;
    private readonly oculusLauncher: OculusLauncherService;
    private readonly staticConfig: StaticConfigurationService;
    private readonly linux: LinuxService;
    private readonly shortcuts: LaunchShortcutStore;
    private readonly launchCommands: LaunchCommandStore;
    // Launches resolved from a shortcut id, keyed by the webContents id of the window opened for them
    private readonly shortcutLaunches = new Map<number, { launchOption: LaunchOption; launched: boolean }>();
    private launchInProgress = false;
    // One command confirmation at a time, so a renderer can't stack dialogs
    private commandConfirmationPending = false;

    public static getInstance(): BSLauncherService {
        if (!BSLauncherService.instance) {
            BSLauncherService.instance = new BSLauncherService();
        }
        return BSLauncherService.instance;
    }

    private constructor() {
        this.localVersionService = BSLocalVersionService.getInstance();
        this.windows = WindowManagerService.getInstance();
        this.remoteVersion = BSVersionLibService.getInstance();
        this.steamLauncher = SteamLauncherService.getInstance();
        this.oculusLauncher = OculusLauncherService.getInstance();
        this.staticConfig = StaticConfigurationService.getInstance();
        this.steam = SteamService.getInstance();
        this.linux = LinuxService.getInstance();
        this.shortcuts = new LaunchShortcutStore(path.join(app.getPath("userData"), "launch-shortcuts.json"));
        this.launchCommands = new LaunchCommandStore(path.join(app.getPath("userData"), "launch-commands.json"));
    }

    private getStoreLauncherFromVersion(version: BSVersion): StoreLauncherInterface {
        if(version.steam){ return this.steamLauncher; }
        if(version.oculus){ return this.oculusLauncher; }
        if(version.metadata?.store === BsStore.STEAM){ return this.steamLauncher; }
        if(version.metadata?.store === BsStore.OCULUS){ return this.oculusLauncher; }
        return this.steamLauncher;
    }

    /**
     * Starts a launch from options main resolved itself, including the command it read from its own
     * store. Never pass options from the renderer here: use launchFromRenderer.
     */
    public launch(launchOptions: LaunchOption): Observable<BSLaunchEventData>{
        return new Observable(observer => {
            if (this.launchInProgress) {
                observer.error(new Error("Beat Saber launch already in progress"));
                return undefined;
            }

            this.launchInProgress = true;
            log.info("Launch version", launchOptions);

            const launchEnvironment = tryit(() => parseEnvString(launchOptions.command ?? "").env).result;
            VrRuntimeService.getInstance()
                .getActiveRuntime(launchEnvironment)
                .then(runtime => log.info("Active OpenXR runtime", runtime))
                .catch(error => log.warn("Unable to log the active OpenXR runtime", error));

            const launcher = this.getStoreLauncherFromVersion(launchOptions.version);

            const launchEvents = new Subject<BSLaunchEventData>();
            const rendererSubscription = launchEvents.subscribe(observer);

            defer(() => {
                this.staticConfig.set("last-version-launched", launchOptions.version);
                return launcher.launch(launchOptions);
            }).pipe(finalize(() => {
                this.launchInProgress = false;
            })).subscribe(launchEvents);

            // IPC/renderer teardown only stops delivery. The main process keeps the
            // source subscription alive until the real launch lifecycle settles.
            return () => rendererSubscription.unsubscribe();
        });
    }

    /**
     * Starts a launch the renderer asked for (Play). Only the version, looked up among the installed
     * ones, the allow-listed launch mods and the admin flag come from the request. Any command in it
     * is ignored: the launch uses the command saved for that version.
     */
    public launchFromRenderer(request: LaunchOption): Observable<BSLaunchEventData>{
        return defer(async (): Promise<LaunchOption> => {
            const installed = await this.resolveInstalledLaunchOptions(request);
            return {
                version: await this.withVersionDetails(installed.version),
                launchMods: installed.launchMods,
                admin: request?.admin === true,
            };
        }).pipe(switchMap(launchOption => this.launchWithSavedCommand(launchOption)));
    }

    // Play and shortcuts read the command when the launch starts, so both use the latest confirmed one
    private launchWithSavedCommand(launchOption: LaunchOption): Observable<BSLaunchEventData>{
        return defer(async (): Promise<LaunchOption> => ({
            ...launchOption,
            command: await this.launchCommands.get(launchCommandKey(launchOption.version)),
        })).pipe(switchMap(withCommand => this.launch(withCommand)));
    }

    /**
     * Saves the launch command of a version once the user confirmed its exact text in main's own
     * dialog, parented to the window that asked. Clearing it needs no confirmation, and an unchanged
     * command isn't asked about again. Resolves to false when the user declines; nothing is saved then.
     */
    public async setLaunchCommand(request: SetLaunchCommandRequest, parent?: BrowserWindow | null): Promise<boolean>{
        const command = typeof request?.command === "string" ? request.command.trim() : undefined;
        if(!isStorableLaunchCommand(command)){
            throw new CustomError("The launch command is too long or contains hidden characters", "generic.env.parse");
        }
        // Refuse what the launch couldn't run, before the user is asked. A program word that is empty,
        // starts with "-" or holds "=" is a mistyped option or environment value, not a program.
        const [program] = parseLaunchOptions(command, { gameCommand: [GAME_COMMAND_PLACEHOLDER] }).argv;
        if(program !== GAME_COMMAND_PLACEHOLDER && (!program || program.startsWith("-") || program.includes("="))){
            throw new CustomError("The launch command doesn't start with a program before %command%", "generic.env.parse");
        }

        const { version } = await this.resolveInstalledLaunchOptions({ version: request.version });
        const key = launchCommandKey(version);

        if(!command){
            await this.launchCommands.set(key, "");
            return true;
        }
        if(await this.launchCommands.get(key) === command){
            return true;
        }

        if(this.commandConfirmationPending){
            throw new Error("Another launch command is waiting for confirmation");
        }

        const versionName = displayableText([version.BSVersion, version.name].filter(Boolean).join(" "), 100);
        const options: MessageBoxOptions = {
            type: "warning",
            title: "BSManager",
            message: "Save this launch command?",
            detail: `Beat Saber ${versionName} will start with this launch command each time you press Play or use one of its shortcuts:\n\n${displayableText(command, MAX_LAUNCH_COMMAND_LENGTH)}\n\nA launch command can set environment variables and start other programs. Save it only if you wrote it yourself.`,
            buttons: ["Save", "Cancel"],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
        };

        this.commandConfirmationPending = true;
        const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))
            .finally(() => {
                this.commandConfirmationPending = false;
            });

        if(response !== 0){
            log.info("Launch command declined by the user");
            return false;
        }

        await this.launchCommands.set(key, command);
        log.info("Launch command confirmed and saved");
        return true;
    }

    /** The command saved for an installed version, or "": for the Launch tab and the runtime check. */
    public async getLaunchCommand(version: BSVersion): Promise<string>{
        const installed = await this.resolveInstalledLaunchOptions({ version });
        return (await this.launchCommands.get(launchCommandKey(installed.version))) ?? "";
    }

    private async withVersionDetails(version: BSVersion): Promise<BSVersion>{
        return {...(await this.remoteVersion.getVersionDetails(version.BSVersion)), ...version};
    }

    private createShortcutPngBuffer(color: ReturnType<typeof Color>): Buffer{

        const svg = `
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 406.4 406.4" height="406.4" width="406.4">
                <rect rx="69.453" height="406.4" width="406.4" fill="${color.hex()}"/>
                <path d="M65.467 60.6H336.4v33.867L200.933 162.2 65.467 94.467z" fill="#fff"/>
            </svg>
        `;

        return new Resvg(svg, {
            fitTo: { mode: "width", value: 256 }
        }).render().asPng();
    }

    /**
     * Write the shortcut icon for the given color to the image cache
     * @returns {Promise<string>} Path of the icon
     */
    private async writeShortcutIcon(color: ReturnType<typeof Color>, ext: "png" | "ico", icon: Buffer): Promise<string>{
        await ensureDir(IMAGE_CACHE_PATH);

        const iconPath = path.join(IMAGE_CACHE_PATH, `launch_shortcut_${color.hex()}.${ext}`);

        await writeFile(iconPath, icon);

        return iconPath;
    }

    private createShortcutPng(color: ReturnType<typeof Color>): Promise<string>{
        return this.writeShortcutIcon(color, "png", this.createShortcutPngBuffer(color));
    }

    private async createShortcutIco(color: ReturnType<typeof Color>): Promise<string>{
        return this.writeShortcutIcon(color, "ico", await toIco([this.createShortcutPngBuffer(color)]));
    }

    /**
     * Saves the launch settings of a shortcut and returns the `--launch=<id>` argument that starts
     * them. `launchOptions.version` must be an installed version found by main.
     */
    public async saveLaunchShortcut(launchOptions: LaunchOption): Promise<string>{
        const record = launchShortcutRecordFrom(launchOptions);
        if(!record){ throw new Error("Unsupported launch shortcut options"); }
        return launchShortcutArgument(await this.shortcuts.add(record));
    }

    // The renderer names the version; main looks it up among the versions it finds on disk.
    private async resolveInstalledLaunchOptions(launchOptions: LaunchOption): Promise<LaunchOption>{
        const requested = launchShortcutRecordFrom(launchOptions);
        const resolved = requested && resolveLaunchShortcut(requested, await this.localVersionService.getInstalledVersions());
        if(!resolved){ throw CustomError.fromError(new Error("The requested Beat Saber version is not installed"), BSLaunchError.BS_NOT_FOUND); }
        return resolved;
    }

    public async createLaunchShortcut(launchOptions: LaunchOption, steamShortcut?: boolean): Promise<boolean>{
        const shortcut = await (async () => {
            const installed = await this.resolveInstalledLaunchOptions(launchOptions);
            return { version: installed.version, launchArgument: await this.saveLaunchShortcut(installed) };
        })().catch((e): null => {
            log.error("Unable to save the launch shortcut", e);
            return null;
        });
        if(!shortcut){ return false; }

        const shortcutName = ["Beat Saber", shortcut.version.BSVersion, shortcut.version.name].join(" ");
        const shortcutIconColor = new Color(launchOptions.version.color, "hex");

        if(steamShortcut){
            const userId = await tryit(() => this.steam.getActiveUser());
            const icon = await this.createShortcutPng(shortcutIconColor)
            return this.steam.createShortcut(
                buildSteamShortcutData(shortcutName, icon, shortcut.launchArgument),
                userId.result
            )
                .then(() => true)
                .catch(e => {
                    log.error(e);
                    return false;
                });
        }

        return execOnOs({
            win32: async () => (
                shell.writeShortcutLink(path.join(app.getPath("desktop"), `${shortcutName}.lnk`), {
                    ...buildWindowsShortcutLink(shortcut.launchArgument),
                    icon: await this.createShortcutIco(shortcutIconColor),
                    iconIndex: 0,
                    description: [shortcutName, launchOptions.version.color].join(" "), // <= Need color in description to help windows know that the shortcut is different
                })
            ),
            linux: async () => this.linux.createDesktopShortcut(
                path.join(app.getPath("desktop"), `${shortcutName}.desktop`),
                shortcutName,
                await this.createShortcutPng(shortcutIconColor),
                shortcut.launchArgument
            )
        })

    }

    private showShortcutError(detail: string): void{
        dialog.showMessageBox({
            type: "error",
            title: "BSManager",
            message: "This shortcut can't start Beat Saber",
            detail: `${detail}\n\nTo make a new shortcut, select the version in BSManager, open the gear menu and choose "Create a shortcut".`,
        }).catch(log.error);
    }

    /**
     * Starts the launch saved for a shortcut id (`BSManager --launch=<id>`). The record is validated
     * again and its version looked up among the installed versions; nothing else comes from the
     * command line. Shows an error and returns false when nothing is launched.
     */
    public async openLaunchShortcut(id?: string): Promise<boolean>{
        const record = id ? await this.shortcuts.get(id).catch((e): null => {
            log.error("Unable to read the launch shortcuts", e);
            return null;
        }) : null;

        if(!record){
            log.warn("Unknown launch shortcut id; nothing launched");
            this.showShortcutError("BSManager doesn't know this shortcut. Shortcuts from older versions of BSManager (bsmanager:// links) or from another computer don't work here.");
            return false;
        }

        const installedVersions = await this.localVersionService.getInstalledVersions().catch((e): BSVersion[] => {
            log.error(e);
            return [];
        });
        const launchOption = resolveLaunchShortcut(record, installedVersions);

        if(!launchOption){
            log.warn("The version of the launch shortcut is not installed; nothing launched");
            this.showShortcutError(`Beat Saber ${[record.version.BSVersion, record.version.name].filter(Boolean).join(" ")} is no longer installed.`);
            return false;
        }

        launchOption.version = await this.withVersionDetails(launchOption.version);

        // Bound to the window main creates, before its page loads, so each window gets its own launch
        this.windows.openWindow("shortcut-launch.html", undefined, window => {
            const windowId = window.webContents.id;
            this.shortcutLaunches.set(windowId, { launchOption, launched: false });
            window.webContents.once("destroyed", () => this.shortcutLaunches.delete(windowId));
        }).catch(log.error);
        return true;
    }

    /** The launch main resolved for the shortcut window `senderId`, for display. */
    public getShortcutLaunchOptions(senderId: number): Observable<LaunchOption>{
        const shortcutLaunch = this.shortcutLaunches.get(senderId);
        if(!shortcutLaunch){
            return throwError(() => new Error("No shortcut launch belongs to this window"));
        }
        return of(shortcutLaunch.launchOption);
    }

    /**
     * Starts the launch main resolved for the shortcut window `senderId`, once, like Play: with the
     * command the user confirmed for that version. This path takes no options from the renderer.
     */
    public launchPendingShortcut(senderId: number): Observable<BSLaunchEventData>{
        const shortcutLaunch = this.shortcutLaunches.get(senderId);
        if(!shortcutLaunch || shortcutLaunch.launched){
            return throwError(() => new Error("No shortcut launch is pending for this window"));
        }
        shortcutLaunch.launched = true;
        return this.launchWithSavedCommand(shortcutLaunch.launchOption);
    }

}
