export type Workbench = 'deployment' | 'testing'

const storageKey = 'model-deployment:active-workbench'
type StorageHost = { readonly localStorage: Pick<Storage, 'getItem' | 'setItem'> }

// The sidebar recreates the iframe on session changes. Keep only the view
// preference at browser level; session data still comes from the parent frame.
export function loadWorkbench(host: StorageHost): Workbench {
  try {
    if (host.localStorage.getItem(storageKey) === 'testing') return 'testing'
  } catch { /* Storage may be unavailable in the browser. */ }
  return 'deployment'
}

export function saveWorkbench(host: StorageHost, workbench: Workbench): void {
  try {
    host.localStorage.setItem(storageKey, workbench)
  } catch { /* The active view can still change without persistence. */ }
}
