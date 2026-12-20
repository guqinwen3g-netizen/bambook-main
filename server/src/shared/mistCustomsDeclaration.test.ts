import {describe,it,expect} from 'vitest';
import {applyMistCommand,createMistState,mistCommandPermission,type MistCommand,type MistContext,type MistState} from './mistWorkspace';
import {applyCustomsDeclarationCommand,customsFamilyOf,customsItemsStale,defaultLegalUnits,draftCustomsDeclaration,normalizeUnit,readCustomsClassifications,type CustomsDeclarationCommand} from './mistCustomsDeclaration';
import {MistCommandError} from './mistWorkspacePure';

function fixture(){
  let i=0;const ctx={id:()=>`cd-${++i}`,now:'2026-10-18T02:00:00Z',actorName:'陈晓',actorId:'demo-warehouse'} as unknown as MistContext;
  let state=createMistState(ctx,'demo');
  const ship=state.fulfillment.shipments[0];ship.state='ready';const customs=state.fulfillment.customs[0];customs.status='draft';state.fulfillment.customsClassifications=[];state.customers.find(c=>c.id===ship.customerId)!.country='瑞典';
  const run=(type:string,payload:Record<string,unknown>)=>{const r=applyMistCommand(state,{type,payload} as MistCommand,ctx);state=r.state;return r.result as {id:string};};
  return {run,ctx,customsId:customs.id,get state(){return state as MistState;}};
}
const suit={family:'garment',hsCode:'6203.3100.00',declaredName:'男式羊毛西服上衣',brandType:'3',preference:'0',elements:['机织','西服上衣','男式','100%羊毛','Northwind'],styles:['cc-aw27-suit-102']};

