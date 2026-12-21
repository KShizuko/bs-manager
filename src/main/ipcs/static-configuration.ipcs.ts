import { from, of, throwError } from "rxjs";
import { CustomError } from "shared/models/exceptions/custom-error.class";
import { AutoUpdate } from "shared/models/config";
import { IpcService } from "../services/ipc.service";
import { StaticConfigKeys, StaticConfigurationService } from "../services/static-configuration.service";

const ipc = IpcService.getInstance();
const staticConfig = StaticConfigurationService.getInstance();

const STATIC_CONFIG_WRITE_FORBIDDEN = "STATIC_CONFIG_WRITE_FORBIDDEN";

// The keys the renderer may write, each with the only values it may take. installation-folder
// (the root of every managed folder) goes through bs-installer.set-install-path, proton-folder
// through linux.set-proton-folder; song-details-cache-etag is main's own. Unknown keys are refused.
const RENDERER_WRITABLE: Partial<Record<StaticConfigKeys, (value: unknown) => boolean>> = {
    "disable-hadware-acceleration": value => typeof value === "boolean",
    "use-symlinks": value => typeof value === "boolean",
    "use-system-proxy": value => typeof value === "boolean",
    "close-bs-manager-on-launch": value => typeof value === "boolean",
    "auto-update": value => (Object.values(AutoUpdate) as unknown[]).includes(value),
};

// Deleting installation-folder or proton-folder would re-point them to their defaults.
// last-version-launched is written by main on launch; the renderer only clears it.
const RENDERER_DELETABLE = new Set<unknown>([...Object.keys(RENDERER_WRITABLE), "last-version-launched"]);

function forbidden(): CustomError {
    return new CustomError("This setting can't be written from the renderer", STATIC_CONFIG_WRITE_FORBIDDEN);
}

ipc.on("static-configuration.get", (args, reply) => {
    reply(of(staticConfig.get(args)));
});

ipc.on("static-configuration.set", (args, reply) => {
    if (args?.key === "proton-folder") {
        reply(throwError(() => new CustomError(
            "Proton folder writes must use linux.set-proton-folder",
            "PROTON_FOLDER_WRITE_FORBIDDEN"
        )));
        return;
    }

    const check = typeof args?.key === "string" && Object.prototype.hasOwnProperty.call(RENDERER_WRITABLE, args.key) ? RENDERER_WRITABLE[args.key] : undefined;
    if (!check || !check(args.value)) {
        reply(throwError(forbidden));
        return;
    }

    reply(from(staticConfig.set(args.key, args.value)));
});

ipc.on("static-configuration.delete", (key, reply) => {
    if (!RENDERER_DELETABLE.has(key)) {
        reply(throwError(forbidden));
        return;
    }
    reply(of(staticConfig.delete(key)));
});
