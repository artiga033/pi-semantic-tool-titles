// Never interpret model-supplied terminal controls as styling. Keep code layout.
export function displayCode(value: string): string {
	return value.replace(/\r\n/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
		char => `\\u{${char.codePointAt(0)!.toString(16)}}`);
}

export function displayTitle(value: unknown): string {
	return typeof value === "string" ? displayCode(value).replace(/\s+/gu, " ").trim() : "";
}

export function sourceOf(args: unknown): string {
	if (typeof args === "string") return args;
	return args && typeof args === "object" && "code" in args && typeof args.code === "string" ? args.code : "";
}

// Mark omitted lines before the outer layout clips to columns. A final newline alone isn't an omission.
function linePreview(line: string, source: string, end: number): string {
	const more = /\S/g;
	more.lastIndex = end;
	if (!more.test(source)) return displayCode(line);
	const first = displayCode(line.trimEnd());
	return first ? `${first} …` : "…";
}

export function shellPreview(command: string): string {
	const lf = command.indexOf("\n");
	if (lf < 0) return displayCode(command);
	const end = lf > 0 && command[lf - 1] === "\r" ? lf - 1 : lf;
	return linePreview(command.slice(0, end), command, lf + 1);
}

// Skip leading trivia to preview the first code line after the title.
export function firstCodeLine(source: string, start: number): string {
	const scan = /\s+|\/\/[^\r\n\u2028\u2029]*|\/\*|([^\r\n\u2028\u2029]+)/gy;
	scan.lastIndex = start;
	for (let token; (token = scan.exec(source));) {
		if (token[1]) return linePreview(token[1].trimEnd(), source, scan.lastIndex);
		if (token[0] === "/*") {
			const end = source.indexOf("*/", scan.lastIndex);
			if (end < 0) break; // Possibly still streaming the comment.
			scan.lastIndex = end + 2;
		}
	}
	return "";
}

// Return offsets rather than constructing a copy of the entire body.
// Only a standalone single-line pragma may be hidden; never hide adjacent executable code.
export function findHeader(source: string): { title: string; start: number; end: number } | undefined {
	let block = false;
	// Include all JavaScript line terminators, not just LF (a // comment ends at any of them).
	const lines = /[^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029]|$)/gu;
	for (const matchLine of source.matchAll(lines)) {
		const start = matchLine.index;
		const end = start + matchLine[0].length;
		let line = matchLine[0].trim();
		if (!block) {
			const comment = line.startsWith("//") ? line.slice(2)
				: line.startsWith("/**") && line.indexOf("*/", 3) === line.length - 2 ? line.slice(3, -2) : "";
			const match = /^\s*@title(?:\s*:\s*|\s+)(.*)$/iu.exec(comment);
			const title = displayTitle(match?.[1]);
			if (title) return { title, start, end };
		}
		while (line) {
			if (!block) {
				if (line.startsWith("//")) break;
				if (!line.startsWith("/*")) return;
				line = line.slice(2);
				block = true;
			}
			const close = line.indexOf("*/");
			if (close < 0) break;
			block = false;
			line = line.slice(close + 2).trimStart();
		}
	}
}
