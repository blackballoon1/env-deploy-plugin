"""Offline tests only. Fake streams, clocks, counters and in-process transports."""
import io
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

W = runpy.run_path(str(Path(__file__).resolve().parents[1]/'packages/testing/dsh/fixed-prefix-worker.py'))
G = W['run'].__globals__
P = dict(mode='fixed_prefix',inputTokens=20,outputTokens=3,concurrency=3,multiPrefixes=2,numPrompts=5)
CONFIG = """from ais_bench.benchmark.models import VLLMCustomAPIChat
models = [dict(type=VLLMCustomAPIChat,attr='service',path={path!r},model='demo',stream=True,
url='https://internal:9000/v1/chat/completions',api_key='not-for-logging',trust_remote_code=False)]
"""


class Response(io.BytesIO):
    status = 200
    def getheader(self, *_): return 'text/event-stream; charset=utf-8'


def packets():
    def ev(choices,usage=None):
        return dict(id='cmpl-123', model='demo',choices=choices,usage=usage)
    def text(t,r=None): return [dict(index=0,text=t,finish_reason=r)]
    return [ev(text('')),ev(text('hello')),ev(text(' there')),ev(text('','length')),
            ev([],dict(prompt_tokens=20,completion_tokens=3,total_tokens=23,prompt_tokens_details={'cached_tokens':12})),'[DONE]']


def parse(items,status=200):
    raw = b''.join(b'data: '+(i.encode() if isinstance(i,str) else json.dumps(i).encode())+b'\n\n' for i in items)
    response = Response(raw); response.status=status
    return W['stream'](response,'demo',0,iter(i*1000000 for i in range(1,40)).__next__)


