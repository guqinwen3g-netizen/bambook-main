import {expect,it} from 'vitest';
import {applyMistCommand,createMistState,MistCommandError,mistCommandPermission,type MistContext} from './mistWorkspace';
const ctx:MistContext={now:'2026-10-13T08:00:00.000Z',actorName:'验证员',id:(()=>{let n=0;return()=>`p-${++n}`;})()};
const full={legalName:'示例公司',englishName:'Sample Co',address:'示例地址',englishAddress:'Sample Address',phone:'000',email:'ops@example.com',taxId:'TAX-SAMPLE',customsCode:'CUS-SAMPLE',bankName:'示例银行',bankAccount:'0000',swift:'SAMPLEXX',defaultCurrency:'USD'};
const save=(state:ReturnType<typeof createMistState>,companyProfile:unknown,bankChangeReason?:string)=>applyMistCommand(state,{type:'settings.update',payload:{companyProfile,...(bankChangeReason!==undefined?{bankChangeReason}:{})}} as never,ctx).state;

it('saves all twelve fields and reads them back unchanged',()=>{expect(save(createMistState(ctx,'empty'),full,'首次填写公司收款银行').settings.companyProfile).toEqual(full);});
it('keeps every other field when one field or only the currency changes, and clears only an explicit blank',()=>{
 const base=save(createMistState(ctx,'empty'),full,'首次填写公司收款银行');
 expect(save(base,{defaultCurrency:'EUR'}).settings.companyProfile).toEqual({...full,defaultCurrency:'EUR'});
 expect(save(base,{phone:'111'}).settings.companyProfile).toEqual({...full,phone:'111'});
 expect(save(base,{swift:''},'暂停使用该 SWIFT 编码').settings.companyProfile).toEqual({...full,swift:''});
});
it('starts from an empty profile when none exists',()=>{expect(save(createMistState(ctx,'empty'),{defaultCurrency:'CNY'}).settings.companyProfile).toMatchObject({legalName:'',defaultCurrency:'CNY'});});
it.each([[{email:'not-an-email'},/公司邮箱格式无效.*name@example.com/],[{defaultCurrency:'usd'},/三位大写代码.*USD/],[{seal:'x'},/未知字段/],[[],/格式无效/]])('rejects %j with an actionable error and leaves state untouched',(input,message)=>{
 const base=save(createMistState(ctx,'empty'),full,'首次填写公司收款银行'),before=structuredClone(base);
 expect(()=>save(base,input)).toThrow(MistCommandError);expect(()=>save(base,input)).toThrow(message);expect(base).toEqual(before);
});
it('stays an owner-only workspace setting rather than a scoped business permission',()=>{expect(mistCommandPermission({type:'settings.update',payload:{companyProfile:full}} as never)).toBeNull();});

it('requires bankChangeReason whenever any bank field is initialized or changed, but exempts non-bank fields',()=>{
 const empty=createMistState(ctx,'empty');
 expect(()=>save(empty,{bankName:'中国银行'})).toThrow(MistCommandError);
 expect(()=>save(empty,{bankName:'中国银行'})).toThrow('修改银行信息须填写变更原因');
 expect(()=>save(empty,{bankName:'中国银行'},'   ')).toThrow('修改银行信息须填写变更原因');
 expect(()=>save(empty,{bankName:'中国银行'},'原'.repeat(501))).toThrow('不能超过500字');

 const nonBank=save(empty,{legalName:'雾织公司',address:'上海市',defaultCurrency:'USD'});
 expect(nonBank.settings.companyProfile?.legalName).toBe('雾织公司');

 const initialized=save(nonBank,{bankName:'中国银行',bankAddress:'上海分行',bankAccount:'6222-8888-9999',swift:'BKCHCNBJ'},'新开立外币收款户');
 expect(initialized.settings.companyProfile?.bankAccount).toBe('6222-8888-9999');

 expect(()=>save(initialized,{bankAccount:'6222-0000-1111'})).toThrow('修改银行信息须填写变更原因');
 expect(()=>save(initialized,{bankAddress:'苏州分行'})).toThrow('修改银行信息须填写变更原因');
 expect(()=>save(initialized,{swift:'ICBKCNBJ'})).toThrow('修改银行信息须填写变更原因');
 // Non-bank edit when bank fields stay identical does not require bankChangeReason
 const phoneChanged=save(initialized,{phone:'021-55556666',bankName:'中国银行'});
 expect(phoneChanged.settings.companyProfile?.phone).toBe('021-55556666');
});

it('records bank change fields and reason in audit events without storing confidential account numbers or unchanged saves',()=>{
 const state=createMistState(ctx,'empty');
 const next=save(state,full,'财务确认开户行资料');
 const log=next.events.find(e=>e.entityType==='settings');
 expect(log).toMatchObject({actor:'验证员'});
 expect(log?.text).toContain('更新公司资料');
 expect(log?.text).toContain('收款银行名称');
 expect(log?.text).toContain('收款账号');
 expect(log?.text).toContain('SWIFT / BIC');
 expect(log?.text).toContain('财务确认开户行资料');
 expect(JSON.stringify(log)).not.toContain(full.bankAccount);
 expect(save(next,full).events.filter(e=>e.entityType==='settings')).toHaveLength(1);
});
