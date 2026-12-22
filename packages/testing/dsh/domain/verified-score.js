const verifiedSplits = new Map([
  ['gsm8k', {count:1319, key:'splitBlob', digest:'e4c2ff4942b9a78bd74f04141224c11e28d12dc9', config:'gsm8k_gen_0_shot_cot_chat_prompt', label:'GSM8K test'}],
  ['aime2024', {count:30, key:'splitSha256', digest:'9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507', config:'aime2024_gen_0_shot_chat_prompt', label:'AIME 2024'}],
  ['aime2026', {count:30, key:'splitSha256', digest:'52822957957a3f577d1e9706c36a66a8108a3f99b6aff424cfb72dff0094a9ee', config:'aime2026_gen_0_shot_chat_prompt', label:'AIME 2026'}],
])
export const verifiedSplitLabel = dataset => verifiedSplits.get(dataset)?.label
export const verifiedSplitCount = dataset => verifiedSplits.get(dataset)?.count
// Only datasets with a pinned split and a per-sample verifier can contribute coverage.
export function verifiedScore(dataset, metrics, ev) {
  const split = verifiedSplits.get(dataset)
  if (!split || ev?.expected !== split.count || ev.valid !== split.count || !Number.isInteger(ev.correct)
    || ev.correct < 0 || ev.correct > split.count || ev[split.key] !== split.digest) return null
  if(ev.incorrectIds!==undefined){
    const ids=ev.incorrectIds,start=dataset==='aime2026'?1:0
    if(!Array.isArray(ids)||ids.length!==split.count-ev.correct||
      ids.some((id,i)=>!Number.isInteger(id)||id<start||id>=start+split.count||(i>0&&id<=ids[i-1])))return null
  }
  const accuracy = (metrics ?? []).filter(m => m.metric === 'accuracy')
  if (accuracy.length !== 1) return null
  const [m] = accuracy
  if (![dataset,split.config].includes(m.dataset?.toLowerCase()) || m.source !== ev.source
    || typeof m.source !== 'string' || !m.source.startsWith('outputs/') || /(?:^|\/)\.\.(?:\/|$)|\\/.test(m.source)
    || (m.unit !== undefined && m.unit !== '%') || !Number.isFinite(m.value) || m.value < 0 || m.value > 100) return null
  if(dataset==='aime2026' && (ev.datasetConfig!==split.config || ev.configRevision!=='48cd5261f602f0e7975af6b4e3a2f96a17e8fa9d')) return null
  const pct = 100 * ev.correct / split.count
  return Math.abs(m.value - pct) <= 1e-6 ? pct : null
}
