import path from "path";
import { pathExistsSync } from "fs-extra";
import { from, of, throwError } from "rxjs";

import { InstallationLocationService } from "main/services/installation-location.service";
import { IpcService } from "main/services/ipc.service";
import { invalidIpcArgument, isRecord } from "main/helpers/ipc-arguments.helpers";
import { BSLocalVersionService } from "main/services/bs-local-version.service";

const ipc = IpcService.getInstance();

ipc.on("bs-installer.folder-exists", (_, reply) => {
    const service = InstallationLocationService.getInstance();
    reply(of(pathExistsSync(service.installationDirectory())));
});

ipc.on("bs-installer.default-install-path", (_, reply) => {
    const service = InstallationLocationService.getInstance();
    reply(of(service.defaultInstallationDirectory()));
});

ipc.on("bs-installer.install-path", (_, reply) => {
    const service = InstallationLocationService.getInstance();
    reply(of(service.installationDirectory()));
});

ipc.on("bs-installer.set-install-path", (args, reply) => {
    const service = InstallationLocationService.getInstance();
    // The settings page lets the user type this path, so main can't require it from its own folder
    // dialog; it only checks the shape. Moving copies main's own installation folder there.
    if (!isRecord(args) || typeof args.path !== "string" || !path.isAbsolute(args.path) || args.path.includes("\0") || typeof args.move !== "boolean") {
        reply(throwError(() => invalidIpcArgument("install path")));
        return;
    }
    // The versions directory moved with it: later IPC arguments are resolved against a new scan.
    const forget = () => BSLocalVersionService.getInstance().forgetResolveCache();
    reply(from(service.setInstallationDirectory(args.path, args.move).finally(forget)));
});
