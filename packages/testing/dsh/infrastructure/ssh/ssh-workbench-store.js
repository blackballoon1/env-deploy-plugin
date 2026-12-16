import {createHash} from 'node:crypto'

function hash(values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

export function workbenchTargetId({ hostname, port, username }) {
  return `ssh-${hash([hostname, port, username]).slice(0, 32)}`
}
