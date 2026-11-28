import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const casesPath = join(__dirname, 'fixtures', 'evaluation-cases.json');
const cases = JSON.parse(readFileSync(casesPath, 'utf8'));

test('evaluation cases fixture is a non-empty array', () => {
  assert.ok(Array.isArray(cases));
  assert.ok(cases.length > 0);
});

test('startup_basic_api case has required shape', () => {
  const c = cases.find((x) => x.case === 'startup_basic_api');
  assert.ok(c, 'startup_basic_api case must exist');
  assert.equal(typeof c.inputs, 'object');
  assert.equal(c.inputs.company_size, 'startup');
  assert.equal(c.inputs.api_complexity, 'low');
  assert.equal(typeof c.expected, 'object');
  assert.ok(c.expected.recommendation);
  assert.ok(c.expected.rationale);
});

test('all evaluation cases have case, inputs and expected', () => {
  for (const c of cases) {
    assert.equal(typeof c.case, 'string');
    assert.ok(c.inputs !== null && typeof c.inputs === 'object' && !Array.isArray(c.inputs));
    assert.ok(c.expected !== null && typeof c.expected === 'object' && !Array.isArray(c.expected));
  }
});
