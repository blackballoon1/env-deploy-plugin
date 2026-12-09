import assert from 'node:assert/strict'
import test from 'node:test'
import { loadWorkbench, saveWorkbench } from '../src/client/workbench-preference.ts'

function browserFrames() {
  const entries = new Map()
  return () => ({ localStorage: {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
  } })
}

test('a new session frame restores the last selected workbench', () => {
  const newFrame = browserFrames()
  assert.equal(loadWorkbench(newFrame()), 'deployment')
  saveWorkbench(newFrame(), 'testing')
  assert.equal(loadWorkbench(newFrame()), 'testing')
  saveWorkbench(newFrame(), 'deployment')
  assert.equal(loadWorkbench(newFrame()), 'deployment')
})

test('an unrecognized preference falls back to deployment', () => {
  assert.equal(loadWorkbench({ localStorage: { getItem: () => 'unknown' } }), 'deployment')
})

test('blocked storage access or writes do not break navigation', () => {
  const blocked = { get localStorage() { throw new Error('storage blocked') } }
  assert.equal(loadWorkbench(blocked), 'deployment')
  assert.doesNotThrow(() => saveWorkbench(blocked, 'testing'))
  assert.doesNotThrow(() => saveWorkbench({ localStorage: { setItem() { throw new Error('quota') } } }, 'testing'))
})
