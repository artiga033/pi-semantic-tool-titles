import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { createBashToolDefinition, createPowerShellToolDefinition } from '@earendil-works/pi-coding-agent';
import extension from '../extensions/pi-semantic-tool-titles/index.ts';
import { findHeader } from '../extensions/pi-semantic-tool-titles/header.ts';

const plain = { fg: (_token, text) => text, bold: text => text };
const visible = component => component.render(100).map(line => line.trimEnd()).join('\n');
const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'test-id', getSessionFile: () => undefined } };
function load({ active = ['bash', 'powershell'], source = 'builtin', settings = {}, start = true, built = ['bash', 'powershell'] } = {}) {
  const hooks = {}, tools = [];
  let renderer;
  const registered = name => tools.find(tool => tool.name === name);
  extension({ on: (name, fn) => hooks[name] = fn, registerTool: def => tools.push(def),
    registerToolRenderer: fn => renderer = fn, getActiveTools: () => active, getSettings: () => settings,
    // Registered tools shadow the built-in entry by name, as Pi's own registry does.
    getAllTools: () => built.map(name => {
      const tool = registered(name);
      return tool ? { ...tool, sourceInfo: { source: 'local', path: 'titles' } }
        : { name, sourceInfo: { source, path: `builtin:${name}` } };
    }),
  });
  if (start) hooks.session_start({}, ctx);
  const view = name => renderer(name, () => registered(name));
  return { hooks, tools, renderer, bashView: () => view('bash'), powershellView: () => view('powershell') };
}

test('a pragma removes exactly its own line and preserves options, indentation and line endings', () => {
  for (const eol of ['\n', '\r\n', '\r', '\u2028']) {
    const before = ['// @options: {"timeout_ms":1000}', '', '/*', '// @title: inside a block', '*/', ''].join(eol);
    const after = '  return 42;' + eol;
    const code = before + '  /** @title Report the answer */' + eol + after;
    const { title, start, end } = findHeader(code);
    assert.equal(title, 'Report the answer');
    assert.equal(code.slice(0, start) + code.slice(end), before + after);
  }
});

test('never removes executable lines, body comments, incomplete pragmas or script literals', () => {
  for (const code of ['// @title:', '// @titleSomething: no', '/** @title missing close',
    'const s = `\n// @title: not a header\n`;', '/** @title nope */ alert(1);',
    '/* intro */ run();\n// @title: too late', '/* open\n// @title: still in comment',
    '// intro\u2028run()\n// @title: too late', '/** @title nope */ code(); /* tail */']) {
    assert.equal(findHeader(code), undefined, code);
  }
});

test('bash adds only description to the native schema; disabled or non-native bash is left alone', () => {
  const [tool] = load().tools;
  const base = createBashToolDefinition(ctx.cwd);
  const { description, ...properties } = tool.parameters.properties;
  assert.equal(description.type, 'string');
  assert.deepEqual({ ...tool.parameters, properties, required: tool.parameters.required.slice(1) }, base.parameters);
  assert.equal(tool.parameters.required[0], 'description');
  assert.deepEqual(tool.outputSchema, base.outputSchema);
  assert.equal(load({ active: [] }).tools.length, 0);
  assert.equal(load({ source: 'sdk' }).tools.length, 0);
});

test('powershell adds only description to the native schema', () => {
  const tool = load().tools.find(entry => entry.name === 'powershell');
  const base = createPowerShellToolDefinition(ctx.cwd);
  const { description, ...properties } = tool.parameters.properties;
  assert.equal(description.type, 'string');
  assert.deepEqual({ ...tool.parameters, properties, required: tool.parameters.required.slice(1) }, base.parameters);
  assert.equal(tool.parameters.required[0], 'description');
  assert.deepEqual(tool.outputSchema, base.outputSchema);
});

test('both shells are wrapped independently and replaced or disabled ones are left alone', () => {
  assert.deepEqual(load().tools.map(tool => tool.name), ['bash', 'powershell']);
  const powershell = load({ active: ['powershell'] });
  assert.deepEqual(powershell.tools.map(tool => tool.name), ['powershell']);
  assert.equal(visible(powershell.powershellView().renderCall({ description: 'List', command: 'Get-ChildItem' }, plain, {})),
    '▸ List (PS> Get-ChildItem)');
  assert.deepEqual(load({ active: ['bash'], built: ['bash'] }).tools.map(tool => tool.name), ['bash']);
  assert.equal(load({ active: ['powershell'], source: 'sdk' }).tools.length, 0);
  assert.equal(load({ active: ['powershell'], built: ['read'] }).tools.length, 0);
});

