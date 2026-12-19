// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it} from 'vitest';
import {AvatarDirectory} from './avatarDirectory';
import {Avatar,avatarInitials} from './primitives';
it('uses one person color across placements and lets the editor preview override the saved photo',()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);
 try{act(()=>root.render(<AvatarDirectory people={[{id:'u1',name:'林澈',src:'data:image/png;base64,AAAA'}]}><Avatar name="林澈" identityKey="u1"/><Avatar name="林澈" identityKey="u1" src={null}/><Avatar name="林澈" identityKey="u1" src="initials:v1:rose"/></AvatarDirectory>));
 const avatars=host.querySelectorAll<HTMLElement>('.mist-avatar');expect(avatars[0].querySelector('img')?.src).toContain('data:image/png');expect(avatars[1].querySelector('img')).toBeNull();expect(avatars[0].style.backgroundColor).toBe(avatars[1].style.backgroundColor);expect(avatars[2].style.backgroundColor).not.toBe(avatars[1].style.backgroundColor);
 }finally{act(()=>root.unmount());}
});
it('uses each word initial for multi-word Latin names and single initial for single words or CJK',()=>{
 expect(avatarInitials('Richard Gu')).toBe('RG');
 expect(avatarInitials('mia chen')).toBe('MC');
 expect(avatarInitials('Jiangsu Panda Textile')).toBe('JP');
 expect(avatarInitials('MIA')).toBe('M');
 expect(avatarInitials('Richard')).toBe('R');
 expect(avatarInitials('林澈')).toBe('林');
 expect(avatarInitials('+3')).toBe('+3');
});
it('lets explicit semantic tones override identity hash inline colors',()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);
 try{act(()=>root.render(<><Avatar name="周敏" tone="ok"/><Avatar name="周敏" tone="bad"/><Avatar name="周敏" tone="accent"/><Avatar name="周敏" tone="warn"/><Avatar name="周敏" tone="ai"/><Avatar name="周敏" tone="neutral"/><Avatar name="周敏" tone="ok" src="data:image/png;base64,AAAA"/></>));
 const avatars=host.querySelectorAll<HTMLElement>('.mist-avatar');
 expect(avatars[0].getAttribute('data-tone')).toBe('ok');expect(avatars[0].style.backgroundColor).toBe('');expect(avatars[0].style.color).toBe('');
 expect(avatars[1].getAttribute('data-tone')).toBe('bad');expect(avatars[1].style.backgroundColor).toBe('');expect(avatars[1].style.color).toBe('');
 expect(avatars[2].getAttribute('data-tone')).toBe('accent');expect(avatars[2].style.backgroundColor).toBe('');expect(avatars[2].style.color).toBe('');
 expect(avatars[3].getAttribute('data-tone')).toBe('warn');expect(avatars[3].style.backgroundColor).toBe('');expect(avatars[3].style.color).toBe('');
 expect(avatars[4].getAttribute('data-tone')).toBe('ai');expect(avatars[4].style.backgroundColor).toBe('');expect(avatars[4].style.color).toBe('');
 expect(avatars[5].getAttribute('data-tone')).toBeNull();expect(avatars[5].style.backgroundColor).not.toBe('');
 expect(avatars[6].getAttribute('data-tone')).toBe('ok');expect(avatars[6].style.backgroundColor).toBe('');expect(avatars[6].querySelector('img')?.src).toContain('data:image/png');
 }finally{act(()=>root.unmount());}
});
