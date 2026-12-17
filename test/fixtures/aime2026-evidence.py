import json
from pathlib import Path
import runpy
import sys
import hashlib
from types import SimpleNamespace
from unittest.mock import patch

worker=runpy.run_path(str(Path(__file__).resolve().parents[2]/'packages/testing/dsh/evaluation-worker.py'))
G=worker['run'].__globals__
root=Path(sys.argv[1]).resolve();root.mkdir(parents=True,exist_ok=True)
pinned=b'pinned template bytes';template=root/'template.py';template.write_bytes(pinned)
G['AIME2026_CONFIG_SHA256']=hashlib.sha256(pinned).hexdigest();G['AIME2026_CONFIG_GIT_BLOB']='b'*40
with patch.object(G['subprocess'],'run',return_value=SimpleNamespace(returncode=0,stdout=b'b'*40)):
  known=worker['aime2026_template'](template)
mutated=root/'mutated.py';mutated.write_bytes(b'modified template bytes')
G['AIME2026_CONFIG_SHA256']=hashlib.sha256(pinned).hexdigest()
with patch.object(G['subprocess'],'run',return_value=SimpleNamespace(returncode=0,stdout=b'c'*40)):
  bad=worker['aime2026_template'](mutated)
rows=[json.dumps({'id':i,'problem':f'Q{i}','answer':i%100}) for i in range(1,31)]
rows[-1]+=' '*(13101-(sum(len(x.encode()) for x in rows)+len(rows)-1));raw='\n'.join(rows).encode()
G['AIME2026_SHA256']=hashlib.sha256(raw).hexdigest();split=worker['aime2026_split'](raw)
wrong=worker['aime2026_evidence'](root,[{'metric':'accuracy','dataset':'aime2024','source':'outputs/a/results/x.json','value':80}],split)
print(json.dumps({'result':{'knownTemplate':known,'badTemplate':bad,'splitCount':len(split),'wrongDataset':wrong}}))
