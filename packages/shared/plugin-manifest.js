export const pluginDefinitions = Object.freeze({
  legacy: Object.freeze({
    packageName: 'dsh-plugin-poctest', patchId: 'poctest', route: '/model-deployment', loaderId: 'dsh-plugin-poctest', localeNamespace: 'modelDeployment',
    skillNames: Object.freeze(['vllm-ascend-deployment', 'vllm-ascend-log-diagnosis', 'vllm-ascend-test-execution']),
  }),
  deployment: Object.freeze({
    packageName: 'dsh-plugin-ascend-deploy', patchId: 'ascend-deploy',
    route: '/ascend-deploy', loaderId: 'dsh-plugin-ascend-deploy', localeNamespace: 'ascendDeploy',
    skillNames: Object.freeze(['vllm-ascend-deployment', 'vllm-ascend-log-diagnosis', 'huawei-cloud-modelarts-vllm-ascend-model-deploy']),
  }),
  testing: Object.freeze({
    packageName: 'dsh-plugin-ascend-test', patchId: 'ascend-test',
    route: '/model-testing', loaderId: 'dsh-plugin-ascend-test', localeNamespace: 'ascendTest',
    skillNames: Object.freeze(['vllm-ascend-test-execution', 'llm-serving-perf', 'bare-metal-soak']),
  }),
})

export function assertSplitPluginCompatibility(plugin, {enabledPackages=[]}={}) {
  const selected=typeof plugin==='string'?pluginDefinitions[plugin]:plugin
  if(!selected?.packageName||!selected.patchId||!selected.route||!selected.loaderId)throw new Error('插件定义不完整。')
  if(!Array.isArray(enabledPackages)||enabledPackages.some(name=>typeof name!=='string'))throw new Error('已启用插件清单无效。')
  const legacy = enabledPackages.map(name => name.trim()).find(name =>
    name === pluginDefinitions.legacy.packageName || name === 'dsh-plugin-model-deployment')
  if (legacy && selected.packageName !== pluginDefinitions.legacy.packageName) {
    throw new Error(`检测到旧版插件 ${legacy}。请先停用旧插件并保留数据目录，再启用拆分后的插件。`)
  }
  return true
}
