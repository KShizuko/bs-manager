/**
 * Native ARM64 build of Beat Saber for ARM64 Proton (e.g. the Steam Frame).
 * The runtime itself lives in https://github.com/KShizuko/bs-arm64; BSManager bundles one
 * release of it and runs the installer of the file matching the selected Proton build.
 */

import release from "./bs-arm64-release.json";

export const BS_ARM64_REPOSITORY = "KShizuko/bs-arm64";

/** The bundled bs-arm64 release and what it was tested with. */
export interface BsArm64Release {
    tag: string;
    // SHA-256 of the release's bs-arm64-manifest.json; CI compares the fields below with that file
    manifestSha256: string;
    // Bundled release files (in assets/bs-arm64) and their SHA-256
    artifacts: Record<string, string>;
    // The file to install for each Proton version, by Proton tag ("proton-11.0-2e")
    protonVersions: Record<string, string>;
    bsVersions: string[];
    bsipaVersions: string[];
}

// Compiled into the app, so nothing on disk or online decides which release runs. To move to a newer
// release, see "bs-arm64 updates" in CLAUDE.md.
export const BS_ARM64_RELEASE: Readonly<BsArm64Release> = release;

export enum BsArm64Unsupported {
    NOT_LINUX_ARM64 = "NOT_LINUX_ARM64",
    PROTON_NOT_ARM64 = "PROTON_NOT_ARM64",
    NO_RELEASE = "NO_RELEASE",
    VERSION_NOT_SUPPORTED = "VERSION_NOT_SUPPORTED",
}

// Why the native ARM64 build can only be installed without mod support
export enum BsArm64ModsUnavailable {
    // BSIPA isn't installed and BeatMods has none for this version
    NO_BSIPA = "NO_BSIPA",
    // The BSIPA version isn't one the release was tested with
    BSIPA_NOT_SUPPORTED = "BSIPA_NOT_SUPPORTED",
}

export interface BsArm64Status {
    // Why this instance can't be patched; undefined when it can
    unsupported?: BsArm64Unsupported;
    // Beat Saber versions the release matching the Proton build was tested with
    supportedVersions?: string[];
    // Why mod support can't be installed; undefined when it can
    modsUnavailable?: BsArm64ModsUnavailable;
    // Installed BSIPA, else the one BeatMods offers for this version
    bsipaVersion?: string;
    installed: boolean;
    // Installed with mod support (ARM64 BSIPA fixes)
    mods: boolean;
    // Build of the selected Proton, e.g. "proton-11.0-2c-arm64"
    protonVersion?: string;
    // The game can be launched without installing again (false after a Proton update, or for an
    // instance installed by a release older than BSManager supports)
    ready: boolean;
    // bs-arm64 release the instance was patched with, e.g. "v0.1.1"
    installedRelease?: string;
}

export interface BsArm64InstallOptions {
    mods: boolean;
}

export interface BsArm64Progress {
    // Output line of the download or installer, for the log view
    log?: string;
    // Download progress, 0-100
    percent?: number;
}

export enum BsArm64Error {
    NO_MATCHING_RELEASE = "BS_ARM64_NO_MATCHING_RELEASE",
    CHECKSUM_MISMATCH = "BS_ARM64_CHECKSUM_MISMATCH",
    INSTALLER_FAILED = "BS_ARM64_INSTALLER_FAILED",
}
