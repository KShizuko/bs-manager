import { contextBridge, ipcRenderer, IpcRendererEvent, webUtils } from "electron";
import { ProviderPlatform } from "shared/models/provider-platform.enum";
import { isAllowedReceiveChannel, isAllowedSendChannel } from "shared/models/ipc/ipc-channel-allow-list";

const sep = process.platform === ProviderPlatform.WINDOWS ? "\\" : "/";

// A compromised renderer must not reach main-process capabilities beyond the app's own routes,
// so only the IpcService protocol's channels pass. A refused channel throws instead of being
// ignored: inside IpcService.sendV2 the throw becomes the observable's error, so a caller fails
// visibly rather than waiting forever for a reply that will never come.
function refuse(direction: "send on" | "listen on", channel: unknown): never {
    const shown = typeof channel === "string" ? JSON.stringify(channel.slice(0, 100)) : typeof channel;
    throw new Error(`Refused to ${direction} IPC channel ${shown}: it isn't on the allow-list`);
}

contextBridge.exposeInMainWorld("electron", {
    platform: process.platform,
    ipcRenderer: {
        sendMessage(channel: string, args: unknown) {
            if (!isAllowedSendChannel(channel)) { refuse("send on", channel); }
            ipcRenderer.send(channel, args);
        },
        // Returns the only way to remove the listener: there is no removeAllListeners, so a page
        // can't strip listeners it didn't add.
        on(channel: string, func: (...args: unknown[]) => void): () => void {
            if (!isAllowedReceiveChannel(channel)) { refuse("listen on", channel); }
            const subscription = (_event: IpcRendererEvent, ...args: unknown[]) => func(...args);
            ipcRenderer.on(channel, subscription);

            return () => { ipcRenderer.removeListener(channel, subscription); };
        },
    },
    path: {
        sep,
        basename: (path: string): string => {
            return !path ? "" : path.split(sep).at(-1);
        },
        join: (...args: string[]): string => {
            return args.join(sep);
        }
    },
    webUtils: {
        getPathForFile: webUtils.getPathForFile
    }
});
