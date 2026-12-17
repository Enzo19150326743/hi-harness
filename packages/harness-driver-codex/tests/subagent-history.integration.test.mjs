import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Harness } from '@hi-harness/harness-adapter';
import { CodexDriver } from '@hi-harness/harness-driver-codex';

test('child recovery pages backwards to an exact turn without resuming or starting the thread', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'child-range-'));
  const script = join(cwd, 'child.mjs');
  await writeFile(
    script,
    `
    import {createInterface} from 'node:readline';
    const turn=(id,status='completed')=>({id,status,items:[{type:'reasoning',text:'hidden'},{type:'agentMessage',text:'progress'},{type:'agentMessage',text:id}]});
    for await(const line of createInterface({input:process.stdin})){
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)continue;
      const reply=result=>console.log(JSON.stringify({id,result}));
      if(method==='initialize')reply({userAgent:'codex/0.178.0'});
      else if(method==='thread/read')reply({thread:{id:params.threadId}});
      else if(method==='thread/turns/list'&&params.sortDirection==='desc'){
        if(params.threadId==='active')reply({data:[turn('c','inProgress'),turn('a')]});
        else if(params.threadId==='large'){
          const start=Number(params.cursor??0);
          if(start>=256)throw Error('read past scan bound');
          reply({data:Array.from({length:16},(_,i)=>turn('t'+(start+i))),nextCursor:String(start+16)});
        }
        else if(params.threadId==='empty')reply({data:[]});
        else if(params.threadId==='cycle')reply({data:[turn(params.cursor?'b':'c')],nextCursor:'repeat'});
        else if(params.threadId==='duplicate')reply({data:[turn('b'),turn('b'),turn('a')]});
        else if(params.cursor==='older')reply({data:[turn('b','failed'),turn('a')],nextCursor:null});
        else reply({data:[turn('d'),turn('c','interrupted')],nextCursor:'older'});
      } else throw Error(method);
    }`,
  );
  const h = new Harness(new CodexDriver({ command: process.execPath, commandArgs: [script], cwd }));
  t.after(async () => {
    await h.dispose();
    await rm(cwd, { recursive: true, force: true });
  });
  assert.deepEqual(await h.readSubagentResultsSince('child', 'a'), [
    { nativeId: 'b', status: 'failed', text: 'b' },
    { nativeId: 'c', status: 'cancelled', text: 'c' },
    { nativeId: 'd', status: 'completed', text: 'd' },
  ]);
  assert.deepEqual(await h.readSubagentResultsSince('child', 'd'), []);
  assert.deepEqual(await h.readSubagentResultsSince('child', 'missing'), {
    status: 'gap',
    latestNativeId: 'd',
  });
  assert.equal((await h.readSubagentResultsSince('large', 't255')).length, 255);
  assert.deepEqual(await h.readSubagentResultsSince('large', 't256'), {
    status: 'gap',
    latestNativeId: 't0',
  });
  for (const id of ['active', 'cycle', 'duplicate', 'empty'])
    assert.equal(await h.readSubagentResultsSince(id, 'a'), null);
});
