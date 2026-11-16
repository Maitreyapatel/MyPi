import { expect, test } from 'vitest';
import { contextDefaultModel, modelDefaultArgs } from '../../apps/mypi/src/models.js';

test('Pi settings that still say gpt-5.5 get MyPi’s default model, for chats and for learning', () => {
  const settings = { defaultProvider: 'openai', defaultModel: 'gpt-5.5' };
  expect(modelDefaultArgs([], settings)).toEqual([
    '--model',
    'openai/gpt-6.1-sol',
    '--thinking',
    'high',
  ]);
  expect(contextDefaultModel(settings)).toMatchObject({ model: 'gpt-6.1-sol' });
  // A model the person chose themselves is left alone.
  expect(modelDefaultArgs([], { defaultProvider: 'openai', defaultModel: 'gpt-6-luna' })).toEqual(
    [],
  );
});
