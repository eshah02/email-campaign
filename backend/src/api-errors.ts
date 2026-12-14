import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';

@Catch()
export class ApiErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response=host.switchToHttp().getResponse<Response>();
    let status=500,message='Unable to complete this request';
    let details: {code?:string;errors?:{code:string;message:string}[]}={};
    if (error instanceof HttpException) {
      status=error.getStatus(); const body=error.getResponse();
      message=typeof body==='string' ? body : (body as {message:string}).message;
      if(body && typeof body==='object') {
        const value=body as {code?:unknown;errors?:unknown};
        if(typeof value.code==='string')details.code=value.code.slice(0,100);
        if(Array.isArray(value.errors))details.errors=value.errors.slice(0,100).filter(e=>e&&typeof e.code==='string'&&typeof e.message==='string').map(e=>({code:e.code.slice(0,100),message:e.message.slice(0,1000)}));
      }
    } else if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if(error.code==='P2002'){status=409;message='A record with these unique fields already exists';}
      if(error.code==='P2025'){status=404;message='Record not found';}
      if(error.code==='P2034'){status=409;message='A concurrent update occurred. Please try again.';}
      if(error.code==='P2028'){status=503;message='The service is busy. Please try again in a moment.';}
    } else if ((error as {type?:string})?.type==='entity.too.large') {status=413;message='Request exceeds the configured body size limit';}
    else if ((error as {type?:string})?.type==='encoding.unsupported') {status=415;message='Compressed request bodies are not supported';}
    response.status(status).json({statusCode:status,message,...details});
  }
}
