import type { Block, ChatModel, ModelRequest, ModelResponse } from './index.ts';
import { ModelUnavailableError } from './index.ts';

export type Step = Block[] | ((req: ModelRequest, call: number) => Block[]);

/** A model that follows a script. Used by tests to exercise everything except real model judgment. */
export class ScriptedModel implements ChatModel {
  readonly name = 'scripted';
  readonly requests: ModelRequest[] = [];
  private steps: Step[];
  constructor(steps: Step[]) {
    this.steps = steps;
  }
  async complete(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(structuredClone(req));
    const step = this.steps.shift();
    if (!step) throw new ModelUnavailableError('Script exhausted.');
    const content = typeof step === 'function' ? step(req, this.requests.length) : step;
    return { content, stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn' };
  }
}

/** A model that is down. */
export class DownModel implements ChatModel {
  readonly name = 'down';
  async complete(): Promise<ModelResponse> {
    throw new ModelUnavailableError('The model is unavailable (simulated).');
  }
}
