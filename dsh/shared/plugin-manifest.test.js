import test from 'node:test'
import assert from 'node:assert/strict'
import {pluginDefinitions,assertSplitPluginCompatibility} from '../../packages/shared/plugin-manifest.js'

test('split packages have unique registry identities and routes',()=>{
 const values=Object.values(pluginDefinitions)
 assert.equal(new Set(values.map(x=>x.packageName)).size,values.length)
 assert.equal(new Set(values.map(x=>x.patchId)).size,values.length)
 assert.equal(new Set(values.map(x=>x.route)).size,values.length)
 assert.equal(assertSplitPluginCompatibility('testing'),true)
})
test('new plugins refuse to co-load with legacy monolith before registration',()=>{
 assert.throws(()=>assertSplitPluginCompatibility('deployment',{enabledPackages:['dsh-plugin-poctest']}),/停用旧插件/)
 assert.throws(()=>assertSplitPluginCompatibility('testing',{enabledPackages:['dsh-plugin-poctest']}),/停用旧插件/)
 assert.equal(assertSplitPluginCompatibility('legacy',{enabledPackages:['dsh-plugin-poctest']}),true)
})
