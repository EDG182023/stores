import { test } from 'node:test';
import assert from 'node:assert/strict';

const { activeProviders } = await import('./llm.js');

test('los modelos :free de OpenRouter quedan apagados salvo que se permitan', () => {
  const saved = { ...process.env };
  try {
    delete process.env.GEMINI_API_KEY; delete process.env.GROQ_API_KEY; delete process.env.AI_PROVIDER;
    process.env.OPENROUTER_API_KEY = 'x';
    process.env.OPENROUTER_MODEL = 'meta/llama:free';
    delete process.env.AI_ALLOW_FREE_MODELS;
    assert.deepEqual(activeProviders().map((p) => p.name), []);
    process.env.AI_ALLOW_FREE_MODELS = '1';
    assert.deepEqual(activeProviders().map((p) => p.name), ['openrouter']);
    delete process.env.AI_ALLOW_FREE_MODELS;
    process.env.OPENROUTER_MODEL = 'google/gemini-flash';
    assert.deepEqual(activeProviders().map((p) => p.name), ['openrouter']);
  } finally {
    process.env = saved;
  }
});