class FixedPrefix(unittest.TestCase):
    def test_fixed_without_tokenizers(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(sys.modules, tokenizers=None):
            directory = Path(folder)
            def read(kind, vocab, excluded):
                data = dict(model=dict(type=kind, vocab=vocab), added_tokens=[dict(id=i) for i in excluded])
                (directory / 'tokenizer.json').write_text(json.dumps(data))
                return W['vocab_ids'](directory)
            for kind in ('BPE', 'WordPiece', 'WordLevel'):
                self.assertEqual(read(kind, {'a':7, 'b':2, 'c':0}, [2, 9]), [0, 7])
            self.assertEqual(read('Unigram', [['a', -1], ['b', -2.5]], [0]), [1])
            for vocab in ({'a':True}, {'a':-1}, {'a':2**31}, {'a':1,'b':1}, []):
                with self.assertRaises(ValueError):
                    read('BPE', vocab, [])
            with self.assertRaises(ValueError):
                read('unknown', {'a':1}, [])

    def test_insufficient_vocab_stops_before_service_probe(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(sys.modules, tokenizers=None):
            root = Path(folder)
            cfg = root/'ais_bench/benchmark/configs/models/demo.py'
            cfg.parent.mkdir(parents=True)
            cfg.write_text(CONFIG.format(path=folder))
            (root/'tokenizer.json').write_text(json.dumps(dict(model=dict(type='BPE', vocab={'a':0}))))
            args = dict(cwd=folder, modelConfig='demo', performance=P, runId='00000000-0000-4000-8000-000000000001')
            with patch.dict(G, emit=lambda _:None), patch.dict(G, context_limit=unittest.mock.Mock()):
                self.assertEqual(W['run'](args), {'failure':'fixed-tokenizer'})
                G['context_limit'].assert_not_called()

    def test_load_guards(self):
        W['validate_load'](P)
        for mod in [dict(inputTokens=True),dict(inputTokens=8),dict(outputTokens=4097),dict(multiPrefixes=3),dict(numPrompts=2),
                    dict(concurrency=33),dict(cardCount=8),dict(cardCountSource='guess'),dict(url='http://localhost'),
                    dict(inputTokens=262144,numPrompts=100)]:
            with self.subTest(mod=mod), self.assertRaises(ValueError): W['validate_load']({**P, **mod})

    def test_ramp_guards_and_artifacts(self):
        p = dict(P,ramp=True,slaTtftMs=1,slaTpotMs=1)
        self.assertEqual(W['ramp_levels'](3),[1,2,3]); W['validate_load'](p)
        for patch_ in [dict(ramp=False),dict(slaTtftMs=float('inf')),dict(slaTpotMs=True),dict(outputTokens=1),dict(numPrompts=100),dict(concurrency=2,numPrompts=44,inputTokens=120000)]:
            with self.assertRaises(ValueError): W['validate_load']({**p,**patch_})
        spec = dict(runId='demo',modelConfig='test',maxModelLen=1000,configSha256='a'*64)
        for outcome,expected in [('pass',[1,2,3]),('sla',[1,2]),('warmup',[1,2])]:
            with tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp)
                def request(spec,ids,out):
                    second=(root/'level-2').exists(); first=2_000_000 if outcome=='sla' and second else 1_000_000
                    if outcome=='warmup' and second and out==1: raise ValueError()
                    return dict(promptTokens=len(ids),completionTokens=out,cachedTokens=None,startNs=0,firstNs=first,lastNs=first,doneNs=first+1)
                with patch.dict(G,request=request,counters=lambda spec:None), patch.object(G['time'],'monotonic_ns',side_effect=range(1,100)):
                    r=W['ramp_benchmark'](spec,list(range(200)),p,root)
                ev=r['rampEvidence'];self.assertEqual([e['concurrency'] for e in ev['levels']],expected)
                self.assertEqual(ev,json.loads((root/'summary.json').read_bytes()))
                for e in ev['levels']:
                    level=root/('level-%d'%e['concurrency']); self.assertEqual(json.loads((level/'summary.json').read_bytes()),e)
                    self.assertTrue((level/'requests.jsonl').stat().st_size)
                if outcome=='warmup':self.assertEqual(r['failure'],'fixed-prefix-warmup')
                else:self.assertEqual([len(e['groups']) for e in ev['levels']],[3]*len(expected))
                with self.assertRaises(FileExistsError):W['ramp_benchmark'](spec,list(range(200)),p,root)

    def test_config_is_static_endpoint_and_tokenizer_are_admin_selected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve(); cfg=root/'ais_bench/benchmark/configs/models/demo.py'; cfg.parent.mkdir(parents=True)
            text=CONFIG.format(path=str(root)); cfg.write_text(text)
            self.assertEqual(W['model_spec'](root,'demo')['url'].hostname, 'internal')
            for bad in [text+"open('unexpected','w')\n",text.replace('False','True'),text.replace("'demo'",'getattr()'),
                        text.replace('/v1/chat/completions','/arbitrary'),text.replace('internal:', 'user:secret@internal:'),
                        text.replace("'service'","'script'"),text.replace(str(root).replace('\\','\\\\'),'relative')]:
                cfg.write_text(bad)
                with self.subTest(bad=bad),self.assertRaises(ValueError): W['model_spec'](root,'demo')

    def test_context_preflight_get_only_with_exact_model_and_integer_limit(self):
        class Conn:
            def request(self,method,path,headers):
                assert method == 'GET' and path == '/v1/models'
            def getresponse(self):return Response(json.dumps({'data':models}).encode())
            def close(self):pass
        with patch.dict(G,connect=lambda *a:Conn()):
            for models in [[],[{'id':'other','max_model_len':100}], [{'id':'demo'}], [{'id':'demo','max_model_len':'100'}],
                           [{'id':'demo','max_model_len':22}], [{'id':'demo','max_model_len':100}]*2]:
                with self.subTest(models=models), self.assertRaises(ValueError):W['context_limit']({'model':'demo','key':''},23)
            models=[{'id':'demo','max_model_len':23}]
            self.assertEqual(W['context_limit']({'model':'demo','key':''},23),23)

    def test_shapes_warmups_and_group_isolation(self):
        gen=W['Prompts'](list(range(800)),P); heads=set()
        for k in [0,1,2]:
            warms,prefixes,f=gen.group(k); prompts=[f(i) for i in range(5)]
            self.assertEqual(len(warms),k)
            self.assertTrue(all(len(x)==20 for x in warms+prompts)); self.assertEqual(len({tuple(x) for x in warms+prompts}),5+k)
            new={x[0] for x in prompts}; self.assertEqual(len(new),k or 5); self.assertTrue(new.isdisjoint(heads)); heads |= new
            if k:
                self.assertEqual([x[:18] for x in warms],prefixes)
                self.assertEqual([x[:18] for x in prompts],[prefixes[j%k] for j in range(5)])
                self.assertEqual(len({x[18] for x in warms+prompts}),k+5)

    def test_ignores_empty_sse_for_ttft_tpot_and_requires_final_usage(self):
        r=parse(packets()); self.assertEqual((r['firstNs'],r['lastNs'],r['doneNs']),(3000000,5000000,11000000))
        self.assertEqual((r['promptTokens'],r['completionTokens'],r['cachedTokens']),(20,3,12))
        for mutator in [lambda a:a[:-1], lambda a:a[:-2]+a[-1:], lambda a:[dict(a[0],model='other')]+a[1:],
                        lambda a:a[:4]+[dict(a[4],usage=dict(a[4]['usage'],completion_tokens=True))]+a[5:],
                        lambda a:a[:4]+[dict(a[4],usage=dict(a[4]['usage'],prompt_tokens_details={'cached_tokens':21}))]+a[5:],
                        lambda a:a[:3]+a[4:],lambda a:a[:5]+[a[4]]+a[5:]]:
            with self.assertRaises(ValueError): parse(mutator(packets()))
        with self.assertRaises(ValueError): parse(packets(),302)

    def test_exact_ids_and_settings_sent_to_completions_only(self):
        sent=[]
        class Conn:
            def request(self,*args): sent.append(args)
            def getresponse(self): return Response()
            def close(self): pass
        with patch.dict(G,connect=lambda *a:Conn(),stream=lambda *a:'ok'):
            self.assertEqual(W['request']({'model':'demo','key':'k'},[100,5,4],9),'ok')
        method,path,body,h=sent[0]; self.assertEqual((method,path),('POST','/v1/completions'))
        b=json.loads(body); self.assertEqual(b['prompt'],[100,5,4]); self.assertFalse(b['add_special_tokens']); self.assertTrue(b['ignore_eos'])
        self.assertEqual(b['max_tokens'],9); self.assertTrue(b['stream'] and b['stream_options']['include_usage']); self.assertNotIn('messages',b)

    def test_quantiles_cache_and_per_card_derive_only_from_measured_tokens(self):
        rows=[dict(success=True,promptTokens=20,completionTokens=3,cachedTokens=i,firstNs=i*10**6,lastNs=(i+2)*10**6,startNs=0) for i in range(1,6)]
        g=W['summarize'](dict(P,cardCount=3),'single',1,rows,10,1_000_000_010)
        for k,v in dict(ttftMeanMs=3,ttftP95Ms=5,tpotMeanMs=1,tpotP95Ms=1,cacheHitRate=.15,
                        outputTokensPerSecond=15,logicalTokensPerSecond=115,requestsPerSecond=5,outputTokensPerSecondPerCard=5).items(): self.assertEqual(g[k],v,k)
        rows[0]['cachedTokens']=None
        for r in rows:r['completionTokens']=1
        g=W['summarize'](P,'single',1,rows,1,100)
        self.assertIsNone(g['cacheHitRate']); self.assertIsNone(g['tpotP95Ms']); self.assertIsNone(g['outputTokensPerSecondPerCard']); self.assertEqual(g['outputMatchRatio'],0)

    def test_global_cache_deltas_never_prove_attribution(self):
        a={('vllm:prefix_cache_queries_total','{id="a"}'):2,('vllm:prefix_cache_hits_total','{id="a"}'):1}
        b={k:v*2 for k,v in a.items()}; self.assertEqual(W['counter_delta'](a,b),dict(queries=2,hits=1,scope='service-global-unattributed'))
        for invalid in [None,{},dict(b,extra=1),{k:0 for k in b}]: self.assertIsNone(W['counter_delta'](a,invalid))

    def test_all_groups_private_artifacts_and_partial_failure(self):
        for wrong in ['none','length','stream','warmup']:
            calls=[]
            def request(spec,ids,out):
                calls.append((ids,out))
                if wrong=='stream' or (wrong=='warmup' and out==1):raise ValueError('not-for-logging')
                return dict(promptTokens=len(ids),completionTokens=out-(wrong=='length'),cachedTokens=None,
                            startNs=1,firstNs=2,lastNs=3,doneNs=4)
            with tempfile.TemporaryDirectory() as tmp,patch.dict(G,request=request,counters=lambda spec:None), patch.object(G['time'],'monotonic_ns',side_effect=range(1,100)):
                root=Path(tmp); result=W['benchmark']({'configSha256':'a'*64,'maxModelLen':1024,'runId':'mock','modelConfig':'demo'},list(range(100)),P,root)
                groups=result['performanceEvidence']['groups']; details=(root/'requests.jsonl').read_bytes()
                self.assertNotIn(b'not-for-logging',details); self.assertNotIn(b'"prompt":',details)
                rows=[json.loads(x) for x in details.splitlines()]
                if wrong=='none':
                    self.assertNotIn('failure',result); self.assertEqual(len(calls),18)
                    self.assertEqual(sum(r['warmup'] for r in rows),3)
                    self.assertEqual([g['warmupRequests'] for g in groups],[0,1,2]); self.assertEqual([g['successful'] for g in groups],[5]*3)
                    self.assertEqual([g['completionTokens'] for g in groups],[15]*3)
                    self.assertEqual(json.loads((root/'summary.json').read_bytes()),result['performanceEvidence'])
                else:
                    self.assertIn('failure',result); self.assertLess(len(calls),18)
                    self.assertEqual(groups[0]['failed'],5 if wrong=='stream' else 0)


if __name__ == '__main__': unittest.main()
