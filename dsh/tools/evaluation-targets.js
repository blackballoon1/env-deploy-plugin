import { validateSshPort, validateTarget } from '../domain/ssh-target.js'

// Only targets explicitly registered or connected in this session are eligible.
export function createEvaluationTargets() {
  const sessions = new Map()
  return {
    get: (sessionId) => sessions.get(sessionId) ?? [],
    record(sessionId, machines, { merge = false } = {}) {
      const targets = new Map(merge ? sessions.get(sessionId)?.map(row => [row.target, row]) : [])
      for (const { target, username, port } of machines) {
        try {
          // Workbench SSH connection IDs already bind the username and port.
          const key = validateTarget(username && !/^ssh-[a-f0-9]{32}$/.test(target) ? `${username}@${target}` : target)
          if (port !== undefined) validateSshPort(port)
          targets.set(key, { target: key, ...(port !== undefined && { port }) })
        } catch { /* Inventory may contain addresses unsupported by the SSH service. */ }
      }
      sessions.delete(sessionId)
      sessions.set(sessionId, [...targets.values()].slice(0, 64))
      if (sessions.size > 256) sessions.delete(sessions.keys().next().value)
    },
  }
}