test('reload restores saved titles before session_start and still titles new calls afterwards', () => {
  const { hooks, tools, renderer, bashView } = load({ start: false, active: ['bash'] });
  const fallback = {}, base = { renderCall: () => fallback, renderResult: () => {} };
  const history = renderer('bash', () => base);
  const args = Object.freeze({ description: 'Show the directory', command: 'pwd' });
  assert.equal(tools.length, 0);
  assert.equal(visible(history.renderCall(args, plain, {})), '▸ Show the directory ($ pwd)');
  assert.equal(history.renderCall({ command: 'pwd' }, plain, {}), fallback);
  assert.equal(history.renderResult, base.renderResult);
  hooks.session_start({ reason: 'reload' }, ctx);
  assert.equal(tools.length, 1);
  for (const view of [history, bashView()]) {
    assert.equal(visible(view.renderCall(args, plain, { expanded: true })), '▸ Show the directory\n$ pwd');
  }
  assert.equal(load({ start: false, source: 'sdk' }).renderer('bash', () => base), base);
});

test('powershell rows use the native PS> prompt in collapsed, expanded and timeout views', () => {
  const powershell = load().powershellView();
  const args = { description: 'List processes', command: 'Get-Process\n| Sort-Object' };
  assert.equal(visible(powershell.renderCall(args, plain, {})), '▸ List processes (PS> Get-Process …)');
  assert.equal(visible(powershell.renderCall(args, plain, { expanded: true })), '▸ List processes\nPS> Get-Process\n| Sort-Object');
  const theme = { ...plain, fg: (token, text) => token === 'muted' ? `\x1b[90m${text}\x1b[39m` : text };
  assert.ok(visible(powershell.renderCall({ ...args, timeout: 10 }, theme, {})).endsWith('\x1b[90m (timeout 10s)\x1b[39m'));
  const row = powershell.renderCall({ description: 'Inspect', command: 'Get-Process' }, plain, {});
  const line = width => { const lines = row.render(width); assert.equal(lines.length, 1); return lines[0].trimEnd(); };
  assert.equal(line(20), '▸ Inspect (PS> Get…)');
  assert.equal(line(17), '▸ Inspect');
  assert.equal(line(16), '▸ Inspect');
  assert.equal(line(8), '▸ Inspe…');
  assert.equal(visible(powershell.renderCall({ description: 'Inspect' }, plain, { expanded: true })), '▸ Inspect');
  assert.equal(visible(powershell.renderCall({ timeout: 10 }, plain, { expanded: true })), 'PS> ... (timeout 10s)');
});

test('bash handles partial input, reuses the row, shows full commands on expansion and escapes controls', () => {
  const bash = load().bashView();
  const args = { description: 'Inspect\nthe files\x1b', command: 'pwd\nprintf ready' };
  const row = bash.renderCall({}, plain, {});
  assert.equal(visible(row), '$ ...');
  assert.equal(bash.renderCall(args, plain, { lastComponent: row }), row);
  assert.equal(visible(row), '▸ Inspect the files\\u{1b} ($ pwd …)');
  assert.equal(visible(bash.renderCall(args, plain, { expanded: true })), '▸ Inspect the files\\u{1b}\n$ pwd\nprintf ready');
});

test('clipping a bash preview keeps the ellipsis and row padding inside the tool background', () => {
  const bash = load().bashView();
  // Allow 72 columns for the command; the wide glyph cannot fit before the ellipsis.
  const prefix = 'x'.repeat(70);
  const command = prefix + '界 tail';
  for (const description of ['Inspect files', undefined]) {
    const row = bash.renderCall({ description, command }, plain, {});
    const expected = description ? `▸ ${description} ($ ${prefix}…)` : `$ ${prefix}…`;
    // The outer tool panel supplies the background. No renderer-inserted SGR reset may cancel it.
    const width = (description ? `▸ ${description} ($ )` : '$ ').length + 72;
    assert.deepEqual(row.render(width), [expected.padEnd(width)]);
  }
});

test('one collapsed component adapts to resize, prioritizes the title, and expands without clipping', () => {
  const bash = load().bashView();
  const command = 'echo ' + 'x'.repeat(120);
  const args = { description: '检查文件', command: command + '\npwd' };
  const row = bash.renderCall(args, plain, {});
  const line = width => { const lines = row.render(width); assert.equal(lines.length, 1); return lines[0].trimEnd(); };
  assert.equal(line(23), '▸ 检查文件 ($ echo xx…)');
  assert.equal(line(160), `▸ 检查文件 ($ ${command} …)`);
  assert.equal(line(16), '▸ 检查文件'); // Only the ellipsis would fit inside the parentheses.
  assert.equal(line(7), '▸ 检查…');
  assert.equal(line(1), '…');
  assert.deepEqual(row.render(0), []);
  assert.equal(line(160), `▸ 检查文件 ($ ${command} …)`);
  assert.equal(bash.renderCall(args, plain, { expanded: true, lastComponent: row }), row);
  assert.equal(row.render(160).map(l => l.trimEnd()).join('\n'), `▸ 检查文件\n$ ${command}\npwd`);
  bash.renderCall({ command }, plain, { lastComponent: row });
  assert.equal(line(1), '…');
  assert.equal(line(160), `$ ${command}`);
});

