import http from 'node:http';
import {
  AGENT_TOOLS,
  findAgentTool,
  validateToolArgs,
  type AgentToolDefinition,
} from './agent-tools.ts';
import { renderSkillMarkdown } from './agent-skill.ts';
import type { JsonRpcResponse } from './mcp-server.ts';

function toKebabCase(name: string): string {
  return name.replace(/_/g, '-');
}

function editDistance(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    Array<number>(b.length + 1).fill(0),
  );
  for (let i = 0; i <= a.length; i += 1) dp[i][0] = i;
  for (let j = 0; j <= b.length; j += 1) dp[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
    }
  }
  return dp[a.length][b.length];
}

export function suggestClosest(
  input: string,
  candidates: ReadonlyArray<string>,
): string | null {
  let best: string | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const d = editDistance(input.toLowerCase(), candidate.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      best = candidate;
    }
  }
  return best !== null && bestDist <= 3 ? best : null;
}

export function getCliHelpText(): string {
  const lines = [
    'Talamasca Library — Server & Agent CLI (alias: arxiv-client)',
    '',
    'Usage:',
    '  talamasca-library [serve options]           Start local web app & API',
    '  talamasca-library <command> [options]       Run an agent/search tool',
    '  talamasca-library mcp                       Run stdio MCP server',
    '  talamasca-library skill                     Print SKILL.md',
    '  talamasca-library tools                     List available tools',
    '',
    'Commands:',
    ...AGENT_TOOLS.map(
      (t) =>
        `  ${t.cliAlias.padEnd(12)} ${t.description.split('.')[0]}.`,
    ),
    '',
    'Global tool flags:',
    '  --json              Emit structured JSON instead of plain text',
    '  --url <http://...>  Call a remote running instance via HTTP /mcp',
    '  --socket <path>     Call a running instance via Unix socket',
    '  --metadata <path>   Override local snapshot path (when running directly)',
    '  --cache-dir <path>  Override cache dir (when running directly)',
    '  --pdf-dir <path>    Override local PDF dir (when running directly)',
    '  -h, --help          Show help',
  ];
  return lines.join('\n');
}

export function getToolHelpText(tool: AgentToolDefinition): string {
  const positional = tool.positionalArg
    ? ` [<${tool.positionalArg}>]`
    : '';
  const lines = [
    `Usage: talamasca-library ${tool.cliAlias}${positional} [options]`,
    '',
    tool.description,
    '',
    'Options:',
  ];

  for (const [propName, schema] of Object.entries(tool.inputSchema.properties)) {
    const flag =
      schema.type === 'boolean'
        ? `--[no-]${toKebabCase(propName)}`
        : `--${toKebabCase(propName)} <${schema.type}>`;
    const req = tool.inputSchema.required?.includes(propName) ? ' (required)' : '';
    const choices = schema.enum ? ` [${schema.enum.join('|')}]` : '';
    lines.push(`  ${flag.padEnd(26)} ${schema.description}${choices}${req}`);
  }

  lines.push('  --json                     Output structured JSON');
  lines.push('  -h, --help                 Show this help');

  if (tool.examples.length > 0) {
    lines.push('', 'Examples:');
    for (const ex of tool.examples) {
      const parts = [`talamasca-library ${tool.cliAlias}`];
      for (const [k, v] of Object.entries(ex.args)) {
        if (k === tool.positionalArg) {
          parts.push(JSON.stringify(String(v)));
        } else if (typeof v === 'boolean') {
          parts.push(v ? `--${toKebabCase(k)}` : `--no-${toKebabCase(k)}`);
        } else {
          parts.push(`--${toKebabCase(k)} ${JSON.stringify(String(v))}`);
        }
      }
      lines.push(`  # ${ex.description}`);
      lines.push(`  ${parts.join(' ')}`);
    }
  }

  return lines.join('\n');
}

export interface ParsedToolInvocation {
  args: Record<string, unknown>;
  json: boolean;
  help: boolean;
  url?: string;
  socketPath?: string;
  metadataPath?: string;
  cacheDir?: string;
  pdfDir?: string;
}

