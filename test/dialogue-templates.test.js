import test from 'node:test'
import assert from 'node:assert/strict'
import {contextDraft,acceptanceDraft} from '../src/client/dialogue-templates.ts'
const context={model:'glm5.3',machine:'192.0.2.8:2222',performanceDataset:'textvqa',accuracyDataset:'aime2024',concurrency:2,numPrompts:8,password:'do-not-disclose'}
test('all four templates use display context only and leave execution pending',()=>{
  for(const kind of ['deploy','accuracy','performance','image']){const draft=contextDraft(kind,context);assert.match(draft,/glm5\.3/);assert.match(draft,/192\.0\.2\.8:2222/);assert.doesNotMatch(draft,/do-not-disclose/)}
  const deploy=contextDraft('deploy',context);for(const token of ['1P1D 分离','v0.30.0','/tmp/poc/model','/tmp/poc/script','docker 容器挂载在 /tmp/poc 下','机器信息如下：192.0.2.8:2222','只预览'])assert.ok(deploy.includes(token),token)
  assert.match(contextDraft('accuracy',context),/我要在 192\.0\.2\.8:2222 机器下，在 AIME 2024 数据集上对 glm5.3 做精度测试，机器信息账密如下：〔主机、账号、密码〕$/)
  assert.match(contextDraft('performance',context),/我要在 192\.0\.2\.8:2222 机器下，在 GSM8K 数据集上对 glm5.3 做性能文本测试，并发数：2，请求数：8，机器信息账密如下：〔主机、账号、密码〕$/)
  assert.match(contextDraft('image',context),/我要在 192\.0\.2\.8:2222 机器下，在 TextVQA 数据集上对 glm5.3 做性能图文测试，并发数：2，请求数：8，机器信息账密如下：〔主机、账号、密码〕$/)
  // 图文只能落在 TextVQA：即使表单里选了文本性能数据集，草稿也不能变成“AIME 图文”。
  assert.doesNotMatch(contextDraft('image',{...context,performanceDataset:'aime2024'}),/AIME|aime/)
  assert.match(contextDraft('deploy',{machine:'ssh-user@host',model:'user:secret@host'}),/部署 〔模型 ID〕 1P1D 分离，版本采用 v0\.30\.0/);assert.match(contextDraft('deploy',{machine:'ssh-user@host'}),/机器信息如下：〔IP:端口〕/);assert.match(contextDraft('performance',{concurrency:65,numPrompts:1300}),/〔并发〕/)
  assert.match(contextDraft('image',{performanceDataset:'aime2024'}),/TextVQA 数据集上对 〔模型 ID〕 做性能图文测试/)
  assert.match(contextDraft('accuracy',{accuracyDataset:'aime2026'}),/AIME 2026 数据集上对 〔模型 ID〕 做精度测试/)
})
test('acceptance prefers the row load, retains selected model and never invents a threshold',()=>{
  const row={id:'P-22',performanceRule:{dataset:'gsm8k',inputLength:'natural',concurrency:8,numPrompts:128,metrics:['ttft_p95'],thresholds:[{metric:'ttft_p95',op:'<=',value:500}],modelConfig:'winch_qwen38_chat'}}
  const draft=acceptanceDraft(row,context,'qwen38');for(const token of ['P-22','glm5.3','原规则限定模型 qwen38','192.0.2.8:2222','GSM8K','并发上限 8','正式请求数 128','ttft_p95 <= 500 ms'])assert.ok(draft.includes(token));assert.doesNotMatch(draft,/winch_|do-not-disclose/)
  const unmapped=acceptanceDraft({id:'P-23'},context);assert.match(unmapped,/正式请求数 8/);assert.match(unmapped,/阈值：〔/)
})
