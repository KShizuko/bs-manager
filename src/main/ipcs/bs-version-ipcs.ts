import { shell } from "electron";
import { BSVersionLibService } from "../services/bs-version-lib.service";
import { BSLocalVersionService } from "../services/bs-local-version.service";
import { IpcService } from "../services/ipc.service";
import { from, of } from "rxjs";
import path from "path";
import { pathExists } from "fs-extra";
import { VersionFolderLinkerService } from "../services/version-folder-linker.service";
import { FolderLinkerService } from "main/services/folder-linker.service";
import { invalidIpcArgument, isRecord, resolveRelativeFolder } from "main/helpers/ipc-arguments.helpers";
import { isShareableVersionFolder } from "shared/constants";

const ipc = IpcService.getInstance();

ipc.on("bs-version.get-version-dict", (_, reply) => {
    const versionsLib = BSVersionLibService.getInstance();
    reply(versionsLib.getAvailableVersions$());
});

ipc.on("bs-version.installed-versions", (_, reply) => {
    const versions = BSLocalVersionService.getInstance();
    reply(from(versions.getInstalledVersions()));
});

ipc.on("bs-version.open-folder", (args, reply) => {
    const versions = BSLocalVersionService.getInstance();
    // Opens only the folder of a version main finds installed itself.
    const promise = versions.resolveInstalledVersion(args).then(version => versions.getVersionPath(version)).then(async versionFolder => {
        if(!versionFolder || !(await pathExists(versionFolder))) return;
        await shell.openPath(versionFolder);
    });
    reply(from(promise));
});

// The new name is sanitized and confined by the service; the color is only stored.
function checkNameAndColor(args: unknown): { name: string; color: string | undefined } {
    if(!isRecord(args) || typeof args.name !== "string"){ throw invalidIpcArgument("name"); }
    if(args.color !== undefined && args.color !== null && typeof args.color !== "string"){ throw invalidIpcArgument("color"); }
    return { name: args.name, color: (args.color as string) ?? undefined };
}

ipc.on("bs-version.edit", (args, reply) => {
    const versions = BSLocalVersionService.getInstance();
    reply(from((async () => {
        const { name, color } = checkNameAndColor(args);
        const version = await versions.resolveInstalledVersion(args.version);
        return versions.editVersion(version, name, color);
    })()));
});

ipc.on("bs-version.clone", (args, reply) => {
    const versions = BSLocalVersionService.getInstance();
    reply(from((async () => {
        const { name, color } = checkNameAndColor(args);
        const version = await versions.resolveInstalledVersion(args.version);
        return versions.cloneVersion(version, name, color);
    })()));
});

ipc.on("get-version-full-path", (args, reply) => {
    const localVersions = BSLocalVersionService.getInstance();
    reply(from(localVersions.getVersionPath(args)));
});

ipc.on("full-version-path-to-relative", (args, reply) => {
    const localVersions = BSLocalVersionService.getInstance();
    reply(from(localVersions.getVersionPath(args.version).then(versionPath => path.relative(versionPath, args.fullPath))));
});

ipc.on("get-linked-folders", (args, reply) => {
    const versionLinker = VersionFolderLinkerService.getInstance();
    reply(from(versionLinker.getLinkedFolders(args.version, args.options)));
});

ipc.on("link-version-folder-action", (args, reply) => {
    const versionLinker = VersionFolderLinkerService.getInstance();
    const versions = BSLocalVersionService.getInstance();

    reply(from((async () => {
        const raw: unknown = args;
        if(!isRecord(raw) || (raw.type !== "link" && raw.type !== "unlink")){ throw invalidIpcArgument("type"); }
        if(raw.options !== undefined && raw.options !== null && !isRecord(raw.options)){ throw invalidIpcArgument("options"); }

        const version = await versions.resolveInstalledVersion(raw.version);
        const relativeFolder = await resolveRelativeFolder(await versions.getVersionPath(version), raw.relativeFolder);

        if(raw.type === "link" && !isShareableVersionFolder(relativeFolder)){ throw invalidIpcArgument("relativeFolder"); }

        // Only the unlink's keepContents is the user's choice. A link with keepContents false would
        // delete the folder's contents (no UI asks for it); intermediateFolder and backup are set by
        // main for its special folders, and a renderer's intermediateFolder could leave the shared folder.
        const keepContents = raw.type === "unlink" && isRecord(raw.options) ? raw.options.keepContents : undefined;
        const options = typeof keepContents === "boolean" ? { keepContents } : {};

        return versionLinker.doAction({ type: args.type, version, relativeFolder, options });
    })()));
});

ipc.on("is-version-folder-linked", (args, reply) => {
    const versionLinker = VersionFolderLinkerService.getInstance();
    reply(from(versionLinker.isFolderLinked(args.version, args.relativeFolder)));
});

ipc.on("relink-all-versions-folders", (_, reply) => {
    const versionLinker = VersionFolderLinkerService.getInstance();
    reply(from(versionLinker.relinkAllVersionsFolders()));
});

ipc.on("get-shared-folder", (_, reply) => {
    const versionLinker = FolderLinkerService.getInstance();
    reply(of(versionLinker.sharedFolder()));
});
