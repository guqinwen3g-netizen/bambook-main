import React from 'react';
import {ui,uiText} from '../../../../services/interfaceLanguage';
import {Mono,Pill,TextLink} from '../../../../components/mist';
import type {MistState} from '../../../../server/src/shared/mistWorkspace';
import {View} from '../../../../types';
import {useNav} from '../nav';
import {useOptionalMistSession} from '../runtime/auth';
import {collectHiddenTextTokens,replaceHiddenCounterpartyNames} from '../runtime/riskPrivacy';
import {DetailBlock} from './modules/pageKit';
/** Read only current visible relationships. This never changes the specimen's original source or grants an upstream read. */
export function DevelopmentReferenceBacklinks({state,sampleIds}:{state:MistState;sampleIds:string[]}){
 const {go}=useNav(),session=useOptionalMistSession(),canOpenDev=!session?.canAccessView||session.canAccessView(View.Development);
 const canReadCustomers=!session||session.hasPermission('relations:read');
 const canReadSuppliers=!session||session.hasPermission('suppliers:read');
 const hiddenNames=React.useMemo(()=>collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers}),[state,canReadCustomers,canReadSuppliers]);
 const maskName=(raw?:string|null)=>{if(!raw)return '';return hiddenNames.length?replaceHiddenCounterpartyNames(raw,hiddenNames):raw;};
 const visible=new Set(state.fulfillment.samples.filter(s=>sampleIds.includes(s.id)).map(s=>s.id)),links=state.devs.flatMap(dev=>(dev.sampleReferences||[]).filter(ref=>visible.has(ref.sampleId)&&!!ref.snapshots?.length).map(ref=>({dev,ref,sample:state.fulfillment.samples.find(s=>s.id===ref.sampleId)!})));
 if(!links.length)return null;
 return <DetailBlock title={uiText('参考开发案')}><div className="mist-col">{links.map(({dev,ref,sample})=><div className="mist-row" key={dev.id+':'+ref.id}>{canOpenDev?<TextLink aria-label={ui`打开参考开发案 ${dev.code}`} onClick={()=>go('development/detail',dev.id,{section:'reference:'+ref.id})}><Mono preserve>{dev.code}</Mono> · {maskName(dev.name)}</TextLink>:<span><Mono preserve>{dev.code}</Mono> · {maskName(dev.name)}</span>}{sampleIds.length>1&&<Mono preserve>{sample.code}</Mono>}{ref.withdrawn&&<Pill>{uiText('已撤回')}</Pill>}</div>)}</div></DetailBlock>;
}
