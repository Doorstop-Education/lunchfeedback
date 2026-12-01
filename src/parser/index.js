import { HttpError } from '../errors.js';
import { prepareInput } from './extract.js';
import { mockParse } from './mock.js';
import { openaiParse } from './openai.js';
import { inferRange } from './filename.js';
import { normalizeItems } from './validate.js';

/** file: {filename, data:Buffer} | null, text: string | null. Returns validated items. */
export const NOT_CONFIGURED = "AI parsing isn't configured. Paste the menu as text instead.";

export async function parseMenu({ file, text, config, today, timezone, client }) {
  const input = prepareInput({ file, text });
  // Without an API key (or with PARSER=mock) pasted text still works through the simple text reader; files cannot be read.
  const noAi = config.parser === 'mock' || (!client && !config.openaiApiKey);
  if (config.parser !== 'mock' && noAi && input.kind !== 'text') throw new HttpError(503, NOT_CONFIGURED);
  const raw = noAi ? mockParse(input, { today }) : await openaiParse(input, { config, today, timezone, client, hint: { filename: input.sourceType === 'paste' ? null : input.filename, range: input.sourceType === 'paste' ? null : inferRange(input.filename, today) } });
  const { items, warnings } = normalizeItems(raw.items);
  warnings.push(...(raw.warnings || []));
  if (!items.length) warnings.push('No menu items were found. You can add them by hand below.');
  return { items, warnings, sourceName: input.filename, sourceType: input.sourceType, parser: noAi ? 'mock' : config.parser };
}