test('bash keeps the native muted timeout suffix in collapsed, expanded and partial calls', () => {
  const bash = load().bashView();
  const theme = { ...plain, fg: (token, text) => token === 'muted' ? `\x1b[90m${text}\x1b[39m` : text };
  for (const description of ['Inspect', undefined]) {
    for (const expanded of [false, true]) {
      const args = { description, command: 'pwd', timeout: 10 };
      const row = bash.renderCall(args, theme, { expanded });
      assert.ok(visible(row).endsWith('\x1b[90m (timeout 10s)\x1b[39m'));
      for (const timeout of [undefined, 0]) {
        assert.doesNotMatch(visible(bash.renderCall({ ...args, timeout }, theme, { expanded })), /timeout/);
      }
    }
  }
  const row = bash.renderCall({ description: 'Inspect', command: 'x'.repeat(100), timeout: 2.5 }, plain, {});
  assert.deepEqual(row.render(31), ['▸ Inspect ($ x…) (timeout 2.5s)']);
  assert.deepEqual(row.render(14), ['(timeout 2.5s)']);
  assert.equal(visible(bash.renderCall({ description: 'Inspect', timeout: 10 }, plain, { expanded: true })), '▸ Inspect\n$ ... (timeout 10s)');
});

test('native execution retains current cwd, shell prefix, structured result and cancellation', async () => {
  const [bash] = load({ settings: { shellCommandPrefix: 'SEMANTIC_CHECK=ok' } }).tools;
  const execCtx = { ...ctx, cwd: resolve('tests') };
  let updates = 0;
  const args = { command: 'printf "%s:%s" "$SEMANTIC_CHECK" "$(pwd -W 2>/dev/null || pwd)"', timeout: 3, description: 'Display the working directory' };
  const result = await bash.execute('test', args, undefined, () => updates++, execCtx);
  assert.ok(updates > 0);
  assert.equal(result.structuredContent.exit_code, 0);
  assert.equal(result.structuredContent.output, 'ok:' + execCtx.cwd.replaceAll('\\', '/'));
  await assert.rejects(bash.execute('test', args, AbortSignal.abort(), undefined, execCtx));
});

test('codemode composes renderers, handles both input shapes, and never changes the executable source', () => {
  const { renderer, tools } = load();
  assert.deepEqual(tools.map(tool => tool.name), ['bash', 'powershell']);
  const fallback = {}, previous = { renderCall: (_args, _theme, context) => { assert.equal(context.lastComponent, undefined); return fallback; }, renderResult() {} };
  assert.equal(renderer('read', () => previous), previous);
  const resolved = renderer('codemode', () => previous);
  assert.equal(renderer('codemode', () => undefined).renderResult, undefined);
  const options = '// @options: {"timeout_ms":1000}';
  const code = options + '\n// @title: Report the answer\nreturn 42;';
  const collapsed = resolved.renderCall(code, plain, {});
  assert.equal(visible(collapsed), '◈ Report the answer (return 42;)');
  assert.equal(visible(resolved.renderCall(Object.freeze({ code }), plain, { expanded: true })), '◈ Report the answer\n' + options + '\nreturn 42;');
  assert.equal(resolved.renderCall({ code: '// @ti' }, plain, { lastComponent: collapsed }), fallback);
  assert.equal(visible(renderer('codemode', () => undefined).renderCall({}, plain, {})), '◈ codemode (0 lines)');
});

test('codemode previews the first code line as it streams and refits it on resize', () => {
  const { renderCall } = load().renderer('codemode', () => undefined);
  const start = '// @options: {}\r\n/** @title Count */\r\n\n// intro\u2028/* pending';
  const row = renderCall(start, plain, {});
  assert.equal(visible(row), '◈ Count');
  const code = start + '\n comment */  const n = "界\x1b";\nreturn n;';
  assert.equal(renderCall({ code }, plain, { lastComponent: row }), row);
  assert.equal(visible(row), '◈ Count (const n = "界\\u{1b}"; …)');
  assert.deepEqual(row.render(16), ['◈ Count (const…)']);
  assert.deepEqual(row.render(7), ['◈ Count']);
  assert.equal(visible(row), '◈ Count (const n = "界\\u{1b}"; …)');
});

