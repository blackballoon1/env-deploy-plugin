import {DatabaseSync} from 'node:sqlite'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'

export function metricStore(root){
  mkdirSync(root,{recursive:true})
  const db=new DatabaseSync(join(root,'monitor.sqlite'))
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS points(id INTEGER PRIMARY KEY, scope TEXT, node TEXT, at INTEGER, value TEXT);
    CREATE INDEX IF NOT EXISTS samples ON points(scope,node,at);
    CREATE TABLE IF NOT EXISTS jobs(session TEXT, id TEXT PRIMARY KEY, created INTEGER, value TEXT);`)
  const add=db.prepare('INSERT INTO points(scope,node,at,value) VALUES (?,?,?,?)')
  const put=db.prepare('INSERT OR REPLACE INTO jobs VALUES (?,?,?,?)')
  const list=db.prepare('SELECT value FROM jobs WHERE session=? ORDER BY created DESC')
  const bounds=db.prepare('SELECT min(at) lo,max(at) hi FROM points WHERE scope=? AND node=?')
  const read=db.prepare(`SELECT value FROM points WHERE id IN (
    SELECT max(id) FROM points WHERE scope=? AND node=? AND at>=?
    GROUP BY CAST((at-?)/? AS INTEGER)) ORDER BY at,id`)
  const prune=db.prepare('DELETE FROM points WHERE scope=? AND node=? AND at<?')
  return {
    add(scope,node,point){add.run(scope,node,point.at,JSON.stringify(point))},
    prune(scope,node,before){prune.run(scope,node,before)},
    save(session,job){put.run(session,job.id,job.created,JSON.stringify(job))},
    jobs(session){return list.all(session).map(row=>JSON.parse(row.value))},
    history(scope,node,hours=0,limit=600){
      const {lo,hi}=bounds.get(scope,node)
      if(lo==null)return []
      const start=hours?Math.max(lo,hi-hours*3600000):lo
      return read.all(scope,node,start,start,Math.max(1,Math.ceil((hi-start+1)/limit))).map(row=>JSON.parse(row.value))
    },
    close(){db.close()}
  }
}
