import { useLayoutEffect, useRef } from 'react';

/** Fit within the reserved title slot. No truncation or hidden second line.
 * The Director separately verifies the marked text before every capture. */
export function FittedHeadline({text}:{text:string}){
  const slot=useRef<HTMLDivElement>(null),heading=useRef<HTMLHeadingElement>(null);
  useLayoutEffect(()=>{
    const parent=slot.current,el=heading.current;
    if(!parent||!el)return;
    const fit=()=>{
      const width=parent.clientWidth,height=parent.clientHeight;
      if(!width||!height)return;
      const panel=parent.closest('.mp-clean');
      const base=panel?.getBoundingClientRect().width??width;
      let lo=base*.025,hi=base*.057;
      const fits=(size:number)=>{
        el.style.fontSize=size+'px';
        return el.scrollHeight<=height+1&&el.scrollWidth<=width+1;
      };
      for(let i=0;i<12;i++){
        const mid=(lo+hi)/2;
        if(fits(mid))lo=mid;else hi=mid;
      }
      fits(lo);
    };
    fit();
    const observer=new ResizeObserver(fit);observer.observe(parent);
    let active=true;void document.fonts.ready.then(()=>{if(active)fit()});
    return ()=>{active=false;observer.disconnect()};
  },[text]);
  return <div ref={slot} className="mp-headline-slot"><h2 ref={heading} data-director-fit="headline">{text}</h2></div>;
}
