export type Workbench = 'deployment' | 'testing'

const storageKey = 'model-deployment:active-workbench'
type StorageHost = { readonly localStorage: Pick<Storage, 'getItem' | 'setItem'> }

// Ignore the legacy global key; only restore this conversation.
export function loadWorkbench(host: StorageHost, sessionId: string | undefined): Workbench {
  try {
    if (sessionId && host.localStorage.getItem(`${storageKey}:${sessionId}`) === 'testing') return 'testing'
  } catch { /* Storage may be unavailable in the browser. */ }
  return 'deployment'
}

export function saveWorkbench(host: StorageHost, sessionId: string | undefined, workbench: Workbench): void {
  try {
    if (sessionId) host.localStorage.setItem(`${storageKey}:${sessionId}`, workbench)
  } catch { /* The active view can still change without persistence. */ }
}
