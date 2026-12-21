import { parseLaunchOptions, splitLaunchCommandWords } from "main/helpers/launchOptions.helper";

const SAMPLE_EXE = ["Beat Saber.exe"];
const PROTON_EXE = ["/proton/proton", "run", "/games/Beat Saber/Beat Saber.exe"];

describe("Test parseLaunchOptions", () => {

    it("Empty", () => {
        const { env, argv } = parseLaunchOptions("", { gameCommand: SAMPLE_EXE });
        expect(env).toEqual({});
        expect(argv).toEqual(SAMPLE_EXE);
    });

    it("No command", () => {
        expect(parseLaunchOptions(undefined, { gameCommand: PROTON_EXE }).argv).toEqual(PROTON_EXE);
    });

    it("Envs", () => {
        const { env, argv } = parseLaunchOptions(
            `HELLO=World! DOUBLE_QUOTE="Two Words" SINGLE_QUOTE='' EMPTY=`,
            { gameCommand: SAMPLE_EXE }
        );
        expect(env).toEqual(expect.objectContaining({
            HELLO: "World!",
            DOUBLE_QUOTE: "Two Words",
            SINGLE_QUOTE: "",
            EMPTY: ""
        }));
        expect(argv).toEqual(SAMPLE_EXE);
    });

    it("Env with %command%", () => {
        const { env, argv } = parseLaunchOptions(`TEST=TEST %command%`, { gameCommand: SAMPLE_EXE });
        expect(env).toEqual(expect.objectContaining({ TEST: "TEST" }));
        expect(argv).toEqual(SAMPLE_EXE);
    });

    it("Envs with arguments", () => {
        const { env, argv } = parseLaunchOptions(
            `HELLO=World! DOUBLE_QUOTE="Two Words" SINGLE_QUOTE='' EMPTY= %command% --vr-mode`,
            { gameCommand: SAMPLE_EXE }
        );
        expect(env).toEqual(expect.objectContaining({
            HELLO: "World!",
            DOUBLE_QUOTE: "Two Words",
            SINGLE_QUOTE: "",
            EMPTY: ""
        }));
        expect(argv).toEqual([...SAMPLE_EXE, "--vr-mode"]);
    });

    it("Arguments without %command% go to the game", () => {
        expect(parseLaunchOptions("--vr-mode -screen-fullscreen 0", { gameCommand: SAMPLE_EXE }).argv)
            .toEqual([...SAMPLE_EXE, "--vr-mode", "-screen-fullscreen", "0"]);
    });

    it.each(["gamemoderun %command%", "mangohud %command%"])("Linux wrapper: %s", command => {
        const { env, argv } = parseLaunchOptions(command, { gameCommand: PROTON_EXE });
        expect(env).toEqual({});
        expect(argv).toEqual([command.split(" ")[0], ...PROTON_EXE]);
    });

    it("Linux Command 3", () => {
        const { env, argv } = parseLaunchOptions(
            "gamescope -h 720 -H 1440 -S integer -- %command%",
            { gameCommand: PROTON_EXE }
        );
        expect(env).toEqual({});
        expect(argv).toEqual(["gamescope", "-h", "720", "-H", "1440", "-S", "integer", "--", ...PROTON_EXE]);
    });

    it("Linux Command 4", () => {
        const { env, argv } = parseLaunchOptions(
            `LD_PRELOAD="" gamescope --hdr-enabled -f -h 1440 -r 144 --force-grab-cursor --framerate-limit 144 --mangoapp -- %command%`,
            { gameCommand: PROTON_EXE }
        );
        expect(env).toEqual({ LD_PRELOAD: "" });
        expect(argv).toEqual([
            "gamescope", "--hdr-enabled", "-f", "-h", "1440", "-r", "144", "--force-grab-cursor",
            "--framerate-limit", "144", "--mangoapp", "--", ...PROTON_EXE,
        ]);
    });

    it("Complex Linux Command", () => {
        const { env, argv } = parseLaunchOptions(
            "WINEPREFIX=some-path HELLO=World gamescope -h 720 -H 1440 -S integer -- %command% --debug",
            { gameCommand: PROTON_EXE }
        );
        expect(env).toEqual(expect.objectContaining({
            WINEPREFIX: "some-path",
            HELLO: "World",
        }));
        expect(argv).toEqual(["gamescope", "-h", "720", "-H", "1440", "-S", "integer", "--", ...PROTON_EXE, "--debug"]);
    });

    it("keeps a last word made only of letters whole", () => {
        expect(parseLaunchOptions("FOO=1 gamemoderun", { gameCommand: SAMPLE_EXE }))
            .toEqual({ env: { FOO: "1" }, argv: [...SAMPLE_EXE, "gamemoderun"] });
    });

    it("keeps each part of the game command one argument, whatever it contains", () => {
        const gameCommand = ["/tmp/$(id)/proton", "run", "/games/`id` \"x\" 'y'/Beat Saber.exe"];
        expect(parseLaunchOptions("gamemoderun %command%", { gameCommand }).argv).toEqual(["gamemoderun", ...gameCommand]);
    });

    it("passes shell syntax in the command literally, as separate words", () => {
        const { env, argv } = parseLaunchOptions(
            "A=$(id) wrapper $HOME `id` $(touch /tmp/x) ; | && > out %command%",
            { gameCommand: SAMPLE_EXE }
        );
        expect(env).toEqual({ A: "$(id)" });
        expect(argv).toEqual(["wrapper", "$HOME", "`id`", "$(touch", "/tmp/x)", ";", "|", "&&", ">", "out", ...SAMPLE_EXE]);
    });

    it("groups quoted words with spaces into one argument, without the quotes", () => {
        expect(parseLaunchOptions(`"/opt/my tools/wrap" --name 'two words' -x"a b"c %command%`, { gameCommand: SAMPLE_EXE }).argv)
            .toEqual(["/opt/my tools/wrap", "--name", "two words", "-xa bc", ...SAMPLE_EXE]);
    });

    it.each([
        ["an unclosed quote in the command", `wrapper "unclosed %command%`],
        ["an unclosed quote in an env value", `FOO="unclosed gamemoderun %command%`],
        ["%command% twice", "%command% %command%"],
        ["%command% inside another word", "wrapper --run=%command%"],
    ])("refuses %s", (_, command) => {
        let error: unknown;
        try {
            parseLaunchOptions(command, { gameCommand: SAMPLE_EXE });
        } catch (e) {
            error = e;
        }
        expect(error).toEqual(expect.objectContaining({ code: "generic.env.parse" }));
    });

});

describe("splitLaunchCommandWords", () => {
    it("splits on spaces and tabs, keeping empty quoted words", () => {
        expect(splitLaunchCommandWords(" a\tb  '' \"\" c ")).toEqual(["a", "b", "", "", "c"]);
    });
});