test('a closing parenthesis or trailing whitespace alone does not imply omitted lines', () => {
  const { renderer, bashView } = load();
  const code = renderer('codemode', () => undefined);
  const preview = tail => visible(code.renderCall(`// @title: Count\ncount()${tail}`, plain, {}));
  assert.equal(preview('\r\n \t\n'), '◈ Count (count())');
  assert.equal(preview('\u2028return n;'), '◈ Count (count() …)');
  const shell = command => visible(bashView().renderCall({ command }, plain, {}));
  assert.equal(shell('pwd\r\n\t'), '$ pwd');
  assert.equal(shell('pwd\r\n\necho done'), '$ pwd …');
  assert.equal(shell('\npwd'), '$ …');
});

test('nested PowerShell calls get titles while other nested calls stay untouched', () => {
  const { renderer } = load();
  const call = Object.freeze({ name: 'powershell', args: JSON.stringify({ description: 'List processes', command: 'Get-Process\n| Sort-Object', timeout: 10 }), status: 'ok' });
  const other = Object.freeze({ name: 'read', args: '{"description":"List"}' });
  const result = Object.freeze({ content: [], details: Object.freeze({ calls: Object.freeze([call, other]) }) });
  const native = { renderResult: view => view };
  const render = renderer('codemode', () => native).renderResult;
  assert.equal(render(result, { expanded: false }, plain, ctx).details.calls[0].args, '▸ List processes (PS> Get-Process …) {"timeout":10}');
  assert.equal(render(result, { expanded: true }, plain, ctx).details.calls[0].args, '▸ List processes\n    PS> Get-Process\n| Sort-Object {"timeout":10}');
  assert.equal(render(result, { expanded: false }, plain, ctx).details.calls[1], other);
  assert.equal(call.args, JSON.stringify({ description: 'List processes', command: 'Get-Process\n| Sort-Object', timeout: 10 }));
});

test('nested bash titles decorate only the native result view, during streaming and on expansion', () => {
  const { renderer } = load();
  const args = JSON.stringify({ description: 'List workspace files', command: 'ls -a\npwd', timeout: 10 });
  const bash = Object.freeze({ name: 'bash', args, status: 'ok', durationMs: 5 });
  const others = [{ ...bash, name: 'read' }, { ...bash, args: '{"description":"List workspace files",...' }, { ...bash, args: '{"command":"pwd"}' }];
  const result = Object.freeze({ content: [{ type: 'text', text: 'files' }], details: Object.freeze({ calls: Object.freeze([bash, ...others]) }) });
  const native = { renderResult: (view, ...rest) => ({ view, rest }) };
  const render = renderer('codemode', () => native).renderResult;
  for (const expanded of [false, true]) {
    const opts = { expanded, isPartial: !expanded };
    const { view, rest } = render(result, opts, plain, ctx);
    assert.deepEqual(rest, [opts, plain, ctx]);
    assert.equal(view.content, result.content);
    assert.deepEqual(view.details.calls[0], { ...bash, args: expanded ? '▸ List workspace files\n    $ ls -a\npwd {"timeout":10}' : '▸ List workspace files ($ ls -a …) {"timeout":10}' });
    others.forEach((call, i) => assert.equal(view.details.calls[i + 1], call));
  }
  // Unlike the direct bash suffix, native codemode JSON does not drop an explicit zero.
  for (const timeout of [0, undefined]) {
    const call = { ...bash, args: JSON.stringify({ description: 'List', command: 'ls', timeout }) };
    const { view } = render({ ...result, details: { calls: [call] } }, { expanded: false }, plain, ctx);
    assert.equal(view.details.calls[0].args, timeout === 0 ? '▸ List ($ ls) {"timeout":0}' : '▸ List ($ ls)');
  }
  assert.equal(bash.args, args);
  const unchanged = { ...result, details: { calls: others } };
  assert.equal(render(unchanged, { expanded: false }, plain, ctx).view, unchanged);
});

test('codemode guidance is scoped, static and idempotent without replacing the system prompt', () => {
  const hook = load().hooks.before_agent_start;
  const options = { sections: { unrelated: 'keep' }, selectedTools: ['bash'] };
  const event = { systemPromptOptions: options, systemPrompt: 'original' };
  hook(event);
  assert.deepEqual(options.sections, { unrelated: 'keep' });
  options.selectedTools.push('codemode');
  assert.equal(hook(event), undefined);
  const initial = structuredClone(options.sections);
  hook(event);
  assert.deepEqual(options.sections, initial);
  assert.match(initial.semantic_tool_titles, /@options:.*line 1.*@title:.*line 2/);
  assert.equal(event.systemPrompt, 'original');
});
