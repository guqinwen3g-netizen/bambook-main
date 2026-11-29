import {expect,it} from 'vitest';
import type { Root } from 'mdast';
import {linkRecords,recordIndex,REPORT_RECORD_LINK} from './xiaozhuRecords';
const state:any={orders:[{id:'o1',code:'SO-1001'},{id:'o2',code:'SO-1001-B'}],customers:[{id:'c1',code:'CUS-1',name:'Cedar & Crown'}],devs:[],fulfillment:{purchases:[],shipments:[]},invoices:[],market:{quotations:[],suppliers:[]}};
it('indexes codes and names longest first',()=>{const i=recordIndex(state);expect(i.map(r=>r.text)).toEqual(['Cedar & Crown','SO-1001-B','SO-1001','CUS-1']);expect(i[0]).toMatchObject({view:'crm',id:'c1'});});
it('marks known text without changing code, existing links or partial matches',()=>{
  const tree:Root={type:'root',children:[{type:'paragraph',children:[
    {type:'text',value:'跟进 SO-1001 和 SO-1001-B，XSO-1001 不改，客户 Cedar & Crown。'},
    {type:'inlineCode',value:'SO-1001'},
    {type:'link',url:'https://example.invalid',children:[{type:'text',value:'SO-1001'}]},
  ]},{type:'code',value:'SO-1001'}]};
  const index=recordIndex(state);
  linkRecords(tree,index);
  const paragraph=tree.children[0];
  if(paragraph.type!=='paragraph')throw Error('Expected report paragraph');
  const links=paragraph.children.filter(node=>node.type==='link');
  expect(links.map(node=>node.url)).toEqual([REPORT_RECORD_LINK,REPORT_RECORD_LINK,REPORT_RECORD_LINK,'https://example.invalid']);
  expect(links.slice(0,3).map(node=>node.data?.hProperties)).toEqual(['SO-1001','SO-1001-B','Cedar & Crown']
    .map(text=>({'data-report-record-index':index.findIndex(ref=>ref.text===text)})));
  expect(paragraph.children).toContainEqual({type:'inlineCode',value:'SO-1001'});
  expect(paragraph.children.some(node=>node.type==='text'&&node.value.includes('XSO-1001'))).toBe(true);
  expect(tree.children[1]).toEqual({type:'code',value:'SO-1001'});
});
it('does nothing without a state or records',()=>{
  expect(recordIndex(null)).toEqual([]);
  const tree:Root={type:'root',children:[{type:'paragraph',children:[{type:'text',value:'SO-1'}]}]};
  const original=structuredClone(tree);
  linkRecords(tree,[]);
  expect(tree).toEqual(original);
});
