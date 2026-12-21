import { IpcService } from "../services/ipc.service";
import { VrRuntimeService } from "../services/vr-runtime.service";
import { from } from "rxjs";
import { tryit } from "shared/helpers/error.helpers";
import { parseEnvString } from "main/helpers/env.helpers";
import { BSLauncherService } from "../services/bs-launcher/bs-launcher.service";

const ipc = IpcService.getInstance();

// The runtime the launch would use: the environment comes from the version's saved launch command,
// read by main, never from renderer text. An unknown version means no overrides.
ipc.on("vr-runtime.get-active", (version, reply) => {
    reply(from(BSLauncherService.getInstance().getLaunchCommand(version)
        .catch((): string => "")
        .then(command => VrRuntimeService.getInstance().getActiveRuntime(tryit(() => parseEnvString(command).env).result))));
});
