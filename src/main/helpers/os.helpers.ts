import cp from "node:child_process";
import log from "electron-log";

export const BSM_LAUNCH_TOKEN_ENV = "BSMANAGER_LAUNCH_TOKEN";

// Only applied if package as flatpak
type FlatpakOptions = {
    // Force to use "flatpak-spawn --host" to run commands outside of the sandbox
    host: boolean;
    // Only copy the keys from options.env from bsmSpawn/bsmExec
    env?: string[];
};

export enum BsmShellLog {
    Command = 0x0000_0001,
    EnvVariables = 0x0000_0002,
};

interface BsmShellOptions<OptionsType> {
    args?: string[];
    options?: OptionsType;
    // Look into BsmShellLog values
    log?: number;
    flatpak?: FlatpakOptions;
};

export type BsmSpawnOptions = BsmShellOptions<cp.SpawnOptions>;
export type BsmExecOptions = BsmShellOptions<cp.ExecFileOptions>;

type Invocation = { file: string; args: string[] };

/**
 * The program and its arguments, run without a shell: each argument reaches the program exactly
 * as given, so paths, names and launch commands containing `$(…)`, backticks, quotes or spaces are
 * never interpreted. Under Flatpak, `flatpak-spawn --host` takes the same argument array.
 */
function buildInvocation(file: string, options: BsmShellOptions<cp.SpawnOptions | cp.ExecFileOptions>): Invocation {
    const args = options.args ?? [];

    if (process.platform === "linux" && options.flatpak?.host) {
        const env = options.options?.env ?? {};
        const envArgs = (options.flatpak.env ?? [])
            .filter(envName => env[envName])
            .map(envName => `--env=${envName}=${env[envName]}`);
        return { file: "flatpak-spawn", args: ["--host", ...envArgs, file, ...args] };
    }

    return { file, args };
}

function logValues(kind: "spawn" | "exec", invocation: Invocation, options?: BsmShellOptions<cp.SpawnOptions | cp.ExecFileOptions>) {
    const platform = process.platform === "win32" ? "Windows" : "Linux";
    const optionsLog = options?.log || 0;
    const launchToken = options?.options?.env?.[BSM_LAUNCH_TOKEN_ENV];
    const redact = (value: string) => (typeof launchToken === "string" && launchToken.length > 0
        ? value.replaceAll(launchToken, "[REDACTED]")
        : value);
    // JSON keeps the argument boundaries visible in the log
    const loggedCommand = JSON.stringify([invocation.file, ...invocation.args].map(redact));

    if ((optionsLog & BsmShellLog.EnvVariables) > 0) {
        const loggedEnvironment = launchToken
            ? { ...options?.options?.env, [BSM_LAUNCH_TOKEN_ENV]: "[REDACTED]" }
            : options?.options?.env;
        log.info(platform, kind, "env", loggedEnvironment);
    }

    if ((optionsLog & BsmShellLog.Command) > 0) {
        log.info(platform, kind, "argv\n>", loggedCommand);
    }
}

/** Starts `file` with `options.args`, never through a shell (`shell` is always false). */
export function bsmSpawn(file: string, options?: BsmSpawnOptions) {
    options = options || {};
    const invocation = buildInvocation(file, options);

    logValues("spawn", invocation, options);

    return cp.spawn(invocation.file, invocation.args, { ...options.options, shell: false });
}

/** Runs `file` with `options.args`, never through a shell, and collects its output. */
export function bsmExec(file: string, options?: BsmExecOptions): Promise<{
    stdout: string;
    stderr: string;
}> {
    options = options || {};
    const invocation = buildInvocation(file, options);

    logValues("exec", invocation, options);

    return new Promise((resolve, reject) => {
        const execOptions: cp.ExecFileOptionsWithStringEncoding = {
            ...options.options,
            shell: false,
            encoding: "utf8",
        };

        cp.execFile(invocation.file, invocation.args, execOptions, (error, stdout, stderr) => {
            if (error) { return reject(error); }
            resolve({ stdout, stderr });
        });
    });
}
