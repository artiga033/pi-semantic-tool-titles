import { createBashToolDefinition, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { bashPreview, displayCode, displayTitle, findHeader, firstCodeLine, sourceOf } from "./header.ts";

import { titledCalls } from "./nested-bash.ts";

const CODEMODE_GUIDANCE = "For each codemode call, start the script with // @title: followed by a concise 5–10 word description of the intent. If using // @options:, keep it on line 1 and put // @title: on line 2.";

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

export default function semanticToolTitles(pi: ExtensionAPI) {
	// getAllTools exposes the registered schema by reference; don't match someone else's bash by name alone.
	let wrappedParameters: object | undefined;
	pi.on("session_start", (_event, ctx) => {
		// Never introduce a local shell where bash was disabled or replaced (e.g. SSH).
		const bash = pi.getAllTools().find(tool => tool.name === "bash");
		if (bash?.sourceInfo.path !== "builtin:bash" || bash.sourceInfo.source !== "builtin" || !pi.getActiveTools().includes("bash")) return;
		const settings = pi.getSettings();
		const options = { shellPath: settings.shellPath, commandPrefix: settings.shellCommandPrefix };
		const original = createBashToolDefinition(ctx.cwd, options);
		const base = original.parameters;
		if (Object.hasOwn(base.properties, "description")) return; // Do not take ownership of a future native field.
		const { properties, required, ...schemaOptions } = base;
		const parameters = Type.Object({
			description: Type.String({ minLength: 1, description: "Concise 5–10 word title describing this command's intent." }),
			...properties,
		}, { ...schemaOptions, required: ["description", ...(required ?? [])] });

		wrappedParameters = parameters;
		pi.registerTool({
			...original,
			parameters,
			// Preserve a future upstream normalizer without losing our display-only field.
			prepareArguments: original.prepareArguments && ((raw) => {
				if (!raw || typeof raw !== "object" || !("description" in raw) || typeof raw.description !== "string") {
					throw new Error("bash requires a description");
				}
				const { description, ...rest } = raw;
				return { ...original.prepareArguments!(rest), description };
			}),
			execute(id, { description: _title, ...upstream }, signal, update, context) {
				return createBashToolDefinition(context.cwd, options).execute(id, upstream, signal, update, context);
			},
		});
	});

	pi.on("before_agent_start", ({ systemPromptOptions: options }) => {
		if (options.selectedTools?.includes("codemode")) options.sections.semantic_tool_titles = CODEMODE_GUIDANCE;
	});

	// Pi resolves and retains history renderers before session_start during /reload.
	pi.registerToolRenderer((name, next) => {
		const previous = next();
		if (name === "bash") {
			const bash = pi.getAllTools().find(tool => tool.name === "bash");
			const wrapped = wrappedParameters !== undefined && bash?.parameters === wrappedParameters;
			if (!wrapped && !(bash?.sourceInfo.source === "builtin" && bash.sourceInfo.path === "builtin:bash")) return previous;
			return { ...previous, renderCall(args, theme, context) {
				const input = args as { description?: unknown; command?: unknown; timeout?: unknown } | undefined;
				const title = displayTitle(input?.description);
				// Only decorate saved titles on a still-native definition. Leave old untitled calls native.
				if (!wrapped && !title && previous?.renderCall) return previous.renderCall(args, theme,
					context.lastComponent instanceof TitleRow ? { ...context, lastComponent: undefined } : context);
				const command = typeof input?.command === "string" ? input.command : "";
				const heading = `▸ ${title}`;
				// Pi's formatShellCall appends a muted suffix for a truthy timeout (in seconds).
				const timeout = typeof input?.timeout === "number" && input.timeout ? `(timeout ${input.timeout}s)` : "";
				const suffix = timeout ? theme.fg("muted", ` ${timeout}`) : "";
				if (context.expanded) {
					const full = theme.fg("muted", `$ ${displayCode(command) || "..."}`) + suffix;
					return row(context.lastComponent, title ? theme.fg("accent", theme.bold(heading)) + (command || timeout ? `\n${full}` : "") : full);
				}
				const first = bashPreview(command);
				const layout = title ? previewLayout(heading, first, theme, "$ ")
					: (width: number) => theme.fg("muted", clip(`$ ${first || "..."}`, width));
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
