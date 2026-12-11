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

test('only frames of the same session restore the selected workbench', () => {
  const newFrame = browserFrames()
  assert.equal(loadWorkbench(newFrame(), 'a'), 'deployment')
  newFrame().localStorage.setItem('model-deployment:active-workbench', 'testing')
  saveWorkbench(newFrame(), 'a', 'testing')
  assert.equal(loadWorkbench(newFrame(), 'b'), 'deployment')
  assert.equal(loadWorkbench(newFrame(), undefined), 'deployment')
  assert.equal(loadWorkbench(newFrame(), 'a'), 'testing')
  saveWorkbench(newFrame(), 'a', 'deployment')
  assert.equal(loadWorkbench(newFrame(), 'a'), 'deployment')
})

test('an unrecognized preference falls back to deployment', () => {
  assert.equal(loadWorkbench({ localStorage: { getItem: () => 'unknown' } }, 'a'), 'deployment')
})

test('blocked storage access or writes do not break navigation', () => {
  const blocked = { get localStorage() { throw new Error('storage blocked') } }
  assert.equal(loadWorkbench(blocked, 'a'), 'deployment')
  assert.doesNotThrow(() => saveWorkbench(blocked, 'a', 'testing'))
  assert.doesNotThrow(() => saveWorkbench({ localStorage: { setItem() { throw new Error('quota') } } }, 'a', 'testing'))
})
