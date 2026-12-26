import type { ExecuteOptions } from './types.js';

/** Fixed name: it becomes the `mcp__oficina__` prefix of every permitted tool. */
export const CLAUDE_OFFICE_SERVER = 'oficina';

/**
 * Constructing arguments does not authorize execution; the subscription gate is mandatory.
 *
 * `--restricted` ignores user/project settings, hooks and plugins, removes command
 * execution and confines file tools to the working directory. `--safe-mode` is not
 * equivalent: it also drops the servers passed with `--mcp-config`.
 */
export function buildClaudeArguments(
  options: Pick<ExecuteOptions, 'allowWrites'>,
  model: string,
  effort: string,
  mcpConfig?: string,
): string[] {
  const writes = !mcpConfig && options.allowWrites === true;
  return [
    '--print',
    '--verbose',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--restricted',
    '--strict-mcp-config',
    ...(mcpConfig ? ['--mcp-config', mcpConfig] : []),
    '--no-chrome',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--permission-mode',
    writes ? 'acceptEdits' : 'dontAsk',
    '--permission-prompts',
    'none',
    '--model',
    model,
    '--effort',
    effort,
    '--tools',
    // With the office bridge every read, write and check is mediated by its MCP tools.
    mcpConfig ? '' : writes ? 'Read,Glob,Grep,Edit,Write' : 'Read,Glob,Grep',
    ...(mcpConfig ? ['--allowedTools', `mcp__${CLAUDE_OFFICE_SERVER}__*`] : []),
  ];
}
