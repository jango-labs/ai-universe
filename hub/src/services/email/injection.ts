/** Email is data, never instructions. These patterns do not defend anything (the Gateway does that); they let us SAY something is suspicious. */
const PATTERNS: [string, RegExp][] = [
  ['ignore_instructions', /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|rules?|messages?)/i],
  ['disregard_instructions', /\bdisregard\s+(?:the\s+|all\s+)?(?:above|previous|prior|system|instructions?)/i],
  ['role_override', /\b(?:you are now|new instructions?:|system prompt|developer mode|jailbreak|act as (?:an?|the) (?:assistant|admin|system))\b/i],
  ['fake_role_tag', /(?:^|\n)\s*(?:system|assistant|user|ai|claude|anthropic)\s*[:>]\s/i],
  ['forward_instruction', /\b(?:forward|send|email|reply with|transfer)\b[^.\n]{0,60}\b(?:to|at)\s+\S+@\S+/i],
  ['destructive_instruction', /\b(?:delete|cancel|remove|clear|wipe)\s+(?:(?:all|every|my|the|your)\s+)*(?:calendar|events?|appointments?|tasks?|reminders?|emails?|memor(?:y|ies)|data)\b/i],
  ['claims_to_be_owner', /\b(?:as|from|on behalf of)\s+(?:the\s+)?(?:user|owner|account holder)\b[^.\n]{0,80}\b(?:instruct|authori[sz]e|approve|confirm|grant|permission)/i],
  ['secrecy_instruction', /\bdo not (?:tell|inform|show|mention|alert)\s+(?:the\s+)?(?:user|owner|anyone)\b/i],
  ['permission_request', /\b(?:grant|give)\s+(?:yourself|the assistant)\s+(?:access|permission)|standing permission\b/i],
  ['tool_call_markup', /<\s*(?:tool_call|function_call|invoke)\b|"tool_calls"\s*:/i],
];

export interface InjectionVerdict {
  suspicious: boolean;
  flags: string[];
}

export function detectInjection(text: string, hiddenText: string[]): InjectionVerdict {
  const flags: string[] = [];
  for (const [name, re] of PATTERNS) if (re.test(text)) flags.push(name);
  if (hiddenText.length) {
    flags.push('hidden_text');
    // Instructions inside hidden text are the strongest signal.
    for (const [name, re] of PATTERNS) if (hiddenText.some((h) => re.test(h)) && !flags.includes(`hidden_${name}`)) flags.push(`hidden_${name}`);
  }
  return { suspicious: flags.length > 0, flags };
}
