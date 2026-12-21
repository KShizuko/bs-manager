import { IpcRequest } from "shared/models/ipc";
import { BrowserWindow, IpcMainEvent, WebContents, ipcMain } from "electron";
import { Observable } from "rxjs";
import { IpcCompleteChannel, IpcErrorChannel, IpcTearDownChannel } from "shared/models/ipc/ipc-response.interface";
import { IpcReplier } from "shared/models/ipc/ipc-request.interface";
import { serializeError } from 'serialize-error';
import log from "electron-log";
import { IpcChannels, IpcRequestType, IpcResponseType } from "shared/models/ipc/ipc-routes";
import { isIpcRoute, isReplyChannelFor } from "shared/models/ipc/ipc-channel-allow-list";
import { isAppIpcSender, logDroppedIpc } from "../helpers/ipc-sender.helpers";

export class IpcService {
    private static instance: IpcService;

    public static getInstance(): IpcService {
        if (!IpcService.instance) {
            IpcService.instance = new IpcService();
        }
        return IpcService.instance;
    }

    private constructor() {}

    private getErrorChannel(channel: string): IpcErrorChannel {
        return `${channel}_error`;
    }

    private getCompleteChannel(channel: string): IpcCompleteChannel {
        return `${channel}_complete`;
    }

    private getTearDownChannel(channel: string): IpcTearDownChannel {
        return `${channel}_teardown`;
    }

    /**
     * Every route goes through here, so this is where messages from outside the app's own pages
     * are dropped, before a handler sees them. Returns whether the message was handed on.
     */
    private buildProxyListener<C extends IpcChannels>(channel: C, listener: IpcListenerFromChannel<C>) {
        return (event: IpcMainEvent, req: IpcRequest<IpcRequestType<C>>): boolean => {
            if (!isAppIpcSender(event)) {
                logDroppedIpc(channel, "sender outside the app", event);
                return false;
            }
            // The reply channel comes from the renderer; it may only name this route's replies.
            if (!isReplyChannelFor(channel, req?.responceChannel)) {
                logDroppedIpc(channel, "malformed reply channel", event);
                return false;
            }
            const window = BrowserWindow.fromWebContents(event.sender);
            const replier = (data: Observable<unknown>) => this.connectStream(req.responceChannel, window, data);
            listener(req.args, replier, event.sender);
            return true;
        };
    }

    public send<T>(channel: string, window: BrowserWindow, response?: T | Error): void {
        if(window.webContents?.isDestroyed()){ return; }
        window.webContents?.send(channel, response);
    }

    private connectStream(channel: string, window: BrowserWindow, observable: Observable<unknown>): void {

        const sub = observable.subscribe({
            next: data => this.send(channel, window, data),
            error: error => {
                log.error(error, error?.code, error?.data);
                this.send(this.getErrorChannel(channel), window, serializeError(error));
            },
            complete: () => this.send(this.getCompleteChannel(channel), window)
        })

        const unsubscribe = () => sub.unsubscribe();

        // Only the app's own page may end the stream; a refused teardown leaves the listener armed.
        const onTearDown = (event: IpcMainEvent) => {
            if (isAppIpcSender(event)) {
                unsubscribe();
            } else {
                logDroppedIpc(this.getTearDownChannel(channel), "sender outside the app", event);
            }
        };

        window.webContents.once("destroyed", unsubscribe);
        window.webContents.ipc.on(this.getTearDownChannel(channel), onTearDown);

        sub.add(() => {
            window.webContents.ipc.removeAllListeners(this.getTearDownChannel(channel));
            window.webContents.removeListener("destroyed", unsubscribe);
        });
    }

    // Routes of features the Frame build doesn't have (shared/frame-features.ts) get no handler, so
    // the feature modules in ipcs/ stay as upstream wrote them and still load.
    public on<C extends IpcChannels>(channel: C, listener: IpcListenerFromChannel<C>, ipc = ipcMain): void {
        if (!isIpcRoute(channel)) { return; }
        ipc.on(channel as string, this.buildProxyListener(channel, listener));
    }

    // Not ipc.once: a dropped message must not use up the one call the app's page is owed.
    public once<C extends IpcChannels>(channel: C, listener: IpcListenerFromChannel<C>, ipc = ipcMain): void {
        if (!isIpcRoute(channel)) { return; }
        const proxy = this.buildProxyListener(channel, listener);
        const onceProxy = (event: IpcMainEvent, req: IpcRequest<IpcRequestType<C>>) => {
            if (proxy(event, req)) { ipc.removeListener(channel as string, onceProxy); }
        };
        ipc.on(channel as string, onceProxy);
    }
}


type IpcListener<TRequest = unknown, TResponse = unknown> = (req: TRequest, replier: IpcReplier<TResponse>, webContents: WebContents) => void | Promise<void>;
type IpcListenerFromChannel<C extends IpcChannels> = IpcListener<IpcRequestType<C>, IpcResponseType<C>>;
