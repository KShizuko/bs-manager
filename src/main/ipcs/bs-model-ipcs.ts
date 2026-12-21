import path from "path";
import { LocalModelsManagerService } from "../services/additional-content/local-models-manager.service";
import { IpcService } from "../services/ipc.service";
import { from, of, switchMap } from "rxjs";
import { BSLocalVersionService } from "main/services/bs-local-version.service";
import { InstallationLocationService } from "main/services/installation-location.service";
import { dialogChoices, invalidIpcArgument, isHttpsUrl, isRecord, resolvePathInRoots } from "main/helpers/ipc-arguments.helpers";
import { MSModel, MSModelType } from "shared/models/models/model-saber.model";
import { BsmLocalModel } from "shared/models/models/bsm-local-model.interface";
import { MODEL_FILE_EXTENSIONS, MODEL_TYPE_FOLDERS, MODEL_TYPES } from "shared/models/models/constants";
import { BSVersion } from "shared/bs-version.interface";

const ipc = IpcService.getInstance();

const MODEL_DOWNLOAD_HOSTS = ["modelsaber.com"];

function isModelType(type: unknown): type is MSModelType {
    return (MODEL_TYPES as unknown[]).includes(type);
}

/** The fields of a ModelSaber model that downloadModel uses: its type (the folder) and the file URL. */
function checkModel(model: unknown): MSModel {
    if (!isRecord(model) || !isModelType(model.type) || !isHttpsUrl(model.download, MODEL_DOWNLOAD_HOSTS)) {
        throw invalidIpcArgument("model");
    }
    return model as unknown as MSModel;
}

/** The models folder of `type` for `version`, or the shared one, as the models service computes it. */
async function modelsFolder(type: MSModelType, version: BSVersion | undefined): Promise<string> {
    const root = version ? await BSLocalVersionService.getInstance().getVersionPath(version) : InstallationLocationService.getInstance().sharedContentPath();
    return path.join(root, MODEL_TYPE_FOLDERS[type]);
}

/** A local model file from the renderer: a file of its type inside that type's folder of its version. */
async function checkLocalModel(model: unknown, version: BSVersion | undefined): Promise<BsmLocalModel> {
    if (!isRecord(model) || !isModelType(model.type) || typeof model.path !== "string" || path.extname(model.path).toLowerCase() !== MODEL_FILE_EXTENSIONS[model.type]) {
        throw invalidIpcArgument("model");
    }
    await resolvePathInRoots(model.path, [await modelsFolder(model.type, version)], "file");
    return model as unknown as BsmLocalModel;
}

ipc.on("one-click-install-model", (args, reply) => {
    const models = LocalModelsManagerService.getInstance();
    reply(from((async () => models.oneClickDownloadModel(checkModel(args)))()));
});

ipc.on("register-models-deep-link", (_, reply) => {
    const models = LocalModelsManagerService.getInstance();
    reply(of(models.enableDeepLinks()));
});

ipc.on("unregister-models-deep-link", (_, reply) => {
    const models = LocalModelsManagerService.getInstance();
    reply(of(models.disableDeepLinks()));
});

ipc.on("is-models-deep-links-enabled", (_, reply) => {
    const maps = LocalModelsManagerService.getInstance();
    reply(of(maps.isDeepLinksEnabled()));
});

ipc.on("download-model", (args, reply) => {
    const models = LocalModelsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        const model = checkModel(args.model);
        const version = await versions.resolveOptionalInstalledVersion(args.version);
        return { model, version };
    })()).pipe(switchMap(({ model, version }) => models.downloadModel(model, version))));
});

ipc.on("get-version-models", (args, reply) => {
    const models = LocalModelsManagerService.getInstance();
    reply(from(models.getModels(args.type, args.version)));
});

ipc.on("export-models", (args, reply) => {
    const models = LocalModelsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        if (!isRecord(args)) { throw invalidIpcArgument("args"); }
        // The zip is written only where the user chose in main's save dialog.
        const outPath = dialogChoices.take(args.outPath, "export");
        const version = await versions.resolveOptionalInstalledVersion(args.version);
        if (args.models !== undefined && args.models !== null && !Array.isArray(args.models)) { throw invalidIpcArgument("models"); }
        const exported = await Promise.all((args.models ?? []).map((model: unknown) => checkLocalModel(model, version)));
        return { outPath, version, exported };
    })()).pipe(switchMap(({ outPath, version, exported }) => models.exportModels(outPath, version, exported))));
});

ipc.on("delete-models", (args, reply) => {
    const models = LocalModelsManagerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    // Each file must be a model inside its version's (or the shared) folder; one invalid model refuses all.
    reply(from((async () => {
        if (!Array.isArray(args)) { throw invalidIpcArgument("models"); }
        return Promise.all(args.map(async (model: unknown) => {
            const version = await versions.resolveOptionalInstalledVersion(isRecord(model) ? model.version : undefined);
            return checkLocalModel(model, version);
        }));
    })()).pipe(switchMap(checked => models.deleteModels(checked))));
});