export function parseToolCliArgs(
  tool: AgentToolDefinition,
  argv: string[],
): { ok: true; value: ParsedToolInvocation } | { ok: false; error: string } {
  const propByFlag = new Map<string, string>();
  const allFlagNames: string[] = [];
  for (const propName of Object.keys(tool.inputSchema.properties)) {
    const flag = toKebabCase(propName);
    propByFlag.set(flag, propName);
    propByFlag.set(propName, propName);
    allFlagNames.push(`--${flag}`);
  }

  const args: Record<string, unknown> = {};
  const positional: string[] = [];
  let json = false;
  let help = false;
  let url: string | undefined;
  let socketPath: string | undefined;
  let metadataPath: string | undefined;
  let cacheDir: string | undefined;
  let pdfDir: string | undefined;
  let endOfFlags = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (endOfFlags) {
      positional.push(token);
      continue;
    }
    if (token === '--') {
      endOfFlags = true;
      continue;
    }
    if (token === '-h' || token === '--help') {
      help = true;
      continue;
    }
    if (token === '--json') {
      json = true;
      continue;
    }
    if (
      token === '--url' ||
      token.startsWith('--url=') ||
      token === '--socket' ||
      token.startsWith('--socket=') ||
      token === '--metadata' ||
      token.startsWith('--metadata=') ||
      token === '--cache-dir' ||
      token.startsWith('--cache-dir=') ||
      token === '--pdf-dir' ||
      token.startsWith('--pdf-dir=')
    ) {
      const eqIdx = token.indexOf('=');
      const flagName = eqIdx === -1 ? token : token.slice(0, eqIdx);
      const rawVal = eqIdx === -1 ? argv[++i] : token.slice(eqIdx + 1);
      if (!rawVal) {
        return {
          ok: false,
          error: `Missing value for option '${flagName}'.`,
        };
      }
      if (flagName === '--url') url = rawVal;
      else if (flagName === '--socket') socketPath = rawVal;
      else if (flagName === '--metadata') metadataPath = rawVal;
      else if (flagName === '--cache-dir') cacheDir = rawVal;
      else if (flagName === '--pdf-dir') pdfDir = rawVal;
      continue;
    }

    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      const rawFlag = eqIdx === -1 ? token.slice(2) : token.slice(2, eqIdx);
      const inlineVal = eqIdx === -1 ? undefined : token.slice(eqIdx + 1);

      const isNegatedBool = rawFlag.startsWith('no-');
      const lookupFlag = isNegatedBool ? rawFlag.slice(3) : rawFlag;
      const propName = propByFlag.get(lookupFlag);

      if (!propName) {
        const hint = suggestClosest(`--${rawFlag}`, allFlagNames);
        return {
          ok: false,
          error: `Unknown option '--${rawFlag}' for ${tool.cliAlias}.${hint ? ` Did you mean '${hint}'?` : ''}`,
        };
      }

      const schema = tool.inputSchema.properties[propName];
      if (schema.type === 'boolean') {
        if (inlineVal !== undefined) {
          args[propName] = inlineVal === 'true' || inlineVal === '1';
        } else {
          args[propName] = !isNegatedBool;
        }
        continue;
      }

      if (isNegatedBool) {
        return {
          ok: false,
          error: `Option '--no-${lookupFlag}' is only valid for boolean flags.`,
        };
      }

      const rawVal = inlineVal !== undefined ? inlineVal : argv[++i];
      if (rawVal === undefined) {
        return {
          ok: false,
          error: `Missing value for option '--${lookupFlag}'.`,
        };
      }

      if (schema.type === 'integer') {
        const num = Number(rawVal);
        if (!Number.isInteger(num)) {
          return {
            ok: false,
            error: `Option '--${lookupFlag}' expects an integer, got '${rawVal}'.`,
          };
        }
        args[propName] = num;
      } else if (schema.type === 'number') {
        const num = Number(rawVal);
        if (!Number.isFinite(num)) {
          return {
            ok: false,
            error: `Option '--${lookupFlag}' expects a number, got '${rawVal}'.`,
          };
        }
        args[propName] = num;
      } else if (schema.type === 'array') {
        const prev = Array.isArray(args[propName]) ? (args[propName] as string[]) : [];
        args[propName] = [...prev, rawVal];
      } else {
        args[propName] = rawVal;
      }
      continue;
    }

    positional.push(token);
  }

  if (positional.length > 0 && tool.positionalArg) {
    args[tool.positionalArg] = positional.join(' ');
  } else if (positional.length > 0) {
    return {
      ok: false,
      error: `Unexpected positional argument '${positional[0]}' for ${tool.cliAlias}.`,
    };
  }

  if (!help) {
    const validated = validateToolArgs(tool, args);
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }
    return {
      ok: true,
      value: {
        args: validated.args,
        json,
        help,
        url,
        socketPath,
        metadataPath,
        cacheDir,
        pdfDir,
      },
    };
  }

  return {
    ok: true,
    value: { args, json, help, url, socketPath, metadataPath, cacheDir, pdfDir },
  };
}

