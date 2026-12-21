// The command main saves for a version is the Launch tab's text followed by the texts of the ticked
// custom launch options. Both are free text, so both go through main's confirmation.

export type CustomLaunchOptionText = { id: string; data?: { command?: string } };

/** The texts of the custom launch options that are ticked, in their list order. */
export function activeCustomLaunchArgs(options: readonly CustomLaunchOptionText[], activeIds: readonly string[]): string[] {
    return options
        .filter(option => activeIds.includes(option.id))
        .map(option => option.data?.command?.trim() ?? "")
        .filter(Boolean);
}

export function composeLaunchCommand(text: string, customArgs: readonly string[]): string {
    return [text, ...customArgs].map(part => part.trim()).filter(Boolean).join(" ");
}

/**
 * The command a Launch asks main to save, or undefined while the field hasn't loaded main's saved
 * command (or loading failed): undefined keeps the saved command, where "" would clear it.
 */
export function launchTabCommand(text: string | undefined, customArgs: readonly string[]): string | undefined {
    return text === undefined ? undefined : composeLaunchCommand(text, customArgs);
}

/**
 * The Launch tab's own text for a saved command: the saved command without the ticked options' texts
 * at its end, so they aren't added a second time. A command saved while other options were ticked is
 * shown whole.
 */
export function launchTabText(saved: string, customArgs: readonly string[]): string {
    const suffix = composeLaunchCommand("", customArgs);
    if (!suffix) { return saved; }
    if (saved === suffix) { return ""; }
    return saved.endsWith(` ${suffix}`) ? saved.slice(0, -(suffix.length + 1)) : saved;
}
