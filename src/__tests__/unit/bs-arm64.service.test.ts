import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import { lastValueFrom, toArray } from "rxjs";
import { BsArm64Service, bsArm64ModsUnavailable, findBsArm64Artifact, parseBsArm64Result } from "main/services/bs-arm64.service";
import { BSLocalVersionService } from "main/services/bs-local-version.service";
import { InstallationLocationService } from "main/services/installation-location.service";
import { LinuxService } from "main/services/linux.service";
import { UtilsService } from "main/services/utils.service";
import { BSLaunchError } from "shared/models/bs-launch";
import { BS_ARM64_RELEASE, BsArm64Error, BsArm64ModsUnavailable, BsArm64Release } from "shared/models/bs-arm64/bs-arm64.model";

const RELEASE_NAME = "bs-arm64-v9.9.9.1-proton-11.0-3";
const ARTIFACT = `${RELEASE_NAME}.tar.gz`;

jest.mock("electron", () => ({ app: { getPath: () => "", getVersion: () => "0.0.0" } }));
jest.mock("electron-log", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock("main/services/bs-local-version.service", () => ({ BSLocalVersionService: { getInstance: jest.fn() } }));
jest.mock("main/services/installation-location.service", () => ({ InstallationLocationService: { getInstance: jest.fn() } }));
jest.mock("main/services/linux.service", () => ({ LinuxService: { getInstance: jest.fn() } }));
jest.mock("main/services/utils.service", () => ({ UtilsService: { getInstance: jest.fn() } }));
jest.mock("main/services/mods/bs-mods-manager.service", () => ({ BsModsManagerService: { getInstance: jest.fn() } }));
// The service's tests bundle a small release of their own; its SHA-256 is filled in once it's packed
jest.mock("shared/models/bs-arm64/bs-arm64-release.json", () => ({
    tag: "v9.9.9.1",
    manifestSha256: "",
    artifacts: {},
    protonVersions: { "proton-11.0-3": "bs-arm64-v9.9.9.1-proton-11.0-3.tar.gz" },
    bsVersions: ["1.44.1"],
    bsipaVersions: ["4.3.8"],
}));

describe("the pinned bs-arm64 release", () => {
    const pinned: BsArm64Release = jest.requireActual("shared/models/bs-arm64/bs-arm64-release.json");

    it("pins every file it names, and only files of its own tag", () => {
        expect(pinned.tag).toMatch(/^v\d+\.\d+\.\d+\.\d+$/);
        expect(pinned.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(Object.keys(pinned.artifacts).sort()).toEqual([...new Set(Object.values(pinned.protonVersions))].sort());
        for (const [name, sha256] of Object.entries(pinned.artifacts)) {
            expect(name.startsWith(`bs-arm64-${pinned.tag}-proton-`)).toBe(true);
            expect(name.endsWith(".tar.gz")).toBe(true);
            expect(sha256).toMatch(/^[0-9a-f]{64}$/);
        }
    });
});

describe("findBsArm64Artifact", () => {
    const release: BsArm64Release = {
        ...BS_ARM64_RELEASE,
        protonVersions: {
            "proton-11.0-2c": "2c.tar.gz",
            // Same files as 2c: no file of its own
            "proton-11.0-2e": "2c.tar.gz",
            "proton-11.0-3": "3.tar.gz",
        },
    };

    it("finds the file the release names for the Proton build", () => {
        expect(findBsArm64Artifact(release, "proton-11.0-2e-arm64")).toBe("2c.tar.gz");
        expect(findBsArm64Artifact(release, "proton-11.0-3-arm64")).toBe("3.tar.gz");
    });

    it("supports only the Proton builds the release lists, matched exactly", () => {
        expect(findBsArm64Artifact(release, "GE-Proton11-7")).toBeUndefined();
        expect(findBsArm64Artifact(release, "proton-11.0-2cd-arm64")).toBeUndefined();
    });

    it("finds nothing without a Proton build", () => {
        expect(findBsArm64Artifact(release, undefined)).toBeUndefined();
    });
});

describe("bsArm64ModsUnavailable", () => {
    it("offers mod support for a BSIPA version the release was tested with", () => {
        expect(bsArm64ModsUnavailable(BS_ARM64_RELEASE, "4.3.8")).toBeUndefined();
    });

    it("installs without mods when there is no BSIPA", () => {
        expect(bsArm64ModsUnavailable(BS_ARM64_RELEASE, undefined)).toBe(BsArm64ModsUnavailable.NO_BSIPA);
    });

    it("installs without mods for an untested BSIPA version", () => {
        expect(bsArm64ModsUnavailable(BS_ARM64_RELEASE, "4.3.7")).toBe(BsArm64ModsUnavailable.BSIPA_NOT_SUPPORTED);
    });
});

describe("parseBsArm64Result", () => {
    it("reads the result line of `bs-arm64.sh status --json`", () => {
        const lines = [
            '{"type": "log", "message": "x"}',
            '{"type": "result", "api": 1, "installed": true, "mods": false, "ready": true, "protonBuild": "proton-11.0-2e-arm64"}',
        ];
        expect(parseBsArm64Result(lines)).toMatchObject({ installed: true, mods: false, ready: true });
    });

    it("finds nothing without a result line", () => {
        expect(parseBsArm64Result(["==> done", '{"type": "error", "code": "NOT_AN_INSTANCE", "message": "x"}'])).toBeUndefined();
    });
});

describe("BsArm64Service", () => {
    const VERSION = { BSVersion: "1.44.1" };
    const READY = { installed: true, mods: true, ready: true, installedRelease: "v9.9.9.1" };
    const getProtonBuild = jest.fn();
    let root: string;
    let instance: string;
    let releases: string;

    // Bundles a release whose bs-arm64.sh prints its arguments, and `status` as its result line
    const bundle = async (status: object) => {
        const source = path.join(root, "source");
        await fs.outputFile(path.join(source, RELEASE_NAME, "bs-arm64.sh"), [
            `echo "args: $*"`,
            `echo '${JSON.stringify({ type: "result", ...status })}'`,
            "",
        ].join("\n"));
        const tarball = path.join(root, "assets", "bs-arm64", ARTIFACT);
        await fs.ensureDir(path.dirname(tarball));
        execFileSync("tar", ["-czf", tarball, "-C", source, RELEASE_NAME]);
        BS_ARM64_RELEASE.artifacts[ARTIFACT] = crypto.createHash("sha256").update(await fs.readFile(tarball)).digest("hex");
    };

    const getLaunchScript = () => BsArm64Service.getInstance().getLaunchScript(instance);
    const logOf = async (run: ReturnType<BsArm64Service["install"]>) => (await lastValueFrom(run.pipe(toArray()))).map(p => p.log);

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), "bsm-arm64-"));
        instance = path.join(root, "instance");
        releases = path.join(root, "cache", "bs-arm64");
        await fs.outputFile(path.join(instance, ".bs-arm64", "installed"), "1.44.1\n");
        await bundle(READY);

        getProtonBuild.mockReturnValue("proton-11.0-3-arm64");
        jest.mocked(LinuxService.getInstance).mockReturnValue({
            getProtonBuild,
            getCompatDataPath: () => "/compatdata",
            getProtonFolder: () => "/proton",
        } as unknown as LinuxService);
        jest.mocked(BSLocalVersionService.getInstance).mockReturnValue({ getVersionPath: async () => instance } as unknown as BSLocalVersionService);
        jest.mocked(InstallationLocationService.getInstance).mockReturnValue({ cachePath: () => path.join(root, "cache") } as unknown as InstallationLocationService);
        jest.mocked(UtilsService.getInstance).mockReturnValue({ getAssetsPath: (file: string) => path.join(root, "assets", file) } as unknown as UtilsService);
        (BsArm64Service as unknown as { instance?: BsArm64Service }).instance = undefined;
    });

    afterEach(async () => {
        await fs.remove(root);
    });

    it("launches with the bundled release's bs-arm64.sh, unpacked anew", async () => {
        await fs.outputFile(path.join(releases, RELEASE_NAME, "bs-arm64.sh"), "exit 1");
        await fs.outputFile(path.join(releases, RELEASE_NAME, "extra.py"), "extra");
        await expect(getLaunchScript()).resolves.toBe(path.join(releases, RELEASE_NAME, "bs-arm64.sh"));
        await expect(fs.readdir(releases)).resolves.toEqual([RELEASE_NAME]);
        await expect(fs.readdir(path.join(releases, RELEASE_NAME))).resolves.toEqual(["bs-arm64.sh"]);
    });

    it("never runs a script an instance names", async () => {
        const planted = path.join(root, "planted");
        const marker = path.join(root, "ran");
        await fs.outputFile(path.join(planted, "bs-arm64.sh"), `touch '${marker}'\n`);
        await fs.ensureDir(path.join(planted, "bs_arm64"));
        await fs.outputJson(path.join(instance, ".bs-arm64", "bsm-release.json"), { tag: "v9.9.9.1", dir: planted });
        await expect(getLaunchScript()).resolves.toBe(path.join(releases, RELEASE_NAME, "bs-arm64.sh"));
        await logOf(BsArm64Service.getInstance().uninstall(VERSION));
        await expect(fs.pathExists(marker)).resolves.toBe(false);
    });

    it("has no launch script for an instance without the native ARM64 build", async () => {
        await fs.remove(path.join(instance, ".bs-arm64"));
        await expect(getLaunchScript()).resolves.toBeUndefined();
    });

    it("launches an instance another release patched, as long as the installer says it's ready", async () => {
        await bundle({ ...READY, installedRelease: "v0.5.2" });
        await expect(getLaunchScript()).resolves.toBe(path.join(releases, RELEASE_NAME, "bs-arm64.sh"));
    });

    it("asks for a reinstall when the installer says so (e.g. Proton changed)", async () => {
        await bundle({ ...READY, ready: false });
        await expect(getLaunchScript()).rejects.toMatchObject({ code: BSLaunchError.BS_ARM64_OUTDATED });
    });

    it("asks for a reinstall when a release too old to record its tag patched the instance", async () => {
        await bundle({ ...READY, installedRelease: null });
        await expect(getLaunchScript()).rejects.toMatchObject({ code: BSLaunchError.BS_ARM64_OUTDATED });
    });

    it("refuses a bundled file that doesn't match its pin, and unpacks nothing", async () => {
        BS_ARM64_RELEASE.artifacts[ARTIFACT] = "0".repeat(64);
        await expect(logOf(BsArm64Service.getInstance().install(VERSION, { mods: true }))).rejects.toMatchObject({ code: BsArm64Error.CHECKSUM_MISMATCH });
        await expect(fs.readdir(releases)).resolves.toEqual([]);
    });

    it("still shows an instance as installed when the installer can't be asked", async () => {
        BS_ARM64_RELEASE.artifacts[ARTIFACT] = "0".repeat(64);
        await expect(BsArm64Service.getInstance().getStatus(VERSION)).resolves.toMatchObject({ installed: true, mods: true, ready: false });
    });

    it("installs with or without mods", async () => {
        const args = `args: install ${instance} --prefix /compatdata --proton /proton`;
        await expect(logOf(BsArm64Service.getInstance().install(VERSION, { mods: true }))).resolves.toContain(args);
        await expect(logOf(BsArm64Service.getInstance().install(VERSION, { mods: false }))).resolves.toContain(`${args} --no-mods`);
    });

    it("can only uninstall with a Proton build the release has no file for", async () => {
        getProtonBuild.mockReturnValue("proton-12.0-1-arm64");
        await expect(logOf(BsArm64Service.getInstance().install(VERSION, { mods: true }))).rejects.toMatchObject({ code: BsArm64Error.NO_MATCHING_RELEASE });
        await expect(logOf(BsArm64Service.getInstance().uninstall(VERSION))).resolves.toContain(`args: uninstall ${instance} --prefix /compatdata --proton /proton`);
    });
});
