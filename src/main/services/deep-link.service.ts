import { app, BrowserWindow, dialog, MessageBoxOptions } from "electron";
import path from "path";
import { URL } from "url";
import log from "electron-log";
import { WindowManagerService } from "./window-manager.service";

const MAX_DISPLAYED_LINK_LENGTH = 300;

// The link is shown as plain text. Control, format (bidirectional overrides, zero-width) and
// line/paragraph separator characters are dropped so that it reads as what it is.
export function displayableLink(link: string): string {
    const visible = Array.from(link.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ""));
    return visible.length > MAX_DISPLAYED_LINK_LENGTH
        ? `${visible.slice(0, MAX_DISPLAYED_LINK_LENGTH).join("")}…`
        : visible.join("");
}

export class DeepLinkService {
    // See docs : https://www.electronjs.org/docs/latest/tutorial/launch-app-from-url-in-another-app#main-process-mainjs

    private static instance: DeepLinkService;

    public static getInstance(): DeepLinkService {
        if (!DeepLinkService.instance) {
            DeepLinkService.instance = new DeepLinkService();
        }
        return DeepLinkService.instance;
    }

    private readonly listeners = new Map<string, Listerner[]>();

    private confirmationPending = false;

    private constructor() {}

    public registerDeepLink(protocol: string): boolean {
        if (process.defaultApp && process.argv.length >= 2) {
            return app.setAsDefaultProtocolClient(protocol, process.execPath, [path.resolve(process.argv[1])]);
        }

        return app.setAsDefaultProtocolClient(protocol);
    }

    public unRegisterDeepLink(protocol: string): boolean {
        if (process.defaultApp && process.argv.length >= 2) {
            return app.removeAsDefaultProtocolClient(protocol, process.execPath, [path.resolve(process.argv[1])]);
        }

        return app.removeAsDefaultProtocolClient(protocol);
    }

    public isDeepLinkRegistered(protocol: string): boolean {
        if (process.defaultApp && process.argv.length >= 2) {
            return app.isDefaultProtocolClient(protocol, process.execPath, [path.resolve(process.argv[1])]);
        }

        return app.isDefaultProtocolClient(protocol);
    }

    public addLinkOpenedListener(protocol: string, fn: Listerner) {
        if (!this.listeners.has(protocol)) {
            this.listeners.set(protocol, [] as Listerner[]);
        }

        this.listeners.get(protocol).push(fn);
    }

    public removeLinkOpenedListener(protocol: string, fn: Listerner) {
        if (!this.listeners.get(protocol)?.length) {
            return;
        }

        const listeners = this.listeners.get(protocol);
        const fnIndex = listeners.findIndex(listener => listener === fn);

        if (fnIndex < 0) {
            return;
        }

        listeners.splice(fnIndex, 1);
    }

    /**
     * Any web page or app can open these links. Nothing is downloaded until the user agrees in a
     * main-process dialog. Resolves to false when the link was not handled.
     */
    public async dispatchLinkOpened(link: string): Promise<boolean>{

        const url = new URL(link);
        const protocol = url.protocol.replace(":", "");

        const protocolListeners = this.listeners.get(protocol) ?? [];
        // Only the scheme and length are logged: the rest comes from whoever opened the link
        if(!protocolListeners.length){
            log.info("Ignored a link with an unhandled scheme");
            return false;
        }
        log.info("DISPATCH", `${protocol}:// link, ${link.length} characters`);

        // One question at a time, so a page can't stack dialogs; links arriving meanwhile are dropped
        if(this.confirmationPending){
            log.info("Dropped a link that arrived while another one was waiting for confirmation");
            return false;
        }

        const options: MessageBoxOptions = {
            type: "question",
            title: "BSManager",
            message: "Download content from this link?",
            detail: `A web page or another app asked BSManager to open this ${protocol}:// link:\n\n${displayableLink(link)}\n\nBSManager will download the map, playlist or model it points to. Continue only if you opened this link yourself.`,
            buttons: ["Continue", "Cancel"],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
        };

        this.confirmationPending = true;
        const { response } = await (async () => {
            // Only a main window: a short-lived one (shortcut or OneClick window) could close under the
            // dialog and leave the question unanswered
            const mainWindows = WindowManagerService.getInstance().getWindows("index.html");
            const focused = BrowserWindow.getFocusedWindow();
            const parent = mainWindows.find(window => window === focused) ?? mainWindows[0];
            return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
        })().finally(() => {
            this.confirmationPending = false;
        });

        if(response !== 0){
            log.info("Link declined by the user");
            return false;
        }

        protocolListeners.forEach(listerner => {
            listerner(link);
        });
        return true;
    }

    public isDeepLink(link: string): boolean {
        try {
            const url = new URL(link);
            const protocol = url.protocol.replace(":", "");
            return Array.from(this.listeners.keys()).some(key => key === protocol);
        } catch (e) {
            return false;
        }
    }
}

type Listerner = (link: string) => void;
