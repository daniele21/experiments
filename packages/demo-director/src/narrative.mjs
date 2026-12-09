// Explicit narrative intent. The adapter supplies the verified claim text,
// values, and emphasis. Free-text notes remain review metadata, not claims.
import {check,keys} from "./editorial-compiler.mjs";
export const ROLES=["hook","contrast","context","tradeoff","takeaway"];
export function validateNarrative(spec,claims){
  check(spec.role===undefined||ROLES.includes(spec.role),"Invalid narrative role");
  if(spec.message!==undefined){
    keys(spec.message,["claim","style","expected"],"narrative message");
    check(Object.hasOwn(claims,spec.message.claim),"Unsupported narrative claim");
    check(spec.message.style===undefined||["concise","descriptive"].includes(spec.message.style),"Invalid narrative style");
    check(spec.message.expected===undefined||typeof spec.message.expected==="number"&&Number.isFinite(spec.message.expected),"Invalid expected claim value");
  }
  check(spec.emphasis===undefined||(typeof spec.emphasis==="string"&&Object.hasOwn(claims,spec.emphasis)),"Unsupported emphasis");
  check(!spec.emphasis||spec.emphasis===spec.message?.claim,"Emphasis requires the corresponding verified message");
}
export function resolveNarrative(spec,claims,context){
  const role=spec.role??null;
  if(!spec.message)return {role,headline:null,claim:null,emphasis:null};
  const {claim,style="concise",expected}=spec.message;
  const evidence=claims[claim](context,style);
  check(evidence&&typeof evidence.headline==="string"&&evidence.headline.length<=80,"Claim not supported by this scene's evidence: "+claim);
  if(expected!==undefined)check(typeof evidence.value==="number"&&Math.abs(evidence.value-expected)<=evidence.tolerance,"Expected value disagrees with observed evidence: "+claim);
  return {role,headline:evidence.headline,claim:{type:claim,...evidence},emphasis:spec.emphasis??null};
}
