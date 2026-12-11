import { createBashToolDefinition, createPowerShellToolDefinition, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { displayCode, displayTitle, findHeader, firstCodeLine, shellPreview, sourceOf } from "./header.ts";

import { titledCalls } from "./nested-bash.ts";

const CODEMODE_GUIDANCE = "For each codemode call, start the script with // @title: followed by a concise 5–10 word description of the intent. If using // @options:, keep it on line 1 and put // @title: on line 2.";

// Pi draws each shell call with the prompt of its built-in tool.
const SHELLS = { bash: "$", powershell: "PS>" } as const;
type ShellName = keyof typeof SHELLS;

type ShellSettings = { shellPath?: string; commandPrefix?: string };

type RowContent = string | ((width: number) => string);

class TitleRow extends Text {
	private layout?: (width: number) => string;
	private layoutWidth?: number;

	setContent(content: RowContent) {
		this.layout = typeof content === "function" ? content : undefined;
		this.layoutWidth = undefined;
		if (typeof content === "string") this.setText(content);
	}

	override render(width: number) {
		if (width <= 0) return [];
		if (this.layout && width !== this.layoutWidth) {
			this.setText(this.layout(width));
			this.layoutWidth = width;
		}
		return super.render(width);
	}
}

// Input is sanitized plain text. Don't let the truncator's SGR resets escape into the tool panel.
function clip(text: string, columns: number) {
	return stripTerminalSequences(truncateToWidth(text, columns, "…"));
}

function row(previous: unknown, content: RowContent) {
	const text = previous instanceof TitleRow ? previous : new TitleRow("", 0, 0);
	text.setContent(content);
	return text;
}

function previewLayout(heading: string, first: string, theme: Theme, prompt = ""): (width: number) => string {
	const headingWidth = visibleWidth(heading);
	const overhead = headingWidth + 3 + visibleWidth(prompt); // space and parentheses
	const accent = (text: string) => theme.fg("accent", theme.bold(text));
	return width => {
		if (headingWidth > width) return accent(clip(heading, width));
		if (!first || width <= overhead) return accent(heading);
		const preview = clip(first, width - overhead);
		if (preview === "…" && first !== preview) return accent(heading);
		return `${accent(heading)} ${theme.fg("dim", `(${prompt}${preview})`)}`;
	};
}

// Pi applies shellPath and shellCommandPrefix to bash only; PowerShell resolves its own executable.
function shellTool(name: ShellName, cwd: string, settings: ShellSettings) {
	return name === "bash" ? createBashToolDefinition(cwd, settings) : createPowerShellToolDefinition(cwd);
}

export default function semanticToolTitles(pi: ExtensionAPI) {
	// getAllTools exposes the registered schema by reference; don't match someone else's shell by name alone.
	const wrappedSchemas = new Map<ShellName, object>();
	pi.on("session_start", (_event, ctx) => {
		const settings = pi.getSettings();
		const options = { shellPath: settings.shellPath, commandPrefix: settings.shellCommandPrefix };
		const active = pi.getActiveTools();
		for (const name of Object.keys(SHELLS) as ShellName[]) {
			// Never introduce a local shell where it was disabled or replaced (e.g. SSH).
			const shell = pi.getAllTools().find(tool => tool.name === name);
			if (shell?.sourceInfo.path !== `builtin:${name}` || shell.sourceInfo.source !== "builtin" || !active.includes(name)) continue;
			const original = shellTool(name, ctx.cwd, options);
			const base = original.parameters;
			if (Object.hasOwn(base.properties, "description")) continue; // Do not take ownership of a future native field.
			const { properties, required, ...schemaOptions } = base;
			const parameters = Type.Object({
				description: Type.String({ minLength: 1, description: "Concise 5–10 word title describing this command's intent." }),
				...properties,
			}, { ...schemaOptions, required: ["description", ...(required ?? [])] });

			wrappedSchemas.set(name, parameters);
			pi.registerTool({
				...original,
				parameters,
				// Preserve a future upstream normalizer without losing our display-only field.
				prepareArguments: original.prepareArguments && ((raw) => {
					if (!raw || typeof raw !== "object" || !("description" in raw) || typeof raw.description !== "string") {
						throw new Error(`${name} requires a description`);
					}
					const { description, ...rest } = raw;
					return { ...original.prepareArguments!(rest), description };
				}),
				execute(id, { description: _title, ...upstream }, signal, update, context) {
					return shellTool(name, context.cwd, options).execute(id, upstream, signal, update, context);
				},
			});
		}
	});

	pi.on("before_agent_start", ({ systemPromptOptions: options }) => {
		if (options.selectedTools?.includes("codemode")) options.sections.semantic_tool_titles = CODEMODE_GUIDANCE;
	});

	// Pi resolves and retains history renderers before session_start during /reload.
	pi.registerToolRenderer((name, next) => {
		const previous = next();
		if (name === "bash" || name === "powershell") {
			const prompt = SHELLS[name];
			const shell = pi.getAllTools().find(tool => tool.name === name);
			const parameters = wrappedSchemas.get(name);
			const titled = parameters !== undefined && shell?.parameters === parameters;
			if (!titled && !(shell?.sourceInfo.source === "builtin" && shell.sourceInfo.path === `builtin:${name}`)) return previous;
			return { ...previous, renderCall(args, theme, context) {
				const input = args as { description?: unknown; command?: unknown; timeout?: unknown } | undefined;
				const title = displayTitle(input?.description);
				// Only decorate saved titles on a still-native definition. Leave old untitled calls native.
				if (!titled && !title && previous?.renderCall) return previous.renderCall(args, theme,
					context.lastComponent instanceof TitleRow ? { ...context, lastComponent: undefined } : context);
				const command = typeof input?.command === "string" ? input.command : "";
				const heading = `▸ ${title}`;
				// Pi's formatShellCall appends a muted suffix for a truthy timeout (in seconds).
				const timeout = typeof input?.timeout === "number" && input.timeout ? `(timeout ${input.timeout}s)` : "";
				const suffix = timeout ? theme.fg("muted", ` ${timeout}`) : "";
				if (context.expanded) {
					const full = theme.fg("muted", `${prompt} ${displayCode(command) || "..."}`) + suffix;
					return row(context.lastComponent, title ? theme.fg("accent", theme.bold(heading)) + (command || timeout ? `\n${full}` : "") : full);
				}
				const first = shellPreview(command);
				const layout = title ? previewLayout(heading, first, theme, `${prompt} `)
					: (width: number) => theme.fg("muted", clip(`${prompt} ${first || "..."}`, width));
				if (!timeout) return row(context.lastComponent, layout);
				const suffixWidth = 1 + visibleWidth(timeout);
				return row(context.lastComponent, width => width > suffixWidth
					? layout(width - suffixWidth) + suffix
					: theme.fg("muted", timeout)); // Let Text wrap rather than clipping the timeout value.
			} };
		}
		if (name !== "codemode") return previous;
		const renderResult = previous?.renderResult;
		return {
			...previous,
			renderResult: renderResult && ((result, options, theme, context) => {
				const calls = titledCalls(result.details?.calls, options.expanded);
				const view = calls ? { ...result, details: { ...result.details, calls } } : result;
				return renderResult(view, options, theme, context);
			}),
			renderCall(args, theme, context) {
				const code = sourceOf(args);
				const header = findHeader(code);
				if (!header) {
					if (previous?.renderCall) return previous.renderCall(args, theme,
						context.lastComponent instanceof TitleRow ? { ...context, lastComponent: undefined } : context);
					return row(context.lastComponent, theme.fg("muted", `◈ codemode (${code ? code.split("\n").length : 0} lines)`));
				}
				const heading = `◈ ${header.title}`;
				if (!context.expanded) return row(context.lastComponent, previewLayout(heading, firstCodeLine(code, header.end), theme));
				const body = code.slice(0, header.start) + code.slice(header.end);
				return row(context.lastComponent, theme.fg("accent", theme.bold(heading)) + (body ? `\n${theme.fg("muted", displayCode(body))}` : ""));
			},
		};
	});
}
