// Reuse the same workspace versions, isolated installs and lifecycle checks as CI.
process.env.SPLIT_COMPAT = '1'
if (process.env.SPLIT_NPM_EXEC) process.env.npm_execpath = process.env.SPLIT_NPM_EXEC
await import('./verify-split-packages.mjs')
