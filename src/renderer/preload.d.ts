import { webUtils } from "electron";

declare global {
    interface Window {
        electron: {
            platform: "win32" | "linux",
            // Only the IpcService protocol's channels are allowed; others throw (see main/preload.ts).
            ipcRenderer: {
                sendMessage(channel: string, args: any): void;
                on(channel: string, func: (...args: any) => void): () => void;
            };
            path: {
                sep: "/"|"\\";
                basename: (path: string) => string;
                join: (...args: string[]) => string;
            };
            webUtils: {
                getPathForFile: typeof webUtils.getPathForFile;
            };
        };
    }
}

export {};
