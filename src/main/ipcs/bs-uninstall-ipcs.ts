import { BSLocalVersionService } from "../services/bs-local-version.service";
import { IpcService } from "../services/ipc.service";
import { from } from "rxjs";

const ipc = IpcService.getInstance();

ipc.on("bs.uninstall", (args, reply) => {
    const bsLocalVersionService = BSLocalVersionService.getInstance();
    // Deletes only a version main finds installed itself, through main's own entry.
    reply(from(bsLocalVersionService.resolveInstalledVersion(args).then(version => bsLocalVersionService.deleteVersion(version))));
});
