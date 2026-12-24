import test from 'node:test'
import assert from 'node:assert/strict'
import {promisify} from 'node:util'
import {spawnSync} from 'node:child_process'
import yauzl from 'yauzl'
import {SaxesParser} from 'saxes'
import {makeXlsx} from '../packages/testing/src/client/delivery-xlsx.ts'

const readZip=promisify(yauzl.fromBuffer)
async function entries(bytes){
  const zip=await readZip(Buffer.from(bytes),{lazyEntries:true}),result={}
  try{
    for await(const item of zip.eachEntry()){
      const stream=await promisify(zip.openReadStream.bind(zip))(item),chunks=[]
      for await(const chunk of stream)chunks.push(chunk)
      result[item.fileName]=Buffer.concat(chunks).toString('utf8')
    }
  }finally{zip.close()}
  return result
}

test('creates a valid macro-free workbook with escaped literal values and report sheets',async()=>{
  const report={title:'测试报告 <2026>',subtitle:'脱敏 & 交付',generated:'2026-12-19 UTC',summary:['本地生成'],footnotes:['不含路径'],sections:[
    {heading:'精度验收 1 · GSM8K',notes:['门槛 ≥ 80%'],tables:[{headers:['指标','结果'],rows:[['准确率','85%'],['吞吐','73.12'],['备注','=1+1'],['输入','<script>&"\'']]}]},
    {heading:'精度验收 1 · GSM8K',notes:[],tables:[]},
  ]}
  const files=await entries(makeXlsx(report))
  assert.deepEqual([...files['xl/workbook.xml'].matchAll(/<sheet name="([^"]+)"/g)].map(match=>match[1]),
    ['测试报告'])
  const sheet=files['xl/worksheets/sheet1.xml']
  assert.match(sheet,/本地生成/)
  assert.match(sheet,/<c r="A7" s="3" t="inlineStr">/)
  assert.match(sheet,/<c r="A9" s="4" t="inlineStr">/)
  assert.match(sheet,/<c r="B9" s="4" t="n">/)
  assert.equal(files['xl/styles.xml'].match(/style="thin"/g).length,4)
  assert.equal(files['xl/styles.xml'].match(/applyBorder="1"/g).length,2)
  assert.equal(files['xl/worksheets/sheet1.xml'].match(/精度验收 1/g).length,2)
  assert.equal(files['xl/worksheets/sheet2.xml'],undefined)
  for(const content of Object.values(files))new SaxesParser().write(content).close()
  assert.match(files['xl/worksheets/sheet1.xml'],/&lt;script&gt;&amp;&quot;&apos;/)
  assert.match(files['xl/worksheets/sheet1.xml'],/state="frozen"/)
  assert.match(files['xl/worksheets/sheet1.xml'],/t="n"><v>73.12<\/v>/)
  assert.match(files['xl/worksheets/sheet1.xml'],/xml:space="preserve">=1\+1</)
  assert.doesNotMatch(Object.values(files).join(''),/<script>|<f>|vbaProject/)
})

test('openpyxl reads both accuracy results and treats formula-like text literally',{skip:!process.env.DSH_OFFICE_PYTHON},()=>{
  const workbook=makeXlsx({title:'测试报告',subtitle:'脱敏交付',generated:'2026-12-19 UTC',summary:[],footnotes:[],sections:[{
    heading:'运行总览',notes:[],tables:[{headers:['序号','模型','类型','数据集','状态','证据指标','绑定用例'],rows:[
      ['1','M1','精度测试','GSM8K','已完成','85%','=1+1'],['2','M1','精度测试','GSM8K','已完成','92%','通过 1']]}]}]})
  const script=`import sys
from io import BytesIO
from openpyxl import load_workbook
w = load_workbook(BytesIO(sys.stdin.buffer.read()))
assert len(w.sheetnames) == 1
s = w.worksheets[0]
assert s.max_column == 7
for row in s.iter_rows(min_row=5,max_row=7):
    for cell in row:
        assert all(getattr(cell.border,side).style == 'thin' for side in ('left','right','top','bottom'))
for ref in ['A1','A2','A3','A4']:
    assert not s[ref].border.left.style
assert s['A6'].data_type == 'n' and s['A6'].value == 1
assert [s['F6'].value, s['F7'].value] == ['85%', '92%']
assert s['G6'].value == '=1+1' and s['G6'].data_type == 's'`
  const check=spawnSync(process.env.DSH_OFFICE_PYTHON,['-B','-X','utf8','-c',script],{input:workbook,encoding:'utf8',timeout:15000})
  assert.equal(check.status,0,check.error?.message??check.stderr)
})
