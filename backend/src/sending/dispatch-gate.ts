import { HttpException } from '@nestjs/common';
// Phase 7C (K-S1): raised by the per-message gate when a hold, suspension, approval, sender,
// domain or eligibility check stops a message immediately before provider submission.
// Nothing was submitted, so adapters must report NOT_SUBMITTED (never FAILED or a transport
// error) and the dispatcher returns the recipient to the queue without counting a delivery.
export class DispatchGateStopped extends HttpException{
  constructor(readonly reasons:string[]=[]){super({message:'Dispatch stopped before provider submission',code:'DISPATCH_GATE_STOPPED'},409);}
}
export const isGateStop=(e:unknown):e is DispatchGateStopped=>e instanceof DispatchGateStopped;
export const gateStopped={state:'NOT_SUBMITTED' as const,errorCode:'DISPATCH_GATE_STOPPED'};
