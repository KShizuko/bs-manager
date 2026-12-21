import { activeCustomLaunchArgs, composeLaunchCommand, launchTabCommand, launchTabText } from "shared/helpers/launch-command.helpers";

describe("launch command helpers", () => {
    const options = [
        { id: "a", data: { command: "MANGOHUD=1" } },
        { id: "b", data: { command: " --fps 90 " } },
        { id: "c", data: {} },
    ];

    it("takes the texts of the ticked custom options only", () => {
        expect(activeCustomLaunchArgs(options, ["b", "fpfc", "c"])).toEqual(["--fps 90"]);
        expect(activeCustomLaunchArgs(options, [])).toEqual([]);
    });

    it("composes the Launch tab text and the ticked options' texts", () => {
        expect(composeLaunchCommand(" gamemoderun %command% ", ["--fps 90"])).toBe("gamemoderun %command% --fps 90");
        expect(composeLaunchCommand("", [])).toBe("");
    });

    it("keeps the saved command (undefined) while the field hasn't loaded it, and clears it only for an empty loaded field", () => {
        expect(launchTabCommand(undefined, ["--fps 90"])).toBeUndefined();
        expect(launchTabCommand("", [])).toBe("");
        expect(launchTabCommand("gamemoderun %command%", ["--fps 90"])).toBe("gamemoderun %command% --fps 90");
    });

    it("shows the saved command without the ticked options' texts, so they aren't added twice", () => {
        const args = ["--fps 90"];
        const saved = composeLaunchCommand("gamemoderun %command%", args);

        expect(launchTabText(saved, args)).toBe("gamemoderun %command%");
        expect(composeLaunchCommand(launchTabText(saved, args), args)).toBe(saved);
        expect(launchTabText("--fps 90", args)).toBe("");
        expect(launchTabText("gamemoderun %command%", args)).toBe("gamemoderun %command%");
        expect(launchTabText("x --fps 900", args)).toBe("x --fps 900");
    });
});
