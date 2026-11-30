import { bashPreview, displayCode, displayTitle } from "./header.ts";

// Codemode renders its own child-call log. Its `args` field is a bounded JSON preview,
// not the original arguments; never change the actual call or reconstruct missing code.
export function titledCalls(calls: unknown, expanded: boolean): unknown[] | undefined {
	if (!Array.isArray(calls)) return;
	let copy: unknown[] | undefined;
	for (const [i, call] of calls.entries()) {
		if (call?.name !== "bash" || typeof call.args !== "string") continue;
		let args;
		try { args = JSON.parse(call.args); } catch { continue; } // Includes truncated previews.
		const title = displayTitle(args?.description);
		if (!title || typeof args.command !== "string") continue;
		const command = expanded ? displayCode(args.command) : bashPreview(args.command);
		// Native codemode shows JSON arguments, not the shell renderer's timeout suffix.
		// Replace only the two fields used for the title/preview; leave other arguments visible in both modes.
		const { description: _title, command: _command, ...rest } = args;
		const extra = Object.keys(rest).length ? ` ${displayCode(JSON.stringify(rest))}` : "";
		const preview = expanded ? `\n    $ ${command}` : command ? ` ($ ${command})` : "";
		copy ??= [...calls];
		copy[i] = { ...call, args: `▸ ${title}${preview}${extra}` };
	}
	return copy;
}
