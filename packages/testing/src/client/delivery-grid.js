// Keep the first column as a row key on every continuation of a wide table.
/** @param {{headers:string[],rows:string[][]}} data */
export function* pageTables({headers,rows}){
  if(!headers.length||rows.some(row=>row.length!==headers.length))throw Error('报告表格列数与表头不匹配。')
  const columnsPerPage=8
  if(headers.length<=columnsPerPage){yield {headers,rows};return}
  for(let start=1;start<headers.length;start+=columnsPerPage-1){
    const slice=values=>[values[0],...values.slice(start,start+columnsPerPage-1)]
    yield {headers:slice(headers),rows:rows.map(slice)}
  }
}