describe('报关申报资料',()=>{
  it.each([{unit:'码',quantity:110,expected:100.584},{unit:'YDS',quantity:110,expected:100.584},{unit:'yard',quantity:1,expected:0.9144},{unit:'米',quantity:100.584,expected:100.584}])('retains four-place legal length precision for $quantity $unit',({unit,quantity,expected})=>{
    const f=fixture(),s=f.state,ship=s.fulfillment.shipments[0],line=s.orderLines.find(x=>x.id===ship.lines[0].lineId)!;
    s.orders.find(x=>x.id===line.orderId)!.type='fabric';Object.assign(line,{style:'FAB-YARD',unit,qty:quantity,price:1.75});ship.domain='fabric';ship.lines[0].quantity=quantity;
    s.fulfillment.packing=s.fulfillment.packing.filter(x=>x.shipmentId!==ship.id);s.fulfillment.packing.push({id:'yard-roll',shipmentId:ship.id,lineId:line.id,productionId:ship.lines[0].productionId,carton:'R1',quantity,netWeight:14.34,grossWeight:15.34,volume:0.065,note:''});
    f.run('fulfillment.customs.classify.save',{family:'fabric',hsCode:'5407520000',declaredName:'染色聚酯变形长丝机织物',brandType:'0',preference:'0',styles:['FAB-YARD'],elements:['机织','染色','聚酯变形长丝100%','150cm，95g/m²','无品牌'],legalUnit:'米',secondUnit:'千克'});
    f.run('fulfillment.customs.items',{id:f.customsId});const item=f.state.fulfillment.customs.find(x=>x.id===f.customsId)!.items![0];
    expect(item.legalQty).toBe(expected);expect(item.legalUnit).toBe('米');expect(item.quantity).toBe(quantity);expect(item.unit).toBe(normalizeUnit(unit));expect(item.secondQty).toBe(14.34);expect(item.unitPrice).toBe(1.75);
    expect(f.state.orderLines.find(x=>x.id===line.id)).toMatchObject({qty:quantity,unit,price:1.75});expect(customsItemsStale(f.state,f.state.fulfillment.customs.find(x=>x.id===f.customsId)!)).toBe(false);
  });
  it('splits one fabric style by recorded package colour and explicit classification',()=>{
    const f=fixture(),s=f.state,ship=s.fulfillment.shipments[0],line=s.orderLines.find(l=>l.id===ship.lines[0].lineId)!;
    s.orders.find(o=>o.id===line.orderId)!.type='fabric';Object.assign(line,{style:'FAB-1',unit:'米',price:3.8,qty:10,breakdown:{kind:'fabric',composition:'65%涤纶/35%棉',width:150,weight:141,rows:[{color:'本白',quantity:5},{color:'藏蓝',quantity:5}]}});
    Object.assign(ship,{domain:'fabric',packingColorVersion:1});ship.lines[0].quantity=10;
    s.fulfillment.packing=s.fulfillment.packing.filter(r=>r.shipmentId!==ship.id);s.fulfillment.packing.push({id:'white',shipmentId:ship.id,lineId:line.id,productionId:ship.lines[0].productionId,carton:'R1',quantity:5,netWeight:2,grossWeight:3,volume:1,note:'',fabricColor:'本白'},{id:'navy',shipmentId:ship.id,lineId:line.id,productionId:ship.lines[0].productionId,carton:'R2',quantity:5,netWeight:2.5,grossWeight:3,volume:1,note:'',fabricColor:'藏蓝'} as any);
    const common={family:'fabric',brandType:'0',preference:'0',styles:['FAB-1'],legalUnit:'米',secondUnit:'千克'};
    f.run('fulfillment.customs.classify.save',{...common,hsCode:'5513110000',declaredName:'漂白涤棉布',elements:['机织','漂白','65%涤纶/35%棉','150cm，141g/m²','无品牌'],colors:['本白']});
    f.run('fulfillment.customs.classify.save',{...common,hsCode:'5513210000',declaredName:'染色涤棉布',elements:['机织','染色','65%涤纶/35%棉','150cm，141g/m²','无品牌'],colors:['藏蓝']});
    f.run('fulfillment.customs.items',{id:f.customsId});const c=f.state.fulfillment.customs[0];
    expect(c.items).toHaveLength(2);expect(c.items).toEqual(expect.arrayContaining([expect.objectContaining({hsCode:'5513110000',quantity:5,secondQty:2,amount:19}),expect.objectContaining({hsCode:'5513210000',quantity:5,secondQty:2.5,amount:19})]));
    expect(customsItemsStale(f.state,c)).toBe(false);
    (f.state.fulfillment.packing.find(row=>row.id==='navy') as any).fabricColor='本白';expect(customsItemsStale(f.state,c)).toBe(true);
  });
  it('says a colour-scoped classification does not match single-colour goods packed without a colour',()=>{
    const f=fixture(),s=f.state,ship=s.fulfillment.shipments[0],line=s.orderLines.find(l=>l.id===ship.lines[0].lineId)!;
    s.orders.find(o=>o.id===line.orderId)!.type='fabric';Object.assign(line,{style:'FAB-3',unit:'米'});Object.assign(ship,{domain:'fabric'});
    const cls={family:'fabric',hsCode:'5209320000',declaredName:'染色棉弹力斜纹机织物',brandType:'0',preference:'0',styles:['FAB-3'],elements:['机织','染色','棉 97% 氨纶 3%','148cm，285g/m²','无品牌'],legalUnit:'米'};
    f.run('fulfillment.customs.classify.save',{...cls,colors:['藏青']});
    expect(draftCustomsDeclaration(f.state,ship).blockers).toEqual(['款号 FAB-3：已有归类限定了颜色，但本票装箱未登记颜色；请把归类改为适用全部颜色，或在装箱中登记面料颜色']);
    f.run('fulfillment.customs.classify.save',{...cls,id:readCustomsClassifications(f.state)[0].id,colors:[]});
    expect(draftCustomsDeclaration(f.state,ship).blockers).toEqual([]);
  });
  it('requires disjoint colour scopes for duplicate fabric styles and retains legacy wildcard protection',()=>{
    const f=fixture(),base={family:'fabric',hsCode:'5513110000',declaredName:'面料',brandType:'0',preference:'0',styles:['FAB-1'],elements:['机织','漂白','65%涤纶/35%棉','150cm','无品牌']};
    f.run('fulfillment.customs.classify.save',{...base,colors:['本白']});
    expect(()=>f.run('fulfillment.customs.classify.save',{...base,colors:[' 本白 ']})).toThrow('已在归类');
    expect(()=>f.run('fulfillment.customs.classify.save',{...base})).toThrow('已在归类');
    f.run('fulfillment.customs.classify.save',{...base,colors:['藏蓝']});
    expect(readCustomsClassifications(f.state).map(c=>c.colors)).toEqual([['本白'],['藏蓝']]);
    const first=readCustomsClassifications(f.state)[0];f.run('fulfillment.customs.classify.save',{...base,id:first.id,declaredName:'更新品名'});expect(readCustomsClassifications(f.state)[0].colors).toEqual(['本白']);
  });
  it('does not infer a multi-colour shipment breakdown from the order ratio',()=>{
    const f=fixture(),s=f.state,ship=s.fulfillment.shipments[0],line=s.orderLines.find(l=>l.id===ship.lines[0].lineId)!;
    s.orders.find(o=>o.id===line.orderId)!.type='fabric';Object.assign(line,{style:'FAB-2',unit:'米',qty:10,breakdown:{kind:'fabric',composition:'棉',width:150,weight:141,rows:[{color:'本白',quantity:5},{color:'藏蓝',quantity:5}]}});Object.assign(ship,{domain:'fabric',state:'preparing'});
    f.run('fulfillment.customs.classify.save',{family:'fabric',hsCode:'5513110000',declaredName:'面料',brandType:'0',preference:'0',styles:['FAB-2'],colors:['本白'],elements:['机织','漂白','棉','150cm','无品牌']});
    expect(()=>f.run('fulfillment.customs.items',{id:f.customsId})).toThrow('请先核对每件面料的颜色');
  });
  it('keeps legacy unscoped classifications usable without claiming colour verification',()=>{
    const f=fixture(),s=f.state,ship=s.fulfillment.shipments[0],line=s.orderLines.find(l=>l.id===ship.lines[0].lineId)!;
    s.orders.find(o=>o.id===line.orderId)!.type='fabric';Object.assign(line,{style:'FAB-OLD',unit:'米',breakdown:{kind:'fabric',composition:'棉',width:150,weight:141,rows:[{color:'本白',quantity:250},{color:'藏蓝',quantity:250}]}});Object.assign(ship,{domain:'fabric',state:'preparing'});
    f.run('fulfillment.customs.classify.save',{family:'fabric',hsCode:'5513110000',declaredName:'原面料归类',brandType:'0',preference:'0',styles:['FAB-OLD'],elements:['机织','漂白','棉','150cm','无品牌']});
    f.run('fulfillment.customs.items',{id:f.customsId});expect(f.state.fulfillment.customs[0].items).toHaveLength(1);expect(f.state.fulfillment.shipments[0].packingColorVersion).toBeUndefined();
  });
  it('allocates rounded invoice cents across fabric colours without negative amounts or drift',()=>{
    const f=fixture(),s=f.state,ship=s.fulfillment.shipments[0],line=s.orderLines.find(l=>l.id===ship.lines[0].lineId)!;const colors=['白','蓝','灰','黑'];
    s.orders.find(o=>o.id===line.orderId)!.type='fabric';Object.assign(line,{style:'FAB-CENTS',unit:'米',price:.01,qty:2,breakdown:{kind:'fabric',composition:'棉',width:150,weight:141,rows:colors.map(color=>({color,quantity:.5}))}});Object.assign(ship,{domain:'fabric',packingColorVersion:1});ship.lines[0].quantity=2;
    s.fulfillment.packing=s.fulfillment.packing.filter(r=>r.shipmentId!==ship.id);s.fulfillment.packing.push(...colors.map((color,i)=>({id:'p'+i,shipmentId:ship.id,lineId:line.id,productionId:ship.lines[0].productionId,carton:'R'+i,quantity:.5,netWeight:1,grossWeight:1,volume:1,note:'',fabricColor:color})));
    for(const color of colors)f.run('fulfillment.customs.classify.save',{family:'fabric',hsCode:'5513110000',declaredName:'面料',brandType:'0',preference:'0',styles:['FAB-CENTS'],colors:[color],elements:['机织','漂白','棉','150cm','无品牌']});
    f.run('fulfillment.customs.items',{id:f.customsId});const amounts=f.state.fulfillment.customs[0].items!.map(item=>item.amount);
    expect(amounts.every(amount=>amount>=0)).toBe(true);expect(amounts.reduce((sum,amount)=>sum+amount,0)).toBeCloseTo(.02);expect(amounts.filter(amount=>amount>0)).toHaveLength(2);
  });
  it('归类与生成都是报关单证写权限；章节、单位默认值与单位别名',()=>{
    expect(mistCommandPermission({type:'fulfillment.customs.classify.save',payload:suit} as MistCommand)).toBe('customs:write');
    expect(mistCommandPermission({type:'fulfillment.customs.items',payload:{id:'x'}} as MistCommand)).toBe('customs:write');
    expect(customsFamilyOf('6203310000')).toBe('garment');expect(customsFamilyOf('5112.1100')).toBe('fabric');expect(customsFamilyOf('9619')).toBeUndefined();
    expect(defaultLegalUnits('6203110000')).toEqual({legalUnit:'套',secondUnit:'千克'});expect(defaultLegalUnits('6203310000')).toEqual({legalUnit:'件',secondUnit:'千克'});
    expect(defaultLegalUnits('5112110000')).toEqual({legalUnit:'米',secondUnit:'千克'});expect(defaultLegalUnits('6006220000')).toEqual({legalUnit:'千克',secondUnit:''});
    expect(normalizeUnit('PCS')).toBe('件');expect(normalizeUnit('yds')).toBe('码');
  });
  it('校验归类档案：10 位编号、章节与板块一致、要素齐全、款号不重复',()=>{
    const f=fixture();
    expect(()=>f.run('fulfillment.customs.classify.save',{...suit,hsCode:'620331'})).toThrow('10 位');
    expect(()=>f.run('fulfillment.customs.classify.save',{...suit,family:'fabric'})).toThrow('第 50–60 章');
    expect(()=>f.run('fulfillment.customs.classify.save',{...suit,brandType:'9'})).toThrow('品牌类型');
    expect(()=>f.run('fulfillment.customs.classify.save',{...suit,elements:['机织','','男式','100%羊毛','无']})).toThrow('请填写种类');
    expect(()=>f.run('fulfillment.customs.classify.save',{...suit,elements:['机|织','西服上衣','男式','100%羊毛','无']})).toThrow('不能包含');
    expect(()=>f.run('fulfillment.customs.classify.save',{...suit,styles:[]})).toThrow('款号');
    f.run('fulfillment.customs.classify.save',suit);
    const c=readCustomsClassifications(f.state)[0];
    expect(c).toMatchObject({code:'HSC-0001',hsCode:'6203310000',legalUnit:'件',secondUnit:'千克',styles:['cc-aw27-suit-102']});
    expect(()=>f.run('fulfillment.customs.classify.save',{...suit,styles:['CC-AW27-SUIT-102']})).toThrow('已在归类 HSC-0001');
    f.run('fulfillment.customs.classify.void',{id:c.id,reason:'归类错误'});
    f.run('fulfillment.customs.classify.save',{...suit,styles:['CC-AW27-SUIT-102']});
    expect(readCustomsClassifications(f.state)).toHaveLength(2);
  });
  it('按款号匹配归类生成商品项：数量、金额与 CI 同算法，法定数量取装箱净重，要素带货号',()=>{
    const f=fixture();
    expect(()=>f.run('fulfillment.customs.items',{id:f.customsId})).toThrow('尚未建立商品归类');
    f.run('fulfillment.customs.classify.save',suit);
    f.run('fulfillment.customs.items',{id:f.customsId});
    const c=f.state.fulfillment.customs[0];
    expect(c.items).toEqual([expect.objectContaining({no:1,hsCode:'6203310000',declaredName:'男式羊毛西服上衣',elements:'3|0|机织|西服上衣|男式|100%羊毛|Northwind|货号CC-AW27-SUIT-102',quantity:500,unit:'件',legalQty:500,legalUnit:'件',secondQty:480,secondUnit:'千克',unitPrice:46.5,amount:23250,currency:'USD',origin:'中国',destination:'瑞典'})]);
    expect(c).toMatchObject({packages:100,netWeight:480,grossWeight:540,hsCode:'6203310000'});
    expect(customsItemsStale(f.state,c)).toBe(false);
    // PostgreSQL jsonb 存取后键顺序改变，不应误判为已变化
    c.items=c.items!.map(i=>Object.fromEntries(Object.entries(i).reverse()) as typeof i);
    expect(customsItemsStale(f.state,c)).toBe(false);
    f.state.fulfillment.packing[0].netWeight=90;
    expect(customsItemsStale(f.state,c)).toBe(true);
    expect(f.state.events[0].text).toContain('生成申报商品项 1 项：USD 23250.00');
  });
  it('成交单位无法换算为法定单位时列出原因，不猜；已放行的不能再生成',()=>{
    const f=fixture();
    f.run('fulfillment.customs.classify.save',{...suit,hsCode:'6203110000',declaredName:'男式羊毛西服套装',elements:['机织','西服套装','男式','100%羊毛','Northwind']});
    const ship=f.state.fulfillment.shipments[0];
    expect(draftCustomsDeclaration(f.state,ship).blockers.join()).toContain('成交单位“件”无法换算为法定单位“套”');
    expect(()=>f.run('fulfillment.customs.items',{id:f.customsId})).toThrow('无法换算');
    f.state.fulfillment.customs[0].status='cleared';
    expect(()=>f.run('fulfillment.customs.items',{id:f.customsId})).toThrow('已放行');
  });
  it.each(['件','套','条','双','个','PCS'])('拒绝把按%s计的法定数量调整成半件并保留原商品项',unit=>{
    const f=fixture(),ship=f.state.fulfillment.shipments[0];
    f.state.orderLines.find(line=>line.id===ship.lines[0].lineId)!.unit=unit;
    f.run('fulfillment.customs.classify.save',{...suit,legalUnit:unit});
    f.run('fulfillment.customs.items',{id:f.customsId});
    const before=structuredClone(f.state),item=f.state.fulfillment.customs[0].items![0];
    expect(()=>f.run('fulfillment.customs.item.adjust',{id:f.customsId,no:1,declaredName:item.declaredName,elements:item.elements,legalQty:0.5,secondQty:item.secondQty,reason:'核对法定数量'})).toThrow(/法定数量.*整数/);
    expect(f.state).toEqual(before);
  });
  it('第二法定单位按件计时也不能保存小数，公斤数量仍可含小数',()=>{
    const f=fixture();f.run('fulfillment.customs.classify.save',{...suit,legalUnit:'千克',secondUnit:'件'});f.run('fulfillment.customs.items',{id:f.customsId});
    const item=f.state.fulfillment.customs[0].items![0],base={id:f.customsId,no:1,declaredName:item.declaredName,elements:item.elements,legalQty:478.125,reason:'核对磅单'};
    expect(()=>f.run('fulfillment.customs.item.adjust',{...base,secondQty:499.5})).toThrow(/第二数量.*整数/);
    f.run('fulfillment.customs.item.adjust',{...base,secondQty:500});
    expect(f.state.fulfillment.customs[0].items![0]).toMatchObject({legalQty:478.125,secondQty:500});
  });
  it('拒绝连续单位舍入后归零的数量，保留四位小数的正数',()=>{
    const f=fixture();f.run('fulfillment.customs.classify.save',suit);f.run('fulfillment.customs.items',{id:f.customsId});
    const item=f.state.fulfillment.customs[0].items![0],base={id:f.customsId,no:1,declaredName:item.declaredName,elements:item.elements,legalQty:500,reason:'核对磅单'};
    expect(()=>f.run('fulfillment.customs.item.adjust',{...base,secondQty:0.00001})).toThrow('第二数量须大于 0');
    f.run('fulfillment.customs.item.adjust',{...base,secondQty:0.0001});
    expect(f.state.fulfillment.customs[0].items![0].secondQty).toBe(0.0001);
  });
  it.each([500.5,500.0001])('生成商品项也拒绝件制来源中的小数%s，不将半件写入申报草稿',quantity=>{
    const f=fixture(),ship=f.state.fulfillment.shipments[0],line=f.state.orderLines.find(row=>row.id===ship.lines[0].lineId)!;
    line.unit='件';ship.lines[0].quantity=quantity;f.state.fulfillment.packing.filter(row=>row.shipmentId===ship.id).forEach((row,index)=>row.quantity=index===0?quantity:0);
    f.run('fulfillment.customs.classify.save',suit);
    expect(draftCustomsDeclaration(f.state,ship).blockers.join('；')).toMatch(/法定数量.*整数/);
    expect(()=>f.run('fulfillment.customs.items',{id:f.customsId})).toThrow(/法定数量.*整数/);
    expect(f.state.fulfillment.customs[0].items).toBeUndefined();
  });
  it('生成后可逐项手工调整品名、要素与法定数量：留痕、不算出运变化；重新生成时自动值未变的调整保留',()=>{
    const f=fixture();
    f.run('fulfillment.customs.classify.save',suit);
    f.run('fulfillment.customs.items',{id:f.customsId});
    const adj={id:f.customsId,no:1,declaredName:'男式羊毛制西服上衣',elements:'3|0|机织|西服上衣|男式|100%羊毛|Northwind|货号CC-AW27-SUIT-102',legalQty:500,secondQty:478.5,reason:'报关行审单：净重按磅单'};
    expect(mistCommandPermission({type:'fulfillment.customs.item.adjust',payload:adj} as MistCommand)).toBe('customs:write');
    expect(()=>f.run('fulfillment.customs.item.adjust',{...adj,no:9})).toThrow('不存在');
    expect(()=>f.run('fulfillment.customs.item.adjust',{...adj,reason:''})).toThrow('调整原因');
    expect(()=>f.run('fulfillment.customs.item.adjust',{...adj,secondQty:0})).toThrow('第二数量须大于 0');
    f.run('fulfillment.customs.item.adjust',adj);
    let c=f.state.fulfillment.customs[0],i=c.items![0];
    expect(i).toMatchObject({declaredName:'男式羊毛制西服上衣',secondQty:478.5,amount:23250,quantity:500,hsCode:'6203310000',generated:{declaredName:'男式羊毛西服上衣',secondQty:480},adjusted:{actor:'陈晓',reason:'报关行审单：净重按磅单',fields:['declaredName','secondQty']}});
    expect(f.state.events[0].text).toBe('手工调整申报商品项 1（申报品名、第二数量）：报关行审单：净重按磅单');
    expect(customsItemsStale(f.state,c)).toBe(false);
    expect(()=>f.run('fulfillment.customs.item.adjust',adj)).toThrow('没有改动');
    // 装箱净重变了：第二数量自动值变了，以新值为准；品名自动值没变，保留调整
    f.state.fulfillment.packing[0].netWeight=90;
    expect(customsItemsStale(f.state,c)).toBe(true);
    f.run('fulfillment.customs.items',{id:f.customsId});
    c=f.state.fulfillment.customs[0];i=c.items![0];
    expect(i.declaredName).toBe('男式羊毛制西服上衣');expect(i.secondQty).not.toBe(478.5);
    expect(i.adjusted?.fields).toEqual(['declaredName']);expect(i.generated).toEqual({declaredName:'男式羊毛西服上衣'});
    expect(f.state.events[0].text).toContain('保留 1 项手工调整');
    expect(customsItemsStale(f.state,c)).toBe(false);
    // 改回自动值即清除调整标记
    f.run('fulfillment.customs.item.adjust',{...adj,declaredName:'男式羊毛西服上衣',secondQty:i.secondQty,reason:'恢复'});
    i=f.state.fulfillment.customs[0].items![0];
    expect(i.adjusted).toBeUndefined();expect(i.generated).toBeUndefined();
    expect(f.state.events[0].text).toBe('申报商品项 1 恢复为自动生成值：恢复');
    f.state.fulfillment.customs[0].status='cleared';
    expect(()=>f.run('fulfillment.customs.item.adjust',{...adj,reason:'改单'})).toThrow('已放行');
  });
  it('已申报（submitted）报关记录禁止重算或手工微调商品项，直到后勤退回草稿',()=>{
    const f=fixture();
    f.run('fulfillment.customs.classify.save',suit);
    f.run('fulfillment.customs.items',{id:f.customsId});
    const item=f.state.fulfillment.customs[0].items![0];
    f.state.fulfillment.customs[0].status='submitted';
    const before=structuredClone(f.state);
    expect(()=>f.run('fulfillment.customs.items',{id:f.customsId})).toThrow('已申报');
    expect(()=>f.run('fulfillment.customs.item.adjust',{id:f.customsId,no:1,declaredName:'改名',elements:item.elements,legalQty:500,secondQty:480,reason:'企图改单'})).toThrow('已申报');
    expect(f.state).toEqual(before);
  });
  it('未装箱时非重量法定单位无法换算仍无条件追加 blocker，多商品项表头 hsCode 用斜杠拼接',()=>{
    const f=fixture(),s=f.state,ship=s.fulfillment.shipments[0];
    s.fulfillment.packing=s.fulfillment.packing.filter(r=>r.shipmentId!==ship.id);
    f.run('fulfillment.customs.classify.save',{...suit,hsCode:'6203110000',declaredName:'男式羊毛西服套装',elements:['机织','西服套装','男式','100%羊毛','Northwind'],legalUnit:'套',secondUnit:''});
    const draft=draftCustomsDeclaration(f.state,ship);
    expect(draft.blockers.join('；')).toContain('成交单位“件”无法换算为法定单位“套”');
    expect(()=>f.run('fulfillment.customs.items',{id:f.customsId})).toThrow('无法换算');

    // 多商品项不同 HS 编码拼接与 customs.save 口径一致
    const f2=fixture(),s2=f2.state,ship2=s2.fulfillment.shipments[0],line2=s2.orderLines.find(l=>l.id===ship2.lines[0].lineId)!;
    s2.orders.find(o=>o.id===line2.orderId)!.type='fabric';Object.assign(line2,{style:'FAB-MULTI',unit:'米',price:3.8,qty:10,breakdown:{kind:'fabric',composition:'棉',width:150,weight:141,rows:[{color:'本白',quantity:5},{color:'藏蓝',quantity:5}]}});
    Object.assign(ship2,{domain:'fabric',packingColorVersion:1});ship2.lines[0].quantity=10;
    s2.fulfillment.packing=s2.fulfillment.packing.filter(r=>r.shipmentId!==ship2.id);
    s2.fulfillment.packing.push({id:'w',shipmentId:ship2.id,lineId:line2.id,productionId:ship2.lines[0].productionId,carton:'R1',quantity:5,netWeight:2,grossWeight:3,volume:1,note:'',fabricColor:'本白'} as any,{id:'n',shipmentId:ship2.id,lineId:line2.id,productionId:ship2.lines[0].productionId,carton:'R2',quantity:5,netWeight:2.5,grossWeight:3,volume:1,note:'',fabricColor:'藏蓝'} as any);
    const common={family:'fabric',brandType:'0',preference:'0',styles:['FAB-MULTI'],legalUnit:'米',secondUnit:'千克'};
    f2.run('fulfillment.customs.classify.save',{...common,hsCode:'5513110000',declaredName:'漂白布',elements:['机织','漂白','棉','150cm','无品牌'],colors:['本白']});
    f2.run('fulfillment.customs.classify.save',{...common,hsCode:'5513210000',declaredName:'染色布',elements:['机织','染色','棉','150cm','无品牌'],colors:['藏蓝']});
    f2.run('fulfillment.customs.items',{id:f2.customsId});
    expect(f2.state.fulfillment.customs[0].hsCode).toBe('5513110000 / 5513210000');
  });

  it('W82-Fix-A P2-6: normalizeUnit ignores Object.prototype keys', () => {
    expect(normalizeUnit('constructor')).toBe('constructor');
    expect(normalizeUnit('toString')).toBe('toString');
    expect(normalizeUnit('valueOf')).toBe('valueOf');
    expect(normalizeUnit('  PCS ')).toBe('件');
  });

  it('W112: rejects invalid command/payload and boolean/empty/null quantity coercion without mutating state', () => {
    const f = fixture();
    delete (f.state.fulfillment as unknown as { customsClassifications?: unknown }).customsClassifications;
    const rawBefore = structuredClone(f.state);
    const expectValidation = (cmd: unknown, before: MistState) => {
      try {
        applyCustomsDeclarationCommand(f.state, cmd as CustomsDeclarationCommand, f.ctx);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(f.state).toEqual(before);
    };

    for (const cmd of [undefined, null, {}, { type: 123, payload: {} }, { type: 'fulfillment.customs.classify.void', payload: undefined }, { type: 'fulfillment.customs.classify.void', payload: null }, { type: 'fulfillment.customs.classify.void', payload: [] }, { type: 'fulfillment.customs.classify.void', payload: 'bad' }]) {
      expectValidation(cmd, rawBefore);
    }

    f.run('fulfillment.customs.classify.save', suit);
    f.run('fulfillment.customs.items', { id: f.customsId });
    const item = f.state.fulfillment.customs[0].items![0];
    const adjBase = { id: f.customsId, no: 1, declaredName: item.declaredName, elements: item.elements, reason: '核对数量' };
    const beforeAdj = structuredClone(f.state);
    for (const bad of [true, false, '', '   ', null, undefined, [], [1], {}, '0x10', '1e2', '-1', 'Infinity', 'NaN']) {
      expectValidation({ type: 'fulfillment.customs.item.adjust', payload: { ...adjBase, legalQty: bad, secondQty: item.secondQty } }, beforeAdj);
      expectValidation({ type: 'fulfillment.customs.item.adjust', payload: { ...adjBase, legalQty: item.legalQty, secondQty: bad } }, beforeAdj);
    }

    // Positive control: numeric strings remain accepted.
    f.run('fulfillment.customs.item.adjust', { ...adjBase, legalQty: '500', secondQty: '478.5' });
    expect(f.state.fulfillment.customs[0].items![0]).toMatchObject({ legalQty: 500, secondQty: 478.5 });
  });

  it('W160: handles scientific-notation unit prices and computes item unitPrice with integer scaling', () => {
    const f = fixture();
    f.run('fulfillment.customs.classify.save', suit);
    const s = f.state;
    const shipment = s.fulfillment.shipments[0];
    const line = s.orderLines.find(l => l.id === shipment.lines[0].lineId)!;
    const order = s.orders.find(o => o.id === line.orderId)!;

    // 1000 * 1e-4 = 0.10 -> unitPrice = 0.0001（无科学计数法 split 错误）
    const customs = s.fulfillment.customs.find(c => c.id === f.customsId)!;
    order.replacementSource = { claimId: 'clm-1', dispositionId: 'disp-1', sourceOrderId: 'o0' } as any;
    line.price = 0;
    shipment.lines[0].quantity = 1000;
    customs.replacementReviews = [{ schemaVersion: 1, orderId: order.id, lineId: line.id, unitPrice: 1e-4, originalDeclarationNo: 'DEC-1', returnReference: 'RET-1', taxHandling: '不退税', basis: '样衣残值', fileIds: ['f1'], actorId: f.ctx.actorId, actor: f.ctx.actorName, at: f.ctx.now }];
    const draftSci = draftCustomsDeclaration(s, shipment);
    expect(draftSci.blockers).toEqual([]);
    expect(draftSci.items[0].amount).toBe(0.1);
    expect(draftSci.items[0].unitPrice).toBe(0.0001);

    // 非整除金额：BigInt 定点缩放无二次浮点舍入误差
    delete order.replacementSource;
    delete customs.replacementReviews;
    line.price = 3.33;
    shipment.lines[0].quantity = 3;
    const draftNormal = draftCustomsDeclaration(s, shipment);
    expect(draftNormal.items[0].amount).toBe(9.99);
    expect(draftNormal.items[0].unitPrice).toBe(3.33);

    // 极小数量 + 合法上限单价导致 scaled > MAX_SAFE_INTEGER 时抛 DATA_INVALID
    line.price = 999_999_999_999.99;
    shipment.lines[0].quantity = 0.0001;
    expect(() => draftCustomsDeclaration(s, shipment)).toThrow(expect.objectContaining({ code: 'DATA_INVALID' }));
  });

  it('W169: blocks grouped HS item when one line has packing netWeight = 0 even if sibling line has netWeight > 0', () => {
    const f = fixture();
    const s = f.state;
    const ship = s.fulfillment.shipments[0];
    const line1 = s.orderLines.find(l => l.id === ship.lines[0].lineId)!;
    const line2 = { ...structuredClone(line1), id: 'ol-2', style: 'cc-aw27-suit-103' };
    s.orderLines.push(line2);
    ship.lines.push({ ...structuredClone(ship.lines[0]), lineId: line2.id, productionId: 'prod-2', quantity: 100 });
    s.fulfillment.packing.push({
      id: 'pk-zero', shipmentId: ship.id, lineId: line2.id, productionId: 'prod-2',
      carton: 'C-ZERO', quantity: 100, netWeight: 0, grossWeight: 10, volume: 0.5, note: '',
    });

    // secondUnit = 千克
    f.run('fulfillment.customs.classify.save', { ...suit, styles: [line1.style, line2.style], legalUnit: '件', secondUnit: '千克' });
    const draftSecond = draftCustomsDeclaration(f.state, f.state.fulfillment.shipments[0]);
    expect(draftSecond.blockers.join('；')).toContain(line2.style);
    expect(draftSecond.blockers.join('；')).toContain('未登记装箱净重');

    // legalUnit = 千克
    const cls = f.state.fulfillment.customsClassifications![0];
    cls.legalUnit = '千克';
    cls.secondUnit = '';
    const draftLegal = draftCustomsDeclaration(f.state, f.state.fulfillment.shipments[0]);
    expect(draftLegal.blockers.join('；')).toContain(line2.style);
    expect(draftLegal.blockers.join('；')).toContain('未登记装箱净重');
  });
});