export async function callMcpOverTransport(options: {
  url?: string;
  socketPath?: string;
  method: string;
  params?: Record<string, unknown>;
  id?: string | number | null;
}): Promise<JsonRpcResponse | null> {
  const payload: Record<string, unknown> = {
    jsonrpc: '2.0',
    method: options.method,
    params: options.params ?? {},
  };
  if (options.id !== undefined) {
    payload.id = options.id;
  }
  const body = JSON.stringify(payload);

  if (options.url) {
    const endpoint = options.url.endsWith('/mcp')
      ? options.url
      : `${options.url.replace(/\/+$/, '')}/mcp`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} calling ${endpoint}`);
    }
    if (res.status === 202 || res.status === 204) {
      return null;
    }
    const raw = await res.text();
    if (!raw.trim()) {
      return null;
    }
    return JSON.parse(raw) as JsonRpcResponse;
  }

  if (options.socketPath) {
    const socketPath = options.socketPath;
    return await new Promise<JsonRpcResponse | null>((resolve, reject) => {
      const req = http.request(
        {
          socketPath,
          path: '/mcp',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          res.on('end', () => {
            try {
              if (res.statusCode && res.statusCode >= 400) {
                reject(
                  new Error(
                    `HTTP ${res.statusCode} calling unix:${socketPath}/mcp`,
                  ),
                );
                return;
              }
              if (res.statusCode === 202 || res.statusCode === 204) {
                resolve(null);
                return;
              }
              const raw = Buffer.concat(chunks).toString('utf8').trim();
              if (!raw) {
                resolve(null);
                return;
              }
              resolve(JSON.parse(raw) as JsonRpcResponse);
            } catch (err) {
              reject(err);
            }
          });
        },
      );
      req.on('error', reject);
      req.write(body);
      req.end();
    });
  }

  throw new Error('Either url or socketPath must be provided.');
}

export async function runAgentCli(
  argv: string[],
  deps: {
    stdout?: (text: string) => void;
    stderr?: (text: string) => void;
    callTool: (
      toolName: string,
      args: Record<string, unknown>,
      meta: ParsedToolInvocation,
    ) => Promise<{
      text: string;
      structuredContent: Record<string, unknown>;
      isError?: boolean;
    }>;
  },
): Promise<number> {
  const stdout = deps.stdout ?? ((t: string) => process.stdout.write(`${t}\n`));
  const stderr = deps.stderr ?? ((t: string) => process.stderr.write(`${t}\n`));

  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help') {
    stdout(getCliHelpText());
    return 0;
  }

  if (cmd === 'skill') {
    stdout(renderSkillMarkdown());
    return 0;
  }

  if (cmd === 'tools') {
    const wantsJson = argv.includes('--json');
    if (wantsJson) {
      stdout(
        JSON.stringify(
          AGENT_TOOLS.map((t) => ({
            name: t.name,
            alias: t.cliAlias,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
          null,
          2,
        ),
      );
    } else {
      stdout(
        AGENT_TOOLS.map((t) => `${t.cliAlias.padEnd(12)} (${t.name}) — ${t.description}`).join('\n'),
      );
    }
    return 0;
  }

  const tool = findAgentTool(cmd);
  if (!tool) {
    const allNames = [
      ...AGENT_TOOLS.map((t) => t.cliAlias),
      ...AGENT_TOOLS.map((t) => t.name),
      'mcp',
      'skill',
      'tools',
      'serve',
    ];
    const hint = suggestClosest(cmd, allNames);
    stderr(
      `Unknown command '${cmd}'.${hint ? ` Did you mean '${hint}'?` : ''}\nRun 'talamasca-library --help' for usage.`,
    );
    return 1;
  }

  const parsed = parseToolCliArgs(tool, argv.slice(1));
  if (!parsed.ok) {
    stderr(parsed.error);
    return 1;
  }
  if (parsed.value.help) {
    stdout(getToolHelpText(tool));
    return 0;
  }

  try {
    const result = await deps.callTool(tool.name, parsed.value.args, parsed.value);
    if (parsed.value.json) {
      stdout(JSON.stringify(result.structuredContent, null, 2));
    } else {
      stdout(result.text);
    }
    return result.isError ? 2 : 0;
  } catch (err) {
    stderr(err instanceof Error ? err.message : String(err));
    return 2;
  }
}
