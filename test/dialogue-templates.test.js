import test from 'node:test'
import assert from 'node:assert/strict'
import {contextDraft,acceptanceDraft} from '../packages/testing/src/client/dialogue-templates.ts'
const context={model:'glm5.3',machine:'192.0.2.8:2222',performanceDataset:'textvqa',accuracyDataset:'aime2024',concurrency:2,numPrompts:8,password:'do-not-disclose'}
test('all templates use display context only and leave execution pending',()=>{
  for(const kind of ['deploy','accuracy','performance','fixedPrefix','image']){const draft=contextDraft(kind,context);assert.match(draft,/glm5\.3/);assert.match(draft,/192\.0\.2\.8:2222/);assert.doesNotMatch(draft,/do-not-disclose/)}
  const deploy=contextDraft('deploy',context);for(const token of ['1P1D 分离','v0.30.0','/tmp/poc/model','/tmp/poc/script','docker 容器挂载在 /tmp/poc 下','机器信息如下：192.0.2.8:2222','只预览'])assert.ok(deploy.includes(token),token)
  assert.match(contextDraft('accuracy',context),/我要在 192\.0\.2\.8:2222 机器下，在 AIME 2024 数据集上对 glm5.3 做精度测试。先预览，等我确认再执行。提交后只回复一次.*不轮询、不重复提交。机器信息账密如下：〔主机、账号、密码〕$/)
  assert.match(contextDraft('performance',context),/我要在 192\.0\.2\.8:2222 机器下，在 TextVQA 真实数据集上对 glm5.3 做性能图文测试，并发数：2，请求数：8。.*先预览计划/)
  assert.match(contextDraft('image',context),/我要在 192\.0\.2\.8:2222 机器下，在 TextVQA 真实数据集上对 glm5.3 做性能图文测试，并发数：2，请求数：8。.*先预览计划/)
  // 图文只能落在 TextVQA：即使表单里选了文本性能数据集，草稿也不能变成“AIME 图文”。
  assert.doesNotMatch(contextDraft('image',{...context,performanceDataset:'aime2024'}),/AIME|aime/)
  assert.match(contextDraft('deploy',{machine:'ssh-user@host',model:'user:secret@host'}),/部署 〔模型 ID〕 1P1D 分离，版本采用 v0\.30\.0/);assert.match(contextDraft('deploy',{machine:'ssh-user@host'}),/机器信息如下：〔IP:端口〕/);assert.match(contextDraft('performance',{concurrency:65,numPrompts:1300}),/〔并发〕/)
  assert.match(contextDraft('image',{performanceDataset:'aime2024'}),/TextVQA 真实数据集上对 〔模型 ID〕 做性能图文测试/)
  assert.match(contextDraft('accuracy',{accuracyDataset:'aime2026'}),/AIME 2026 数据集上对 〔模型 ID〕 做精度测试/)
})
test('acceptance prefers the row load, retains selected model and never invents a threshold',()=>{
  const row={id:'P-22',performanceRule:{dataset:'gsm8k',inputLength:'natural',concurrency:8,numPrompts:128,metrics:['ttft_p95'],thresholds:[{metric:'ttft_p95',op:'<=',value:500}],modelConfig:'winch_qwen38_chat'}}
  const draft=acceptanceDraft(row,context,'qwen38');for(const token of ['P-22','glm5.3','原规则限定模型 qwen38','192.0.2.8:2222','GSM8K','并发上限 8','正式请求数 128','ttft_p95 <= 500 ms'])assert.ok(draft.includes(token));assert.doesNotMatch(draft,/winch_|do-not-disclose/)
  const unmapped=acceptanceDraft({id:'P-23'},context);assert.match(unmapped,/正式请求数 8/);assert.match(unmapped,/阈值：〔/)
})

test('fixed-prefix draft retains independent user edits and only confirmed card counts',()=>{
  const fixedPrefix={inputTokens:8192,outputTokens:256,multiPrefixes:4,concurrency:3,numPrompts:12}
  const draft=contextDraft('fixedPrefix',{...context,fixedPrefix})
  for(const phrase of ['8192 token','256 token','4 个','每组并发上限 3','每组正式请求数 12','未核实物理卡数','零流量计划','不计入用例覆盖','待我确认'])assert.ok(draft.includes(phrase),phrase)
  assert.doesNotMatch(draft,/TextVQA|GSM8K|do-not-disclose/)
  assert.match(contextDraft('fixedPrefix',{fixedPrefix:{...fixedPrefix,confirmedCards:2}}),/已核实物理卡数 2/)
  assert.match(contextDraft('fixedPrefix',{fixedPrefix:{...fixedPrefix,numPrompts:3}}),/〔每组请求数〕/)
  assert.match(contextDraft('fixedPrefix',{}),/每条输入 131072 token，目标输出 1024 token/)
  const ramp={...fixedPrefix,ramp:true,slaTtftMs:700,slaTpotMs:11.5}
  const rampDraft=contextDraft('fixedPrefix',{...context,fixedPrefix:ramp})
  for(const text of ['SLA 并发爬升','并发上限 3','每档每组正式请求数 12','平均 TTFT ≤ 700 ms','平均 TPOT ≤ 11.5 ms/token','零失败','首个违约档','全程正式和预热请求数上限','最高已测档位'])assert.ok(rampDraft.includes(text),text)
  assert.doesNotMatch(draft,/SLA/);assert.doesNotMatch(contextDraft('performance',{...context,fixedPrefix:ramp}),/SLA|fixed_prefix/)
  assert.match(contextDraft('fixedPrefix',{fixedPrefix:{...ramp,slaTtftMs:0,outputTokens:1}}),/目标输出 〔输出长度〕.*TTFT ≤ 〔阈值〕/)
  const natural=contextDraft('performance',{...context,performanceDataset:'aime2024',fixedPrefix})
  assert.match(natural,/AIME 2024 真实数据集.*并发数：2，请求数：8/);assert.doesNotMatch(natural,/8192|fixed_prefix/)
})

test('POC progress is read-only and case-specific prefix drafts ignore unrelated loads',()=>{
  assert.match(contextDraft('cases',context),/自动化能力.*只查询.*不发起测试/)
  const rule={performanceMode:'fixed_prefix',scenario:'multi',multiPrefixes:3,inputTokens:4096,outputTokens:64,concurrency:4,numPrompts:8,metrics:['highestPassingConcurrency'],ramp:true,slaTtftMs:123,slaTpotMs:25,thresholds:[{metric:'highestPassingConcurrency',op:'>=',value:4}]}
  const draft=acceptanceDraft({id:'POC-19',performanceRule:rule},context)
  for(const phrase of ['POC-19','4096 token','多前缀','3 个','平均 TTFT ≤ 123','最高已测档位','highestPassingConcurrency >= 4','零流量计划'])assert.ok(draft.includes(phrase),phrase)
  assert.doesNotMatch(draft,/TextVQA|do-not-disclose/)
})
