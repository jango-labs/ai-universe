/** The replaceable "thinking engine". It holds no data of its own and never acts: only the Gateway acts. */
export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

export interface Msg {
  role: 'user' | 'assistant';
  content: Block[];
}

export interface ToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface ModelRequest {
  system: string;
  messages: Msg[];
  tools: ToolSpec[];
}

export interface ModelResponse {
  content: Block[];
  stop: 'end_turn' | 'tool_use';
}

export interface ChatModel {
  readonly name: string;
  /** True when the model runs on this Mac and nothing is sent anywhere. */
  readonly local?: boolean;
  complete(req: ModelRequest): Promise<ModelResponse>;
}

/** Raised when the model cannot be reached or gives unusable output. Callers fall back to non-AI behaviour. */
export class ModelUnavailableError extends Error {}

export const text = (t: string): Block => ({ type: 'text', text: t });
export const toolUse = (name: string, input: unknown, id = `tu_${Math.random().toString(36).slice(2, 10)}`): Block => ({ type: 'tool_use', id, name, input });
