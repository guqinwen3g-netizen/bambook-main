import React from 'react';
import {Button,Checkbox,DataTable,Dialog,TextInput,type Column} from '../../../../../components/mist';
import type {GarmentBreakdown} from '../../../../../server/src/shared/mistOrderBreakdown';
import type {PackingSku} from '../../../../../server/src/shared/mistPackingBreakdown';
import {stableJson} from '../../../../../server/src/shared/stableJson';
import {uiText,ui} from '../../../../../services/interfaceLanguage';
import {useUnsavedGuard} from './useUnsavedGuard';

const assortmentSnapshot=(rows:Array<{color:string;quantities:number[]}>,applyAll:boolean)=>
 stableJson({rows:rows.map(row=>({color:row.color,quantities:row.quantities.map(q=>Number.isFinite(q)?q:'NaN')})),applyAll});

export function PackingAssortmentDialog({carton,quantity,spec,value,readOnly=false,similarCount=0,onClose,onSave}:{carton:string;quantity:number;spec:GarmentBreakdown;value?:PackingSku[];readOnly?:boolean;similarCount?:number;onClose:()=>void;onSave:(value:PackingSku[],applyToSimilar?:boolean)=>void|Promise<unknown>}){
 const [rows,setRows]=React.useState(()=>spec.rows.map(row=>({color:row.color,quantities:spec.sizes.map(size=>value?.find(cell=>cell.color===row.color&&cell.size===size)?.quantity||0)})));
 const [applyAll,setApplyAll]=React.useState(false);
 const [saving,setSaving]=React.useState(false);
 const savingRef=React.useRef(false);
 const mountedRef=React.useRef(true);
 React.useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false;};},[]);
 const currentSnapshot=React.useMemo(()=>assortmentSnapshot(rows,applyAll),[rows,applyAll]);
 const initialSnapshotRef=React.useRef<string|null>(null);
 if(initialSnapshotRef.current===null)initialSnapshotRef.current=currentSnapshot;
 const dirty=!readOnly&&currentSnapshot!==initialSnapshotRef.current;
 const unsaved=useUnsavedGuard({dirty});
 const requestClose=()=>{if(saving||savingRef.current)return;unsaved.guard(onClose);};
 const total=rows.reduce((sum,row)=>sum+row.quantities.reduce((n,q)=>n+q,0),0),valid=rows.every(row=>row.quantities.every(q=>Number.isSafeInteger(q)&&q>=0))&&total===quantity;
 const handleSave=()=>{
  if(readOnly||!valid||saving||savingRef.current)return;
  const next=rows.flatMap(row=>spec.sizes.map((size,i)=>({color:row.color,size,quantity:row.quantities[i]}))).filter(cell=>cell.quantity>0);
  savingRef.current=true;
  unsaved.release();
  let pending=false;
  try{
   const result:unknown=onSave(next,applyAll);
   if(result&&typeof (result as PromiseLike<unknown>).then==='function'){
    pending=true;
    setSaving(true);
    void Promise.resolve(result).then(
     ()=>{
      savingRef.current=false;
      if(mountedRef.current)setSaving(false);
     },
     ()=>{
      savingRef.current=false;
      if(mountedRef.current){
       setSaving(false);
       unsaved.restore();
      }
     },
    );
   }
  }catch(error){
   unsaved.restore();
   throw error;
  }finally{
   if(!pending)savingRef.current=false;
  }
 };
 const columns:Column<typeof rows[number]>[]=[{key:'color',header:'颜色',render:row=>row.color},...spec.sizes.map((size,index):Column<typeof rows[number]>=>({key:size,header:size,align:'right',render:row=><TextInput name={`assortment-${row.color}-${size}`} disabled={readOnly||saving} type="number" min={0} step={1} aria-label={ui`${row.color} · ${size} 数量`} value={row.quantities[index]} onChange={event=>setRows(current=>current.map(item=>item.color===row.color?{...item,quantities:item.quantities.map((q,i)=>i===index?Number(event.target.value):q)}:item))}/>}))];
 return <>
  <Dialog open title={ui`箱 ${carton} · 分色分码`} width={760} onClose={requestClose} footer={<><span>{ui`合计 ${total} / ${quantity} 件`}</span><span className="mist-spacer"/>{!readOnly&&total>0&&<Button size="sm" variant="quiet" disabled={saving} onClick={()=>setRows(current=>current.map(item=>({...item,quantities:item.quantities.map(()=>0)})))}>{uiText('清空')}</Button>}<Button disabled={saving} onClick={requestClose}>{uiText(readOnly?'关闭':'取消')}</Button>{!readOnly&&<Button variant="primary" loading={saving} disabled={!valid||saving} onClick={handleSave}>{uiText('确定')}</Button>}</>}>
   <DataTable ariaLabel={uiText('本箱分色分码')} rows={rows} rowKey={row=>row.color} columns={columns}/>
   {!readOnly&&similarCount>0&&<div style={{marginTop:12}}><Checkbox label={ui`同时应用到同条目其余 ${similarCount} 个同件数箱`} checked={applyAll} disabled={saving} onChange={setApplyAll}/></div>}
  </Dialog>
  {unsaved.dialog}
 </>;
}
