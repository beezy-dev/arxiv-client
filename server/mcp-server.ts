import readline from 'node:readline';
import {
  AGENT_TOOLS,
  findAgentTool,
  validateToolArgs,
  type AgentToolContext,
} from './agent-tools.ts';

export const MCP_PROTOCOL_VERSION = '2025-03-26';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
}

export async function handleMcpMessage(
  payload: unknown,
  ctx: AgentToolContext,
): Promise<JsonRpcResponse | null> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return rpcError(null, -32600, 'Invalid JSON-RPC request.');
  }

  const req = payload as Partial<JsonRpcRequest>;
  if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return rpcError(req.id ?? null, -32600, 'Invalid JSON-RPC 2.0 envelope.');
  }

  const isNotification = req.id === undefined;
  const id = req.id ?? null;

  if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
    return null;
  }

  if (req.method === 'initialize') {
    const requestedVersion =
      typeof req.params?.protocolVersion === 'string'
        ? req.params.protocolVersion
        : MCP_PROTOCOL_VERSION;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: requestedVersion,
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: 'talamasca-library',
          version: '0.1.0',
        },
        instructions:
          'Search across arXiv, Project Gutenberg, and Personal Library catalogues, inspect metadata, explicitly download items to local storage, search indexed passages, and read local document sections. Read tools never download from the network automatically.',
      },
    };
  }

  if (req.method === 'ping') {
    return isNotification ? null : { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: AGENT_TOOLS.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      },
    };
  }

  if (req.method === 'tools/call') {
    const toolName =
      typeof req.params?.name === 'string' ? req.params.name : '';
    const tool = findAgentTool(toolName);
    if (!tool) {
      return rpcError(id, -32602, `Unknown tool: ${toolName}`);
    }

    const validation = validateToolArgs(tool, req.params?.arguments);
    if (!validation.ok) {
      return rpcError(id, -32602, validation.error);
    }

    try {
      const outcome = await tool.execute(validation.args, ctx);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: outcome.text }],
          structuredContent: outcome.structuredContent,
          isError: Boolean(outcome.isError),
        },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: message }],
          structuredContent: { error: message },
          isError: true,
        },
      };
    }
  }

  if (isNotification) {
    return null;
  }
  return rpcError(id, -32601, `Method not found: ${req.method}`);
}

export async function runStdioMcpServer(
  handler: (payload: unknown) => Promise<JsonRpcResponse | null>,
  options?: {
    input?: NodeJS.ReadableStream;
    output?: NodeJS.WritableStream;
  },
): Promise<void> {
  const input = options?.input ?? process.stdin;
  const output = options?.output ?? process.stdout;
  const rl = readline.createInterface({ input, crlfDelay: Infinity });

  const inFlight = new Set<Promise<void>>();

  const processLine = async (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const errResp = rpcError(null, -32700, 'Parse error: invalid JSON.');
      output.write(`${JSON.stringify(errResp)}\n`);
      return;
    }

    const resp = await handler(parsed);
    if (resp !== null) {
      output.write(`${JSON.stringify(resp)}\n`);
    }
  };

  for await (const line of rl) {
    const task = processLine(line).finally(() => {
      inFlight.delete(task);
    });
    inFlight.add(task);
  }

  await Promise.all(inFlight);
}
