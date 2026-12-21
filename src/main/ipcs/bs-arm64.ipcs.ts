import { from, switchMap } from "rxjs";
import { BsArm64Service } from "main/services/bs-arm64.service";
import { BSLocalVersionService } from "main/services/bs-local-version.service";
import { isRecord } from "main/helpers/ipc-arguments.helpers";
import { IpcService } from "../services/ipc.service";

const ipc = IpcService.getInstance();

ipc.on("bs-arm64.get-status", (version, reply) => {
    reply(from(BsArm64Service.getInstance().getStatus(version)));
});

// Installing and uninstalling write into the version folder: only a version main finds installed.
ipc.on("bs-arm64.install", (args, reply) => {
    const mods = isRecord(args?.options) && args.options.mods === true;
    reply(from(BSLocalVersionService.getInstance().resolveInstalledVersion(args?.version)).pipe(
        switchMap(version => BsArm64Service.getInstance().install(version, { mods }))
    ));
});

ipc.on("bs-arm64.uninstall", (version, reply) => {
    reply(from(BSLocalVersionService.getInstance().resolveInstalledVersion(version)).pipe(
        switchMap(installed => BsArm64Service.getInstance().uninstall(installed))
    ));
});
