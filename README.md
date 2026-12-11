# pi-semantic-tool-titles

Display bash, PowerShell and codemode summary in Pi tool call blocks.

The model supplies the title in the tool call itself; no separate model request is made. The extension uses the active theme and does not require `pi-appearance`.

```text
▸ Show the current directory ($ pwd)
▸ List running processes (PS> Get-Process)
◈ List workspace files (const files = await tools.bash(args); …)
```

## Install from Git

```sh
pi install git:github.com/artiga033/pi-semantic-tool-titles
```

Use `pi install -l git:github.com/artiga033/pi-semantic-tool-titles` to install only for the current project. Run `/reload` in an open Pi session to load the extension. Installing it does not enable any tool.

## Bash

When Pi’s built-in `bash` is active, the extension asks the model for a short `description` alongside the command. The collapsed row shows the title and the command’s first line. An ellipsis inside the parentheses means more text or lines were left out; a trailing newline alone does not add one. The preview adjusts when you resize the terminal and gives the title priority on narrow screens.

A nonzero `timeout` appears after the preview as `(timeout 10s)`, just as it does after the full command in Pi. Expand the tool to see the full command with its original line breaks. The title describes the model’s intent, not necessarily what the command does. Only the command and native arguments are passed to Pi’s shell tool; shell settings, cancellation, and output handling stay with Pi. A disabled or replaced `bash` is not wrapped.

## PowerShell

When Pi’s built-in `powershell` tool is active, the extension wraps it exactly like `bash`: the model supplies a `description`, the collapsed row shows `▸ <title> (PS> <first line>)`, and expanding shows the full command after Pi’s own `PS>` prompt. The two shells are independent, so `-bash +powershell` works and bash stays untouched when it is disabled.

`powershell` is Pi’s Windows tool; the extension follows whatever Pi resolves. Pi passes `shellPath` and `shellCommandPrefix` to `bash` only, so the wrapper sends those settings to `bash` alone and leaves PowerShell’s own resolution alone.

## Codemode

When `codemode` is enabled, the model is asked to put the title in a leading `// @title:` comment. If the script uses `// @options:`, that directive stays on line one:

```js
// @options: {"timeout_ms":1000}
// @title: Calculate the total
return 6 * 7;
```

The collapsed row previews the first line of code after the title, skipping blank lines and leading comments. It follows the same width and ellipsis rules as `bash`. Expanding shows the script without repeating the title line; the script sent to the sandbox is unchanged. A standalone `/** @title … */` header also works. Without a title, the extension leaves the call to the existing renderer.

Nested `tools.bash(...)` and `tools.powershell(...)` calls show their own titles when Pi retains a complete argument preview, using `$` and `PS>` respectively. If the arguments were truncated or contain no title, Pi’s original preview is kept. Other nested arguments such as `timeout` remain in the JSON preview in both views, subject to Pi’s own preview limit. Status, timing, and output still come from the existing result renderer.

## Local development

From the repository root, try the extension without installing it or saving a session:

```sh
pi --no-session -e ./extensions/pi-semantic-tool-titles/index.ts --tools +codemode
```

Tested with Pi 1.9.1. To run the checks:

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:host
```

The host check needs a Pi CLI on `PATH` (or set `PI_BIN`). It runs offline with an isolated configuration and does not need an API key. Its PowerShell scenario runs only where Pi can resolve a PowerShell executable.
