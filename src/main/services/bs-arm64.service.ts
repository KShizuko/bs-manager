import path from "node:path";
import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "fs-extra";
import log from "electron-log";
import { Observable, lastValueFrom } from "rxjs";
import { BSVersion } from "shared/bs-version.interface";
import {
    BS_ARM64_RELEASE,
    BsArm64Error,
    BsArm64ModsUnavailable,
    BsArm64InstallOptions,
    BsArm64Progress,
    BsArm64Release,
    BsArm64Status,
    BsArm64Unsupported,
} from "shared/models/bs-arm64/bs-arm64.model";
import { CustomError } from "shared/models/exceptions/custom-error.class";
import { BSLaunchError } from "shared/models/bs-launch";
import { tryit } from "shared/helpers/error.helpers";
import { BsmShellLog, bsmSpawn } from "main/helpers/os.helpers";
import { IS_FLATPAK } from "main/constants";
import { BSLocalVersionService } from "./bs-local-version.service";
import { InstallationLocationService } from "./installation-location.service";
import { LinuxService } from "./linux.service";
import { UtilsService } from "./utils.service";
import { BsModsManagerService } from "./mods/bs-mods-manager.service";

// Written by the installer; present = the instance has the ARM64 files (bs-arm64 docs/INSTALL.md,
// "For launchers"). An imported instance can bring its own, so it only decides whether the bundled
// installer is asked, never which script runs.
const INSTALLED_FILE = path.join(".bs-arm64", "installed");

// The part of `bs-arm64.sh status --json` BSManager uses (bs-arm64 docs/INSTALL.md, "For launchers")
export type BsArm64ScriptStatus = {
    installed: boolean;
    mods: boolean;
    // Launch works without installing again (Proton unchanged since install)
    ready: boolean;
    // Tag of the release that patched the instance; releases before 0.5.0 don't record it
    installedRelease?: string | null;
};

/** The `result` line of a `--json` run of the installer. */
export function parseBsArm64Result(lines: string[]): BsArm64ScriptStatus | undefined {
    for (const line of [...lines].reverse()) {
        try {
            const parsed = JSON.parse(line);
            if (parsed?.type === "result") {
                return parsed;
            }
        } catch {
            // not a JSON line
        }
    }
    return undefined;
}

// Proton's version file says e.g. "proton-11.0-2c-arm64" for the tag "proton-11.0-2c"
function isBuildOfProtonTag(protonBuild: string, protonTag: string): boolean {
    return protonBuild === protonTag || protonBuild.startsWith(`${protonTag}-`);
}

/** The bundled file to install for the given Proton build; undefined if the release has none for it. */
export function findBsArm64Artifact(release: BsArm64Release, protonBuild: string | undefined): string | undefined {
    if (!protonBuild) {
        return undefined;
    }
    return Object.entries(release.protonVersions).find(([protonTag]) => isBuildOfProtonTag(protonBuild, protonTag))?.[1];
}

/** Why mod support can't be installed: no BSIPA, or one the release wasn't tested with. */
export function bsArm64ModsUnavailable(release: BsArm64Release, bsipaVersion: string | undefined): BsArm64ModsUnavailable | undefined {
    if (!bsipaVersion) {
        return BsArm64ModsUnavailable.NO_BSIPA;
    }
    return release.bsipaVersions.includes(bsipaVersion) ? undefined : BsArm64ModsUnavailable.BSIPA_NOT_SUPPORTED;
}

/**
 * Installs the native ARM64 runtime from https://github.com/KShizuko/bs-arm64 into a
 * Beat Saber instance. The bundled file matching the selected Proton build is checked
 * and unpacked into BSManager's cache, and its bs-arm64.sh does the rest.
 */
export class BsArm64Service {
    private static instance: BsArm64Service;

    public static getInstance(): BsArm64Service {
        if (!BsArm64Service.instance) {
            BsArm64Service.instance = new BsArm64Service();
        }
        return BsArm64Service.instance;
    }

    private readonly linux = LinuxService.getInstance();
    private readonly localVersions = BSLocalVersionService.getInstance();
    private readonly installLocation = InstallationLocationService.getInstance();
    private readonly utils = UtilsService.getInstance();

    // Folders with release files this run of BSManager checked and unpacked. One left by an earlier
    // run isn't used: it may be incomplete or changed.
    private readonly unpacked = new Map<string, Promise<string>>();

    private constructor() {}

