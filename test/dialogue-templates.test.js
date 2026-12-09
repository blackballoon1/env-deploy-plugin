import test from 'node:test'
import assert from 'node:assert/strict'
import {contextDraft,acceptanceDraft} from '../src/client/dialogue-templates.ts'
const context={model:'glm5.3',machine:'192.0.2.8:2222',performanceDataset:'textvqa',accuracyDataset:'aime2024',concurrency:2,numPrompts:8,password:'do-not-disclose'}
test('all four templates use display context only and leave execution pending',()=>{
  for(const kind of ['deploy','accuracy','performance','image']){const draft=contextDraft(kind,context);assert.match(draft,/glm5\.3/);assert.match(draft,/192\.0\.2\.8:2222/);assert.match(draft,/预览/);assert.doesNotMatch(draft,/do-not-disclose/)}
  assert.match(contextDraft('performance',context),/GSM8K 纯文本/);assert.match(contextDraft('image',context),/TextVQA 图文/);assert.match(contextDraft('accuracy',context),/AIME 2024/)
  assert.match(contextDraft('deploy',{machine:'ssh-user@host',model:'user:secret@host'}),/〔IP:端口〕 上部署 〔模型 ID〕/);assert.match(contextDraft('performance',{concurrency:65,numPrompts:1300}),/〔并发〕/)
})
test('acceptance prefers the row load, retains selected model and never invents a threshold',()=>{
  const row={id:'P-22',performanceRule:{dataset:'gsm8k',inputLength:'natural',concurrency:8,numPrompts:128,metrics:['ttft_p95'],thresholds:[{metric:'ttft_p95',op:'<=',value:500}],modelConfig:'winch_qwen38_chat'}}
  const draft=acceptanceDraft(row,context,'qwen38');for(const token of ['P-22','glm5.3','原规则限定模型 qwen38','192.0.2.8:2222','GSM8K','并发上限 8','正式请求数 128','ttft_p95 <= 500 ms'])assert.ok(draft.includes(token));assert.doesNotMatch(draft,/winch_|do-not-disclose/)
  const unmapped=acceptanceDraft({id:'P-23'},context);assert.match(unmapped,/正式请求数 8/);assert.match(unmapped,/阈值：〔/)
})
