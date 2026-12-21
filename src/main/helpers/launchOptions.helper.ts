import { CustomError } from "shared/models/exceptions/custom-error.class";
import { parseEnvString } from "./env.helpers";

const COMMAND_KEYWORD = "%command%";

function parseError(reason: string): CustomError {
    return new CustomError(`Launch command not supported: ${reason}`, "generic.env.parse");
}

/**
 * Splits the command part of a launch command into words. It is never given to a shell, so only
 * this much is supported: words are separated by spaces or tabs, and '…' or "…" group text with
 * spaces into one word (the quotes are removed). Everything else is literal: `$VAR`, `$(…)`,
 * backticks, `~`, `*`, backslashes, `|`, `;`, `&&` and `>` reach the program unchanged.
 */
export function splitLaunchCommandWords(command: string): string[] {
    const words: string[] = [];
    let word = "";
    let inWord = false;
    let quote: "'" | "\"" | undefined;

    for (const c of command) {
        if (quote) {
            if (c === quote) {
                quote = undefined;
            } else {
                word += c;
            }
        } else if (c === "'" || c === "\"") {
            quote = c;
            inWord = true;
        } else if (c === " " || c === "\t") {
            if (inWord) {
                words.push(word);
            }
            word = "";
            inWord = false;
        } else {
            word += c;
            inWord = true;
        }
    }

    if (quote) {
        throw parseError("a quote is not closed");
    }
    if (inWord) {
        words.push(word);
    }
    return words;
}

/**
 * Parses a launch command into the environment values, the program and its arguments that BSManager
 * runs without a shell.
 *
 * `FOO=bar wrapper --flag %command% --game-arg` gives env `{ FOO: "bar" }` and the argv
 * `[wrapper, --flag, ...gameCommand, --game-arg]`. Without `%command%` the words become arguments of
 * the game: `[...gameCommand, ...words]`. `%command%` must be a word on its own, at most once.
 *
 * @param launchOption - the launch command, as the user confirmed it
 * @param options.gameCommand - the argv that starts the game (never empty)
 * @returns env - environment variables; argv - the program to run, then its arguments
 */
export function parseLaunchOptions(launchOption: string | undefined, options: {
    gameCommand: string[];
}): {
    env: Record<string, string>;
    argv: string[];
} {
    if (!launchOption) {
        return { env: {}, argv: [...options.gameCommand] };
    }

    const parsed = parseEnvString(launchOption);
    const words = splitLaunchCommandWords(parsed.command);

    const keywordIndexes = words.flatMap((word, index) => (word.includes(COMMAND_KEYWORD) ? [index] : []));
    if (keywordIndexes.length > 1) {
        throw parseError(`${COMMAND_KEYWORD} appears more than once`);
    }
    if (keywordIndexes.length === 1 && words[keywordIndexes[0]] !== COMMAND_KEYWORD) {
        throw parseError(`${COMMAND_KEYWORD} must be a word on its own`);
    }

    if (keywordIndexes.length === 0) {
        return { env: parsed.env, argv: [...options.gameCommand, ...words] };
    }

    const [index] = keywordIndexes;
    return {
        env: parsed.env,
        argv: [...words.slice(0, index), ...options.gameCommand, ...words.slice(index + 1)],
    };
}
