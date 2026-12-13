import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source = fs.readFileSync(new URL('../public/daily-practice.js', import.meta.url), 'utf8');
const { createDailyPractice } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const scenarios = [
  {id:'one',levels:['A1'],skill:'interview'},
  {id:'two',levels:['A2.1','A2'],skill:'interaction'},
  {id:'three',levels:['A2.1','A2'],skill:'interview'},
  {id:'four',levels:['A2.1','A2'],skill:'description'},
];
function harness(seed = {}) {
  let saved = JSON.stringify(seed), date = new Date(2026,10,27,12);
  const storage = {getItem:()=>saved,setItem:(key,value)=>{saved=value;}};
  const create = () => createDailyPractice(scenarios, storage, () => date);
  return {create, saved:()=>JSON.parse(saved), nextDay(){date = new Date(2026,10,28,12);}};
}
test('remembers level and the daily topic across reloads and level switches', () => {
  const h=harness(), p=h.create(), id=p.choose();
  assert.equal(p.level,'A2.1');
  assert.equal(h.create().choose(),id);
  assert.equal(p.setLevel('A1'),'one');
  assert.equal(h.create().level,'A1');
  assert.equal(p.setLevel('A2.1'),id);
  assert.ok(['two','three','four'].includes(id));
});
test('a new day or Next practice avoids the previous topic', () => {
  const h=harness(), p=h.create(), first=p.choose();
  h.nextDay(); const second=p.choose();
  assert.notEqual(second,first); assert.notEqual(p.choose(true),second);
});
test('prioritises less practised skills and records completed practice only', () => {
  const h=harness({records:{two:{count:3,last:1},three:{count:2,last:1}}});
  const p=h.create(); assert.equal(p.choose(),'four');
  p.complete('four',0);
  assert.equal(h.saved().records.four,undefined);
  p.complete('four',1);
  assert.equal(p.choose(true),'three');
});
test('one-topic levels and unavailable or invalid storage remain usable', () => {
  for (const storage of [undefined, {getItem(){throw Error('denied');}}, {getItem:()=> 'null'}, {getItem:()=> '{broken'}]) {
    const p=createDailyPractice(scenarios,storage);
    assert.equal(p.setLevel('A1'),'one'); assert.equal(p.choose(true),'one');
    assert.equal(p.random('one'),'one');
    p.complete('one',1);
  }
});

test('random picks a different topic in the current level and persists it', () => {
  const h=harness(), p=h.create(), first=p.choose();
  const next = p.random(first, () => 0.99);
  assert.notEqual(next, first);
  assert.ok(['two','three','four'].includes(next));
  assert.equal(h.create().choose(), next);
  assert.equal(p.poolSize(), 3);
});
