import assert from 'node:assert/strict';
import test from 'node:test';
import { budgetLines, familyClouds, type FamilyPoint } from './landscapeFamilies.ts';

const pt = (id: string, x: number, y: number, family: string, budget: number | null = null, seriesKey = family): FamilyPoint => ({ id, x, y, family, seriesKey, budget });

test('clouds wrap families with two or more configurations only', () => {
  const clouds = familyClouds([pt('a', 0, 0, 'qwen'), pt('b', 10, 10, 'qwen'), pt('c', 20, 0, 'qwen'), pt('d', 5, 5, 'muse')], 100);
  assert.equal(clouds.length, 1);
  assert.equal(clouds[0].family, 'qwen');
  assert.equal(clouds[0].hull.length, 3);
});

test('far apart members get separate envelopes', () => {
  const clouds = familyClouds([pt('a', 0, 0, 'qwen'), pt('b', 10, 0, 'qwen'), pt('c', 500, 0, 'qwen')], 100);
  assert.deepEqual(clouds.map((c) => c.members.map((m) => m.id)), [['a', 'b'], ['c']]);
});

test('budget lines follow budget order within one base model', () => {
  const lines = budgetLines([pt('q512', 30, 0, 'qwen', 512, 'q27'), pt('q64', 10, 0, 'qwen', 64, 'q27'), pt('q256', 20, 0, 'qwen', 256, 'q27'), pt('l64', 5, 0, 'loyal', 64, 'l6'), pt('m', 1, 1, 'muse')]);
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].points.map((p) => p.id), ['q64', 'q256', 'q512']);
});
