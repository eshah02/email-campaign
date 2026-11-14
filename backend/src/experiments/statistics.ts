import { createHmac } from 'node:crypto';
export function assignment(seed:string,contactId:string,allocation:number):'A'|'B' {
 if(!Number.isInteger(allocation)||allocation<1||allocation>99)throw Error('Allocation must be an integer between 1 and 99');
 return createHmac('sha256',seed).update(contactId).digest().readUInt32BE(0)/4294967296<allocation/100?'A':'B';
}
export function wilson(k:number,n:number){
 if(!Number.isSafeInteger(n)||!Number.isSafeInteger(k)||n<0||k<0||k>n)throw Error('Invalid binary counts');
 if(!n)return null;const z=1.959963984540054,p=k/n,d=1+z*z/n,c=(p+z*z/(2*n))/d,h=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;return {rate:p,low:k===0?0:Math.max(0,c-h),high:k===n?1:Math.min(1,c+h),n,k};
}
export function compare(a:{k:number;n:number},b:{k:number;n:number},ready:boolean,available:boolean,minimum:number,lowerIsBetter=false){
 const A=wilson(a.k,a.n),B=wilson(b.k,b.n);if(!A||!B||!available)return {status:available?'INSUFFICIENT_DATA':'DATA_UNAVAILABLE',a:A,b:B,difference:null,winner:null,method:'Newcombe-Wilson 95% fixed-horizon interval'};
 const difference=B.rate-A.rate,low=difference-Math.sqrt((B.rate-B.low)**2+(A.high-A.rate)**2),high=difference+Math.sqrt((B.high-B.rate)**2+(A.rate-A.low)**2),enough=a.n>=minimum&&b.n>=minimum;
 const winner=ready&&enough&&(low>0||high<0)?((difference>0)!==lowerIsBetter?'B':'A'):null;
 return {status:!ready?'COLLECTING_DATA':!enough?'INSUFFICIENT_DATA':winner?'EVIDENCE_FAVORS_VARIANT':'INCONCLUSIVE',a:A,b:B,difference,relativeDifference:A.rate?difference/A.rate:null,low,high,winner,method:'Newcombe-Wilson 95% fixed-horizon interval; one prespecified binary primary metric; intention-to-treat assigned denominator'};
}
