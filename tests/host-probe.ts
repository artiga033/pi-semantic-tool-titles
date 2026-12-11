// Loaded explicitly after the package by smoke.mjs; never part of the Pi manifest.
import { writeFileSync } from 'node:fs';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function (pi: ExtensionAPI) {
  pi.on('session_start', () => {
    const tools = pi.getAllTools().filter(({ name }) => ['bash', 'powershell', 'codemode'].includes(name));
    writeFileSync(process.env.TITLES_PROBE!, JSON.stringify({ active: pi.getActiveTools(), tools }));
  });
}