    public async getStatus(version: BSVersion): Promise<BsArm64Status> {
        const versionPath = await this.localVersions.getVersionPath(version);
        const installed = await this.isInstalled(versionPath);
        // If the installer can't be asked (e.g. a full disk), the tab must still offer to reinstall
        const script = installed
            ? await this.scriptStatus(versionPath).catch((error): undefined => {
                log.error("Could not read the native ARM64 status", error);
                return undefined;
            })
            : undefined;
        const status: BsArm64Status = {
            installed: script?.installed ?? installed,
            mods: script?.mods ?? installed,
            ready: this.isReady(script),
            protonVersion: this.linux.getProtonBuild(),
            installedRelease: script?.installedRelease ?? undefined,
        };

        if (process.platform !== "linux" || process.arch !== "arm64") {
            status.unsupported = BsArm64Unsupported.NOT_LINUX_ARM64;
            return status;
        }
        if (!tryit(() => this.linux.isArm64Wine()).result) {
            status.unsupported = BsArm64Unsupported.PROTON_NOT_ARM64;
            return status;
        }

        if (!findBsArm64Artifact(BS_ARM64_RELEASE, status.protonVersion)) {
            status.unsupported = BsArm64Unsupported.NO_RELEASE;
            return status;
        }

        status.supportedVersions = BS_ARM64_RELEASE.bsVersions;
        if (!status.supportedVersions.includes(version.BSVersion)) {
            status.unsupported = BsArm64Unsupported.VERSION_NOT_SUPPORTED;
            return status;
        }

        status.bsipaVersion = await BsModsManagerService.getInstance().getBsipaVersion(version).catch((): undefined => undefined);
        status.modsUnavailable = bsArm64ModsUnavailable(BS_ARM64_RELEASE, status.bsipaVersion);
        return status;
    }

    public install(version: BSVersion, options: BsArm64InstallOptions): Observable<BsArm64Progress> {
        return new Observable<BsArm64Progress>(obs => {
            (async () => {
                const versionPath = await this.localVersions.getVersionPath(version);
                const protonBuild = this.linux.getProtonBuild();
                if (!findBsArm64Artifact(BS_ARM64_RELEASE, protonBuild)) {
                    throw new CustomError(`No bs-arm64 release for ${protonBuild}`, BsArm64Error.NO_MATCHING_RELEASE, protonBuild);
                }
                obs.next({ log: `Using bs-arm64 ${BS_ARM64_RELEASE.tag}` });
                const args = ["install", this.quote(versionPath), ...this.prefixArgs()];
                if (!options.mods) {
                    args.push("--no-mods");
                }
                await this.runInstaller(await this.prepareRelease(), args, msg => obs.next(msg));
            })().then(() => obs.complete(), err => obs.error(err));
        });
    }

    public uninstall(version: BSVersion): Observable<BsArm64Progress> {
        return new Observable<BsArm64Progress>(obs => {
            (async () => {
                const versionPath = await this.localVersions.getVersionPath(version);
                await this.runInstaller(await this.prepareRelease(), ["uninstall", this.quote(versionPath), ...this.prefixArgs()], msg => obs.next(msg));
            })().then(() => obs.complete(), err => obs.error(err));
        });
    }

    /**
     * Installing or updating BSIPA puts its x64 winhttp.dll back.
     * Run the installer again so the instance gets the ARM64 one.
     */
    public async reapplyAfterBsipaChange(version: BSVersion): Promise<void> {
        const versionPath = await this.localVersions.getVersionPath(version);
        const script = await this.isInstalled(versionPath) ? await this.scriptStatus(versionPath) : undefined;
        if (!script?.installed || !script.mods) {
            return;
        }
        log.info("BSIPA changed in a native ARM64 instance, re-applying the ARM64 mod loader fixes");
        await lastValueFrom(this.install(version, { mods: true }), { defaultValue: undefined });
    }

    /**
     * The bundled bs-arm64.sh, which launches this native ARM64 instance; undefined if the instance
     * isn't one. Throws if it needs a reinstall first (see isReady).
     */
    public async getLaunchScript(versionPath: string): Promise<string | undefined> {
        if (!(await this.isInstalled(versionPath))) {
            return undefined;
        }
        const script = await this.scriptStatus(versionPath).catch((): undefined => undefined);
        if (!this.isReady(script)) {
            throw CustomError.fromError(new Error(`Native ARM64 instance (${script?.installedRelease ?? "unknown release"}) needs a reinstall`), BSLaunchError.BS_ARM64_OUTDATED);
        }
        return path.join(await this.prepareRelease(), "bs-arm64.sh");
    }

    // === Release === //

