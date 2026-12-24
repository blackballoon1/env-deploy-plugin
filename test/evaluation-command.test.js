import test from 'node:test'
import assert from 'node:assert/strict'
import {commandInputs,evaluationCommand} from '../packages/testing/dsh/domain/evaluation-command.js'
import {schedule,suiteLoad} from '../packages/testing/dsh/domain/evalscope-suite.js'

const id='5d60ea1d-ba38-40ed-b052-57a22c748c2b'
const performance=suiteLoad({serviceUrl:'http://10.0.0.8:8000',strategy:'fixed',levels:[64],scenario:'none',
  source:'gsm8k',lengths:[512],weights:[100],output:20,thinking:false,exact:true})
const run={runId:id,engine:'evalscope',dataset:'evalscope_suite',modelConfig:'/models',performance}
const formal=schedule(performance).next().value

test('a CLI view represents one actual SDK invocation and never copies arbitrary worker arguments',()=>{
  const commandInputs={0:{maxPromptLength:912,thinkingKey:'enable_thinking',
    api_key:'private',url:'https://user:private@example.org',extra_args:{retry:999}}}
  const result=evaluationCommand({...run,commandInputs},formal)
  assert.deepEqual(result.missing,[])
  assert.ok(result.text.startsWith('evalscope perf \\\n  --model /models'))
  for(const arg of ['--url http://10.0.0.8:8000/v1/chat/completions','--parallel 64','--number 256','--max-tokens 20',
    '--warmup-num 64','--max-prompt-length 912','"enable_thinking":false','"ignore_eos":true',
    '--dataset-path /tmp/dsh-evalscope-'+id+'/stage-000/input.txt'])assert.ok(result.text.includes(arg),arg)
  assert.doesNotMatch(result.text,/private|api-key|retry|tokenizer-path|--rate/)
  const legacy=suiteLoad(performance.suite,false)
  const warm=schedule(legacy).next().value
  const earlier=evaluationCommand({...run,performance:legacy,commandInputs},warm).text
  assert.match(earlier,/--number 64 /)
  assert.match(earlier,/stage-000\/input.txt/)
  assert.match(earlier,/--warmup-num 0 /)
})

test('legacy data has explicit placeholders and invalid shell values cannot enter the command',()=>{
  const result=evaluationCommand(run,formal)
  assert.deepEqual(result.missing,['MAX_PROMPT_LENGTH','EXTRA_ARGS'])
  assert.ok(result.text.includes('"${MAX_PROMPT_LENGTH:?}"'))
  assert.deepEqual(commandInputs({model:'bad;cmd',url:'http://localhost/v1/chat/completions?token=private',maxPromptLength:-1,thinkingKey:'other',api_key:'private'}),{})
  assert.equal(evaluationCommand({...run,runId:'bad'},formal),null)
  assert.equal(evaluationCommand(run,{...formal,c:'64;id'}),null)
})

test('mapped EvalScope and AISBench commands display the appropriate input source',()=>{
  const saved={runId:id,engine:'evalscope',dataset:'evalscope_prompt',modelConfig:'alias',performance:{concurrency:2,numPrompts:5},
    commandInputs:{0:{model:'actual',url:'http://localhost:8000/v1/chat/completions'}}}
  const prompt=evaluationCommand(saved).text
  assert.match(prompt,/--model actual /)
  assert.match(prompt,/--prompt 'Explain how a rainbow/)
  assert.doesNotMatch(prompt,/alias|input.txt/)
  assert.match(evaluationCommand({...saved,dataset:'evalscope_aime2024'}).text,/questions.txt/)
  const bench={runId:id,engine:'aisbench',modelConfig:'demo',dataset:'gsm8k'}
  assert.match(evaluationCommand(bench).text,/--datasets gsm8k_gen_0_shot_cot_chat_prompt /)
  assert.match(evaluationCommand({...bench,performance:saved.performance}).text,/--num-prompts 5 /)
})