    private releasesDir(): string {
        return path.join(this.installLocation.cachePath(), "bs-arm64");
    }

    /** The folder of the bundled release for the selected Proton build. */
    private prepareRelease(): Promise<string> {
        // Status and uninstall must also work with a Proton build the release has no file for, e.g.
        // after a Proton update; the installer itself is the same in all of them
        const artifact = findBsArm64Artifact(BS_ARM64_RELEASE, this.linux.getProtonBuild()) ?? Object.keys(BS_ARM64_RELEASE.artifacts)[0];
        const dir = path.join(this.releasesDir(), artifact.slice(0, -".tar.gz".length));
        let unpacked = this.unpacked.get(dir);
        if (!unpacked) {
            unpacked = this.unpackRelease(artifact, dir);
            // Try again next time: the cause can pass, such as a full disk
            unpacked.catch(() => this.unpacked.delete(dir));
            this.unpacked.set(dir, unpacked);
        }
        return unpacked;
    }

    private async unpackRelease(artifact: string, dir: string): Promise<string> {
        const tarball = path.join(this.releasesDir(), artifact);
        try {
            await fs.copy(this.utils.getAssetsPath(path.join("bs-arm64", artifact)), tarball);
            if (await this.sha256(tarball) !== BS_ARM64_RELEASE.artifacts[artifact]) {
                throw new CustomError(`Checksum mismatch for ${artifact}`, BsArm64Error.CHECKSUM_MISMATCH);
            }
            await fs.remove(dir);
            await this.run(`tar -xzf ${this.quote(tarball)} -C ${this.quote(this.releasesDir())}`, () => {});
        } finally {
            await fs.remove(tarball);
        }
        return dir;
    }

    private sha256(file: string): Promise<string> {
        return new Promise((resolve, reject) => {
            const hash = crypto.createHash("sha256");
            createReadStream(file)
                .on("data", chunk => hash.update(chunk))
                .on("error", reject)
                .on("end", () => resolve(hash.digest("hex")));
        });
    }

    // === Installer === //

    private prefixArgs(): string[] {
        return ["--prefix", this.quote(this.linux.getCompatDataPath()), "--proton", this.quote(this.linux.getProtonFolder())];
    }

    private async runInstaller(dir: string, args: string[], progress: (p: BsArm64Progress) => void): Promise<void> {
        try {
            await this.run(`bash ${this.quote(path.join(dir, "bs-arm64.sh"))} ${args.join(" ")}`, progress);
        } catch (error) {
            throw CustomError.fromError(error as Error, BsArm64Error.INSTALLER_FAILED, (error as Error)?.message);
        }
    }

    /** The installer's view of the instance. */
    private async scriptStatus(versionPath: string): Promise<BsArm64ScriptStatus | undefined> {
        const lines: string[] = [];
        await this.runInstaller(await this.prepareRelease(), ["status", this.quote(versionPath), ...this.prefixArgs(), "--json"],
            p => p.log && lines.push(p.log));
        return parseBsArm64Result(lines);
    }

    private run(command: string, progress: (p: BsArm64Progress) => void): Promise<void> {
        return new Promise((resolve, reject) => {
            const child = bsmSpawn(command, {
                log: BsmShellLog.Command,
                flatpak: { host: IS_FLATPAK },
            });
            let lastError = "";
            const forward = (data: Buffer, isError: boolean) => {
                for (const line of data.toString().split("\n").map(l => l.trimEnd()).filter(Boolean)) {
                    if (isError) {
                        log.warn("bs-arm64:", line);
                        lastError = line;
                    } else {
                        log.info("bs-arm64:", line);
                    }
                    progress({ log: line });
                }
            };
            child.stdout?.on("data", d => forward(d, false));
            child.stderr?.on("data", d => forward(d, true));
            child.once("error", reject);
            child.once("close", code => (code === 0 ? resolve() : reject(new Error(lastError || `exit code ${code}`))));
        });
    }

    // === State === //

    private isInstalled(versionPath: string): Promise<boolean> {
        return fs.pathExists(path.join(versionPath, INSTALLED_FILE));
    }

    /**
     * Whether the bundled bs-arm64.sh can launch the instance as it is: not after a Proton update, and
     * not if a release too old to record its tag patched it. Those before 0.4.0 need a reinstall, and
     * without the tag they can't be told from 0.4.x.
     */
    private isReady(script: BsArm64ScriptStatus | undefined): boolean {
        return !!script?.ready && !!script.installedRelease;
    }

    private quote(value: string): string {
        return `'${value.replaceAll("'", `'"'"'`)}'`;
    }
}
